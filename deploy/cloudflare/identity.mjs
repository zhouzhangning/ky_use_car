import { row, stmt, check } from './common.mjs'
const zz = {
  corpId: 'ding00000000000000000000000000000000',
  clientId: 'ding0000000000000000',
  processCode: 'PROC-00000000-0000-0000-0000-000000000000',
  agentId: 1000000001,
}
export const team = (env) => env.FLEET_MODE === 'team'
export const directApproval = (env) => team(env) && env.APPROVAL_MODE === 'hr'
export const dingId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s)
export const automatic = (env) => team(env) && env.TEAM_ACCESS !== undefined
const departmentId = (n) => Number.isSafeInteger(n) && n > 0
function validAccess(a) {
  const list = (xs, valid) => Array.isArray(xs) && xs.every(valid) && new Set(xs).size === xs.length
  const mapping = (m, valid) =>
    m &&
    typeof m === 'object' &&
    !Array.isArray(m) &&
    Object.entries(m).every(([k, v]) => dingId(k) && valid(v))
  return !!(
    a &&
    Object.keys(a).every((k) =>
      [
        'admins',
        'hr',
        'allStaff',
        'departments',
        'users',
        'departmentByUser',
        'reviewerByUser',
        'fixedReviewer',
      ].includes(k)
    ) &&
    list(a.admins, dingId) &&
    a.admins.length &&
    list(a.hr, dingId) &&
    list(a.users, dingId) &&
    list(a.departments, departmentId) &&
    typeof a.allStaff === 'boolean' &&
    (a.allStaff ? !(a.users.length || a.departments.length) : a.users.length || a.departments.length) &&
    mapping(a.departmentByUser, departmentId) &&
    mapping(a.reviewerByUser, dingId) &&
    Object.entries(a.reviewerByUser).every(([id, reviewer]) => id !== reviewer) &&
    (a.fixedReviewer === '' || dingId(a.fixedReviewer))
  )
}
export function settings(env) {
  if (!team(env)) return zz
  return {
    corpId: env.CORP_ID,
    clientId: env.CLIENT_ID,
    processCode: env.PROCESS_CODE,
    agentId: Number(env.AGENT_ID),
  }
}
export function validTenant(env) {
  if (!team(env))
    return (!env.FLEET_MODE || env.FLEET_MODE === 'owner') && /^[a-f0-9]{64}$/.test(env.OWNER_HASH)
  const s = settings(env)
  return (
    dingId(s.corpId) &&
    dingId(s.clientId) &&
    s.corpId !== zz.corpId &&
    s.clientId !== zz.clientId &&
    (!automatic(env) || validAccess(env.TEAM_ACCESS)) &&
    ((directApproval(env) && s.processCode === '') ||
      /^PROC-[A-Za-z0-9_-]+$/.test(s.processCode || '')) &&
    s.processCode !== zz.processCode &&
    /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(env.APP_HOST || '') &&
    env.APP_HOST !== 'fleet-entry.example.invalid' &&
    env.APP_HOST !== 'fleet-worker.example.invalid' &&
    !env.OA_OWNER &&
    !env.OWNER_HASH
  )
}
// The original DingTalk recipient is immutable for the lifetime of a booking.
// Evaluate in D1 with the trip aliased as t. No directory identifiers reach the browser.
export const memberMatches = `EXISTS(SELECT 1 FROM approval_identity x JOIN directory m
  ON m.uid=t.uid AND m.active=1 AND m.ding=x.origin WHERE x.trip=t.id)`
export const actor = { id: 'scan-owner', name: '钉钉用户', hr: true, rev: 1 }
// Only the owner environment used this placeholder. Preserve the stored approval and audit records.
export function displayNames(user, rows) {
  if (user?.id === actor.id && user.name)
    for (const r of rows)
      for (const key of ['person', 'manager', 'validator', 'reporter', 'resolver', 'actor'])
        if (r[key] === '本人') r[key] = user.name
  return rows
}
export async function identify(env, fingerprint) {
  if (!team(env)) return fingerprint === env.OWNER_HASH ? actor : null
  return row(
    env.DB,
    `SELECT uid AS id,rev FROM directory WHERE active=1 AND login_hash=?
    AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='member_sync')`,
    fingerprint
  )
}
// One effective directory for sessions, HR availability and message recipients.
// A deployment can replace the admin list between directory refreshes. A stale
// grant must be unusable immediately, even when the old account never logs in.
export function eligibleDirectory(env, hrOnly = false) {
  const active = 'd.active=1' + (hrOnly ? ' AND d.hr=1' : '')
  if (!automatic(env))
    return {
      sql: `SELECT d.* FROM directory d WHERE ${active}
      AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='member_sync')`,
      params: [],
    }
  const { admins, users, departments, allStaff } = env.TEAM_ACCESS
  return {
    sql: `SELECT d.*,m.managed,m.delegated FROM directory d JOIN member_sync m ON m.uid=d.uid
      CROSS JOIN (SELECT ? AS policy) p WHERE ${active}
      AND m.managed=(d.ding IN (SELECT value FROM json_each(p.policy,'$.admins')))
      AND (m.managed=1 OR json_extract(p.policy,'$.allStaff')=1
        OR d.ding IN (SELECT value FROM json_each(p.policy,'$.users'))
        OR d.department IN (SELECT value FROM json_each(p.policy,'$.departments')))`,
    params: [JSON.stringify({ admins, users, departments, allStaff })],
  }
}
export async function current(env, session) {
  if (!session) return null
  if (!team(env)) return session.nickname ? { ...actor, name: session.nickname } : null
  const roster = eligibleDirectory(env)
  const u = await row(
    env.DB,
    `SELECT d.* FROM user_sessions us JOIN (${roster.sql}) d
     ON us.uid=d.uid AND us.rev=d.rev WHERE us.session=?`,
    ...roster.params,
    session.id
  )
  if (!u) return null
  const result = { id: u.uid, name: u.display_name, rev: u.rev, hr: !!u.hr }
  if (automatic(env)) {
    result.admin = !!u.hr && !!(u.managed || u.delegated)
    result.needsReviewer = !directApproval(env) && !(u.hr && selfTemplate(env)) && !u.reviewer
  }
  return result
}
// Optional, independent team template. The directory is authoritative for HR membership.
function selfTemplate(env) {
  const id = env.HR_SELF_PROCESS_CODE
  return team(env) &&
    /^PROC-[A-Za-z0-9_-]+$/.test(id || '') &&
    id !== settings(env).processCode &&
    id !== zz.processCode
    ? id
    : null
}
export async function identity(env, user) {
  const template = settings(env).processCode
  if (!team(env)) {
    check(user.id === actor.id && dingId(env.OA_OWNER), '仅限测试账号。', 403)
    return { origin: env.OA_OWNER, department: 1, reviewer: env.OA_OWNER, template }
  }
  const item = await row(
    env.DB,
    'SELECT ding AS origin,department,reviewer,hr FROM directory WHERE uid=? AND active=1 AND rev=?',
    user.id,
    user.rev
  )
  check(item && dingId(item.origin), '人员信息已变化，请重新登录。', 409)
  if (directApproval(env))
    return { origin: item.origin, department: item.department, reviewer: 'HR', template: 'hr-dispatch' }
  if (user.hr && item.hr && env.HR_SELF_PROCESS_CODE) {
    const own = selfTemplate(env)
    check(own, 'HR 本人审批模板配置有误，请联系管理员。', 503)
    return { origin: item.origin, department: item.department, reviewer: item.origin, template: own }
  }
  check(
    dingId(item.reviewer) && item.origin !== item.reviewer,
    '未匹配到有效审批人，请联系管理员核对钉钉直属主管和审批模板。',
    409
  )
  return { origin: item.origin, department: item.department, reviewer: item.reviewer, template }
}
export function bindIdentity(db, id, x) {
  return stmt(
    db,
    'INSERT INTO approval_identity(trip,origin,department,reviewer,template) VALUES(?,?,?,?,?)',
    id,
    x.origin,
    x.department,
    x.reviewer,
    x.template
  )
}
export async function approvalIdentity(env, t, sending = false) {
  if (!team(env) && t.uid !== actor.id) return null
  const roster = automatic(env)
    ? eligibleDirectory(env)
    : { sql: 'SELECT * FROM directory WHERE active=1', params: [] }
  const saved = await row(
    env.DB,
    `SELECT a.*,d.hr AS activeHR,d.department AS liveDepartment,d.reviewer AS liveReviewer FROM approval_identity a
    LEFT JOIN (${roster.sql}) d ON d.uid=? AND d.ding=a.origin
    WHERE a.trip=?`,
    ...roster.params,
    t.uid,
    t.trip
  )
  if (!team(env)) {
    const expected = await identity(env, actor)
    if (
      saved &&
      (saved.origin !== expected.origin ||
        saved.reviewer !== expected.reviewer ||
        saved.template !== expected.template)
    )
      return null
    return expected
  }
  if (!saved || (sending && saved.activeHR == null)) return null
  if (
    sending &&
    (saved.department !== saved.liveDepartment ||
      (saved.origin !== saved.reviewer && saved.reviewer !== saved.liveReviewer))
  )
    return null
  if (saved.origin === saved.reviewer) {
    return saved.activeHR === 1 && saved.template === selfTemplate(env) ? saved : null
  }
  return saved.template === settings(env).processCode ? saved : null
}
