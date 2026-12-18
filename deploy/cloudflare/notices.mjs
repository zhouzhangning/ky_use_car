import { nowChina, row, stmt } from './common.mjs'
import {
  team,
  automatic,
  directApproval,
  settings,
  dingId,
  memberMatches,
  eligibleDirectory,
} from './identity.mjs'
import { schedule } from './schedule.mjs'
import { dutyEnabled, dutyNotice, isDuty } from './dispatch-notices.mjs'
import { access } from './approval.mjs'
export const enabled = (env) =>
  env.WORK_NOTICES === 'on' && Number.isSafeInteger(settings(env).agentId) && settings(env).agentId > 0

async function recipient(env, n) {
  if (n.phase === 'approvalcc') {
    if (!automatic(env) || directApproval(env)) return null
    const roster = eligibleDirectory(env)
    return row(
      env.DB,
      `SELECT d.ding,cc.grant_id,t.id,t.person,t.method,t.purpose,t.start,t.end
      FROM (${roster.sql}) d JOIN approval_cc cc ON cc.uid=d.uid
      JOIN trips t ON t.id=? JOIN trip_oa a ON a.trip=t.id AND a.status='approved'
      WHERE d.uid=? AND 'cc:'||t.id||':'||d.uid||':'||cc.grant_id=?`,
      ...roster.params,
      n.trip,
      n.uid,
      n.key
    )
  }
  if (!team(env)) return n.uid === 'scan-owner' && !isDuty(n.phase) ? { ding: env.OA_OWNER } : null
  if (isDuty(n.phase)) {
    if (!dutyEnabled(env)) return null
    const roster = eligibleDirectory(env, true)
    const d = await row(
      env.DB,
      `SELECT ding,rev FROM (${roster.sql}) WHERE uid=?`,
      ...roster.params,
      n.uid
    )
    return d &&
      n.key.startsWith('duty:' + n.trip + ':') &&
      n.key.endsWith(':' + n.phase + ':' + d.rev + ':' + d.ding + ':' + n.uid)
      ? d
      : null
  }
  return row(
    env.DB,
    `SELECT a.origin AS ding FROM approval_identity a
    JOIN trips t ON t.id=a.trip JOIN directory d ON d.uid=t.uid AND d.ding=a.origin AND d.active=1
    WHERE t.id=? AND t.uid=?`,
    n.trip,
    n.uid
  )
}
export async function ding(env, method, body) {
  const token = await access(env)
  const url =
    'https://oapi.dingtalk.com/topapi/message/corpconversation/' +
    method +
    '?access_token=' +
    encodeURIComponent(token)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: settings(env).agentId, ...body }),
      signal: controller.signal,
    })
    const data = await response.json()
    if (!response.ok || data.errcode !== 0)
      throw Object.assign(new Error('Notification failed'), { code: Number(data.errcode) || -1 })
    return data
  } finally {
    clearTimeout(timer)
  }
}
const fmt = (s) => s.slice(5).replace('T', ' ')
function message(n, t, now) {
  if (n.phase === 'test' && !n.trip)
    return '用车申请Plus · 工作通知测试\n仅验证当前账号通知通道，无需操作。'
  if (n.phase === 'hrissue')
    return t ? '用车申请Plus · ' + t.plate + ' 有新的异常上报，请核实车辆并协调相关预约。' : null
  if (!t || (!isDuty(n.phase) && n.uid !== t.uid) || t.rev !== n.rev) return null
  const prefix = '用车申请Plus · YC' + String(t.id).padStart(5, '0') + '\n'
  if (n.phase === 'manual') {
    if (!['booked', 'out'].includes(t.state) || (t.barrier && t.start <= now)) return null
    return (
      prefix +
      t.plate +
      ' · HR 提醒还车，约定时间 ' +
      t.deadline.replace('T', ' ') +
      (t.held ? '。车辆已停用，请联系 HR 核实交接。' : '。请将车辆和钥匙交还 HR，已交还可忽略。')
    )
  }
  if (n.phase === 'hrpending')
    return t.state === 'pending' && (t.method !== 'company' || t.retro || t.end > now)
      ? prefix +
          (t.identityBlocked
            ? '申请人身份有变，请核实订单，暂不可派车。'
            : t.method !== 'company'
              ? '有新的用车申请，请在今日调度审批留档。'
              : t.retro
                ? '有新的补申请，请核实实际车辆、时间和交接情况。'
                : '有新的用车申请，请在今日调度安排车辆。')
      : null
  if (n.phase === 'recorded') {
    if (t.state === 'done') return prefix + t.plate + ' 用车补申请已核实归档。'
    return t.state === 'out' && !t.held && t.deadline > now
      ? prefix + t.plate + ' 已补派，请于 ' + fmt(t.deadline) + ' 归还车辆和钥匙。'
      : null
  }
  if (n.phase === 'hrcancel')
    return t.state === 'cancelled' ? prefix + '员工已取消用车，请核对调度安排。' : null
  if (n.phase === 'hrmissed')
    return t.barrier && t.deadline <= now ? prefix + '预约时段内未能交接，请核实是否未领车。' : null
  if (n.phase === 'hrblocked' || n.phase === 'blocked') {
    if (!t.barrier || t.start > now || t.deadline <= now) return null
    if (isDuty(n.phase))
      return prefix + (t.held ? '车辆停用，请协调改派或取消。' : '前一单尚未收车，请协调后续用车。')
    if (t.maintenance) return prefix + t.plate + ' 保养尚未确认结束，请勿取车，请联系 HR。'
    return (
      prefix +
      (t.held ? t.plate + ' 车辆停用，请勿取车，请联系 HR。' : '上一单尚未交接，请勿取车，请联系 HR。')
    )
  }
  if (n.phase === 'hrrequest' || n.phase === 'requested')
    return t.requested && !t.held
      ? prefix + t.plate + ' 申请延期至 ' + fmt(t.requested) + '，等待 HR 处理。原归还时间仍有效。'
      : null
  if (['extended', 'hrextended'].includes(n.phase))
    return t.held ? null : prefix + t.plate + ' 已延期至 ' + fmt(t.deadline) + '。'
  if (n.phase === 'denied') return prefix + '延期未通过，请在「我的用车」查看原因。'
  if (n.phase === 'paused')
    return t.held && ['booked', 'out'].includes(t.state) && !(t.barrier && t.deadline <= now)
      ? prefix + t.plate + ' 已停用，请勿取车或继续使用，请联系 HR。'
      : null
  if (n.phase === 'resumed' || n.phase === 'ready') {
    if (t.held || !['booked', 'out'].includes(t.state) || t.deadline <= now) return null
    if (n.phase === 'ready' && (t.barrier || t.start > now)) return null
    const status = n.phase === 'resumed' ? '停用已解除' : '交接等待已解除'
    return (
      prefix +
      t.plate +
      ' ' +
      status +
      '。' +
      (t.barrier && t.start <= now
        ? '仍需等待交接，请勿取车。'
        : '请联系 HR 核对安排，预计归还 ' + fmt(t.deadline) + '。')
    )
  }
  if (n.phase === 'void' && t.state === 'cancelled' && t.method !== 'company')
    return prefix + '本次用车留档已由 HR 作废，原审批记录保留。请在「我的用车」查看原因。'
  if (n.phase === 'cancel')
    return t.state === 'cancelled'
      ? prefix +
          (t.plate ? '原派车已取消，请勿按原通知取车。' : '本次用车已取消。') +
          '请在「我的用车」查看原因。'
      : null
  if (n.phase === 'decline')
    return t.state === 'declined'
      ? prefix +
          (t.method !== 'company' ? '用车申请已退回' : t.retro ? '补申请已退回' : '本次未派车') +
          '，请在「我的用车」查看原因。'
      : null
  if (['assign', 'swap'].includes(n.phase))
    return t.state === 'booked' && !t.held && t.deadline > now && !(t.barrier && t.start <= now)
      ? prefix +
          (n.phase === 'swap' ? '已改派' : '已派车') +
          ' ' +
          t.plate +
          '，' +
          fmt(t.start) +
          ' 至 ' +
          fmt(t.deadline) +
          '。请向 HR 领取并交回钥匙，遇前车未还请等待交接。'
      : null
  if (!['booked', 'out'].includes(t.state) || t.barrier || t.start > now) return null
  const phase = reminderPhase(t, now)
  if (n.phase === 'hroverdue')
    return phase === 'overdue' ? prefix + t.plate + ' 已超时 15 分钟以上，请核实收车。' : null
  if (n.phase !== phase || t.deadline > t.warnUntil) return null
  // A confirmed trip can remain in custody during a breakdown. Coordinate recovery, never driving.
  if (t.held)
    return phase !== 'soon'
      ? prefix +
          t.plate +
          (phase === 'due' ? ' 已到还车时间' : ' 仍待收车') +
          '，车辆停用中，请勿驾驶，请联系 HR 安排收车。'
      : null
  return (
    prefix +
    t.plate +
    ' 应于 ' +
    fmt(t.deadline) +
    ' 归还。' +
    {
      soon: '即将到期，如需延期请及时申请。',
      due: '已到还车时间，请将车辆和钥匙交还 HR。',
      overdue: '仍未确认收车，请还车或联系 HR 核实。',
    }[phase]
  )
}
function reminderPhase(t, now) {
  return t.deadline > now ? 'soon' : t.deadline > shift(now, -15) ? 'due' : 'overdue'
}
async function update(db, n, status, code = null, task = n.task) {
  const next = Date.now() + 60000
  await stmt(
    db,
    'UPDATE notices SET status=?,code=?,task=?,due=? WHERE key=? AND status=? AND rev=?',
    status,
    code,
    task,
    next,
    n.key,
    n.status,
    n.rev
  ).run()
}
async function sendCopy(env, n, target) {
  const db = env.DB
  try {
    await access(env)
  } catch {
    return update(db, n, 'failed', 'token')
  }
  // Dispatch may advance the trip revision before the next tick. Only the verified
  // approval and the very same active grant authorize this copy.
  const lease = await row(
    db,
    `UPDATE notices SET status='sending',due=?
    WHERE key=? AND status='pending' AND phase='approvalcc'
    AND EXISTS(SELECT 1 FROM approval_cc cc JOIN directory d ON d.uid=cc.uid
      WHERE cc.uid=notices.uid AND cc.grant_id=? AND d.ding=? AND d.active=1)
    AND EXISTS(SELECT 1 FROM trips t JOIN trip_oa a ON a.trip=t.id
      WHERE t.id=notices.trip AND a.status='approved' AND t.state NOT IN ('cancelled','declined'))
    RETURNING key`,
    Date.now() + 120000,
    n.key,
    target.grant_id,
    target.ding
  )
  if (!lease) return update(db, n, 'skipped')
  const method =
    target.method === 'private'
      ? target.purpose.split(' · ', 1)[0]
      : target.method === 'company'
        ? '公司车'
        : '其它'
  const content = [
    '【用车预约】审批已通过 · 抄送',
    target.person + ' · ' + method,
    target.start.replace('T', ' ') + ' 至 ' + target.end.replace('T', ' '),
    '申请单号 YC' + String(target.id).padStart(5, '0'),
    '仅供知悉，无需审批。',
  ].join('\n')
  return sendClaimed(env, n, target.ding, content)
}
async function processOne(env, n, now) {
  const db = env.DB
  if (n.phase === 'test' && (team(env) || n.uid !== 'scan-owner' || n.key !== 'zz-test-v4')) return
  const target = await recipient(env, n)
  if (!target && n.phase === 'approvalcc') return update(db, n, 'skipped')
  const user = target?.ding
  if (!dingId(user)) return update(db, n, 'failed', 'identity')
  if (n.status === 'accepted') {
    try {
      const res = await ding(env, 'getsendresult', { task_id: n.task })
      const result = res.send_result
      const failed =
        result &&
        ['invalid_user_id_list', 'forbidden_user_id_list', 'failed_user_id_list'].some((k) =>
          result[k]?.includes(user)
        )
      if (failed) return update(db, n, 'failed', 'delivery')
      if (result?.read_user_id_list?.includes(user) || result?.unread_user_id_list?.includes(user))
        return update(db, n, 'delivered')
      if (res.send_result && Object.values(result).some((x) => Array.isArray(x) && x.length))
        return update(db, n, 'unconfirmed', 'unverified')
    } catch (e) {
      if (e.code) return update(db, n, 'unconfirmed', 'query_' + e.code)
    }
    return update(db, n, n.created < shift(now, -10) ? 'unconfirmed' : 'accepted', 'no_result')
  }
  if (n.phase === 'approvalcc') return sendCopy(env, n, target)
  const t =
    n.phase === 'hrissue'
      ? await row(
          db,
          'SELECT c.plate FROM issues i JOIN cars c ON c.id=i.car WHERE i.id=? AND i.closed IS NULL',
          n.rev
        )
      : n.trip
        ? await row(
            db,
            `SELECT t.*,c.plate,NOT ${memberMatches} AS identityBlocked,strftime('%Y-%m-%dT%H:%M',?, '+'||p.lead||' minutes') warnUntil
    FROM ${schedule} t LEFT JOIN cars c ON c.id=t.car JOIN policy p ON p.id=1 WHERE t.id=?`,
            now,
            n.trip
          )
        : null
  const content = message(n, t, now)
  if (!content) return update(db, n, 'skipped')
  // The trip version alone cannot detect a hold or a change to a different booking.
  const live = n.trip && ['booked', 'out'].includes(t.state)
  const identityGuard = !team(env)
    ? ''
    : isDuty(n.phase)
      ? ' AND EXISTS(SELECT 1 FROM directory h WHERE h.uid=notices.uid AND h.ding=? AND h.rev=? AND h.hr=1 AND h.active=1)'
      : ' AND t.uid=notices.uid AND ' + memberMatches
  // Recheck after token acquisition so a hold or directory change during the wait stops the send.
  try {
    await access(env)
  } catch {
    return update(db, n, 'failed', 'token')
  }
  const lease = await row(
    db,
    `UPDATE notices SET status='sending',due=?2 WHERE key=?3 AND rev=?4 AND status='pending'
    ${isDuty(n.phase) ? identityGuard : ''}
    ${n.phase === 'hrissue' ? ' AND EXISTS(SELECT 1 FROM issues i WHERE i.id=notices.rev AND i.closed IS NULL)' : ''}
    AND (trip IS NULL OR EXISTS(SELECT 1 FROM ${schedule} t WHERE t.id=notices.trip AND t.rev=notices.rev
      ${!isDuty(n.phase) ? identityGuard : ''}
      ${live ? ' AND t.held=? AND t.barrier IS ? AND t.maintenance=?' : ''})) RETURNING key`,
    now,
    Date.now() + 120000,
    n.key,
    n.rev,
    ...(team(env) && isDuty(n.phase) ? [user, target.rev] : []),
    ...(live ? [t.held, t.barrier, t.maintenance] : [])
  )
  // A competing sender or updated trip owns the row now. Re-evaluate any still-pending message next tick.
  if (!lease) return
  return sendClaimed(env, n, user, content)
}
async function sendClaimed(env, n, user, content) {
  const db = env.DB
  n.status = 'sending'
  try {
    const r = await ding(env, 'asyncsend_v2', {
      userid_list: user,
      to_all_user: false,
      msg: { msgtype: 'text', text: { content } },
    })
    if (!r.task_id) throw new Error('No task')
    await update(db, n, 'accepted', null, String(r.task_id))
  } catch (e) {
    await update(db, n, e.code ? 'failed' : 'unconfirmed', String(e.code || 'missing_receipt'))
  }
}
const shift = (now, minutes) =>
  new Date(Date.parse(now + 'Z') + minutes * 60000).toISOString().slice(0, 16)
export async function notify(env, now = nowChina()) {
  const regular = enabled(env)
  const copies = automatic(env) && !directApproval(env)
  if (!regular && !copies) return
  const db = env.DB
  const filter = regular ? (copies ? '' : " AND phase<>'approvalcc'") : " AND phase='approvalcc'"
  await db.batch([
    ...(regular
      ? [
          stmt(
            db,
            `INSERT INTO notices(key,trip,uid,phase,rev,status,due,created)
      SELECT 'return:'||id||':'||deadline||':'||phase,id,uid,phase,rev,'pending',0,?1
      FROM (SELECT t.id,t.uid,t.deadline,t.rev,
        CASE WHEN t.barrier IS NOT NULL THEN 'blocked' WHEN t.deadline>?1 THEN 'soon'
          WHEN t.deadline>?2 THEN 'due' ELSE 'overdue' END AS phase
        FROM ${schedule} t JOIN policy p ON p.id=1 WHERE t.state IN ('booked','out') AND t.start<=?1
          AND (NOT t.held OR (t.barrier IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM notices n WHERE n.trip=t.id AND n.rev=t.rev AND n.phase='paused'
              AND n.status IN ('pending','sending','accepted','delivered','unconfirmed')
              AND NOT EXISTS(SELECT 1 FROM notices r WHERE r.trip=t.id AND r.phase='resumed' AND r.rowid>n.rowid)))
            OR (t.barrier IS NULL AND t.deadline<=?1))
          AND (t.barrier IS NULL OR t.deadline>?1)
          AND NOT EXISTS(SELECT 1 FROM notices n WHERE n.status='pending' AND n.phase='resumed'
            AND n.trip=t.id AND n.rev=t.rev AND t.deadline>?1)
          AND NOT EXISTS(SELECT 1 FROM notices n WHERE n.key IN ('trip:'||t.id||':'||t.rev, 'ready:'||t.id||':'||t.rev) AND n.phase IN ('assign','swap','extended','ready','recorded')
            AND n.status IN ('pending','sending','accepted','delivered','unconfirmed') AND t.deadline>?1 AND t.barrier IS NULL
            AND (n.status IN ('pending','sending') OR n.created>=strftime('%Y-%m-%dT%H:%M',t.deadline,'-'||p.lead||' minutes')))
          AND (t.barrier IS NOT NULL OR t.deadline<=strftime('%Y-%m-%dT%H:%M',?1, '+'||p.lead||' minutes')))
      WHERE 1
      ON CONFLICT(key) DO UPDATE SET rev=excluded.rev,status='pending',due=0,created=excluded.created
      WHERE notices.status IN ('pending','skipped') AND notices.rev<>excluded.rev`,
            now,
            shift(now, -15)
          ),
        ]
      : []),
    ...(dutyEnabled(env)
      ? [dutyNotice(env, null, 'hroverdue', now), dutyNotice(env, null, 'hrblocked', now)]
      : []),
    stmt(
      db,
      "UPDATE notices SET status='unconfirmed',code='timeout' WHERE status='sending' AND due<?" + filter,
      Date.now()
    ),
  ])
  const { results } = await stmt(
    db,
    `SELECT * FROM notices WHERE status IN ('pending','accepted') AND due<=? ${filter} ORDER BY due,CASE WHEN phase IN ('approvalcc','paused','swap','ready','hrissue','hrblocked','hrmissed','blocked','hroverdue','overdue') THEN 0 ELSE 1 END,created,key LIMIT 4`,
    Date.now()
  ).all()
  for (const n of results) await processOne(env, n, now)
}
