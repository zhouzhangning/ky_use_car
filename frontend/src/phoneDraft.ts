import type { BookingTime } from './bookingTime'

// Only bridge a user-initiated reauthorization in the same tab and user.
// The request ID protects against a second submission. It grants no access.
export type Draft = BookingTime & {
  purpose: string
  other?: boolean
  method?: 'company' | 'private' | 'other'
  privatePlate?: string
  token: string
}
const key = 'fleet-phone-application'
export function keepDraft(draft?: Draft, uid = 'scan-owner') {
  try {
    if (!draft?.start) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify({ draft, uid, until: Date.now() + 600000 }))
  } catch {
    // An embedded browser may disable storage.
  }
}
export function takeDraft(uid = 'scan-owner'): Draft | undefined {
  try {
    const saved = sessionStorage.getItem(key)
    if (!saved) return
    sessionStorage.removeItem(key)
    const { draft: d, until, uid: owner = 'scan-owner' } = JSON.parse(saved)
    const validTime = (s: string) =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) && Number.isFinite(Date.parse(s + 'Z'))
    if (
      owner === uid &&
      until > Date.now() &&
      validTime(d.start) &&
      validTime(d.end) &&
      typeof d.purpose === 'string' &&
      d.purpose.length <= 300 &&
      (d.method == null || ['company', 'private', 'other'].includes(d.method)) &&
      (d.privatePlate === undefined ||
        (typeof d.privatePlate === 'string' && d.privatePlate.length <= 24)) &&
      (d.other === undefined || typeof d.other === 'boolean') &&
      typeof d.immediate === 'boolean' &&
      (d.minutes === null || (Number.isInteger(d.minutes) && d.minutes > 0 && d.minutes <= 1440)) &&
      /^[a-f0-9]{32}$/.test(d.token)
    )
      return d
  } catch {
    return undefined
  }
}
