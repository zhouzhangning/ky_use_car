import { hash, row, stmt, nowChina } from './common.mjs'
import { automatic, directApproval, settings, validTenant } from './identity.mjs'
import { ding } from './notices.mjs'

// Pin recipients to the approved deployment. Delegated HR and employee lists are never used.
export function scope(env) {
  const { corpId, clientId, agentId } = settings(env)
  return hash(
    JSON.stringify([env.APP_HOST, corpId, clientId, agentId, [...env.TEAM_ACCESS.admins].sort()])
  )
}

const minute = 60000
const time = (n) => new Date(n + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
const timeout = 8000
async function inspect(host, path) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch('https://' + host + path, {
      headers: { 'User-Agent': 'DingTalk FleetAvailability' },
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return 'HTTP ' + response.status
    }
    if (path === '/') {
      const html = await response.text()
      const script = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
      if (!html.includes('<div id="app">') || !script) return '未返回用车首页'
      if (!html.includes('<meta name="fleet-entry"')) return '缺少钉钉登录配置'
      const js = await fetch('https://' + host + script, {
        redirect: 'manual',
        signal: controller.signal,
      })
      await js.body?.cancel()
      if (js.status !== 200) return '主程序 HTTP ' + js.status
      return /javascript/i.test(js.headers.get('content-type')) ? '' : '主程序格式异常'
    }
    const data = await response.json().catch(() => null)
    if (data?.mode !== 'team' || data.enrollment !== 'auto' || data.ready !== true || !data.oa)
      return '服务自检未通过'
    if (!data.directoryReady) return '在岗管理员校验未通过'
    return ''
  } catch {
    return controller.signal.aborted ? '超过 8 秒' : '连接失败'
  } finally {
    clearTimeout(timer)
  }
}

async function probe(env) {
  const [home, service] = await Promise.all(['/', '/ready'].map((path) => inspect(env.APP_HOST, path)))
  if (!home && !service) return ''
  const failures = [home && '工作台首页 ' + home, service && '服务自检 ' + service]
  if (service) {
    // Distinguish a failed public route from a failed read without fetching any user data.
    let db
    try {
      db = await row(env.DB, 'SELECT 1 ok FROM policy WHERE id=1')
    } catch {
      // The business database can be unreachable during the incident.
    }
    failures.push(db?.ok ? '数据库基础读取正常' : '数据库基础读取未通过')
  }
  return failures.filter(Boolean).join('，')
}

function message(host, incident, recovery, now) {
  const minutes = Math.max(0, Math.round(((incident.restored || now) - incident.start) / minute))
  return [
    recovery ? '【用车预约已恢复】' : '【用车预约访问异常】',
    '入口 ' + host + '（北京时间）',
    (recovery ? '此前异常 ' : '检查发现 ') + incident.reason,
    '首次异常 ' + time(incident.start) + '，连续失败 ' + incident.count + ' 次',
    '故障前最后正常 ' + time(incident.lastGood),
    recovery
      ? '恢复于 ' + time(incident.restored) + '，约持续 ' + minutes + ' 分钟，已连续两次检查正常。'
      : '检查于 ' + time(now) + '，异常已持续约 ' + minutes + ' 分钟。员工可能无法打开或提交申请。',
    recovery
      ? '请 HR 打开今日调度，核对线下借车和钉钉原单后再派车，避免重复登记。'
      : '请换网络从钉钉工作台复查。急用车请 HR 人工联系，先核对钥匙和钉钉原单，勿重复提交。',
  ].join('\n')
}

// Only the internal scheduled binding can invoke this object. One durable record per site,
// independent of business D1. Persist the attempt before sending, including across restarts.
export class Availability {
  constructor(ctx, env) {
    this.storage = ctx.storage
    this.env = env
  }
  async fetch() {
    if (this.running) return new Response('busy')
    this.running = true
    try {
      return new Response(await this.check())
    } finally {
      this.running = false
    }
  }
  async check() {
    const env = this.env
    if (
      !automatic(env) ||
      directApproval(env) ||
      !validTenant(env) ||
      env.TEAM_ACCESS.admins.length !== 2 ||
      !Number.isSafeInteger(settings(env).agentId) ||
      settings(env).agentId <= 0 ||
      (await scope(env)) !== env.ALERT_SCOPE
    )
      return 'disabled'
    const key = env.ALERT_SCOPE
    const state = (await this.storage.get(key)) || {}
    const now = Date.now()
    if (state.at && now - state.at < minute) return 'busy'
    const gap = state.at && now - state.at > 3 * minute
    state.at = now
    const reason = await probe(env)
    let incident = state.incident
    if (gap && !incident?.reported) incident = state.incident = undefined
    if (reason) {
      if (!state.lastGood) return 'baseline ' + reason
      if (state.pending?.recovery && !state.pending.attempted) delete state.pending
      if (!incident) incident = state.incident = { start: now, lastGood: state.lastGood, count: 0 }
      if (incident.restored || gap) incident.count = 0
      incident.count++
      incident.reason = reason
      delete incident.restored
      if (incident.count >= 2 && !incident.reported) {
        incident.reported = true
        state.pending = { content: message(env.APP_HOST, incident, false, now) }
      }
    } else {
      state.lastGood = now
      if (incident?.reported) {
        if (!incident.restored || gap) incident.restored = now
        else {
          state.pending = { content: message(env.APP_HOST, incident, true, now), recovery: true }
          delete state.incident
        }
      } else delete state.incident
    }
    const pending = state.pending
    if (pending && !pending.attempted && !state.incident?.restored) {
      pending.attempted = true
      await this.storage.put(key, state)
      try {
        const result = await ding(env, 'asyncsend_v2', {
          userid_list: env.TEAM_ACCESS.admins.join(','),
          to_all_user: false,
          msg: { msgtype: 'text', text: { content: pending.content } },
        })
        if (result.task_id) pending.task = String(result.task_id)
      } catch (e) {
        // Retry one explicit rejection. An ambiguous timeout may already have sent the message.
        if ((e.code || e.rejected) && !pending.retried) {
          pending.retried = true
          pending.attempted = false
        }
      }
    } else if (pending?.task && (pending.queries || 0) < 3) {
      pending.queries = (pending.queries || 0) + 1
      const ack = await ding(env, 'getsendresult', { task_id: pending.task }).catch(() => null)
      const result = ack?.send_result
      if (
        env.TEAM_ACCESS.admins.every((id) =>
          [result?.read_user_id_list, result?.unread_user_id_list].some(
            (list) => Array.isArray(list) && list.includes(id)
          )
        )
      )
        delete state.pending
    }
    await this.storage.put(key, state)
    if (state.pending && (!state.pending.task || state.pending.queries >= 3)) return 'delivery'
    return state.incident?.reported ? 'error' : reason ? 'checking' : 'ok'
  }
}

export async function monitor(env) {
  let result = 'monitor_error'
  try {
    const stub = env.AVAILABILITY.get(env.AVAILABILITY.idFromName(env.APP_HOST))
    const response = await stub.fetch('https://internal/check')
    if (response.ok) result = await response.text()
  } catch {
    // Never log a request URL, body or token.
  }
  if (result === 'busy') return
  // Best effort HR status only. The alert itself must not depend on this write.
  await stmt(env.DB, "INSERT OR REPLACE INTO jobs4 VALUES('availability',?,?)", nowChina(), result).run()
}
