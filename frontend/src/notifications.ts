import { ref } from 'vue'
import { b, cfg } from './store'
import type { Alert } from './types'
import { full } from './format'
const windows = new Map<number, Notification>()
const preference = () => 'fleet5:' + cfg.value?.mode + ':' + b.user.id
export const enabled = ref(false)
export const supported = () => Boolean(window.isSecureContext && window.Notification)
export function dueText(item: Alert) {
  if (item.minutes > 0) return '距还车还有 ' + item.minutes + ' 分钟'
  if (!item.minutes) return '已到还车时间'
  const n = -item.minutes
  return (
    '超时待收车 · ' + (n >= 60 ? Math.floor(n / 60) + ' 小时 ' : '') + (n % 60 ? (n % 60) + ' 分钟' : '')
  )
}
export async function toggle() {
  if (!supported()) throw new Error('此浏览器不支持系统通知。可以使用日历文件。')
  if (enabled.value) localStorage.removeItem(preference())
  else {
    if ((await Notification.requestPermission()) !== 'granted')
      throw new Error('尚未取得通知权限，站内提醒继续生效。')
    localStorage.setItem(preference(), 'on')
  }
  notify(b.reminders)
}
export function notify(items: Alert[]) {
  document.title = items.length ? '(' + items.length + ') 还车提醒 · 用车申请Plus' : '用车申请Plus'
  try {
    enabled.value =
      supported() && Notification.permission === 'granted' && localStorage.getItem(preference()) === 'on'
    for (const [id, win] of windows) {
      if (!enabled.value || !items.some((r) => r.id === id)) {
        win.close()
        windows.delete(id)
      }
    }
    if (!enabled.value) return
    for (const r of items) {
      const key = preference() + ':' + r.id
      const label = r.end + ':' + (r.phase === 'soon' ? 'soon' : 'due')
      if (localStorage.getItem(key) === label) continue
      const win = new Notification(r.mine ? '用车申请Plus · 还车提醒' : '用车申请Plus · 调度提醒', {
        tag: key,
        body:
          dueText(r) +
          '，应还时间 ' +
          full(r.end) +
          (r.held && !b.user.hr ? '。车辆停用中，请勿驾驶，请联系 HR 安排收车。' : ''),
      })
      win.onclick = () => {
        window.focus()
        win.close()
      }
      windows.set(r.id, win)
      localStorage.setItem(key, label)
    }
  } catch {
    enabled.value = false
  }
}
