import { stmt } from './common.mjs'

// Only the original submission time matters. A normal reservation never turns into a backfill.
// Preserve whether the reported return was an estimate, even if approval takes longer.
const retroKind = `(SELECT CASE WHEN e.happened>=t.end THEN 'returned' ELSE 'using' END
  FROM events e WHERE e.trip=t.id AND e.action='apply' AND e.happened>t.start LIMIT 1)`
export const retro = `${retroKind} IS NOT NULL`

// The earliest possible handover is not proof of pickup. Keep the signed start intact.
// Legacy pickups and HR-verified backfills already have a physical departure.
export const occupiedFrom = `coalesce(t.picked, (SELECT e.happened FROM events e
  WHERE e.trip=t.id AND e.action IN ('assign','swap','available') AND e.happened>t.start
  ORDER BY e.seq DESC LIMIT 1),t.start)`

// Project current constraints once for the board, reports, commands and both delivery paths.
// Only confirmed incidents count. A hold during a trip does not prove that keys stayed with HR.
const incidents = `FROM issues i LEFT JOIN review_flags f ON f.id=i.id
  WHERE i.car=t.car AND i.closed IS NULL AND (i.plannedEnd IS NULL OR
    (i.opened<=?1 AND (i.plannedEnd<=?1 OR t.start<i.plannedEnd))) AND (f.id IS NULL OR f.confirmed IS NOT NULL)`
export const schedule = `(SELECT t.*,${retroKind} AS retro,
  CASE WHEN t.state IN ('booked','out','returning') THEN EXISTS(SELECT 1 ${incidents}) ELSE 0 END AS held,
  CASE WHEN t.state IN ('booked','out')
    THEN EXISTS(SELECT 1 ${incidents} AND i.plannedEnd IS NOT NULL) ELSE 0 END AS maintenance,
  CASE WHEN t.state='booked' THEN CASE
    WHEN EXISTS(SELECT 1 FROM events e WHERE e.trip=t.id AND e.action='missed') THEN 'missed'
    WHEN t.waiting THEN 'waiting'
    WHEN EXISTS(SELECT 1 ${incidents} AND (coalesce(f.confirmed,i.opened)<t.start
      OR EXISTS(SELECT 1 FROM events e WHERE e.trip=t.id AND e.action='defer' AND e.result=i.id)))
      THEN 'paused'
  END END AS barrier FROM schedule7 t)`

// The outer row is a non-fleet trip. A closed handover is half-open, but
// a driver who still has the car must account for the current minute.
const activeOverlap = (filing) =>
  `t.deadline>${filing}.start OR (t.start<=?1 AND t.barrier IS NULL AND ${filing}.start<=?1)`
export const filingOverlap = (activeOnly = false) => `EXISTS(
  SELECT 1 FROM ${schedule} t WHERE t.uid=trips.uid AND t.method='company'
    AND t.state IN ('booked','out','returning'${activeOnly ? '' : ",'done'"})
    AND ${occupiedFrom}<trips.end AND
    CASE WHEN t.state='done' THEN t.finished>trips.start
         ELSE ${activeOverlap('trips')} END)`

// An early approval can become provisional as time passes. Start with the
// open vehicles, not the entire archive. No timer writes or extra status.
export const unsettledFilings = `SELECT f.id FROM ${schedule} t CROSS JOIN trips f ON f.uid=t.uid
  WHERE t.method='company' AND t.state IN ('booked','out','returning') AND t.start<=?1
    AND f.state='done' AND f.method<>'company' AND f.end>${occupiedFrom}
    AND (${activeOverlap('f')})`

// ?1 is always the same clock sample. Reports filter this value before applying the row cap.
export const lifecycle = `CASE
  WHEN t.method<>'company' AND t.state='done' AND t.id IN (${unsettledFilings}) THEN 'pending'
  WHEN t.state='pending' AND t.method='company' AND t.end<=?1 AND t.retro IS NULL THEN 'expired'
  WHEN t.state='pending' AND a.status<>'approved' THEN
    CASE WHEN a.status='failed' THEN 'sendfailed'
         WHEN a.status='uncertain' OR a.error IS NOT NULL THEN 'confirming'
         ELSE 'approving' END
  WHEN t.state='booked' AND t.start<=?1 AND t.barrier IS NOT NULL THEN 'blocked'
  WHEN t.state='out' OR (t.state='booked' AND t.start<=?1) THEN
    CASE WHEN t.deadline<?1 THEN 'late' ELSE 'out' END
  ELSE t.state END`

// The command's unique events.seq guards this snapshot. Only exceptional handovers
// need a durable fact. No cron writes, and no dependency on notification delivery.
export function handover(db, d, source, action, issue) {
  const { now, revision } = d
  const holding = action === 'issue' || action === 'hold'
  const affected = d.trips.filter(
    (t) =>
      t.state === 'blocked' &&
      t.barrier !== 'missed' &&
      (t.car === source.car || (action !== 'swap' && t.uid === source.uid)) &&
      t.id !== source.id
  )
  if (!affected.length) return []
  const changes = []
  const record = affected.filter((t) => (holding ? t.end > now : t.end <= now))
  if (record.length) {
    changes.push(
      stmt(
        db,
        `INSERT INTO events(seq,happened,actor,action,detail,trip,uid,token,fingerprint,result)
      SELECT ? + row_number() OVER (ORDER BY id),?,'系统',?,?,id,'system',lower(hex(randomblob(16))),'',coalesce(?,id)
      FROM trips WHERE id IN (SELECT value FROM json_each(?))`,
        revision + 1,
        now,
        holding ? 'defer' : 'missed',
        holding ? '等待交接期间车辆停用' : '预约时段内未能交接，待 HR 核实未领车',
        holding ? issue : null,
        JSON.stringify(record.map((t) => t.id))
      )
    )
  }
  if (!holding && affected.some((t) => t.end > now)) {
    // Recheck after the write: another car, the same person or a second hold can still block.
    const released = `FROM ${schedule} t WHERE t.id IN (SELECT value FROM json_each(?2))
      AND t.state='booked' AND t.barrier IS NULL AND NOT t.held AND t.deadline>?1`
    const ids = JSON.stringify(affected.map((t) => t.id))
    changes.push(
      stmt(
        db,
        `INSERT INTO events(seq,happened,actor,action,detail,trip,uid,token,fingerprint,result)
       SELECT ?3+row_number() OVER (ORDER BY t.id),?1,'系统','available','等待结束，可办理交接',
       t.id,'system',lower(hex(randomblob(16))),'',t.id ${released} AND t.start<?1`,
        now,
        ids,
        revision + 1 + record.length
      )
    )
    // A hold release already queues a current-car notice.
    if (action !== 'resolve')
      changes.push(
        stmt(
          db,
          `INSERT OR IGNORE INTO notices(key,trip,uid,phase,rev,status,due,created)
      SELECT 'ready:'||t.id||':'||t.rev,t.id,t.uid,'ready',t.rev,'pending',0,?1
      ${released}
      AND NOT EXISTS(SELECT 1 FROM notices n WHERE n.status='pending' AND n.trip=t.id
        AND n.rev=t.rev AND n.phase IN ('resumed','swap','assign'))`,
          now,
          ids
        )
      )
  }
  return changes
}
