export interface Recipient {
  id: string
  rev: number
  name: string
  department: number
}
export interface Person extends Recipient {
  hr: boolean
  active: boolean
  admin: boolean
  primary?: boolean
  needsSync?: boolean
  checked: number
  issue: string
  approval: string
}
export interface PeoplePage {
  people: Person[]
  more: boolean
  canAssignAdmins: boolean
  copyCount?: number
}
export interface CopyChange {
  scope: 'hr'
  version: string
  add: { id: string; rev: number }[]
  remove: string[]
  clear: number
}
export const personLabel = (p: Recipient) =>
  p.name + '（部门 ' + p.department + ' · ' + p.id.slice(0, 8) + '）'
