import { access } from './approval.mjs'
import { bytes, check, hex, random } from './common.mjs'
import { automatic, settings } from './identity.mjs'

// Only sign the current application entry. The access token and ticket stay in the Worker.
let cached
async function ticket(env, clientId) {
  if (cached?.until > Date.now() && cached.clientId === clientId && cached.secret === env.DING_SECRET)
    return cached.value
  const token = await access(env)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5500)
  try {
    const res = await fetch('https://api.dingtalk.com/v1.0/oauth2/jsapiTickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': token },
      body: '{}',
      redirect: 'manual',
      signal: controller.signal,
    })
    const data = await res.json()
    if (!res.ok || typeof data.jsapiTicket !== 'string' || !data.jsapiTicket) return
    cached = {
      clientId,
      secret: env.DING_SECRET,
      value: data.jsapiTicket,
      until: Date.now() + Math.max(0, Math.min(7200, Number(data.expireIn) || 0) - 180) * 1000,
    }
    return cached.value
  } finally {
    clearTimeout(timer)
  }
}

export async function pickerConfig(env, user, c) {
  check(automatic(env) && user.hr && user.admin && c.scope === 'hr', '仅限系统管理员操作。', 403)
  const { corpId, agentId, clientId } = settings(env)
  check(Number.isSafeInteger(agentId) && agentId > 0, '钉钉选人尚未配置。', 503)
  const home = 'https://' + env.APP_HOST + '/'
  const url = c.url
  check(
    typeof url === 'string' &&
      url.length <= 2048 &&
      !/[#\s\x00-\x1f]/.test(url) &&
      (url === home || url.startsWith(home + '?')),
    '请从公司用车应用打开。'
  )
  const value = await ticket(env, clientId).catch(() => null)
  check(value, '暂时无法打开钉钉组织架构，请使用已登记人员查询。', 503)
  const nonceStr = random(16)
  const timeStamp = Math.floor(Date.now() / 1000)
  const input =
    'jsapi_ticket=' + value + '&noncestr=' + nonceStr + '&timestamp=' + timeStamp + '&url=' + url
  // DingTalk's JSAPI signing protocol specifies SHA-1.
  const signature = hex(await crypto.subtle.digest('SHA-1', bytes(input)))
  return { corpId, agentId: String(agentId), nonceStr, timeStamp, signature }
}
