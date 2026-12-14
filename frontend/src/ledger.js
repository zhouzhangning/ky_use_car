export const shift = (d, i) =>
  new Date(Date.parse(d + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10)
export const delta = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
export function byMonth(d, n) {
  const m = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1 + n, 1))
    .toISOString()
    .slice(0, 7)
  const max = Number(shift(shift(m + '-01', 31).slice(0, 7) + '-01', -1).slice(-2))
  return m + '-' + String(Math.min(max, Number(d.slice(-2)))).padStart(2, '0')
}
export const metrics = (rows, width) => {
  const lanes = Array(width).fill(0),
    people = new Set(),
    days = new Set()
  for (const r of rows) {
    lanes[r.lane] += r.n
    people.add(r.who)
    days.add(r.d)
  }
  const total = lanes.reduce((n, x) => n + x, 0)
  return {
    lanes,
    total,
    people: people.size,
    days: days.size,
    counts: [total - lanes.at(-2) - lanes.at(-1), lanes.at(-2), lanes.at(-1)],
  }
}
export function periods(a, b, unit, rows, width) {
  const out = [],
    map = new Map()
  for (let cur = a; cur <= b;) {
    const stop =
      unit === 'd'
        ? cur
        : unit === 'w'
          ? shift(cur, (7 - new Date(cur + 'T00:00:00Z').getUTCDay()) % 7)
          : shift(byMonth(cur.slice(0, 7) + '-01', 1), -1)
    const to = stop > b ? b : stop
    const part = { from: cur, to, items: [] }
    for (let d = cur; d <= to; d = shift(d, 1)) map.set(d, part)
    out.push(part)
    cur = shift(to, 1)
  }
  for (const z of rows) map.get(z.d)?.items.push(z)
  return out.map((o) => ({ ...o, ...metrics(o.items, width) }))
}
