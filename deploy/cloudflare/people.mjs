import { access } from './approval.mjs'
import { check, hash, nowChina, random, row, stmt } from './common.mjs'
import { dingId, directApproval, eligibleDirectory } from './identity.mjs'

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
function audit(db, uid, rev, detail, operator, ccGrant) {
  const actor = operator
    ? '(SELECT display_name FROM directory WHERE uid=? AND active=1 AND hr=1 AND rev=?)'
    : "'系统'"
  return stmt(
    db,
    `INSERT INTO events(happened,actor,action,detail,uid,token,fingerprint,result)
    VALUES(?,(SELECT ${actor} FROM directory WHERE uid=? AND rev=?
      ${ccGrant === undefined ? '' : "AND active=1 AND coalesce((SELECT grant_id FROM approval_cc WHERE uid=directory.uid),'')=?"}
    ),'member',?,?,?,?,?)`,
    nowChina(),
    ...(operator ? [operator.id, operator.rev] : []),
    uid,
    rev,
    ...(ccGrant === undefined ? [] : [ccGrant]),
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
  check(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && Number.isSafeInteger(rev))
  const m = await byUid(env, id)
  check(m && m.rev === rev, '人员状态已变化，请刷新后再操作。', 409)
  if (op === 'copy') {
    check(
      !directApproval(env) &&
        m.active &&
        (c.enabled === 0 || c.enabled === 1) &&
        typeof c.grant === 'string' &&
        (c.enabled ? c.grant === '' : /^[a-f0-9]{32}$/.test(c.grant)),
      '请刷新抄送设置后再操作。'
    )
    if (c.enabled) {
      const verified = await refresh(env, m, user)
      check(!verified.changed && !verified.issue, '成员信息已变化，请刷新后再选择。', 409)
    }
    const db = env.DB
    const grant = c.enabled ? random(16) : ''
    try {
      await db.batch([
        audit(
          db,
          id,
          rev,
          (c.enabled ? '开启' : '关闭') + '审批通过抄送 · ' + m.display_name,
          user,
          c.grant
        ),
        c.enabled
          ? stmt(db, 'INSERT INTO approval_cc(uid,grant_id) VALUES(?,?)', id, grant)
          : stmt(db, 'DELETE FROM approval_cc WHERE uid=? AND grant_id=?', id, c.grant),
      ])
    } catch (e) {
      const current = await byUid(env, user.id)
      check(current?.rev === user.rev, '操作权限已变化，请重新登录。', 403)
      const prior = await row(db, 'SELECT grant_id FROM approval_cc WHERE uid=?', id)
      check(
        (prior?.grant_id || '') === c.grant && (await byUid(env, id))?.rev === rev,
        '人员或抄送设置已变化，请重新查询。',
        409
      )
      throw e
    }
    return { grant, message: c.enabled ? '已开启审批通过抄送' : '已取消审批通过抄送' }
  }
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
export async function members(env, user, q) {
  requireAdmin(user)
  const term = (q.get('q') || '').trim()
  const page = Number(q.get('page') || 1)
  check(term.length <= 100 && Number.isSafeInteger(page) && page > 0 && page <= 100000)
  const roster = eligibleDirectory(env)
  const { results } = await stmt(
    env.DB,
    `SELECT page.*,live.uid AS eligible,cc.grant_id FROM (${fields}
      WHERE (instr(d.display_name,?1)>0 OR CAST(d.department AS TEXT)=?1 OR substr(d.uid,1,8)=lower(?1))
    ORDER BY (s.issue<>'' AND d.active=1) DESC,d.hr DESC,d.active DESC,d.display_name,d.uid LIMIT 21 OFFSET ?2) page
    LEFT JOIN (${roster.sql}) live ON page.uid=live.uid LEFT JOIN approval_cc cc ON cc.uid=page.uid`,
    term,
    (page - 1) * 20,
    ...roster.params
  ).all()
  return {
    more: results.length > 20,
    canAssignAdmins: await canAssignAdmins(env, user),
    people: results.slice(0, 20).map((m) => ({
      id: m.uid,
      rev: m.rev,
      name: m.display_name,
      department: m.department,
      active: !!m.active,
      hr: !!m.eligible && !!m.hr,
      admin: !!m.eligible && !!m.hr && !!(m.managed || m.delegated),
      primary: env.TEAM_ACCESS.admins.includes(m.ding),
      ...(!directApproval(env) && m.active ? { ccGrant: m.grant_id || '' } : {}),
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
