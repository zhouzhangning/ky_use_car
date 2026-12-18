import { access } from './approval.mjs'
import { check, hash, nowChina, random, row, stmt } from './common.mjs'
import { automatic, dingId, directApproval, eligibleDirectory } from './identity.mjs'

// Only a positive organization lookup can grant access. Transport and permission
// failures are never interpreted as a departure.
async function contact(env, path, body) {
  const token = await access(env)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6500)
  try {
    const response = await fetch(
      'https://oapi.dingtalk.com/topapi/' + path + '?access_token=' + encodeURIComponent(token),
      {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    )
    const data = await response.json()
    if (response.ok && path === 'v2/user/get' && [60121, '60121'].includes(data?.errcode)) return null
    if (!response.ok || ![0, '0'].includes(data?.errcode) || !data.result) throw new Error('directory')
    return data.result
  } finally {
    clearTimeout(timer)
  }
}
const unionKey = (env, union) => hash([env.CORP_ID, union].join('\n'))
const identifier = (value) => typeof value === 'string' && /^[^\s\x00-\x1f]{1,256}$/.test(value)
const override = (map, id) => (Object.hasOwn(map, id) ? map[id] : null)
const fields = `SELECT d.*,s.union_hash,s.managed,s.delegated,s.checked,s.issue
  FROM directory d JOIN member_sync s ON s.uid=d.uid `
const byUid = (env, uid) => row(env.DB, fields + 'WHERE d.uid=?', uid)
const issues = {
  missing: '钉钉查无此人',
  inactive: '钉钉账号未激活或已停用',
  scope: '不在允许用车的范围内',
  department: '请指定有效的用车部门',
  conflict: '钉钉身份不一致',
  directory: '通讯录核验失败，请检查权限或稍后重试',
  disabled: '管理员已停用',
}
async function details(env, ding, key) {
  const u = await contact(env, 'v2/user/get', { userid: ding, language: 'zh_CN' })
  if (u === null) return { issue: 'missing' }
  if (!identifier(u.unionid) || !dingId(u.userid)) throw new Error('directory')
  if (u.userid !== ding || (await unionKey(env, u.unionid)) !== key) return { issue: 'conflict' }
  if ([false, 'false', 0, '0'].includes(u.active)) return { issue: 'inactive' }
  if (
    ![true, 'true', 1, '1'].includes(u.active) ||
    typeof u.name !== 'string' ||
    !u.name.trim() ||
    /[\x00-\x1f\x7f]/.test(u.name) ||
    u.name.length > 100 ||
    !Array.isArray(u.dept_id_list) ||
    !u.dept_id_list.length
  )
    throw new Error('directory')
  const ids = [...new Set(u.dept_id_list.map((n) => (/^[1-9]\d*$/.test(String(n)) ? Number(n) : NaN)))]
  if (!ids.every(Number.isSafeInteger)) throw new Error('directory')
  const a = env.TEAM_ACCESS
  const admin = a.admins.includes(ding)
  const eligible =
    a.allStaff || admin || a.users.includes(ding) ? ids : ids.filter((id) => a.departments.includes(id))
  if (!eligible.length) return { issue: 'scope' }
  const department = override(a.departmentByUser, ding) ?? (eligible.length === 1 ? eligible[0] : null)
  if (!eligible.includes(department)) return { issue: 'department' }
  const reviewer = override(a.reviewerByUser, ding) || a.fixedReviewer || u.manager_userid
  return {
    name: u.name.trim(),
    department,
    managed: Number(admin),
    reviewer: !directApproval(env) && dingId(reviewer) && reviewer !== ding ? reviewer : '',
  }
}
const hour = 3600000
export function available(env) {
  const roster = eligibleDirectory(env, true)
  return row(env.DB, `SELECT 1 ok FROM (${roster.sql}) LIMIT 1`, ...roster.params)
}
export async function requireDuty(env) {
  check(await available(env), '尚无在岗 HR，请先联系系统管理员登录。', 409)
}
// The audit record and the change share a transaction. A stale target or a revoked
// operator makes actor NULL and aborts the whole batch, including the session trigger.
function audit(db, uid, rev, detail, operator) {
  const actor = operator
    ? '(SELECT display_name FROM directory WHERE uid=? AND active=1 AND hr=1 AND rev=?)'
    : "'系统'"
  return stmt(
    db,
    `INSERT INTO events(happened,actor,action,detail,uid,token,fingerprint,result)
    VALUES(?,(SELECT ${actor} FROM directory WHERE uid=? AND rev=?),'member',?,?,?,?,?)`,
    nowChina(),
    ...(operator ? [operator.id, operator.rev] : []),
    uid,
    rev,
    detail,
    operator?.id || 'system',
    random(16),
    uid,
    rev
  )
}
async function register(env, login, ding, key, p) {
  const db = env.DB
  const uid = random(16),
    now = Date.now()
  await db.batch([
    stmt(
      db,
      `INSERT INTO directory(uid,login_hash,display_name,ding,department,reviewer,hr)
      VALUES(?,?,?,?,?,?,?)`,
      uid,
      login,
      p.name,
      ding,
      p.department,
      p.reviewer,
      Number(!!p.managed || env.TEAM_ACCESS.hr.includes(ding))
    ),
    stmt(
      db,
      'INSERT INTO member_sync(uid,union_hash,managed,checked,next_check) VALUES(?,?,?,?,?)',
      uid,
      key,
      p.managed,
      now,
      now + hour
    ),
    audit(db, uid, 1, '自动登记 · ' + p.name),
  ])
  return { id: uid, rev: 1 }
}
async function change(env, m, op, operator, p) {
  const db = env.DB,
    now = Date.now()
  const issue = op === 'disable' ? 'disabled' : p?.issue || ''
  const active = Number(!issue)
  const name = p?.name ?? m.display_name,
    department = p?.department ?? m.department
  const reviewer = p?.reviewer ?? m.reviewer,
    managed = p?.managed ?? m.managed
  // A transfer, restoration or removal from the admin list must not revive an old grant.
  const hr = Number(
    !!active &&
      (managed ||
        op === 'grant' ||
        op === 'promote' ||
        (op !== 'revoke' && !m.managed && m.hr && department === m.department))
  )
  // An assigned admin is an HR member, never a bypass of the deployment's admission policy.
  const delegated = Number(!!hr && !managed && (op === 'promote' || (op !== 'grant' && !!m.delegated)))
  const action =
    {
      grant: '设为调度员',
      promote: '设为管理员',
      revoke: '设为员工',
      restore: '恢复使用',
      disable: '停用账号',
    }[op] || (issue ? '停用 · ' + issues[issue] : '同步通讯录')
  const changed =
    name !== m.display_name ||
    department !== m.department ||
    reviewer !== m.reviewer ||
    managed !== m.managed ||
    delegated !== m.delegated ||
    hr !== m.hr ||
    active !== m.active
  const batch = []
  if (changed) {
    if (!active || department !== m.department) {
      // cc_revoke107 removes this grant in the same transaction as the profile update.
      batch.push(
        stmt(
          db,
          `INSERT INTO events(happened,actor,action,detail,uid,token,fingerprint,result)
        SELECT ?,?,'member',?,?,?,'cc:108',0 FROM approval_cc WHERE uid=?`,
          nowChina(),
          operator?.name || '系统',
          '自动移除 · ' + copyLabel(m) + (active ? ' · 部门变更' : ' · 账号停用'),
          operator?.id || 'system',
          random(16),
          m.uid
        )
      )
    }
    batch.push(
      audit(
        db,
        m.uid,
        m.rev,
        action +
          ' · ' +
          name +
          (m.delegated && !delegated ? ' · 已收回管理员' : '') +
          (m.hr !== hr ? (hr ? ' · HR' : ' · 已移除 HR') : ''),
        operator
      ),
      stmt(
        db,
        'UPDATE directory SET display_name=?,department=?,reviewer=?,active=?,hr=?,rev=rev+1 WHERE uid=? AND rev=?',
        name,
        department,
        reviewer,
        active,
        hr,
        m.uid,
        m.rev
      )
    )
  }
  const rev = m.rev + Number(changed)
  if (delegated !== m.delegated)
    batch.push(stmt(db, 'UPDATE member_sync SET delegated=? WHERE uid=?', delegated, m.uid))
  if (p || issue)
    batch.push(
      stmt(
        db,
        `UPDATE member_sync SET checked=?,next_check=?,issue=?,managed=?
     WHERE uid=? AND EXISTS(SELECT 1 FROM directory WHERE uid=? AND rev=?)`,
        p ? now : m.checked,
        active ? now + hour : 0,
        issue,
        managed,
        m.uid,
        m.uid,
        rev
      )
    )
  if (batch.length) {
    try {
      await db.batch(batch)
    } catch (e) {
      const actual = await byUid(env, m.uid)
      if (actual?.rev !== m.rev) check(false, '人员状态已变化，请刷新后再操作。', 409)
      if (operator) {
        const who = await byUid(env, operator.id)
        check(who?.rev === operator.rev, '操作权限已变化，请重新登录。', 403)
      }
      throw e
    }
  }
  return { id: m.uid, rev, issue, changed }
}
// Only a code exchanged with this application's token can supply the workbench identity.
export async function workbenchMember(env, code) {
  let identity
  try {
    identity = await contact(env, 'v2/user/getuserinfo', { code })
  } catch {
    return 'token'
  }
  for (const field of ['corpId', 'corp_id', 'corpid'])
    if (identity[field] != null && identity[field] !== env.CORP_ID) return 'org'
  if (!dingId(identity.userid) || !identifier(identity.unionid)) return 'info'
  return enroll(env, null, identity.unionid, identity.userid)
}
export async function enroll(env, login, union, verifiedDing = null) {
  if (!identifier(union)) return 'directory'
  const key = await unionKey(env, union)
  // A workbench code contains no web OpenID. Reserve a distinct, non-OAuth
  // fingerprint until that same employee signs in with OAuth for the first time.
  const reservation = 'workbench:' + (await hash(env.CLIENT_ID + '\n' + key))
  const fingerprint = login ?? reservation
  let ding, p
  try {
    const [link, profile] = await Promise.all([
      contact(env, 'user/getbyunionid', { unionid: union }),
      verifiedDing ? details(env, verifiedDing, key) : null,
    ])
    if (![0, '0'].includes(link.contact_type) || !dingId(link.userid)) return 'scope'
    ding = link.userid
    if (verifiedDing && ding !== verifiedDing) return 'conflict'
    p = profile ?? (await details(env, ding, key))
  } catch {
    return 'directory'
  }
  const existing = async () => {
    const { results } = await stmt(
      env.DB,
      fields +
        `WHERE d.login_hash=? OR d.ding=? OR s.union_hash=?
        OR d.uid=(SELECT uid FROM workbench_web105 WHERE login_hash=?) LIMIT 2`,
      fingerprint,
      ding,
      key,
      fingerprint
    ).all()
    return results.length > 1 ? { conflict: true } : results[0]
  }
  let m = await existing()
  if (!m) {
    if (p.issue) return p.issue
    try {
      return await register(env, fingerprint, ding, key, p)
    } catch (e) {
      m = await existing()
      if (!m) throw e
    }
  }
  if (m.conflict || m.ding !== ding || m.union_hash !== key) return 'conflict'
  if (login && m.login_hash !== login && m.login_hash !== reservation) return 'conflict'
  if (!m.active) return 'disabled'
  if (login && m.login_hash === reservation && !p.issue) {
    const [, bound] = await env.DB.batch([
      stmt(
        env.DB,
        `INSERT OR IGNORE INTO workbench_web105(uid,login_hash)
        SELECT uid,? FROM directory WHERE uid=? AND login_hash=? AND rev=? AND active=1`,
        login,
        m.uid,
        reservation,
        m.rev
      ),
      stmt(env.DB, 'SELECT uid FROM workbench_web105 WHERE uid=? AND login_hash=?', m.uid, login),
    ])
    if (!bound.results.length) return 'conflict'
  }
  const updated = await change(env, m, 'sync', null, p)
  return updated.issue || updated
}

async function refresh(env, m, operator = null, op = 'sync') {
  let p
  try {
    p = await details(env, m.ding, m.union_hash)
  } catch {
    if (m.active)
      await stmt(
        env.DB,
        `UPDATE member_sync SET next_check=?,issue='directory'
      WHERE uid=? AND checked=? AND EXISTS(SELECT 1 FROM directory WHERE uid=? AND rev=?)`,
        Date.now() + 10 * 60000,
        m.uid,
        m.checked,
        m.uid,
        m.rev
      ).run()
    check(false, issues.directory, 503)
  }
  if (op === 'restore') check(!p.issue, issues[p.issue], 409)
  return change(env, m, op, operator, p)
}
// Refresh before a new OA submission. Never silently submit under a different
// department/manager. The existing session trigger invalidates changed profiles.
export async function verifyApplicant(env, user) {
  const m = await byUid(env, user.id)
  check(m?.active && m.rev === user.rev, '账号已变化，请重新登录。', 401)
  const refreshed = await refresh(env, m)
  check(!refreshed.changed, '钉钉人员信息已更新，请重新登录核对申请。', 401)
}
export async function verifyRetry(env, id) {
  const member = await row(
    env.DB,
    fields +
      `JOIN trips t ON t.uid=d.uid JOIN trip_oa a ON a.trip=t.id
    WHERE t.id=? AND t.state='pending' AND a.status='failed' AND a.instance IS NULL AND d.active=1`,
    id
  )
  check(member, '原单或账号状态已变化，请重新核对。', 409)
  const result = await refresh(env, member)
  check(!result.changed, '申请人信息已变更，请核对后关闭原单并重新申请。', 409)
}
export async function syncMembers(env) {
  const { results } = await stmt(
    env.DB,
    fields + 'WHERE s.next_check>0 AND s.next_check<=? AND d.active=1 ORDER BY s.next_check LIMIT 4',
    Date.now()
  ).all()
  const status = await Promise.allSettled(results.map((m) => refresh(env, m)))
  if (status.some((s) => s.status === 'rejected')) throw new Error('directory')
}
function requireAdmin(user) {
  check(user.hr && user.admin, '仅限系统管理员操作。', 403)
}
async function canAssignAdmins(env, user) {
  const actor = await byUid(env, user.id)
  return !!(
    actor?.active &&
    actor.hr &&
    actor.rev === user.rev &&
    actor.managed &&
    env.TEAM_ACCESS.admins.includes(actor.ding)
  )
}
export async function manage(env, user, c) {
  requireAdmin(user)
  check(c.scope === 'hr', '请在 HR 管理中操作。', 403)
  const { id, rev, operation: op } = c
  check(op !== 'copy', '单人勾选入口已关闭，请刷新后在「审批抄送」中编辑。', 403)
  check(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && Number.isSafeInteger(rev))
  const m = await byUid(env, id)
  check(m && m.rev === rev, '人员状态已变化，请刷新后再操作。', 409)
  check(['grant', 'promote', 'revoke', 'disable', 'restore', 'sync'].includes(op))
  check((op === 'restore') === !m.active, '当前状态不允许操作。', 409)
  if (op !== 'sync') {
    check(user.id !== id, '不能修改自己的权限。', 403)
    check(
      op === 'restore' || (!m.managed && !env.TEAM_ACCESS.admins.includes(m.ding)),
      '初始管理员受到保护，不能在网页修改。',
      403
    )
    if (op === 'promote' || m.delegated || env.TEAM_ACCESS.admins.includes(m.ding))
      check(await canAssignAdmins(env, user), '只有初始管理员可管理其他管理员。', 403)
  }
  if (op === 'restore' || op === 'sync') {
    const r = await refresh(env, m, user, op)
    return {
      message: r.issue
        ? '已停用 · ' + issues[r.issue]
        : op === 'restore'
          ? '已恢复使用'
          : '通讯录已核验',
    }
  }
  if (op === 'grant' || op === 'promote') {
    check(op === 'promote' ? !m.delegated : !m.hr || m.delegated, '该人员已是当前角色。', 409)
  }
  if (op === 'promote' || (op === 'grant' && !m.hr)) {
    const verified = await refresh(env, m, user)
    check(!verified.changed, '通讯录信息已变化，授权未执行。请重新查询后核对。', 409)
  }
  if (op === 'revoke') check(m.hr && !m.managed, '请先同步该员工的最新权限。', 409)
  await change(env, m, op, user)
  return { message: '人员权限已更新' }
}
export async function members(env, user, q, selected) {
  requireAdmin(user)
  const term = (q.get('q') || '').trim()
  const page = Number(q.get('page') || 1)
  check(term.length <= 100 && Number.isSafeInteger(page) && page > 0 && page <= 100000)
  if (selected) check(selected.scope === 'hr' && dingId(selected.ding))
  const dept = q.get('department')
  if (dept !== null) check(/^[1-9]\d*$/.test(dept) && Number.isSafeInteger(Number(dept)))
  const roster = eligibleDirectory(env)
  const { results } = await stmt(
    env.DB,
    `SELECT page.*,live.uid AS eligible FROM (${fields}
      WHERE ${
        selected
          ? 'd.ding=?1'
          : dept !== null
            ? 'd.department=?1'
            : '(instr(d.display_name,?1)>0 OR CAST(d.department AS TEXT)=?1 OR substr(d.uid,1,8)=lower(?1))'
      }
    ORDER BY (s.issue<>'' AND d.active=1) DESC,d.hr DESC,d.active DESC,d.display_name,d.uid LIMIT 21 OFFSET ?2) page
    LEFT JOIN (${roster.sql}) live ON page.uid=live.uid`,
    selected ? selected.ding : dept !== null ? Number(dept) : term,
    (page - 1) * 20,
    ...roster.params
  ).all()
  if (selected) check(results.length === 1, '该成员尚未登记，请先登录一次用车应用。', 404)
  const canAssign = await canAssignAdmins(env, user)
  return {
    more: results.length > 20,
    canAssignAdmins: canAssign,
    ...(canAssign && !directApproval(env) && !selected && !q.has('picker')
      ? { copyCount: (await row(env.DB, 'SELECT count(*) n FROM approval_cc')).n }
      : {}),
    people: results.slice(0, 20).map((m) => ({
      id: m.uid,
      rev: m.rev,
      name: m.display_name,
      department: m.department,
      active: !!m.active,
      hr: !!m.eligible && !!m.hr,
      admin: !!m.eligible && !!m.hr && !!(m.managed || m.delegated),
      primary: env.TEAM_ACCESS.admins.includes(m.ding),
      needsSync: !!m.active && !m.eligible,
      checked: m.checked,
      issue: m.active && !m.eligible ? '部署权限已变更，请同步人员信息。' : issues[m.issue] || '',
      approval: directApproval(env)
        ? 'HR 审批'
        : m.eligible && m.hr && env.HR_SELF_PROCESS_CODE
          ? 'HR 独立模板'
          : m.reviewer
            ? '已匹配审批人'
            : '缺少审批人',
    })),
  }
}

export async function departments(env, user) {
  requireAdmin(user)
  const { results } = await stmt(
    env.DB,
    'SELECT department, count(*) AS count FROM directory GROUP BY department ORDER BY department'
  ).all()
  return { departments: results }
}

// Never put directory IDs or per-recipient grants in the ordinary people response.
const copyLabel = (m) => m.display_name + '（部门 ' + m.department + ' · ' + m.uid.slice(0, 8) + '）'
const listed = `SELECT d.uid,d.display_name,d.department,d.rev,c.grant_id
  FROM approval_cc c JOIN directory d ON d.uid=c.uid ORDER BY c.uid`
const snapshot = async (db) => {
  const { results } = await stmt(db, listed).all()
  const key = results.map((m) => [m.uid, m.rev, m.grant_id].join(':')).join(',')
  return { results, key, version: await hash(key) }
}
async function requireOwner(env, user) {
  requireAdmin(user)
  check(
    automatic(env) && !directApproval(env) && (await canAssignAdmins(env, user)),
    '仅初始管理员可管理审批抄送。',
    403
  )
}
export async function copies(env, user, history = false) {
  await requireOwner(env, user)
  if (history) {
    // Keep these records private, including the old per-person events from 10.7.
    const { results } = await stmt(
      env.DB,
      `SELECT seq,happened,actor,detail FROM events
      WHERE action='member' AND (fingerprint='cc:108'
        OR detail LIKE '开启审批通过抄送 · %' OR detail LIKE '关闭审批通过抄送 · %')
      ORDER BY seq DESC LIMIT 30`
    ).all()
    return { history: results }
  }
  const { results, version } = await snapshot(env.DB)
  return {
    version,
    recipients: results.map((m) => ({
      id: m.uid,
      rev: m.rev,
      name: m.display_name,
      department: m.department,
    })),
  }
}
const stale = '名单或人员信息已变化，请重新打开审批抄送并核对。'
export async function saveCopies(env, user, c) {
  await requireOwner(env, user)
  check(c.scope === 'hr', '请在 HR 管理中操作。', 403)
  const { add, remove, version } = c
  const valid = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
  check(
    Array.isArray(add) &&
      Array.isArray(remove) &&
      add.length + remove.length > 0 &&
      add.every((m) => valid(m?.id) && Number.isSafeInteger(m.rev)) &&
      remove.every(valid) &&
      new Set([...add.map((m) => m.id), ...remove]).size === add.length + remove.length
  )
  const db = env.DB
  const before = await snapshot(db)
  const current = new Map(before.results.map((m) => [m.uid, m]))
  check(
    before.version === version &&
      remove.every((id) => current.has(id)) &&
      add.every((m) => !current.has(m.id)),
    stale,
    409
  )
  check(current.size + add.length !== remove.length || c.clear === 1, '请明确确认清空名单。')
  const changes = add.map(({ id, rev }) => ({ id, rev, grant: random(16) }))
  const incoming = JSON.stringify(changes)
  const lines = []
  if (add.length) {
    const { results } = await stmt(
      db,
      fields +
        "JOIN json_each(?) a ON d.uid=json_extract(a.value,'$.id') AND d.rev=json_extract(a.value,'$.rev') WHERE d.active=1",
      incoming
    ).all()
    check(results.length === add.length, stale, 409)
    // Validate before writing anything. A mismatched profile must be synced and reselected.
    for (let i = 0; i < results.length; i += 5) {
      await Promise.all(
        results.slice(i, i + 5).map(async (m) => {
          const p = await details(env, m.ding, m.union_hash).catch(() => null)
          check(p, issues.directory, 503)
          check(
            !p.issue &&
              p.department === m.department &&
              p.name === m.display_name &&
              p.managed === m.managed &&
              p.reviewer === m.reviewer,
            m.display_name + ' 的通讯录资料已变化，请先同步人员信息。',
            409
          )
        })
      )
    }
    for (const m of results) lines.push('新增 · ' + copyLabel(m))
  }
  for (const id of remove) lines.push('移除 · ' + copyLabel(current.get(id)))
  // The NOT NULL actor guard and all mutations share a D1 transaction. Check the
  // exact grants (including re-adds), target revisions and owner again at commit.
  const batch = [
    stmt(
      db,
      `INSERT INTO events(happened,actor,action,detail,uid,token,fingerprint,result)
    VALUES(?,(SELECT d.display_name FROM directory d JOIN member_sync s ON s.uid=d.uid
      WHERE d.uid=? AND d.rev=? AND d.active=1 AND d.hr=1 AND s.managed=1
       AND d.ding IN (SELECT value FROM json_each(?))
       AND coalesce((SELECT group_concat(uid||':'||rev||':'||grant_id,',') FROM (${listed})), '')=?
       AND (SELECT count(*) FROM json_each(?) a JOIN directory t ON t.uid=json_extract(a.value,'$.id')
          WHERE t.rev=json_extract(a.value,'$.rev') AND t.active=1)=?
    ),'member',?,?,?,'cc:108',0)`,
      nowChina(),
      user.id,
      user.rev,
      JSON.stringify(env.TEAM_ACCESS.admins),
      before.key,
      incoming,
      add.length,
      lines.join('\n'),
      user.id,
      random(16)
    ),
  ]
  if (remove.length)
    batch.push(
      stmt(
        db,
        'DELETE FROM approval_cc WHERE uid IN (SELECT value FROM json_each(?))',
        JSON.stringify(remove)
      )
    )
  if (add.length)
    batch.push(
      stmt(
        db,
        `INSERT INTO approval_cc(uid,grant_id)
    SELECT json_extract(value,'$.id'), json_extract(value,'$.grant') FROM json_each(?)`,
        incoming
      )
    )
  try {
    await db.batch(batch)
  } catch (e) {
    await requireOwner(env, user)
    if (
      /NOT NULL constraint failed: events.actor|UNIQUE constraint failed: approval_cc/i.test(String(e))
    )
      check(false, stale, 409)
    throw e
  }
  return copies(env, user)
}
