import { check, number, stmt } from './common.mjs'
import { unsettledFilings } from './schedule.mjs'

// The report cap applies only to the raw export. The wall reads day/person/car counts.
// An event watermark prevents mixing a newer receipt with an earlier summary.
export async function statistics(db, q, now, detail = false) {
  const from = q.get('from'),
    to = q.get('to')
  const valid = (s) =>
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  check(
    valid(from) &&
      valid(to) &&
      from <= to &&
      to < now.slice(0, 10) &&
      Date.parse(to) - Date.parse(from) < 366 * 86400000,
    '请选择截至昨日、最长 366 天的区间。'
  )
  const args = [now, from + 'T00:00', to + 'T23:59']
  let where = ` FROM trips t WHERE t.state='done' AND t.start BETWEEN ?2 AND ?3
    AND (t.car IS NOT NULL OR (t.method<>'company' AND t.id NOT IN (${unsettledFilings})))`
  if (detail) {
    for (const key of ['uid', 'method', 'car']) {
      if (!q.get(key)) continue
      where += ' AND t.' + key + '=?'
      args.push(key === 'car' ? number(q.get(key)) : q.get(key))
    }
    args.push((number(q.get('page')) - 1) * 9)
  }
  const sql = detail
    ? 'SELECT t.id,t.uid,t.method,t.car,t.start,t.end' +
      where +
      ' ORDER BY t.start DESC,t.id DESC LIMIT 9 OFFSET ?'
    : 'SELECT substr(t.start,1,10) d,t.uid,t.method,t.car,max(t.person) person,count(*) n' +
      where +
      ' GROUP BY d,t.uid,t.method,t.car ORDER BY d DESC,t.uid,t.car LIMIT 10001'
  const [clock, rows, cars] = await db.batch([
    stmt(db, 'SELECT coalesce(max(seq),0) version FROM events'),
    stmt(db, sql, ...args),
    stmt(db, detail ? 'SELECT 1 WHERE 0' : 'SELECT id,plate,retired FROM cars ORDER BY id'),
  ])
  const version = clock.results[0].version
  if (detail) check(String(version) === q.get('version'), '记录有更新，请刷新历史统计。', 409)
  check(rows.results.length <= 10000, '统计结果过多，请缩短日期区间。', 422)
  return { version, rows: rows.results, cars: cars.results }
}
