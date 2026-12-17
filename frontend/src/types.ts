export interface Actor {
  id: string
  name: string
  hr: boolean
  admin?: boolean
  needsReviewer?: boolean
  rev: number
}
export interface Config {
  service: string
  mode: 'demo' | 'production'
  user: Actor | null
  accounts: Record<string, string>
  csrf: string
  ding: {
    corpId: string
    clientId: string
    test: boolean
    scan: boolean
    automatic?: boolean
    workbench?: boolean
  } | null
}
export interface Trip {
  filingReview?: boolean
  method?: 'company' | 'private' | 'other'
  feedback?: string
  reminded?: string
  slotStart?: string
  retro?: 'using' | 'returned' | null
  originalEnd?: string
  held?: number
  verifyKeys?: boolean
  requested?: string | null
  extensionConflict?: string
  direct?: boolean
  identityBlocked?: number
  oa?: string | null
  oaNumber?: string | null
  id: number
  rev: number
  state: string
  label: string
  person: string
  purpose: string
  start: string
  end: string
  car: number | null
  plate: string | null
  manager: string | null
  validator: string | null
  note: string
  finished: string | null
  picked: string | null
  checked: string | null
  delay: number | null
}
export interface Slot {
  id: number | null
  person: string | null
  start: string
  end: string
  state: string
}
export interface Car {
  retired?: string
  id: number
  plate: string
  status: string
  slots: Slot[]
  alerts: string[]
}
export interface Incident {
  car: number
  plannedEnd?: string
  verifyKeys?: boolean
  needsReview?: boolean
  id: number
  plate: string
  kind: string
  detail: string
  reporter: string
  opened: string
  closed: string | null
  resolution: string
  resolver: string
}
export interface Entry {
  seq: number
  happened: string
  actor: string
  action: string
  detail: string
  trip: number | null
}
export interface Policy {
  maxAdvance?: number
  used?: number
  first: string
  last: string
  rev: number
  horizon: string
  lead: number
  label: string
}
export interface Alert {
  held?: boolean
  id: number
  rev: number
  phase: string
  minutes: number
  end: string
  plate: string
  mine: boolean
  person: string | null
}
export interface Board {
  loans?: {
    id: number
    rev: number
    car: number
    start: string
    end: string
    note: string
    manager: string
  }[]
  retired?: { id: number; plate: string; retired: string }[]
  plan?: {
    kind: string
    car: number | null
    name?: string
    start: string
    end: string
    completed?: boolean
  }[]
  approvalRequired?: boolean
  directApproval?: boolean
  workNotices?: boolean
  now: string
  day: string
  revision: number
  policy: Policy
  user: Actor
  cars: Car[]
  historicalCars?: Car[]
  mine: Trip[]
  reminders: Alert[]
  labels: Record<string, string>
  kinds: string[]
  active: Trip[]
  issues: Incident[]
  recent: Entry[]
  windows: string[]
  leads: number[]
}
export interface Choice {
  holdSince?: string
  held?: boolean
  id: number
  plate: string
  reason: string
}
export interface Month {
  days: { day: string; trips: number; pending: number; paused: number; loans?: number }[]
  offset: number
}
export interface Report {
  archived?: number
  approvalOnly?: number
  asOf?: string
  reservations?: number
  unused?: number
  total: number
  page: number
  pages: number
  late: number
  signature: string
  counts: Record<string, number>
  rows: Trip[]
  summary: {
    vehicle: string
    reservations?: number
    unused?: number
    completed: number
    count: number
    late: number
  }[]
}
export type Tab = 'desk' | 'apply' | 'cars' | 'mine' | 'log'
export type CommandData = Record<string, string | number>
export type DialogType =
  | 'loan'
  | 'reloan'
  | 'release'
  | 'vehicle'
  | 'remind'
  | 'feedback'
  | 'archive'
  | 'void'
  | 'retire'
  | 'restore'
  | 'maintenance'
  | 'policy'
  | 'advance'
  | 'add'
  | 'issue'
  | 'resolve'
  | 'hold'
  | 'assign'
  | 'swap'
  | 'cancel'
  | 'decline'
  | 'move'
  | 'receive'
  | 'grant'
  | 'deny'
  | 'adjust'
  | 'extend'
  | 'return'
  | 'accept'
  | 'reject'
  | 'pickup'
  | 'history'
  | 'alerts'
