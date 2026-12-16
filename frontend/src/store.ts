import { requestId } from './mobile'
import { reactive, ref, shallowRef } from 'vue'
import { ElMessage } from 'element-plus'
import { takeDraft, type Draft } from './phoneDraft'
import { api, config, route, identity, reconnect } from './api'
import type { Board, Config, Trip, Tab, DialogType, CommandData, Alert } from './types'
import { message, ongoing } from './format'
import { initialTime, syncTime } from './bookingTime'
const cloud = import.meta.env.MODE === 'cloud'
const phone = import.meta.env.MODE === 'phone' || cloud
export const state = reactive({
  tab: 'apply' as Tab,
  focus: '',
  busy: false,
  loading: false,
  refreshing: false,
  idle: false,
  warning: '',
  ready: false,
  calendar: false,
  month: false,
})
export const cfg = shallowRef<Config>()
export const b = reactive({} as Board)
export const popup = shallowRef<{ type: DialogType; trip?: Trip; id?: number }>()
export const draft = ref<Draft>({ ...initialTime(''), purpose: '', token: '' })
let generation = 0
export const show = (type: DialogType, trip?: Trip, id?: number) => {
  popup.value = { type, trip, id }
}
export const fail = (e: unknown) => ElMessage.error(message(e))
export async function start() {
  let c = await config()
  if (phone && (!c.ding?.scan || (!cloud && !c.ding.test) || c.service !== 'fleet-java-scan'))
    throw new Error('请检查用车服务配置。')
  if (c.ding && !c.ding.scan) {
    // Re-check the active DingTalk account on every launch, even in a reused webview.
    cfg.value = { ...c, user: null }
    if (c.mode !== 'demo' && sessionStorage.getItem('fleet-explicit-logout')) return
    const org = new URLSearchParams(location.search).get('corpid')
    if (org && org !== c.ding.corpId) throw new Error('请切换到正确的钉钉组织后再打开用车申请Plus。')
    if (c.mode !== 'demo' && !/DingTalk/i.test(navigator.userAgent))
      throw new Error('请从所属组织的钉钉工作台打开用车申请Plus。')
    let timer = 0
    let code: string
    if (c.mode === 'demo') {
      code = 'fake-' + identity + '-' + requestId()
    } else
      try {
        const bridge = await import('./dingBridge')
        code = await Promise.race([
          bridge.authorize(c.ding.corpId, c.ding.clientId),
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(reject, 12000)
          }),
        ])
        if (!code) throw new Error()
      } catch {
        throw new Error('没有取得钉钉授权，请检查网络、应用可见范围和客户端版本。')
      } finally {
        clearTimeout(timer)
      }
    await api('dingtalk/login', { corpId: c.ding.corpId, code })
    c = await config()
    if (!c.user) throw new Error('未能建立登录会话，请重试。')
  }
  // The same tab can reconnect with another account's cookie. Clear in-memory
  // state as well as checking the owner of any saved draft below.
  if (b.user && b.user.id !== c.user?.id) {
    generation++
    state.loading = false
    state.ready = false
    state.focus = state.warning = ''
    state.calendar = state.month = false
    popup.value = undefined
    draft.value = { ...initialTime(''), purpose: '', token: '' }
    for (const key of Object.keys(b)) Reflect.deleteProperty(b, key)
  }
  cfg.value = c
  if (!c.user) return
  state.tab = c.user.hr && (!phone || cloud) ? 'desk' : 'apply'
  if (c.mode === 'demo') {
    if (route === '#rules') state.tab = 'cars'
    if (route === '#return') state.tab = 'mine'
  }
  const saved = phone ? takeDraft(c.user.id) : undefined
  if (saved) {
    if (cloud && !saved.method) {
      saved.method = 'company'
      saved.token = requestId()
    }
    draft.value = saved
    state.tab = 'apply'
  }
  await load()
  if (phone && !saved && c.mode !== 'demo') {
    const inHand = b.mine.some(
      (t) => ['out', 'late'].includes(t.state) || (t.state === 'booked' && t.start <= b.now)
    )
    if (cloud && c.user.hr) {
      if (window.innerWidth < 900 && inHand) await navigate('mine')
    } else if (b.mine.some(ongoing)) state.tab = 'mine'
  }
  if (c.mode === 'demo') {
    if (route === '#calendar') state.calendar = true
    if (route === '#rules') show('policy')
  }
}
export function initDraft() {
  draft.value = {
    ...initialTime(b.now),
    purpose: '',
    other: false,
    method: 'company',
    token: requestId(),
  }
}
const personal = (tab: Tab) => cloud && (tab === 'apply' || tab === 'mine')
export async function load(tab: Tab = state.tab) {
  const id = ++generation
  state.loading = true
  try {
    await readBoard(tab, id)
  } finally {
    if (id === generation) state.loading = false
  }
}
async function readBoard(tab: Tab, id: number) {
  const next = await api<Board>(
    'board?day=' +
      encodeURIComponent(state.focus) +
      (cloud ? '&current=1' : '') +
      (cloud && tab === 'cars' ? '&management=1' : personal(tab) ? '&scope=personal' : '')
  )
  if (id !== generation) return
  if (next.user.id !== cfg.value?.user?.id) {
    if (phone) {
      reconnect.value = true
      throw new Error('登录状态已变化，请重新连接。')
    }
    location.reload()
    return
  }
  if (personal(tab)) {
    next.user = { ...next.user, hr: false }
    Object.assign(next, { active: [], issues: [], recent: [], retired: [], windows: [], leads: [] })
  } else if (cloud && !next.user.hr) throw new Error('HR 权限已变化，请重新登录。')
  state.tab = tab
  Object.assign(b, next)
  if (!draft.value.start) initDraft()
  else syncTime(draft.value, b.now)
  const selectedDay = draft.value.start.slice(0, 10)
  if (
    state.tab === 'apply' &&
    selectedDay !== b.day &&
    (b.approvalRequired || selectedDay >= b.policy.first) &&
    selectedDay <= b.policy.last &&
    state.focus !== selectedDay
  ) {
    state.focus = selectedDay
    await load()
    return
  }
  state.warning = ''
  state.ready = true
}
export async function refresh() {
  if (
    !state.ready ||
    state.busy ||
    state.loading ||
    state.refreshing ||
    (phone && (document.hidden || reconnect.value))
  )
    return
  state.refreshing = true
  try {
    if (document.hidden || popup.value || state.tab === 'log' || state.month || state.calendar) {
      const n = generation
      const items = await api<Alert[]>(personal(state.tab) ? 'reminders?scope=personal' : 'reminders')
      if (n === generation) b.reminders = items
    } else await load()
  } catch {
    state.warning = '网络连接异常，请刷新后核对还车时间和最新状态。'
  } finally {
    state.refreshing = false
  }
}
export async function navigate(tab: Tab) {
  popup.value = undefined
  state.month = state.calendar = false
  state.focus = tab === 'apply' && !draft.value.immediate ? draft.value.start.slice(0, 10) : ''
  await load(tab)
  scrollTo(0, 0)
}
export async function focus(day: string) {
  state.focus = day
  await load()
}
export async function submit(action: string, values: CommandData, token: string) {
  if (state.busy) return
  state.busy = true
  try {
    const result = await api<{ oa?: string }>('commands', {
      ...values,
      action,
      token,
      ...(personal(state.tab) ? { scope: 'personal' } : {}),
    })
    popup.value = undefined
    if (action === 'apply') {
      state.tab = 'mine'
      state.focus = ''
      initDraft()
      scrollTo(0, 0)
    }
    if (action === 'advance' && draft.value.immediate) state.focus = ''
    try {
      await load()
    } catch {
      state.warning = '操作已保存，刷新后查看最新结果。'
    }
    if (action === 'remind') ElMessage.success('提醒已加入钉钉通知队列')
    else if (action === 'extend' && !state.warning) {
      const trip = b.mine.find((t) => t.id === values.id)
      if (trip) ElMessage.success(trip.requested ? '已提交，等待 HR 处理' : '已办理，请核对最新归还时间')
    } else if (action === 'apply' && b.approvalRequired && !b.directApproval) {
      if (result.oa === 'failed') ElMessage.error('钉钉审批发起失败，请联系管理员。')
      else if (result.oa === 'uncertain') ElMessage.warning('审批回执待核实，请勿重复提交。')
      else ElMessage.success(result.oa === 'review' ? '已提交钉钉审批' : '请在我的用车查看审批进度')
    } else ElMessage.success(action === 'apply' ? '已提交申请' : '已办理，记录已更新。')
  } finally {
    state.busy = false
  }
}
