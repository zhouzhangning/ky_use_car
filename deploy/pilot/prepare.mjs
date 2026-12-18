// Offline only. Produce new files, never change a remote database or an existing deployment.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dingId, settings, validTenant } from '../cloudflare/identity.mjs'
import { hash } from '../cloudflare/common.mjs'
import { scope } from '../cloudflare/availability.mjs'
const here = import.meta.dirname
function requireValid(ok, message) {
  if (!ok) throw new Error(message)
}
const quote = (s) => "'" + s.replaceAll("'", "''") + "'"
const named = (s) => typeof s === 'string' && /^[a-z][a-z0-9-]{1,48}[a-z0-9]$/.test(s)
const unique = (xs) => new Set(xs).size === xs.length
// Explicit opt-in after verifying both configured recipients. Never called by initial setup.
export async function withAvailability(worker) {
  const v = worker.vars
  requireValid(
    validTenant(v) &&
      v.APPROVAL_MODE === 'oa' &&
      v.TEAM_ACCESS?.admins.length === 2 &&
      Number.isSafeInteger(v.AGENT_ID) &&
      v.AGENT_ID > 0 &&
      !v.ALERT_SCOPE &&
      !worker.durable_objects &&
      !worker.migrations &&
      !worker.exports &&
      worker.triggers?.crons?.includes('* * * * *'),
    '请先核对公司版、原有定时任务和两位固定管理员，仅可首次配置。'
  )
  return {
    ...worker,
    vars: { ...v, ALERT_SCOPE: await scope(v) },
    durable_objects: { bindings: [{ name: 'AVAILABILITY', class_name: 'Availability' }] },
    migrations: [{ tag: 'availability-v1', new_sqlite_classes: ['Availability'] }],
  }
}
export async function prepare(input) {
  const base = JSON.parse(await readFile(resolve(here, '../cloudflare/wrangler.jsonc'), 'utf8'))
  const source = base.d1_databases[0]
  const a = input
  const schema = JSON.parse(await readFile(resolve(here, 'config.example.json'), 'utf8'))
  requireValid(
    Object.keys(a).every((k) => k === 'enrollment' || Object.hasOwn(schema, k)),
    '配置含有未知字段，请勿在本文件中填写任何密钥。'
  )
  requireValid(
    [a.worker, a.pages, a.database].every(named) &&
      a.worker !== base.name &&
      a.pages !== 'example-fleet-entry' &&
      a.database !== source.database_name,
    '请使用独立的团队 Worker、Pages 和 D1 名称。'
  )
  requireValid(
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(a.databaseId) &&
      a.databaseId.toLowerCase() !== source.database_id,
    '请核对独立数据库标识。'
  )
  requireValid(
    a.host === a.pages + '.pages.dev' ||
      (typeof a.host === 'string' && !a.host.endsWith('.pages.dev') && !a.host.endsWith('.workers.dev')),
    '请核实正式入口，不能使用预览域名。'
  )
  requireValid(
    typeof a.workNotices === 'boolean' &&
      typeof a.hrNotices === 'boolean' &&
      (!a.hrNotices || a.workNotices),
    '请核实通知设置。'
  )
  requireValid(['oa', 'hr'].includes(a.approvalMode ?? 'oa'), '审批模式须为 oa 或 hr。')
  const vars = {
    APPROVAL_MODE: a.approvalMode ?? 'oa',
    FLEET_MODE: 'team',
    APP_HOST: a.host,
    CORP_ID: a.corpId,
    CLIENT_ID: a.clientId,
    AGENT_ID: a.agentId,
    PROCESS_CODE: a.processCode,
    WORK_NOTICES: a.workNotices ? 'on' : 'off',
    HR_NOTICES: a.hrNotices ? 'on' : 'off',
  }
  const automatic = Object.hasOwn(a, 'enrollment')
  if (automatic) {
    requireValid(a.enrollment && !Object.hasOwn(a, 'members'), '自动登记不能混用手工名单。')
    vars.TEAM_ACCESS = a.enrollment
  }
  requireValid(
    validTenant(vars) &&
      Number.isSafeInteger(a.agentId) &&
      a.agentId > 0 &&
      a.agentId !== settings({}).agentId,
    '请核实独立组织、应用、主机、审批模板、管理员和准入范围。'
  )
  if (a.hrSelfProcessCode) {
    requireValid(
      /^PROC-[A-Za-z0-9_-]+$/.test(a.hrSelfProcessCode) &&
        ![a.processCode, settings({}).processCode].includes(a.hrSelfProcessCode),
      'HR 本人模板必须独立。'
    )
    vars.HR_SELF_PROCESS_CODE = a.hrSelfProcessCode
  }
  const users = automatic ? [] : a.members
  requireValid(
    automatic ||
      (Array.isArray(users) && users.some((u) => u.hr === true) && users.some((u) => u.hr === false)),
    '试点至少要有一名 HR 和一名员工。'
  )
  const inserts = []
  for (const [i, m] of users.entries()) {
    requireValid(
      Object.keys(m).every((k) => Object.hasOwn(schema.members[0], k)) &&
        [m.uid, m.ding].every((x) => dingId(x)) &&
        (dingId(m.reviewer) || (vars.APPROVAL_MODE === 'hr' && m.reviewer === '')) &&
        m.uid !== 'scan-owner' &&
        m.uid !== 'ding-oa' &&
        m.reviewer !== m.ding &&
        Number.isSafeInteger(m.department) &&
        m.department > 0 &&
        typeof m.hr === 'boolean' &&
        typeof m.openId === 'string' &&
        /^[^\s\x00-\x1f]{1,256}$/.test(m.openId) &&
        typeof m.displayName === 'string' &&
        m.displayName.trim() &&
        /^[^\x00-\x1f]{1,64}$/.test(m.displayName),
      '请核实第 ' + (i + 1) + ' 名成员的身份、角色、部门和主管。'
    )
    const key = await hash([a.corpId, a.clientId, m.openId].join('\n'))
    inserts.push(
      '(' +
        [
          quote(m.uid),
          quote(key),
          quote(m.displayName.trim()),
          quote(m.ding),
          m.department,
          quote(m.reviewer),
          Number(m.hr),
        ].join(',') +
        ')'
    )
  }
  requireValid(
    ['uid', 'ding', 'openId'].every((k) => unique(users.map((u) => u[k]))),
    '存在重复的人员或登录标识。'
  )
  const worker = {
    ...base,
    name: a.worker,
    main: '../../../cloudflare/worker.mjs',
    workers_dev: false,
    vars,
    d1_databases: [{ binding: 'DB', database_name: a.database, database_id: a.databaseId }],
    assets: { ...base.assets, directory: '../../../../frontend/dist-cloud' },
  }
  const pages = {
    name: a.pages,
    compatibility_date: base.compatibility_date,
    pages_build_output_dir: '../../../pages/site',
    vars: { APP_HOST: a.host },
    services: [{ binding: 'FLEET', service: a.worker }],
  }
  // Prevent a reassigned login from inheriting the orders of a previous member.
  const sql =
    `CREATE TRIGGER IF NOT EXISTS pilot_member_login6 BEFORE UPDATE OF uid,login_hash ON directory
WHEN OLD.uid IS NOT NEW.uid OR OLD.login_hash IS NOT NEW.login_hash
BEGIN
  SELECT RAISE(ABORT,'member login cannot be reassigned');
END;
` +
    (automatic
      ? await readFile(resolve(here, 'enrollment.sql'), 'utf8')
      : 'INSERT INTO directory(uid,login_hash,display_name,ding,department,reviewer,hr) VALUES\n' +
        inserts.join(',\n') +
        ';\n')
  return { worker, pages, sql }
}
async function main() {
  const src = JSON.parse(await readFile(resolve(here, 'config.local'), 'utf8'))
  const { worker, pages, sql } = await prepare(src)
  const folder = resolve(here, 'private')
  await mkdir(folder, { recursive: false, mode: 0o700 })
  await mkdir(resolve(folder, 'worker'), { mode: 0o700 })
  await mkdir(resolve(folder, 'pages'), { mode: 0o700 })
  for (const [name, body] of [
    ['worker/wrangler.jsonc', JSON.stringify(worker, null, 2)],
    ['pages/wrangler.jsonc', JSON.stringify(pages, null, 2)],
    ['members.sql', sql],
  ])
    await writeFile(resolve(folder, name), body, { flag: 'wx', mode: 0o600 })
  console.log(
    (src.enrollment
      ? '已生成首次登录自动登记配置。'
      : '已生成独立配置与名单，共 ' + src.members.length + ' 人。') + '尚未连接或发布到云端。'
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e instanceof SyntaxError ? '请检查本地配置文件的 JSON 格式。' : e.message)
    process.exitCode = 1
  })
