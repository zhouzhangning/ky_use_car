import { enabled } from './notices.mjs'
import { privatePlate } from '../../shared/privatePlate.mjs'
import {
  schedule,
  lifecycle,
  handover,
  retro,
  occupiedFrom,
  filingOverlap,
  unsettledFilings,
} from './schedule.mjs'
import { check, stmt, row, text, number, hash } from './common.mjs'
import {
  automatic,
  displayNames,
  bindIdentity,
  directApproval,
  memberMatches,
  team,
} from './identity.mjs'
import { carChange, dutyEnabled, dutyNotice } from './dispatch-notices.mjs'
export const labels = {
  approving: '钉钉审批中',
  confirming: '审批待核实',
  sendfailed: '审批发起失败',
  pending: '待派车',
  booked: '已派车',
  blocked: '等待交接',
  out: '预约用车中',
  returning: '待收车',
  done: '已归还',
  declined: '未通过或无法派车',
  cancelled: '已取消',
  expired: '已过期',
  late: '超时待收车',
}
const windows = ['7', '15', 'month', '30', '60', '90'],
  leads = [10, 15, 30, 60, 120]
const kinds = ['交通事故', '车辆故障', '维修保养', '其他异常']
const live = ['approving', 'confirming', 'pending', 'booked', 'blocked', 'out', 'late', 'returning']
const instant = (s) => Date.parse(s + 'Z')
const stamp = (n) => new Date(n).toISOString().slice(0, 16)
const shift = (day, n) => stamp(instant(day + 'T00:00') + n * 86400000).slice(0, 10)
const minutes = (a, b) => (instant(a) - instant(b)) / 60000
function valid(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) &&
      Number.isFinite(instant(s)) &&
      stamp(instant(s)) === s,
    '时间格式错误。'
  )
  return s
}
export function limit(first, horizon) {
  if (horizon !== 'month') return shift(first, Number(horizon) - 1)
  const next = shift(first.slice(0, 7) + '-01', 31).slice(0, 7) + '-01'
  const end = shift(shift(next, 31).slice(0, 7) + '-01', -1)
  return [end, shift(next, Number(first.slice(-2)) - 2)].sort()[0]
}
function range(c, p, now) {
  const start = c.start === 'now' ? now : valid(c.start)
  const length = c.durationMinutes == null ? 0 : number(c.durationMinutes)
  check(!length || (c.start === 'now' && !c.end && length <= 129600))
  const end = length ? stamp(instant(start) + length * 60000) : valid(c.end)
  check(!start.startsWith('0000-'), '请核对出发日期。')
  check(end > start && end.slice(0, 10) <= p.last, '预计返回应晚于出发且在可预约周期内。')
  return { start, end }
}
export function view(t, now) {
  const { deadline: end, waiting, lifecycle: state, ...trip } = t
  const filingReview =
    state === 'pending' && t.method !== 'company' && (t.oa === 'approved' || (t.direct && !!t.manager))
  const delay =
    t.finished || state === 'late' || state === 'out'
      ? Math.max(0, minutes(t.finished || now, end))
      : null
  const label =
    state === 'cancelled' &&
    t.method &&
    t.method !== 'company' &&
    (t.oa === 'approved' || (t.direct && t.manager))
      ? '已作废'
      : t.method && t.method !== 'company' && state === 'done'
        ? '已留档'
        : t.method && t.method !== 'company' && state === 'pending'
          ? '待审批'
          : state === 'blocked' && end <= now
            ? '待核实未领车'
            : state === 'blocked' && t.barrier === 'paused'
              ? '停用待处理'
              : state === 'declined'
                ? t.oa === 'approved'
                  ? t.retro
                    ? '已退回'
                    : '无法派车'
                  : '已驳回'
                : state === 'pending' && t.direct
                  ? '待审批派车'
                  : labels[state]
  return {
    ...trip,
    ...(t.state === 'booked' &&
    (t.requested || end !== t.end || (t.held && state !== 'blocked' && t.start <= now))
      ? { verifyKeys: true }
      : {}),
    originalEnd: t.end,
    end,
    state,
    ...(filingReview ? { filingReview: true } : {}),
    label: filingReview
      ? '留档待核实'
      : t.method !== 'company' && state === 'declined' && t.oa === 'approved'
        ? '已退回'
        : t.retro
          ? '补申请 · ' +
            (state === 'pending' && t.method === 'company'
              ? '待核实'
              : state === 'out'
                ? '用车中'
                : label)
          : label,
    delay,
    checked: t.checked || (state === 'done' ? t.finished : null),
  }
}
const historyFields = 'seq,happened,actor,action,detail,trip'
const selectTrips = (multi) => `SELECT t.*,
  (SELECT detail FROM events e WHERE e.trip=t.id AND e.action='feedback'
    AND e.seq>coalesce((SELECT max(a.seq) FROM events a WHERE a.trip=t.id AND a.action IN ('assign','swap','cancel')),0)
    ORDER BY e.seq DESC LIMIT 1) AS feedback,
  (SELECT happened FROM events e WHERE e.trip=t.id AND e.action='remind' ORDER BY seq DESC LIMIT 1) AS reminded,
  ${occupiedFrom} AS slotStart,${lifecycle} AS lifecycle,c.plate,a.status AS oa,a.ticket AS oaNumber,a.error IS NOT NULL AS oaIssue,
  CASE WHEN a.trip IS NULL THEN EXISTS(SELECT 1 FROM approval_identity ai WHERE ai.trip=t.id AND ai.template='hr-dispatch') ELSE 0 END AS direct
  ${multi ? ',NOT ' + memberMatches + ' AS identityBlocked' : ''}
  FROM ${schedule} t LEFT JOIN cars c ON t.car=c.id LEFT JOIN trip_oa a ON a.trip=t.id `
export const tripsSQL = selectTrips(false)
const issueFields =
  'SELECT i.*,c.plate,f.confirmed,(f.id IS NOT NULL AND f.confirmed IS NULL) AS needsReview FROM issues i JOIN cars c ON c.id=i.car LEFT JOIN review_flags f ON f.id=i.id '
const openIssues = issueFields + 'WHERE i.closed IS NULL ORDER BY i.id DESC'
// Closed or cancelled records never hold the car after the actual release.
const loanWindow = `SELECT id,car,start,coalesce(released,end) AS end,note,manager,rev
  FROM offline_loans WHERE end>?1 AND coalesce(released,end)>?1 AND coalesce(released,end)>start`
export async function myHistory(db, now, user, multi) {
  // Use the displayed lifecycle so expired requests appear here and provisional filings stay live.
  const { results } = await stmt(
    db,
    selectTrips(multi) +
      `WHERE t.uid=?2 AND (${lifecycle}) IN ('done','cancelled','declined','expired')
       ${multi ? 'AND ' + memberMatches : ''} ORDER BY t.id DESC LIMIT 50`,
    now,
    user.id
  ).all()
  return displayNames(user, results).map((t) => view(t, now))
}
export async function snapshot(db, now, all = false, options = {}) {
  const { user, day, management = false, commandOnly = false } = options
  const firstDay = day || now.slice(0, 10)
  const history = user ? 'WHERE uid=?' : ''
  const args = user ? [user.id] : []
  const ids = [
    "SELECT id FROM trips WHERE state IN ('booked','out','returning')",
    `SELECT id FROM trips t WHERE state='pending' AND (method<>'company' OR end>? OR ${retro})`,
  ]
  const params = [now]
  if (commandOnly && options.target) {
    ids.push('SELECT id FROM trips WHERE id=?')
    params.push(number(options.target))
  }
  // Check the driver's whole extension, including elapsed time on a late request.
  // The HR decision and the displayed warning must use the same archived trips.
  const filed = []
  const dayStart = now.slice(0, 10) + 'T00:00'
  const filedFrom = user?.hr ? dayStart : now
  // Include provisional filings even across midnight and outside the last 50 rows.
  if (!commandOnly) filed.push(unsettledFilings)
  if (!commandOnly || options.applicant) {
    filed.push(
      "SELECT id FROM trips WHERE state='done' AND method<>'company' AND end>?" +
        (options.applicant ? ' AND uid=?' : '')
    )
    params.push(filedFrom, ...(options.applicant ? [options.applicant] : []))
  }
  if (options.extension || (!commandOnly && user?.hr)) {
    // Drive the lookup from active requests so SQLite can seek by driver and time.
    const target = options.extension
      ? 'r.id=?'
      : "r.state IN ('booked','out') AND r.requested IS NOT NULL AND x.start<r.requested AND x.end<=?"
    filed.push(
      `SELECT x.id FROM schedule7 r CROSS JOIN trips x ON x.uid=r.uid
       WHERE ${target}
       AND x.state='done' AND x.method<>'company' AND x.end>r.deadline`
    )
    params.push(options.extension ? number(options.extension) : filedFrom)
  }
  // Keep the indexed time ranges separate, within D1's five-term compound query limit.
  if (filed.length) ids.push('SELECT id FROM (' + filed.join(' UNION ALL ') + ')')
  if (!commandOnly) {
    ids.push("SELECT id FROM trips WHERE state='done' AND finished>=? AND coalesce(picked,start)<?")
    params.push(firstDay + 'T00:00', shift(firstDay, 1) + 'T00:00')
    // Keep scheduling rows above, even on requests that omit personal history.
    if (!options.currentOnly) {
      ids.push('SELECT id FROM (SELECT id FROM trips ' + history + ' ORDER BY id DESC LIMIT 50)')
      params.push(...args)
    }
  }
  const archive = all || management
  const browsingPast = !archive && user?.hr && firstDay < now.slice(0, 10)
  const loanFrom =
    options.loanFrom && options.loanFrom < dayStart
      ? options.loanFrom
      : browsingPast
        ? firstDay + 'T00:00'
        : dayStart
  const [clock, rules, cars, issues, trips, changes, loans] = await db.batch([
    stmt(db, 'SELECT coalesce(max(seq),0) AS version FROM events'),
    stmt(db, 'SELECT horizon,lead,rev,maxAdvance FROM policy WHERE id=1'),
    stmt(db, 'SELECT * FROM cars ORDER BY id'),
    stmt(
      db,
      archive
        ? issueFields +
            'WHERE i.id IN (SELECT id FROM issues WHERE closed IS NULL UNION SELECT id FROM (SELECT id FROM issues WHERE closed IS NOT NULL ORDER BY id DESC LIMIT 50)) ORDER BY i.id DESC'
        : user?.hr
          ? issueFields +
            'WHERE i.closed IS NULL OR (i.closed>? AND i.closed>i.opened)' +
            (browsingPast ? ' OR (i.closed>? AND i.opened<? AND i.closed>i.opened)' : '') +
            ' ORDER BY i.id DESC'
          : openIssues,
      ...(!archive && user?.hr ? [dayStart] : []),
      ...(browsingPast ? [firstDay + 'T00:00', shift(firstDay, 1) + 'T00:00'] : [])
    ),
    stmt(
      db,
      selectTrips(options.multi) +
        (all ? '' : 'WHERE t.id IN (' + ids.join(' UNION ') + ') ') +
        'ORDER BY t.id DESC',
      now,
      ...(all ? [] : params)
    ),
    stmt(
      db,
      archive
        ? 'SELECT ' + historyFields + " FROM events WHERE action<>'member' ORDER BY seq DESC LIMIT 30"
        : 'SELECT 1 WHERE 0'
    ),
    ...(options.offline ? [stmt(db, loanWindow + ' ORDER BY start,id', loanFrom)] : []),
  ])
  const p = rules.results[0],
    first = now.slice(0, 10)
  const policy = {
    ...p,
    first,
    last: limit(first, p.horizon),
    label: p.horizon === 'month' ? '1 个月' : p.horizon + ' 天',
  }
  displayNames(user, issues.results)
  displayNames(user, changes.results)
  const rows = displayNames(user, trips.results).map((t) => view(t, now))
  // An overdue extension can reach back across midnight, into an already
  // expired offline loan. Load that history only when checking such requests.
  if (loans && (options.extension || user?.hr)) {
    const from = rows.reduce(
      (earliest, t) =>
        (t.id === Number(options.extension) || t.requested) && t.end < earliest ? t.end : earliest,
      loanFrom
    )
    if (from < loanFrom) {
      const prior = await stmt(db, loanWindow + ' AND coalesce(released,end)<=?2', from, loanFrom).all()
      loans.results.push(...prior.results)
    }
  }
  // Unassigned requests have no plate. Never guess which car the employee took.
  if (
    rows.some(
      (t) =>
        t.method === 'company' &&
        t.retro === 'using' &&
        !t.car &&
        (live.includes(t.state) || t.state === 'sendfailed')
    )
  ) {
    for (const issue of issues.results) {
      if (
        lastHold(issues.results, issue, now) &&
        !rows.some((t) => t.car === issue.car && ['out', 'late', 'returning'].includes(t.state))
      )
        issue.verifyKeys = true
    }
  }
  const candidate = options.assignment && rows.find((t) => t.id === Number(options.assignment))
  const past =
    candidate?.retro && candidate.state === 'pending'
      ? await pastConflicts(
          db,
          candidate,
          options.overdue ? stamp(instant(now) + 60000) : candidate.end,
          options.offline
        )
      : null
  return {
    now,
    past,
    revision: clock.results[0].version,
    currentOnly: options.currentOnly,
    policy,
    cars: cars.results,
    loans: loans?.results,
    issues: issues.results,
    trips: rows,
    recent: changes.results,
  }
}
const effectiveEnd = (t, now) => t.finished || (t.state === 'late' ? now : t.end)
const slotStart = (t) => t.slotStart ?? t.picked ?? t.start
const overlap = (t, a, b, now) => slotStart(t) < b && effectiveEnd(t, now) > a
export function alerts(data, user) {
  const { trips, policy, now } = data
  return trips
    .filter(
      (t) =>
        ['out', 'late'].includes(t.state) &&
        (!t.held || user.hr || t.end <= now) &&
        (user.hr || (t.uid === user.id && !t.identityBlocked)) &&
        minutes(t.end, now) <= policy.lead
    )
    .map((t) => {
      const left = minutes(t.end, now)
      return {
        id: t.id,
        rev: t.rev,
        end: t.end,
        plate: t.plate,
        person: user.hr ? t.person : null,
        mine: t.uid === user.id && !t.identityBlocked,
        minutes: left,
        phase: left > 0 ? 'soon' : left < 0 ? 'overdue' : 'due',
        ...(t.held ? { held: true } : {}),
      }
    })
    .sort((a, b) => a.minutes - b.minutes)
}
function usedSlots(d, uid) {
  return d.trips.filter(
    (t) =>
      t.uid === uid &&
      t.method === 'company' &&
      t.start > d.now &&
      (live.includes(t.state) || t.state === 'sendfailed')
  ).length
}
const inEffect = (i, now) => !i.closed && !i.needsReview && (!i.plannedEnd || i.opened <= now)
const serviceEnd = (i, now) => i.closed || (i.plannedEnd > now ? i.plannedEnd : '9999-12-31T23:59')
const unresolved = (t, now) =>
  ['returning', 'late', 'blocked'].includes(t.state) || (t.state === 'out' && t.end <= now)
const issueStart = (i) => i.confirmed || i.opened
function planning(d, user, from, to) {
  const spans = []
  const today = d.now.slice(0, 10) + 'T00:00'
  for (const { car, start, end } of d.loans || []) {
    if (end <= d.now && (!user.hr || (end <= today && !(end > from && start < to)))) continue
    spans.push({
      kind: 'loan',
      car,
      start,
      end,
      name: user.hr ? '线下借车' : '已占用',
      ...(end <= d.now ? { completed: true } : {}),
    })
  }
  for (const t of d.trips) {
    const other = t.method !== 'company'
    const returned = !other && user.hr && t.state === 'done' && t.finished > today
    const kind =
      other && t.state === 'done'
        ? t.method
        : !other && t.state === 'pending'
          ? 'pending'
          : returned || occupied.includes(t.state)
            ? 'ride'
            : null
    if (!kind || (kind !== 'ride' && !user.hr)) continue
    const start = slotStart(t)
    const end = returned ? t.finished : t.end
    const waiting = unresolved(t, d.now)
    if (start < end)
      spans.push({
        kind,
        car: t.car,
        start,
        end,
        ...(returned ? { completed: true } : {}),
        ...(user.hr ? { name: t.person, id: t.id } : {}),
      })
    if (waiting)
      spans.push({
        kind: 'service',
        car: t.car,
        start: t.end,
        end: '9999-12-31T23:59',
        name: t.state === 'blocked' ? '待交接' : '待收车',
      })
  }
  for (const i of d.issues) {
    const start = issueStart(i)
    if (
      i.needsReview ||
      (i.closed &&
        (!user.hr || i.closed <= start || (i.closed <= today && !(i.closed > from && start < to))))
    )
      continue
    const end = serviceEnd(i, d.now)
    spans.push({
      kind: 'service',
      car: i.car,
      start,
      end,
      name: user.hr ? i.kind : '停用',
      ...(i.closed ? { completed: true } : {}),
    })
  }
  return spans
}
export function board(d, user, day) {
  const { trips, policy, now, revision, issues, recent } = d
  day = day || policy.first
  const a = valid(day + 'T00:00'),
    b = shift(day, 1) + 'T00:00'
  const active = trips.filter((t) => live.includes(t.state))
  if (user.hr)
    for (const t of active) {
      if (t.requested) t.extensionConflict = extensionConflict(d, t, t.requested)
    }
  const plan = planning(d, user, a, b)
  // The selected day's historical rows never enter availability or assignment lists.
  const dayRows = d.cars
    .filter((c) => !c.retired || (user.hr && day <= policy.first))
    .map((c) => {
      const rows = trips.filter((t) => t.car === c.id && (live.includes(t.state) || t.state === 'done'))
      const alerts = issues.filter((i) => inEffect(i, now) && i.car === c.id).map((i) => i.kind)
      const driving = rows.find((t) => ['out', 'late', 'returning'].includes(t.state))
      const loan = d.loans?.some((x) => x.car === c.id && x.start <= now && x.end > now)
      const status = alerts.length
        ? '停用'
        : driving
          ? labels[driving.state]
          : rows.some((t) => t.state === 'blocked')
            ? '等待交接'
            : loan
              ? '线下借出'
              : '在库'
      const slots = rows
        .filter((t) => overlap(t, a, b, now))
        .map((t) => {
          const start = slotStart(t),
            end = effectiveEnd(t, now)
          return {
            state: t.state,
            start: start < a ? a : start,
            end: end > b ? b : end,
            id: user.hr || (t.uid === user.id && !t.identityBlocked) ? t.id : null,
            person: user.hr ? t.person : t.uid === user.id && !t.identityBlocked ? user.name : null,
          }
        })
      return { ...c, status, alerts, slots }
    })
  // Completed trips may be needed for the day's slots, not for a personal status update.
  const mine = trips.filter(
    (t) =>
      t.uid === user.id &&
      !t.identityBlocked &&
      (!d.currentOnly || live.includes(t.state) || t.state === 'sendfailed')
  )
  return {
    user,
    approvalRequired: true,
    now,
    day,
    revision,
    policy: { ...policy, used: usedSlots(d, user.id) },
    plan,
    kinds,
    labels,
    cars: dayRows.filter((c) => !c.retired),
    historicalCars: dayRows.filter(
      (c) =>
        c.retired && (c.slots.length || plan.some((t) => t.car === c.id && t.start < b && t.end > a))
    ),
    mine,
    reminders: alerts(d, user),
    ...(user.hr && d.loans ? { loans: d.loans.filter((x) => x.end > now) } : {}),
    ...(user.hr
      ? { active, issues, recent, windows, leads, retired: d.cars.filter((c) => c.retired) }
      : {}),
  }
}
export function month(data, key) {
  const start = valid(key + '-01T00:00')
  const days = []
  for (let i = 0; i < 31; i++) {
    const day = shift(start.slice(0, 10), i)
    if (!day.startsWith(key)) break
    const a = day + 'T00:00',
      b = shift(day, 1) + 'T00:00'
    const rows = data.trips.filter(
      (t) =>
        t.method === 'company' &&
        !['approving', 'confirming'].includes(t.state) &&
        (live.includes(t.state) || t.state === 'done') &&
        overlap(t, a, b, data.now)
    )
    const pending = rows.filter((t) => t.state === 'pending').length
    const paused = new Set(
      data.issues
        .filter(
          (t) =>
            !t.needsReview &&
            (!t.closed || t.closed > issueStart(t)) &&
            issueStart(t) < b &&
            (!t.closed || t.closed > a)
        )
        .map((t) => t.car)
    ).size
    const loans = data.loans?.filter((x) => x.start < b && x.end > a).length
    days.push({ day, trips: rows.length - pending, pending, paused, ...(loans ? { loans } : {}) })
  }
  return { days, offset: (new Date(start + 'Z').getUTCDay() + 6) % 7 }
}
const occupied = ['booked', 'out', 'late', 'returning', 'blocked']
const held = (d, car) => d.issues.some((i) => inEffect(i, d.now) && i.car === car)
const lastHold = (issues, issue, now) =>
  inEffect(issue, now) &&
  !issues.some((i) => i.car === issue.car && i.id !== issue.id && inEffect(i, now))
// Historical checks are scoped to one HR decision. No archive scan on the regular board.
// The command's events.seq guard retries with fresh results if a competing assignment commits.
async function pastConflicts(db, t, end, offline = false) {
  const [trips, issues, loans] = await db.batch([
    stmt(
      db,
      `SELECT DISTINCT car,uid=?1 AS samePerson FROM trips t
      WHERE state='done' AND finished>?2 AND coalesce(t.picked,t.start)<?3 AND ${occupiedFrom}<?3`,
      t.uid,
      t.start,
      end
    ),
    stmt(
      db,
      `SELECT i.car,min(coalesce(f.confirmed,i.opened)) AS since FROM issues i LEFT JOIN review_flags f ON f.id=i.id
      WHERE (f.id IS NULL OR f.confirmed IS NOT NULL) AND coalesce(f.confirmed,i.opened)<?
        AND (i.closed IS NULL OR (i.closed>i.opened AND i.closed>?)) GROUP BY i.car`,
      end,
      t.start
    ),
    ...(offline ? [stmt(db, loanWindow + ' AND start<?2', t.start, end)] : []),
  ])
  return { id: t.id, end, trips: trips.results, issues: issues.results, loans: loans?.results }
}
const loanConflict = (d, car, start, end, except) =>
  d.loans?.some((x) => x.car === car && x.id !== except && x.start < end && x.end > start)
const serviceConflict = (d, car, a, b, backfill = false) =>
  d.issues.some(
    (i) =>
      i.car === car &&
      i.plannedEnd &&
      !i.closed &&
      i.opened < b &&
      serviceEnd(i, d.now) > a &&
      // A later stop cannot erase a verified trip that was already underway.
      !(backfill && a < i.opened && i.opened <= d.now)
  )
function reason(d, t, car) {
  if (t.method !== 'company') return '该用车方式只需审批留档'
  if (!d.cars.some((x) => x.id === car && !x.retired)) return '车辆不存在'
  if (t.identityBlocked) return '申请人已停用或绑定已变更，请核对原单。'
  if (t.oa !== 'approved' && !t.direct) return '需钉钉审批通过'
  const end = d.past?.id === t.id ? d.past.end : t.end
  const backfill = t.retro && t.state === 'pending'
  if (loanConflict(d, car, t.start, end) || d.past?.loans?.some((x) => x.car === car))
    return '与线下借车时段冲突'
  if (serviceConflict(d, car, t.start, end, backfill)) return '与保养计划冲突'
  const archive = backfill && end <= d.now
  if (end <= d.now && !archive) return '预约已到期，请核实收车或取消。'
  if (backfill) {
    if (d.past?.id !== t.id) return '请重新核对补申请。'
    if (d.past.trips.some((x) => x.samePerson)) return '申请人该时段已有用车记录'
    if (d.past.trips.some((x) => x.car === car)) return '该时段已有用车记录'
    if (d.past.issues.some((x) => x.car === car && x.since <= t.start)) return '出发时车辆已停用'
  } else if (d.issues.some((i) => i.car === car && inEffect(i, d.now) && !(i.plannedEnd > d.now)))
    return '异常停用'
  for (const x of d.trips) {
    if (x.id === t.id || !occupied.includes(x.state) || (x.car !== car && x.uid !== t.uid)) continue
    const waiting = unresolved(x, d.now)
    if (archive && slotStart(x) >= end) continue
    if (waiting || (slotStart(x) < end && t.start < x.end))
      return x.uid === t.uid
        ? '申请人已安排用车或尚未完成交接'
        : waiting
          ? '上一单尚未收车'
          : '时段已占用'
  }
  return ''
}
function personConflict(t, uid, start, end, filingAt = '') {
  return (
    t.uid === uid &&
    (live.includes(t.state) ||
      t.state === 'sendfailed' ||
      (t.method !== 'company' && t.state === 'done')) &&
    slotStart(t) < end &&
    (start < t.end ||
      (start <= filingAt && t.method === 'company' && ['out', 'late', 'returning'].includes(t.state)))
  )
}
function extensionConflict(d, t, end) {
  if (loanConflict(d, t.car, t.end, end)) return '与线下借车时段冲突。'
  if (serviceConflict(d, t.car, t.end, end)) return '与保养计划冲突。'
  if (held(d, t.car)) return '车辆已停用，请先核实异常。'
  for (const x of d.trips) {
    if (x.id === t.id) continue
    if (personConflict(x, t.uid, t.end, end)) return '与本人其他申请冲突，请先协调。'
    if (x.car === t.car && occupied.includes(x.state) && slotStart(x) < end && x.end > t.end)
      return '与下一单冲突，请先改派或取消下一单。'
  }
  return ''
}
export function choices(d, id) {
  const trip = d.trips.find((t) => t.id === id)
  check(
    trip &&
      trip.method === 'company' &&
      !trip.picked &&
      ['pending', 'booked', 'blocked', 'out'].includes(trip.state),
    '申请状态已变更，请刷新。',
    409
  )
  return {
    trip,
    cars: d.cars
      .filter((c) => !c.retired)
      .map((c) => {
        const why = c.id === trip.car ? '当前车辆' : reason(d, trip, c.id)
        const since = !why && d.past?.issues.find((x) => x.car === c.id)?.since
        return {
          ...c,
          reason: why,
          ...(since ? { holdSince: since } : {}),
          ...(trip.retro && held(d, c.id) ? { held: true } : {}),
        }
      }),
  }
}
export async function history(db, id, now, user) {
  const trip = await row(db, tripsSQL + 'WHERE t.id=?', now, id)
  check(trip, '申请不存在。', 404)
  const log = await stmt(
    db,
    'SELECT ' + historyFields + ' FROM events WHERE trip=? ORDER BY seq',
    id
  ).all()
  displayNames(user, [trip])
  return { trip: view(trip, now), events: displayNames(user, log.results) }
}
const using = ['out', 'late']
const stages = {
  void: ['done'],
  archive: ['pending'],
  remind: ['booked', ...using],
  feedback: using,
  assign: ['pending'],
  swap: ['booked', 'blocked', 'out'],
  cancel: ['pending', 'booked', 'blocked', ...using],
  decline: ['pending'],
  receive: [...using, 'returning'],
  extend: using,
  adjust: using,
  grant: using,
  deny: using,
}
export async function monthData(db, key, now, offline = false) {
  const start = valid(key + '-01T00:00')
  const end = shift(start.slice(0, 10), 31).slice(0, 7) + '-01T00:00'
  const [trips, issues, loans] = await db.batch([
    stmt(
      db,
      tripsSQL +
        "WHERE t.id IN (SELECT id FROM trips WHERE state IN ('booked','out','returning') UNION SELECT id FROM trips WHERE state='pending' AND end>? AND start<? UNION SELECT id FROM trips WHERE state='done' AND finished>? AND coalesce(picked,start)<?)",
      now,
      start,
      end,
      start,
      end
    ),
    stmt(
      db,
      issueFields + 'WHERE i.opened<? AND (i.closed IS NULL OR (i.closed>i.opened AND i.closed>?))',
      end,
      start
    ),
    ...(offline ? [stmt(db, loanWindow + ' AND start<?2', start, end)] : []),
  ])
  return month(
    {
      trips: trips.results.map((t) => view(t, now)),
      issues: issues.results,
      loans: loans?.results,
      now,
    },
    key
  )
}
export async function reminders(db, user, now, multi = false) {
  const [policy, trips] = await db.batch([
    stmt(db, 'SELECT lead FROM policy WHERE id=1'),
    stmt(
      db,
      selectTrips(multi) +
        "WHERE t.state IN ('out','booked') AND t.start<=?" +
        (user.hr ? '' : ' AND t.uid=?'),
      now,
      now,
      ...(user.hr ? [] : [user.id])
    ),
  ])
  return alerts(
    {
      trips: displayNames(user, trips.results).map((t) => view(t, now)),
      policy: policy.results[0],
      now,
    },
    user
  )
}
function extendTrip(db, d, t, c) {
  const { now, policy } = d,
    { id } = t,
    { action } = c
  const grant = action === 'grant'
  check(grant ? !!t.requested : !t.requested, '请核对待处理的延期申请。', 409)
  const end = grant ? t.requested : valid(c.end)
  check(
    end > t.end && end > now && end.slice(0, 10) <= policy.last,
    '新时间须晚于原定时间和当前时间，且在开放周期内。'
  )
  const conflict = extensionConflict(d, t, end)
  const automatic =
    !conflict &&
    now <= t.end &&
    minutes(end, t.originalEnd) <= 60 &&
    end.slice(0, 10) === t.originalEnd.slice(0, 10)
  const pending = action === 'extend' && !automatic
  if (!pending) check(!conflict, conflict, 409)
  const detail =
    (now > t.end ? '超时 ' + minutes(now, t.end) + ' 分钟后补报 · ' : '') +
    t.end +
    ' → ' +
    end +
    ' · ' +
    (pending ? '待 HR 协调' : action === 'extend' ? '自动通过' : 'HR 核准')
  const extra = stmt(
    db,
    `INSERT INTO extensions(trip,granted,requested) VALUES(?,?,?)
        ON CONFLICT(trip) DO UPDATE SET granted=coalesce(excluded.granted,extensions.granted), requested=excluded.requested`,
    id,
    pending ? null : end,
    pending ? end : null
  )
  const employeeNotice = pending ? 'requested' : 'extended'
  const duty = action === 'extend' ? (pending ? 'hrrequest' : 'hrextended') : ''
  return { detail, extra, employeeNotice, duty }
}
// Execute after the custody write, under the same event sequence guard.
// Only change the local disposition, never the original OA receipt.
function changeFilings(db, now, state, note, affected, ...args) {
  const review = state === 'pending'
  return [
    stmt(
      db,
      `INSERT INTO events(seq,happened,actor,action,detail,trip,uid,token,fingerprint,result)
      SELECT (SELECT coalesce(max(seq),0) FROM events)+row_number() OVER (ORDER BY id),
        ?1,'系统',?2,?3,id,'system',lower(hex(randomblob(16))),'',id FROM trips WHERE ${affected}`,
      now,
      review ? 'filingcheck' : 'filingclear',
      note,
      ...args
    ),
    stmt(
      db,
      `UPDATE trips SET state=?2,rev=rev+1,note=?3 WHERE ${affected}`,
      now,
      state,
      review ? note : '',
      ...args
    ),
  ]
}
function reconcileFilings(db, d, t, action) {
  const { now } = d
  const from = slotStart(t)
  const ref = '公司车 YC' + String(t.id).padStart(5, '0')
  const changes = []
  const until = action === 'assign' ? stamp(instant(now) + 60000) : t.finished
  if (until && until > t.end) {
    changes.push(
      ...changeFilings(
        db,
        now,
        'pending',
        '与' + ref + ' 交接时间重叠，待 HR 核实。',
        "uid=?4 AND state='done' AND method<>'company' AND start<?5 AND end>?6",
        t.uid,
        until,
        from
      )
    )
  }
  // If OA arrived before the keys, only release that driver's approved,
  // still-pending filings after checking every other actual or open trip.
  if (action !== 'assign') {
    const ids = d.trips
      .filter(
        (x) =>
          x.filingReview &&
          x.uid === t.uid &&
          x.end > from &&
          x.start <= now &&
          (action === 'cancel' || x.start >= t.finished)
      )
      .map((x) => x.id)
    if (ids.length)
      changes.push(
        ...changeFilings(
          db,
          now,
          'done',
          ref + ' 已办结，时段未重叠，恢复留档。',
          `id IN (SELECT value FROM json_each(?4)) AND state='pending' AND NOT ${filingOverlap()}`,
          JSON.stringify(ids)
        )
      )
  }
  return changes
}
const self = ['apply', 'cancel', 'extend', 'issue', 'feedback']
async function mutate(db, d, user, c, env) {
  const { now, policy } = d
  const action = c.action,
    name = user.name
  const stopNotices = (car, issue) => [
    ...handover(db, d, { car }, action, issue),
    ...carChange(db, d, car, true),
  ]
  let id = d.revision + 1,
    trip = null,
    detail = '',
    extra,
    duty = '',
    employeeNotice = '',
    statusUpdates = [],
    write
  if (action === 'policy') {
    const lead = number(c.lead)
    check(windows.includes(c.horizon) && leads.includes(lead))
    check(number(c.rev) === policy.rev, '其他 HR 已修改规则。', 409)
    const max = c.maxAdvance ?? policy.maxAdvance
    check(/^\d{1,2}$/.test(String(max)), '提前占位上限应为 0 至 99 的整数。')
    write = stmt(
      db,
      'UPDATE policy SET horizon=?,lead=?,maxAdvance=?,rev=rev+1 WHERE id=1',
      c.horizon,
      lead,
      Number(max)
    )
    detail =
      (c.horizon === 'month' ? '1 个月' : c.horizon + ' 天') +
      '，提前 ' +
      lead +
      ' 分钟，提前占位 ' +
      (Number(max) ? max + ' 段' : '不限')
    id = 1
  } else if (action === 'add') {
    const plate = text(c.plate, 24).toUpperCase()
    check(
      /^[\p{L}\p{N}·.-]+$/u.test(plate) && !d.cars.some((x) => x.plate === plate),
      '车牌无效或已存在。'
    )
    id = Math.max(0, ...d.cars.map((x) => x.id)) + 1
    write = stmt(db, 'INSERT INTO cars(id,plate) VALUES(?,?)', id, plate)
    detail = plate
  } else if (['loan', 'reloan', 'release'].includes(action)) {
    check(user.hr && automatic(env), '仅公司车队管理人员可登记线下借车。', 403)
    const car = d.cars.find((x) => x.id === number(c.car) && !x.retired)
    check(car, '车辆状态已变更，请刷新。', 409)
    const old = action === 'loan' ? null : d.loans.find((x) => x.id === number(c.id))
    if (action !== 'loan') {
      check(
        old && old.car === car.id && old.end > now && old.rev === number(c.rev),
        '这笔线下借车已结束或已被修改，请刷新。',
        409
      )
      id = old.id
    }
    if (action === 'release') {
      write = stmt(db, 'UPDATE offline_loans SET released=?,rev=rev+1 WHERE id=?', now, id)
      detail =
        car.plate +
        ' · ' +
        (old.start > now ? '取消计划' : '提前释放') +
        ' · 原时段 ' +
        old.start +
        ' → ' +
        old.end +
        ' · ' +
        old.note
    } else {
      const start = c.start === 'now' ? now : valid(c.start)
      const end = valid(c.end)
      const note = c.note ? text(c.note, 200) : ''
      check(!start.startsWith('0000-') && end > start && end > now, '预计归还须晚于借出时间和当前时间。')
      check(!loanConflict(d, car.id, start, end, old?.id), '与已有线下借车时段冲突。', 409)
      check(
        !d.issues.some(
          (i) =>
            i.car === car.id &&
            !i.closed &&
            !i.needsReview &&
            issueStart(i) < end &&
            serviceEnd(i, now) > start
        ),
        '车辆已停用或与保养计划冲突。',
        409
      )
      check(
        !d.trips.some(
          (t) =>
            t.car === car.id &&
            occupied.includes(t.state) &&
            (unresolved(t, now) || (slotStart(t) < end && t.end > start))
        ),
        '该时段已有派车或车辆尚未交接，请先协调。',
        409
      )
      if (start < now) {
        const past = await pastConflicts(db, { uid: '', start }, now)
        check(
          ![...past.trips, ...past.issues].some((x) => x.car === car.id),
          '补登记时段与已有用车或停用记录冲突。',
          409
        )
      }
      write = old
        ? stmt(
            db,
            'UPDATE offline_loans SET start=?,end=?,note=?,manager=?,rev=rev+1 WHERE id=?',
            start,
            end,
            note,
            name,
            id
          )
        : stmt(
            db,
            'INSERT INTO offline_loans(id,car,start,end,note,manager) VALUES(?,?,?,?,?,?)',
            id,
            car.id,
            start,
            end,
            note,
            name
          )
      detail = car.plate + ' · ' + start + ' → ' + end + (note ? ' · ' + note : '')
    }
  } else if (action === 'retire' || action === 'restore' || action === 'maintenance') {
    const car = d.cars.find((x) => x.id === number(c.car))
    check(car && !!car.retired === (action === 'restore'), '车辆状态已变更，请刷新。', 409)
    const note = text(c.note, 500)
    const open = d.issues.filter((i) => i.car === car.id && !i.closed)
    const assigned = d.trips.filter((t) => t.car === car.id && occupied.includes(t.state))
    if (action === 'maintenance') {
      const start = c.start === 'now' ? now : valid(c.start),
        end = valid(c.end)
      check(start >= now && end > start, '请核对保养开始和预计结束时间。')
      check(!loanConflict(d, car.id, start, end), '与线下借车时段冲突。', 409)
      check(
        !open.some((i) => i.opened < end && serviceEnd(i, now) > start),
        '有未处理异常或保养时间重叠。',
        409
      )
      check(
        !assigned.some((t) => unresolved(t, now) || (slotStart(t) < end && t.end > start)),
        '该时段已有派车，请先协调。',
        409
      )
      write = stmt(
        db,
        "INSERT INTO issues(id,car,kind,detail,reporter,opened,plannedEnd) VALUES(?,?,'维修保养',?,?,?,?)",
        id,
        car.id,
        note,
        name,
        start,
        end
      )
      detail = car.plate + ' · ' + start + ' → ' + end + ' · ' + note
    } else {
      check(!d.loans?.some((x) => x.car === car.id && x.end > now), '请先处理线下借车。', 409)
      check(!open.length && !assigned.length, '请先处理派车、收车和未关闭的车辆记录。', 409)
      id = car.id
      write = stmt(db, 'UPDATE cars SET retired=? WHERE id=?', action === 'restore' ? null : now, id)
      detail = car.plate + ' · ' + note
    }
  } else if (action === 'issue') {
    const car = number(c.car)
    check(d.cars.some((x) => x.id === car && !x.retired) && kinds.includes(c.kind))
    check(user.hr || c.kind !== '维修保养', '保养由 HR 安排。', 403)
    const ride = d.trips.find(
      (t) =>
        t.car === car &&
        using.includes(t.state) &&
        (user.hr || (t.uid === user.id && !t.identityBlocked))
    )
    if (c.id)
      check(
        ride && ride.id === number(c.id) && ride.rev === number(c.rev),
        '订单已更新，请重新核对车辆。',
        409
      )
    trip = ride?.id ?? null
    if (!user.hr) duty = 'hrissue'
    const immediate = user.hr || (!!ride && ['交通事故', '车辆故障'].includes(c.kind))
    detail = c.kind + ' · ' + text(c.detail, 500)
    write = stmt(
      db,
      'INSERT INTO issues(id,car,kind,detail,reporter,opened) VALUES(?,?,?,?,?,?)',
      id,
      car,
      c.kind,
      c.detail.trim(),
      name,
      now
    )
    if (!immediate) extra = stmt(db, 'INSERT INTO review_flags(id) VALUES(?)', id)
    else statusUpdates = stopNotices(car, id)
  } else if (action === 'hold') {
    id = number(c.id)
    check(
      d.issues.some((x) => x.id === id && x.needsReview && !x.closed),
      '该异常已经处理。',
      409
    )
    write = stmt(db, 'UPDATE review_flags SET confirmed=?,manager=? WHERE id=?', now, name, id)
    detail = '确认停用'
    const car = d.issues.find((i) => i.id === id).car
    statusUpdates = stopNotices(car, id)
  } else if (action === 'resolve') {
    id = number(c.id)
    check(
      d.issues.some((x) => x.id === id && !x.closed),
      '异常已被处理。',
      409
    )
    const issue = d.issues.find((i) => i.id === id)
    if (issue.plannedEnd && issue.opened <= now)
      check(
        !d.trips.some((t) => t.car === issue.car && ['out', 'late', 'returning'].includes(t.state)),
        '该车仍有用车单未收车，请先核实车辆和钥匙并办理收车。',
        409
      )
    if (issue.verifyKeys || (issue.plannedEnd && issue.opened <= now))
      check(
        c.keys === 1,
        issue.plannedEnd
          ? '请核实车辆和钥匙已收回。'
          : '有在用补申请待核实。若车仍在外，请先登记原车。若已收回，请刷新并核对车辆和钥匙。',
        409
      )
    if (inEffect(issue, now)) statusUpdates = carChange(db, d, issue.car, false)
    if (inEffect(issue, now)) statusUpdates.push(...handover(db, d, { car: issue.car }, action))
    detail =
      (issue.plannedEnd && issue.opened > now
        ? '取消计划 · '
        : issue.verifyKeys || issue.plannedEnd
          ? '已核实车辆和钥匙在库 · '
          : '') + text(c.note, 500)
    write = stmt(
      db,
      'UPDATE issues SET closed=?,resolution=?,resolver=? WHERE id=?',
      now,
      detail,
      name,
      id
    )
  } else if (action === 'apply') {
    const { start, end } = range(c, policy, now)
    const methods = { company: '申请公司车', private: '自用车', other: '其它' }
    const method = c.method ?? 'company'
    check(typeof method === 'string' && Object.hasOwn(methods, method), '用车方式无效。')
    const remark = c.remark ? text(c.remark, 280) : ''
    check(method !== 'other' || remark, '选择其它时请填写备注。')
    // Old clients used free text for a company dispatch. Never infer an exemption from that text.
    let description = methods[method]
    if (automatic(env) && method === 'private') {
      const plate = privatePlate(c.privatePlate)
      check(plate, '请填写完整的自用车车牌号，例如浙A12345。')
      description += ' 车牌：' + plate
    }
    const purpose = c.method == null ? text(c.purpose) : description + (remark ? ' · ' + remark : '')
    check(!/^其它(?:\s*·)?$/.test(purpose), '选择其它时请填写备注。')
    // One active request per person and overlapping interval, regardless of wording.
    // A failed send can still be retried by HR. It reserves the interval until closed or expired.
    const duplicate = d.trips.find((t) =>
      personConflict(t, user.id, start, end, method === 'company' ? '' : now)
    )
    if (duplicate) {
      const ref = 'YC' + String(duplicate.id).padStart(5, '0')
      check(
        false,
        ref +
          (duplicate.state === 'sendfailed'
            ? ' 发起失败，请联系 HR 重试或关闭原单。'
            : ' 与本次用车时间重叠，请先查看我的用车。'),
        409
      )
    }
    if (method === 'company' && start > now && policy.maxAdvance)
      check(
        usedSlots(d, user.id) < policy.maxAdvance,
        '已达提前占位上限（' + policy.maxAdvance + ' 段），请先查看我的用车。',
        409
      )
    if (start < now) {
      const prior = await row(
        db,
        `SELECT id FROM trips t WHERE uid=? AND state='done'
        AND (CASE WHEN method='company' THEN finished ELSE end END)>? AND ${occupiedFrom}<? LIMIT 1`,
        user.id,
        start,
        end
      )
      check(!prior, '该时段已有本人的用车记录，请勿重复补申请。', 409)
    }
    trip = id
    if (directApproval(env)) duty = 'hrpending'
    detail = (start < now ? '补申请 · ' : '') + start + ' → ' + end
    write = stmt(
      db,
      "INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,method) VALUES(?,?,?,?,?,?,'pending',1,'',?)",
      id,
      user.id,
      name,
      purpose,
      start,
      end,
      method
    )
  } else {
    id = trip = number(c.id)
    const t = d.trips.find((t) => t.id === id)
    check(t && (t.uid === user.id || user.hr), '无权办理。', 403)
    check(
      t.rev === number(c.rev) && Object.hasOwn(stages, action) && stages[action].includes(t.state),
      '单据状态已变更，请刷新核对。',
      409
    )
    if (t.filingReview)
      check(user.hr && ['archive', 'decline'].includes(action), '请由 HR 核实留档。', 409)
    if (t.identityBlocked && !(user.hr && ['cancel', 'decline', 'receive', 'deny'].includes(action)))
      check(false, '申请人已停用或绑定已变更，请由 HR 核实处理。', 409)
    if (action === 'feedback') {
      check(t.uid === user.id && !t.feedback, '仅申请人可确认交还一次。', 409)
      detail =
        [
          ['停放', c.parking, 100],
          ['充电', c.charge, 60],
          ['说明', c.note, 300],
        ]
          .filter(([, v]) => v)
          .map(([k, v, max]) => k + '：' + text(v, max))
          .join(' · ') || '员工已确认交还'
      return { id, trip, detail, statusUpdates }
    }
    if (action === 'remind') {
      check(enabled(env), '钉钉工作通知未启用。', 409)
      check(t.reminded !== now, '本分钟已提醒，请稍后再试。', 409)
      detail = t.plate + ' · 提醒还车已加入通知队列'
      write = stmt(
        db,
        "INSERT INTO notices(key,trip,uid,phase,rev,status,due,created) VALUES(?,?,?,'manual',?,'pending',0,?)",
        'manual:' + id + ':' + now,
        id,
        t.uid,
        t.rev,
        now
      )
      return { id, trip, write, detail, statusUpdates }
    }
    if (t.car && ['cancel', 'swap'].includes(action)) {
      check(user.hr, '已派车，请联系 HR 核实。', 403)
      check(!t.picked && c.keys === 1, '请先确认车辆和钥匙均未交出。', 409)
      check(
        !t.feedback || c.ackFeedback === 1,
        '员工已确认还车，请关闭窗口并刷新，核实交接情况后再办理。',
        409
      )
    }
    if (t.car && ['receive', 'cancel', 'swap'].includes(action))
      statusUpdates.push(...handover(db, d, t, action))
    if (['extend', 'adjust', 'grant'].includes(action))
      check(!t.held, '车辆已停用，请联系 HR 核实。', 409)
    // Derived states and the effective deadline never overwrite the signed reservation.
    if (['late', 'blocked', 'out'].includes(t.state)) t.state = t.picked ? 'out' : 'booked'
    if (action === 'void') {
      check(
        ['private', 'other'].includes(t.method) && !t.car && (t.oa === 'approved' || t.direct),
        '仅可作废已审批的自用车或其它留档。',
        409
      )
      check(t.start > now, '已到出发时间，不能作废此留档。', 409)
      t.note = '留档作废 · ' + text(c.note, 300)
      detail = t.note
      t.state = 'cancelled'
      employeeNotice = 'void'
    } else if (action === 'archive') {
      check(
        t.method !== 'company' && (t.filingReview || (t.direct && directApproval(env))),
        '仅限无需派车的审批单。',
        409
      )
      const overlap = await row(
        db,
        `SELECT id FROM trips WHERE id=?2 AND ${filingOverlap(!!t.filingReview)}`,
        now,
        id
      )
      check(!overlap, '与公司车用车记录重叠，请先核实收车或退回申请。', 409)
      t.state = 'done'
      t.manager = name
      t.note = t.filingReview ? 'HR 核实留档 · ' + text(c.note, 300) : ''
      detail = t.note || 'HR 同意并留档 · ' + t.purpose
    } else if (action === 'assign' || action === 'swap') {
      check(!t.direct || directApproval(env), '请核实团队审批模式。', 409)
      const car = number(c.car)
      check(car !== t.car, '请另选车辆。')
      const conflict = reason(d, t, car)
      check(!conflict, conflict, 409)
      const plate = d.cars.find((x) => x.id === car).plate
      t.manager = name
      if (action === 'assign' && t.retro) {
        const elapsed = t.end <= now
        const returned = c.handover === 'returned'
        // An estimate can elapse during OA. A stale "using" confirmation must be renewed.
        check(
          elapsed
            ? returned || (t.retro === 'using' && c.handover === 'overdue')
            : c.handover === 'using',
          '请重新核实实际车辆、用车时段及归还情况。',
          409
        )
        // checked is the audit time, finished is the verified physical return.
        t.state = returned ? 'done' : 'out'
        t.picked = t.start
        if (returned) Object.assign(t, { finished: t.end, checked: now, validator: name })
        detail =
          (t.direct ? 'HR 同意补申请 · ' : '') +
          (returned ? '核实用车时段及收车归档 · ' : '核实在用并补派 · ') +
          plate
        const incident = d.past.issues.find((x) => x.car === car)
        if (incident) detail += ' · 途中停用 ' + incident.since
        employeeNotice = !returned && held(d, car) ? 'paused' : 'recorded'
      } else {
        detail =
          (t.plate ? '核实未交车 · ' + t.plate + ' → ' : t.direct ? 'HR 同意并派车 · ' : '') + plate
        if (action === 'swap' && t.verifyKeys) detail += ' · ' + text(c.note)
        t.state = 'booked'
      }
      t.car = car
    } else if (action === 'cancel' || action === 'decline') {
      t.note = text(c.note)
      detail = (t.car ? '已核实未交车及钥匙 · ' : '') + t.note
      t.state = action === 'cancel' ? 'cancelled' : 'declined'
      if (action === 'decline') t.manager = name
      if (user.hr) employeeNotice = action
      else duty = 'hrcancel'
    } else if (action === 'receive') {
      check(c.keys === 1, '请核实车辆和钥匙都已收回。')
      t.note = t.identityBlocked || c.note ? text(c.note, 500) : ''
      detail = '车辆和钥匙已收回' + (t.note ? ' · ' + t.note : '')
      if (t.finished)
        t.checked = now // Only old handovers have a separate inspection time.
      else t.finished = now
      check(t.finished <= now, '交还时间有误。')
      t.validator = name
      t.state = 'done'
    } else if (action === 'deny') {
      check(t.requested, '没有待处理的延期。', 409)
      const reason = text(c.note)
      detail = t.requested + ' · ' + reason
      employeeNotice = 'denied'
      t.note = '延期未通过 · ' + reason
    } else {
      ;({ detail, extra, employeeNotice, duty } = extendTrip(db, d, t, c))
      t.note = ''
    }
    if (
      action === 'receive' ||
      (action === 'cancel' && t.car) ||
      (action === 'assign' && c.handover === 'overdue' && t.retro === 'using' && t.end <= now)
    )
      statusUpdates.push(...reconcileFilings(db, d, t, action))
    if (t.requested && ['receive', 'cancel', 'deny'].includes(action)) {
      extra =
        t.end === t.originalEnd
          ? stmt(db, 'DELETE FROM extensions WHERE trip=?', id)
          : stmt(db, 'UPDATE extensions SET requested=NULL WHERE trip=?', id)
    }
    if (t.feedback && ['cancel', 'swap'].includes(action))
      detail += ' · 已与用车人核实原车还车反馈为误填'
    write = stmt(
      db,
      'UPDATE trips SET rev=rev+1,car=?,state=?,manager=?,note=?,picked=?,finished=?,checked=?,validator=? WHERE id=?',
      t.car,
      t.state,
      t.manager,
      t.note,
      t.picked,
      t.finished,
      t.checked,
      t.validator,
      id
    )
    // A time decision does not invalidate the assigned vehicle or a pending stop instruction.
    if (['extend', 'adjust', 'grant', 'deny'].includes(action))
      statusUpdates.push(
        stmt(
          db,
          `UPDATE notices SET rev=rev+1 WHERE trip=? AND rev=? AND status='pending'
        AND phase IN ('assign','swap','paused','resumed','ready','recorded')`,
          id,
          t.rev
        )
      )
    if (employeeNotice)
      statusUpdates.push(
        stmt(
          db,
          `INSERT INTO notices(key,trip,uid,phase,rev,status,due,created)
      VALUES(?,?,?,?,?,'pending',0,?)`,
          'trip:' + id + ':' + (t.rev + 1),
          id,
          t.uid,
          employeeNotice,
          t.rev + 1,
          now
        )
      )
  }
  if (duty && dutyEnabled(env))
    statusUpdates.push(dutyNotice({ ...env, DB: db }, trip, duty, now, action === 'issue' ? id : null))
  return { id, trip, write, detail, extra, statusUpdates }
}
// Read the actor in the write transaction. A missing row violates events.actor NOT NULL
// and D1 rolls back the audit entry and every dependent action together.
function transactionActor(user, action, id, approval, env) {
  if (!team(env)) return { sql: '?', params: [user.name] }
  const params = [user.id, user.rev, Number(user.hr)]
  let gate = ''
  if (approval) {
    gate = ' AND m.ding=? AND m.department=?'
    params.push(approval.origin, approval.department)
  } else if (
    ['assign', 'swap', 'extend', 'grant', 'adjust', 'archive', 'remind', 'feedback'].includes(action)
  ) {
    gate = ` AND EXISTS(SELECT 1 FROM trips t WHERE t.id=? AND ${memberMatches})`
    params.push(id)
  }
  return {
    sql: `(SELECT display_name FROM directory m WHERE m.uid=? AND m.rev=? AND m.hr=? AND m.active=1${gate})`,
    params,
  }
}
export async function command(db, user, c, now, approval = null, env = {}) {
  const acting =
    c.scope === 'personal' || ['apply', 'feedback', 'extend'].includes(c.action)
      ? { ...user, hr: false }
      : user
  check(acting.hr || self.includes(c.action), '无权操作。', 403)
  check(/^[a-z]+$/.test(c.action) && /^[a-f0-9]{32}$/.test(c.token))
  const fingerprint = await hash(JSON.stringify(c, Object.keys(c).sort()))
  async function receipt() {
    const r = await row(
      db,
      'SELECT fingerprint,result FROM events WHERE uid=? AND token=?',
      user.id,
      c.token
    )
    if (r) check(r.fingerprint === fingerprint, '同一提交标识不能用于不同内容。', 409)
    return r?.result
  }
  const saved = await receipt()
  if (saved) return { id: saved }
  for (let attempt = 0; attempt < 4; attempt++) {
    const d = await snapshot(db, now, false, {
      commandOnly: true,
      offline: automatic(env),
      loanFrom: ['loan', 'reloan'].includes(c.action) && c.start !== 'now' ? valid(c.start) : null,
      applicant: c.action === 'apply' ? user.id : null,
      extension: ['extend', 'adjust', 'grant'].includes(c.action) ? c.id : null,
      target: c.id,
      assignment: c.action === 'assign' ? c.id : null,
      overdue: c.handover === 'overdue',
      multi: team(env),
    })
    try {
      const change = await mutate(db, d, acting, c, env)
      const actor = transactionActor(user, c.action, change.id, approval, env)
      // The unique next audit sequence guards the complete snapshot, including other cars and policy.
      // D1 rolls back the entire batch on a concurrent change or an idempotency collision.
      await db.batch([
        stmt(
          db,
          `INSERT INTO events VALUES(?,?,${actor.sql},?,?,?,?,?,?,?)`,
          d.revision + 1,
          now,
          ...actor.params,
          c.action,
          change.detail,
          change.trip,
          user.id,
          c.token,
          fingerprint,
          change.id
        ),
        ...(change.write ? [change.write] : []),
        ...(change.extra ? [change.extra] : []),
        ...(approval && c.action === 'apply' ? [bindIdentity(db, change.id, approval)] : []),
        ...change.statusUpdates,
        ...(c.action === 'apply' && !directApproval(env)
          ? [
              stmt(
                db,
                "INSERT INTO trip_oa(trip,status,due) VALUES(?,'queued',?)",
                change.id,
                Date.now() + 60000
              ),
            ]
          : []),
      ])
      return { id: change.id }
    } catch (e) {
      const prior = await receipt()
      if (prior) return { id: prior }
      if (/NOT NULL constraint failed: events.actor/i.test(e.message))
        check(false, '人员权限或绑定已变更，请重新核对。', 409)
      if (/UNIQUE constraint failed: events.seq/i.test(e.message) && attempt < 3) continue
      if (/UNIQUE constraint failed/i.test(e.message))
        check(false, '其他操作已更新调度，请刷新重试。', 409)
      throw e
    }
  }
}
