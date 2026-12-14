import { b as board } from './store'
import { dayShift, bump } from './format'
import { computed } from 'vue'
export const hour = (t: string) => Number(t.slice(0, 2)) + Number(t.slice(3, 5)) / 60
export const clockText = (n: number) => {
  const m = Math.round(n * 60)
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
}
export const rangeLabel = (a: number, b: number) =>
  clockText(a) +
  '–' +
  (b > 24 ? (b < 48 ? '次日 ' : '+' + Math.floor(b / 24) + '天 ') + clockText(b % 24) : clockText(b))
export const cars = () => board.cars.map(({ plate, id }, i) => ({ plate, i, id }))
type Span = NonNullable<typeof board.plan>[number]
// HR can inspect commitments made under an earlier policy. Never extend booking limits.
export const scheduleLast = computed(() => {
  const { first, last } = board.policy
  if (!board.user.hr) return last
  const max = dayShift(first, 89)
  let end = last
  for (const t of board.plan || []) {
    if (t.end.startsWith('9999-') || t.start.slice(0, 10) > max || t.end.slice(0, 10) <= end) continue
    const d = bump(t.end, -1).slice(0, 10)
    if (d > end) end = d > max ? max : d
  }
  return end
})
const indexed = computed(() => {
  const rows = new Map<number, Span[]>()
  for (const t of board.plan || []) {
    const id = t.car ?? 0
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(t)
  }
  for (const list of rows.values()) list.sort((x, y) => x.start.localeCompare(y.start))
  return rows
})
const records = (id: number) => indexed.value.get(id) || []
export function available(start: string, end: string) {
  return cars().filter(({ id }) => !records(id).some((t) => t.start < end && t.end > start))
}
type Gap = [number, number]
type Slot = [number, number, string, string, boolean?]
function freeParts(ts: Slot[], l: number, r: number) {
  const ranges: Gap[] = []
  let next = l
  for (const [a, b] of ts) {
    if (b <= next) continue
    if (a >= r) break
    if (a > next) ranges.push([next, Math.min(r, a)])
    next = Math.max(next, b)
  }
  if (next < r) ranges.push([next, r])
  return ranges
}
export function status(d: string, a = 0, b = 24, car = -1) {
  const today = board.policy.first,
    last = board.policy.last
  const left = d === today ? hour(board.now.slice(11)) : 0
  const past = d < today || a < left
  const valid = d >= today && d <= last && a < b
  const right = d === last ? 24 - 1 / 60 : 24
  const midnight = d + 'T00:00',
    nextDay = dayShift(d, 1) + 'T00:00'
  const begin = (t: Span) => (t.start < midnight ? 0 : hour(t.start.slice(11)))
  const stop = (s: string) => (s >= nextDay ? 24 : hour(s.slice(11)))
  const from = midnight.slice(0, 11) + clockText(a),
    to = bump(midnight, Math.round(b * 60))
  const rows = cars()
    .filter((x) => car === -1 || car === x.i)
    .map(({ plate, i, id }) => {
      const list = records(id)
      const times: Slot[] = list
        .filter((t) => t.start < nextDay && t.end > midnight)
        .map((t) => [
          begin(t),
          stop(t.end),
          t.name || '已派车',
          t.kind === 'service' ? 'service' : '',
          t.completed,
        ])
      const allGaps = valid ? freeParts(times, left, right) : []
      const visibleGaps = valid ? freeParts(times, Math.max(a, left), Math.min(b, right)) : []
      const free =
        valid && !past && to <= last + 'T23:59' && !list.some((t) => t.start < to && t.end > from)
      const next = allGaps
        .map(([x, y]) => [Math.max(x, a), y])
        .find(([x, y]) => y - x >= b - a - 0.00001)?.[0]
      const down = times.some((t) => t[3] === 'service' && !t[4] && t[0] < b && t[1] > a)
      return { plate, i, id, times, allGaps, visibleGaps, free, next, down }
    })
  const extras = records(0).filter((t) => t.start < nextDay && t.end > midnight)
  const readOnly =
    board.user.hr &&
    d > last &&
    d <= scheduleLast.value &&
    (extras.length > 0 ||
      rows.some((r) =>
        records(r.id).some((t) => !t.end.startsWith('9999-') && t.start < nextDay && t.end > midnight)
      ))
  const info = (t: Span) => [d, begin(t), stop(t.end), t.name, t.kind === 'private' ? '自用车' : '其它']
  const wait = extras.filter((t) => t.kind === 'pending').map(info)
  const noncar = extras.filter((t) => t.kind !== 'pending').map(info)
  const candidates = rows.flatMap((r) => (r.next == null ? [] : [r.next])).sort((j, k) => j - k)
  return {
    d,
    rows,
    wait,
    noncar,
    past,
    elapsed: b <= left,
    valid,
    readOnly,
    n: rows.filter((r) => r.free).length,
    full: valid && rows.length > 0 && rows.every((x) => x.allGaps.length === 0),
    any: rows.some((x) => x.visibleGaps.length > 0),
    next: candidates[0],
  }
}
export function pct(a: number, b: number, [min, max]: number[]) {
  return {
    left: Math.max(0, ((Math.min(a, max) - min) * 100) / (max - min)) + '%',
    width: (Math.max(0, Math.min(max, b) - Math.max(a, min)) * 100) / (max - min) + '%',
  }
}
export function limits(mode: string, exact: number[]) {
  return mode === 'am' ? [8, 12] : mode === 'pm' ? [13, 18] : mode === 'exact' ? exact : [0, 24]
}
export function verdict(m: string, res: ReturnType<typeof status>) {
  if (!res.valid) return ''
  if (!res.rows.length) return '无车辆'
  if (res.elapsed) return '已过'
  if (res.full) return res.d === board.policy.first ? '余时满' : '全天满'
  if (m === 'all') return res.rows.every((r) => !r.times.length) ? '全空' : '有空'
  if (m === 'exact' && res.past) return '已过'
  if (!res.any) return m === 'am' ? '上午满' : m === 'pm' ? '下午满' : '段内满'
  return res.n ? '余' + res.n : '有空档'
}
