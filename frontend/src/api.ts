import { ref } from 'vue'
import { phoneTransport } from './phoneSession'
import type { Board, CommandData, Config } from './types'
const phone = import.meta.env.MODE === 'phone' || import.meta.env.MODE === 'cloud'
const request = phone ? phoneTransport() : window.fetch.bind(window)
export const reconnect = ref(false)
export const expiredRead = ref(false)
export const inDingTalk = import.meta.env.MODE === 'cloud' && /DingTalk/i.test(navigator.userAgent)
export class LoginDenied extends Error {}
export const reconnectMessage = ref('')
const key = 'fleet5-user'
const routes: Record<string, string> = {
  '#hr': 'zhou',
  '#staff': 'lin',
  '#rules': 'zhou',
  '#calendar': 'lin',
  '#return': 'li',
}
export const route = location.hash
export const identity = phone ? 'lin' : routes[route] || sessionStorage.getItem(key) || 'lin'
let csrf = ''
let demo = false
let sessionReady = false
export function switchUser(id: string) {
  sessionStorage.setItem(key, id)
  location.reload()
}
export async function config(login?: CommandData) {
  const cfg = await api<Config & { initialBoard?: Board }>(login ? 'dingtalk/login' : 'config', login)
  csrf = cfg.csrf
  demo = cfg.mode === 'demo'
  if (demo && !sessionReady) {
    sessionReady = true
    sessionStorage.setItem(key, identity)
    if (routes[route]) history.replaceState(null, '', location.pathname)
    window.addEventListener('hashchange', () => {
      if (routes[location.hash]) location.reload()
    })
  }
  return cfg
}
async function response(path: string, data?: CommandData) {
  const headers: Record<string, string> = demo ? { 'X-Demo-User': identity } : {}
  if (import.meta.env.MODE === 'cloud' && (path === 'config' || path === 'dingtalk/login')) {
    headers['X-Fleet-Initial'] = 'current'
    if (inDingTalk) headers['X-Fleet-Entry'] = 'dingtalk'
  }
  if (data) {
    headers['Content-Type'] = 'application/json'
    headers['X-CSRF-TOKEN'] = csrf
  }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 25000)
  let res: Response
  try {
    res = await request('/api/v1/' + path, {
      signal: controller.signal,
      headers,
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
      cache: 'no-store',
    })
  } catch {
    throw new Error(
      path === 'commands'
        ? '网络中断，未确认办理结果。请恢复网络后查看记录，或原样重试。'
        : '暂时连接不上用车服务，请检查手机网络后重试。'
    )
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    const error = await res.json().catch(() => ({}))
    if (path === 'dingtalk/login' && res.status === 403)
      throw new LoginDenied(error.error || '当前账号不能进入用车系统。')
    if (
      (res.status === 401 && !path.endsWith('login')) ||
      (res.status === 403 && path.startsWith('board?') && import.meta.env.MODE === 'cloud')
    ) {
      reconnectMessage.value = path === 'commands' && data?.action === 'apply' ? error.error || '' : ''
      expiredRead.value = !data && res.status === 401 && path !== 'config'
      if (phone) reconnect.value = true
      else location.reload()
    }
    throw new Error(error.error || '操作失败，请刷新后核对。')
  }
  return res
}
export async function api<T>(path: string, data?: CommandData): Promise<T> {
  return (await response(path, data)).json()
}
export async function download(path: string, name: string) {
  const data = await (await response(path)).blob()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
