import type { Trip } from './types'
export const time = (s: string) => s.slice(11, 16)
export const full = (s?: string | null) => (s ? s.slice(5, 16).replace('T', ' ') : '—')
export const dayShift = (d: string, n: number) =>
  new Date(Date.parse(d + 'T00:00Z') + n * 86400000).toISOString().slice(0, 10)
export const bump = (s: string, n: number) =>
  new Date(Date.parse(s + 'Z') + n * 60000).toISOString().slice(0, 16)
export const indexOfDay = (a: string, b: string) =>
  Math.round((Date.parse(a) - Date.parse(b)) / 86400000)
export const shortDate = (d: string) => Number(d.slice(5, 7)) + ' 月 ' + Number(d.slice(8, 10)) + ' 日'
export const dayName = (d: string) =>
  shortDate(d) + ' 周' + '日一二三四五六'[new Date(d + 'T00:00Z').getUTCDay()]
export const labelWindow = (key: string) => (key === 'month' ? '1 个月' : key + ' 天')
export const num = (n: number) => 'YC' + String(n).padStart(5, '0')
export const ongoing = (t: Trip) =>
  [
    'approving',
    'confirming',
    'sendfailed',
    'pending',
    'booked',
    'blocked',
    'out',
    'late',
    'returning',
  ].includes(t.state)
export function range(t: Trip, now?: string) {
  const date = t.start.slice(0, 10),
    today = now?.slice(0, 10)
  if (t.retro)
    return (
      t.start.replace('T', ' ') +
      ' – ' +
      (date === t.end.slice(0, 10) ? time(t.end) : t.end.replace('T', ' '))
    )
  if (date !== t.end.slice(0, 10)) return full(t.start) + ' – ' + full(t.end)
  const label =
    today === date
      ? '今天'
      : today && date === dayShift(today, 1)
        ? '明天'
        : date.slice(5).replace('-', '/')
  return label + ' ' + time(t.start) + ' – ' + time(t.end)
}
const tones: Record<string, string> = {
  approving: 'blue',
  confirming: 'amber',
  sendfailed: 'red',
  pending: 'amber',
  returning: 'amber',
  late: 'red',
  blocked: 'amber',
  预约用车中: 'ink',
  线下借出: 'ink',
  等待交接: 'amber',
  超时待收车: 'red',
  待收车: 'amber',
  booked: 'blue',
  out: 'ink',
  done: 'busy',
  declined: 'red',
  在库: 'green',
  停用: 'red',
  待验收: 'amber',
  用车中: 'ink',
  待取车: 'blue',
  逾期未还: 'red',
}
export const tone = (s: string) => tones[s] || ''
export const verbs: Record<string, string> = {
  loan: '登记线下借车',
  reloan: '修改线下借车',
  release: '结束线下借车',
  maintenance: '保养计划',
  retire: '删除车辆',
  restore: '恢复车辆',
  feedback: '员工确认还车',
  archive: '同意并留档',
  filingcheck: '留档待核实',
  filingclear: '解除冲突，恢复留档',
  void: '作废留档',
  remind: '提醒还车',
  oaapproved: '审批同步',
  oarefused: '审批同步',
  oarevoked: '审批同步',
  apply: '提交申请',
  assign: '派车',
  swap: '改派',
  decline: '无法派车',
  cancel: '取消',
  move: '改期',
  pickup: '确认取车',
  return: '提交还车',
  receive: '确认收车',
  available: '可交接',
  missed: '核实交接',
  defer: '暂停交接',
  extend: '申请延期',
  grant: '同意延期',
  deny: '拒绝延期',
  adjust: '调整归还时间',
  accept: '验收还车',
  reject: '退回还车',
  issue: '上报异常',
  resolve: '解除异常',
  hold: '确认停用',
  dismiss: '异常单关闭',
  add: '新增车辆',
  advance: '推进演示时间',
  policy: '修改用车规则',
  export: '导出台账',
}
export const message = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请刷新后核对。')
