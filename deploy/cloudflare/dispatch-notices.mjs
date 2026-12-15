import { stmt } from './common.mjs'
import { team, eligibleDirectory } from './identity.mjs'
import { retro, schedule } from './schedule.mjs'

export const dutyEnabled = (env) => team(env) && env.WORK_NOTICES === 'on' && env.HR_NOTICES === 'on'
export const isDuty = (phase) => phase.startsWith('hr')

// One scheduled reminder per effective deadline and recipient. The revision still
// protects the send lease, but an unrelated edit cannot repeat a delivered alert.
export function dutyNotice(env, trip, phase, now, issue = null) {
  const db = env.DB,
    roster = eligibleDirectory(env, true)
  const timeSlot = '?' + (roster.params.length + 1)
  const scheduled = phase === 'hroverdue' || phase === 'hrblocked'
  const source = issue
    ? 'SELECT NULL id, i.id rev, NULL uid FROM issues i WHERE i.id=? AND i.closed IS NULL'
    : phase === 'hroverdue'
      ? `SELECT id,rev,uid,deadline FROM ${schedule} WHERE state IN ('booked','out') AND barrier IS NULL AND deadline<=strftime('%Y-%m-%dT%H:%M',?,'-15 minutes')`
      : phase === 'hrblocked'
        ? `SELECT id,rev,uid,deadline FROM ${schedule} WHERE state='booked' AND barrier IS NOT NULL AND start<=?`
        : 'SELECT id,rev,uid FROM trips t WHERE id=?' +
          (phase === 'hrpending'
            ? ` AND state='pending' AND (method<>'company' OR end>? OR ${retro}) AND NOT EXISTS(SELECT 1 FROM trip_oa a WHERE a.trip=t.id AND a.status<>'approved')`
            : '')
  const params = issue ? [issue] : trip ? [trip, ...(phase === 'hrpending' ? [now] : [])] : [now]
  const stage =
    phase === 'hrblocked'
      ? 'CASE WHEN t.deadline<=' + timeSlot + " THEN 'hrmissed' ELSE 'hrblocked' END"
      : '?' + (roster.params.length + 2)
  return stmt(
    db,
    `WITH duty AS (${roster.sql}) INSERT INTO notices(key,trip,uid,phase,rev,status,due,created)
    SELECT 'duty:'||coalesce(t.id,'null')||':'||${scheduled ? 't.deadline' : 't.rev'}||':'||${stage}||':'||d.rev||':'||d.ding||':'||d.uid,
      t.id,d.uid,${stage},t.rev,'pending',0,${timeSlot}
    FROM (${source}) t JOIN duty d ON d.uid IS NOT t.uid
    WHERE NOT EXISTS(SELECT 1 FROM duty owner WHERE owner.uid=t.uid)
    ON CONFLICT(key) DO UPDATE SET rev=excluded.rev,status='pending',due=0,created=excluded.created
    WHERE notices.status IN ('pending','skipped') AND notices.rev<>excluded.rev`,
    ...roster.params,
    now,
    ...(phase === 'hrblocked' ? [] : [phase]),
    ...params
  )
}

// Compare each trip before and after the hold write. A planned service can block
// the current trip without affecting a booking that starts after its planned end.
export function carChange(db, d, car, paused) {
  const ids = d.trips
    .filter(
      (t) =>
        t.car === car && !!t.held !== paused && ['booked', 'out', 'late', 'blocked'].includes(t.state)
    )
    .map((t) => t.id)
  if (!ids.length) return []
  const changed = `FROM ${schedule} t WHERE t.id IN (SELECT value FROM json_each(?2)) AND t.held=?3`
  const params = [d.now, JSON.stringify(ids), Number(paused)]
  return [
    stmt(
      db,
      `UPDATE notices SET status='skipped',code='car_changed'
      WHERE status='pending' AND phase IN ('assign','swap','paused','resumed','ready','recorded') AND trip IN
      (SELECT t.id ${changed})`,
      ...params
    ),
    stmt(
      db,
      `INSERT INTO notices(key,trip,uid,phase,rev,status,due,created)
      SELECT 'car:'||t.id||':'||t.rev||':'||?4,t.id,t.uid,?5,t.rev,'pending',0,?1
      ${changed} AND (?3=1 OR t.deadline>?1)`,
      ...params,
      d.revision + 1,
      paused ? 'paused' : 'resumed'
    ),
  ]
}
