import { retro, occupiedFrom, filingOverlap } from './schedule.mjs'
import { settings, team, dingId, approvalIdentity, memberMatches } from './identity.mjs'
import { check, stmt, row, nowChina, hash } from './common.mjs'
import { dutyEnabled, dutyNotice } from './dispatch-notices.mjs'

// Only the ZZ测试 production form (the draft had a different ID). Never accept
// an identity, form, callback, instance ID or approval result from the browser.
const endpoint = 'https://api.dingtalk.com/v1.0/'
const instancePath = 'workflow/processInstances'
const byTrip = `SELECT a.*,t.start,t.end,t.method,t.purpose,t.uid,t.rev,${retro} AS retro FROM trip_oa a JOIN trips t ON a.trip=t.id `
export const configured = (env) => !!env.DING_SECRET && (team(env) || dingId(env.OA_OWNER))
const fields = (t) => [
  {
    name: '用车时间',
    value: (t.retro ? '补申请 · ' : '') + t.start.replace('T', ' ') + ' 至 ' + t.end.replace('T', ' '),
  },
  { name: '用车事由', value: t.purpose },
  { name: '申请单号', value: 'YC' + String(t.trip).padStart(5, '0') },
]
const request = async (path, token, data) => {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers['x-acs-dingtalk-access-token'] = token
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(endpoint + path, {
      method: data ? 'POST' : 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
      body: data && JSON.stringify(data),
    })
    const body = await res.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      throw Object.assign(new Error(), { reason: 'invalid_reply_' + res.status })
    }
    if (res.ok && !body.code) return body
    const e = new Error('DingTalk API error')
    e.reason = /^[A-Za-z0-9._-]{1,90}$/.test(body.code || '') ? body.code : 'http_' + res.status
    e.rejected = res.status >= 400 && res.status < 500 && res.status !== 408 && !!body.code
    throw e
  } finally {
    clearTimeout(timer)
  }
}
let cached
export async function access(env) {
  if (cached?.until > Date.now() && cached.secret === env.DING_SECRET) return cached.value
  const data = await request('oauth2/accessToken', null, {
    appKey: settings(env).clientId,
    appSecret: env.DING_SECRET,
  })
  if (!data.accessToken) throw Object.assign(new Error(), { reason: 'no_access_token' })
  cached = {
    value: data.accessToken,
    secret: env.DING_SECRET,
    until: Date.now() + Math.max(0, Math.min(6600, Number(data.expireIn) || 0) - 120) * 1000,
  }
  return cached.value
}

export async function launch(env, user, id) {
  const db = env.DB
  check(
    configured(env) && (team(env) || user.id === 'scan-owner'),
    '钉钉审批未配置，请联系管理员。',
    503
  )
  const t = await row(db, byTrip + 'WHERE a.trip=? AND t.uid=?', id, user.id)
  if (!t) return { id } // idempotent repeat of a pre-migration receipt
  if (t.status !== 'queued') return { id, oa: t.status }
  const route = await approvalIdentity(env, t, true)
  check(route, '无法核对审批归属。', 409)
  const reserved = await row(
    db,
    `UPDATE trip_oa SET status='sending',due=? WHERE trip=? AND status='queued'
      ${team(env) ? 'AND EXISTS(SELECT 1 FROM trips t WHERE t.id=trip_oa.trip AND ' + memberMatches + ')' : ''} RETURNING trip`,
    Date.now() + 45000,
    id
  )
  if (!reserved) return { id, oa: t.status }
  let sent = false
  try {
    const token = await access(env)
    sent = true
    const result = await request(instancePath, token, {
      processCode: route.template,
      originatorUserId: route.origin,
      deptId: route.department,
      formComponentValues: fields(t),
    })
    if (
      typeof result.instanceId !== 'string' ||
      !result.instanceId.trim() ||
      result.instanceId.length > 256
    )
      throw Object.assign(new Error(), { reason: 'no_instance_id' })
    await stmt(
      db,
      "UPDATE trip_oa SET instance=?,status='review',due=0,error=NULL WHERE trip=? AND status='sending'",
      result.instanceId,
      id
    ).run()
    return { id, oa: 'review' }
  } catch (e) {
    // A timeout can occur after DingTalk has accepted the request. Never blindly
    // send another instance. An ambiguous receipt stays blocked for reconciliation.
    cached = undefined
    const status = !sent || e.rejected ? 'failed' : 'uncertain'
    await stmt(
      db,
      "UPDATE trip_oa SET status=?,error=? WHERE trip=? AND status='sending'",
      status,
      (sent ? 'start.' : 'auth.') + (e.reason || (e.name === 'AbortError' ? 'timeout' : 'network')),
      id
    ).run()
    return { id, oa: status }
  }
}

function decision(data, t, route) {
  if (
    !data ||
    !route ||
    data.originatorUserId !== route.origin ||
    (data.processCode && data.processCode !== route.template) ||
    (data.processInstanceId && data.processInstanceId !== t.instance)
  )
    return 'mismatch'
  const status = String(data.status).toUpperCase(),
    result = String(data.result).toLowerCase()
  if (['TERMINATED', 'CANCELED', 'CANCELLED', 'REVOKED'].includes(status)) return 'revoked'
  if (status !== 'COMPLETED') return ['NEW', 'RUNNING'].includes(status) ? 'review' : 'unconfirmed'
  if (['refuse', 'reject'].includes(result)) return 'refused'
  if (result !== 'agree') return 'unconfirmed'
  const records = Array.isArray(data.operationRecords) ? data.operationRecords : []
  const relevant = records.filter(
    (x) => x.userId === route.reviewer && String(x.result).toLowerCase() === 'agree'
  )
  if (
    !relevant.some((x) => String(x.type).toUpperCase() === 'EXECUTE_TASK_NORMAL') ||
    relevant.some((x) => String(x.type).toUpperCase().includes('AUTO'))
  )
    return 'manual_check'
  for (const { name, value } of fields(t)) {
    const matching = (data.formComponentValues || []).filter((f) => f.name === name)
    const normalized = (s) => String(s).replace(/\r\n/g, '\n').trim()
    if (matching.length !== 1 || normalized(matching[0].value) !== normalized(value)) return 'mismatch'
  }
  return 'approved'
}

const outcomes = {
  approved: ['pending', '钉钉审批通过'],
  refused: ['declined', '钉钉审批未通过'],
  revoked: ['cancelled', '钉钉审批已撤销'],
}
async function syncOne(env, t) {
  const db = env.DB,
    now = Date.now()
  const lease = await row(
    db,
    "UPDATE trip_oa SET due=? WHERE trip=? AND due<=? AND status='review' RETURNING trip",
    now + 45000,
    t.trip,
    now
  )
  if (!lease) return
  try {
    const route = await approvalIdentity(env, t)
    if (!route) throw Object.assign(new Error(), { reason: 'identity_mismatch' })
    const answer = await request(
      instancePath + '?processInstanceId=' + encodeURIComponent(t.instance),
      await access(env)
    )
    const data = answer.result
    const result = decision(data, t, route)
    const ticket = /^[\w.-]{1,80}$/.test(data?.businessId || '') ? data.businessId : null
    if (!Object.hasOwn(outcomes, result)) {
      const waiting = result === 'review'
      await stmt(
        db,
        "UPDATE trip_oa SET due=?,error=?,ticket=COALESCE(?,ticket) WHERE trip=? AND status='review'",
        now +
          (t.method === 'company' && !t.retro && t.end <= nowChina() ? 900000 : waiting ? 30000 : 90000),
        waiting ? null : result,
        waiting ? ticket : null,
        t.trip
      ).run()
      return
    }
    const filing = result === 'approved' && t.method !== 'company'
    const [state, reason] = outcomes[result],
      stamp = nowChina()
    // D1 serializes the batch. Both competing polls and normal dispatch
    // commands are fenced by the receipt and the same events sequence.
    await db.batch([
      stmt(
        db,
        `INSERT INTO events SELECT (SELECT coalesce(max(seq),0)+1 FROM events),?,?,?,?,?,?,?,?,?
        WHERE EXISTS (SELECT 1 FROM trip_oa WHERE trip=? AND status='review' AND instance=?)`,
        stamp,
        '钉钉 OA',
        'oa' + result,
        reason + (ticket ? ' · ' + ticket : ''),
        t.trip,
        'ding-oa',
        (await hash(t.instance)).slice(0, 32),
        await hash(t.instance + result),
        t.trip,
        t.trip,
        t.instance
      ),
      stmt(
        db,
        "UPDATE trip_oa SET status=?,ticket=COALESCE(?,ticket),error=NULL WHERE trip=? AND status='review' AND instance=?",
        result,
        ticket,
        t.trip,
        t.instance
      ),
      stmt(
        db,
        `UPDATE trips SET state=${filing ? 'CASE WHEN ' + filingOverlap() + " THEN 'pending' ELSE 'done' END" : '?1'},
        rev=rev+1,note=?2 WHERE id=?3 AND state='pending' AND rev=?4
        AND EXISTS (SELECT 1 FROM trip_oa WHERE trip=? AND status=? AND instance=?)`,
        filing ? stamp : state,
        state === 'pending' ? '' : reason,
        t.trip,
        t.rev,
        t.trip,
        result,
        t.instance
      ),
      stmt(
        db,
        `INSERT OR IGNORE INTO oa_receipts(trip,reviewer,occurred,checked)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM trip_oa WHERE trip=? AND status=? AND instance=?)`,
        t.trip,
        result === 'approved' ? route.reviewer : null,
        String(data.finishTime || '').slice(0, 40) || null,
        stamp,
        t.trip,
        result,
        t.instance
      ),
      ...(result === 'approved' && dutyEnabled(env) ? [dutyNotice(db, t.trip, 'hrpending', stamp)] : []),
    ])
  } catch (e) {
    cached = undefined
    await stmt(
      db,
      "UPDATE trip_oa SET error=?,due=? WHERE trip=? AND status='review'",
      e.reason || 'sync_unavailable',
      now + 60000,
      t.trip
    ).run()
  }
}
// Read-only recheck requested by operations after upgrading a test tenant.
// Does not change any trip, approval, or workflow instance.
export async function verifyApproval(env) {
  if (team(env)) return
  const task = await row(env.DB, "SELECT result FROM jobs4 WHERE name='verify' AND result='requested'")
  if (!task) return
  const t = await row(
    env.DB,
    byTrip + "WHERE a.status='approved' AND t.uid='scan-owner' ORDER BY a.trip DESC LIMIT 1"
  )
  let result = 'empty'
  if (t) {
    const data = (
      await request(
        instancePath + '?processInstanceId=' + encodeURIComponent(t.instance),
        await access(env)
      )
    ).result
    result = decision(data, t, await approvalIdentity(env, t))
  }
  await stmt(
    env.DB,
    "UPDATE jobs4 SET checked=?,result=? WHERE name='verify' AND result='requested'",
    nowChina(),
    result
  ).run()
}
export async function syncApprovals(env, scheduled = false, uid = null) {
  if (!configured(env)) return
  const db = env.DB,
    now = Date.now()
  if (scheduled)
    await stmt(
      db,
      `UPDATE trip_oa SET status=CASE WHEN status='queued' THEN 'failed' ELSE 'uncertain' END,
    error='no_receipt' WHERE status IN ('sending','queued') AND due<=?`,
      now
    ).run()
  // Continue to reconcile expired reservations, but never restore dispatch eligibility.
  const scope = team(env)
    ? 'EXISTS (SELECT 1 FROM approval_identity x WHERE x.trip=t.id)'
    : "t.uid='scan-owner'"
  const { results } = await stmt(
    db,
    byTrip +
      "WHERE a.status='review' AND a.due<=? AND " +
      scope +
      " AND t.state='pending'" +
      (uid ? ' AND t.uid=?' : '') +
      ' ORDER BY a.due,a.trip LIMIT ?',
    now,
    ...(uid ? [uid] : []),
    // Budget the same invocation for approval polling, notices, and job receipts.
    scheduled ? 6 : 1
  ).all()
  if (results.length > 1) await access(env)
  for (let i = 0; i < results.length; i += 3)
    await Promise.all(results.slice(i, i + 3).map((t) => syncOne(env, t)))
}
export async function listExceptions(db) {
  const { results } = await stmt(
    db,
    `SELECT t.id,t.person,t.start,t.end,t.method,${retro} AS retro,a.status,a.ticket,
    CASE WHEN a.status='review' AND a.error='manual_check' THEN '需核对人工审批记录'
    WHEN a.status='review' AND a.error='mismatch' THEN '审批信息不一致'
    WHEN a.status='review' THEN '结果查询异常'
    WHEN a.status='failed' THEN '发起失败' ELSE '发起回执不明' END AS message
    FROM trip_oa a JOIN trips t ON a.trip=t.id WHERE t.state='pending'
    AND (a.status IN ('uncertain','failed') OR (a.status='review' AND a.error IS NOT NULL)) ORDER BY t.id DESC LIMIT 50`
  ).all()
  return results
}
export async function reconcile(env, user, id, operation) {
  check(user.hr, '仅限 HR 操作。', 403)
  const db = env.DB
  const t = await row(db, byTrip + " WHERE a.trip=? AND t.state='pending'", id)
  check(
    t && (await approvalIdentity(env, t, operation === 'retry')),
    '申请人身份或单据已变化，请核对。',
    409
  )
  const audit = stmt(
    db,
    `INSERT INTO approval_ops VALUES(?,?,?,?,1) ON CONFLICT(trip) DO UPDATE SET checked=excluded.checked,operator=excluded.operator,action=excluded.action,attempts=attempts+1`,
    id,
    nowChina(),
    user.id,
    operation
  )
  if (operation === 'check' && t.status === 'review' && t.instance) {
    const [lease] = await db.batch([
      stmt(db, "UPDATE trip_oa SET due=0 WHERE trip=? AND status='review' AND error IS NOT NULL", id),
      audit,
    ])
    if (lease.meta.changes) await syncOne(env, t)
  } else if (
    operation === 'retry' &&
    t.status === 'failed' &&
    !t.instance &&
    (t.method !== 'company' || t.retro || t.end > nowChina())
  ) {
    const [lease] = await db.batch([
      stmt(
        db,
        `UPDATE trip_oa SET status='queued',error=NULL,due=?
        WHERE trip=? AND status='failed' AND instance IS NULL
          AND EXISTS(SELECT 1 FROM trips t WHERE t.id=trip_oa.trip AND t.state='pending' AND (t.method<>'company' OR t.end>? OR ${retro}))
          AND NOT EXISTS(SELECT 1 FROM trips t LEFT JOIN extensions ex ON ex.trip=t.id
            WHERE t.uid=? AND t.id<>trip_oa.trip AND ${occupiedFrom}<? AND coalesce(ex.granted,t.end)>?
            AND (t.state IN ('booked','out','returning') OR (t.state='pending' AND (t.method<>'company' OR t.end>? OR ${retro}))))`,
        Date.now() + 60000,
        id,
        nowChina(),
        t.uid,
        t.end,
        t.start,
        nowChina()
      ),
      stmt(
        db,
        `INSERT INTO approval_ops SELECT ?,?,?,?,1 WHERE changes()=1
        ON CONFLICT(trip) DO UPDATE SET checked=excluded.checked,operator=excluded.operator,action=excluded.action,attempts=attempts+1`,
        id,
        nowChina(),
        user.id,
        operation
      ),
    ])
    check(lease.meta.changes === 1, '原单已变化或与其他申请重叠，请刷新核对。', 409)
    return launch(env, { id: t.uid }, id)
  } else if (operation === 'dismiss' && ['uncertain', 'failed'].includes(t.status) && !t.instance) {
    // Local cancellation only. Never promote a missing receipt or send another OA.
    await db.batch([
      stmt(
        db,
        `INSERT INTO events SELECT coalesce(max(seq),0)+1,?,?, 'dismiss', 'HR 已核对并关闭本地异常申请',?,?,?,?,? FROM events
      HAVING EXISTS(SELECT 1 FROM trip_oa a JOIN trips t ON t.id=a.trip WHERE t.state='pending' AND a.trip=? AND a.status IN ('uncertain','failed') AND a.instance IS NULL)`,
        nowChina(),
        user.name,
        id,
        user.id,
        crypto.randomUUID(),
        await hash('dismiss' + id),
        id,
        id
      ),
      stmt(
        db,
        `UPDATE trips SET state='cancelled',note='HR 已核对并关闭，请勿继续使用旧审批',rev=rev+1 WHERE id=? AND state='pending' AND EXISTS(SELECT 1 FROM trip_oa WHERE trip=? AND status IN ('failed','uncertain') AND instance IS NULL)`,
        id,
        id
      ),
      audit,
    ])
  } else check(false, '此状态不能办理，请刷新核对。', 409)
  return { id }
}
