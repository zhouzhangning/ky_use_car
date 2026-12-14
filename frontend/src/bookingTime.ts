import { bump, dayShift, indexOfDay, shortDate } from './format'
import type { CommandData } from './types'

export interface BookingTime {
  start: string
  end: string
  immediate: boolean
  // null means that the employee specified a fixed return time.
  minutes: number | null
}

export function initialTime(now: string): BookingTime {
  return { start: now, end: now ? bump(now, 60) : '', immediate: true, minutes: 60 }
}

export function syncTime(t: BookingTime, now: string) {
  if (!t.immediate) return
  t.start = now
  if (t.minutes !== null) t.end = bump(now, t.minutes)
}

export function chooseStart(t: BookingTime, value: string, immediate = false) {
  const shift = indexOfDay(value.slice(0, 10), t.start.slice(0, 10))
  t.start = value
  t.immediate = immediate
  if (t.minutes !== null) t.end = bump(value, t.minutes)
  else if (shift) t.end = dayShift(t.end.slice(0, 10), shift) + t.end.slice(10)
}

export function chooseDuration(t: BookingTime, minutes: number) {
  t.minutes = minutes
  t.end = bump(t.start, minutes)
}

export function timeProblem(t: BookingTime, now: string, last: string, allowPast = false) {
  if (!allowPast && !t.immediate && t.start < now) return '出发时间已过，请选“现在出发”或调整时间。'
  if (t.end <= t.start) return '预计返回需晚于出发。'
  if (t.end.slice(0, 10) > last) return '最晚可在 ' + shortDate(last) + ' 23:59 返回，请调整时间。'
  return ''
}

export function timeCaption(t: BookingTime) {
  const days = indexOfDay(t.end.slice(0, 10), t.start.slice(0, 10))
  const mins = (Date.parse(t.end + 'Z') - Date.parse(t.start + 'Z')) / 60000
  if (mins <= 0) return ''
  const label = days === 0 ? '' : days === 1 ? '次日返回 · ' : shortDate(t.end.slice(0, 10)) + ' 返回 · '
  const hours = Math.floor(mins / 60)
  return label + (hours ? hours + ' 小时' : '') + (mins % 60 ? ' ' + (mins % 60) + ' 分钟' : '')
}

// A minute tick must never change the payload of the same request after a network timeout.
export function application(t: BookingTime, purpose: string): CommandData {
  const start = t.immediate ? 'now' : t.start
  if (t.immediate && t.minutes !== null)
    return { start, durationMinutes: t.minutes, purpose: purpose.trim() }
  return { start, end: t.end, purpose: purpose.trim() }
}
