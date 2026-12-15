import { check, hash, random, bytes, hex, row, stmt } from './common.mjs'
import { settings, team, identify, current, automatic } from './identity.mjs'
import { enroll } from './people.mjs'
const loginCookie = '__Host-FleetPhone',
  guestCookie = '__Host-FleetAttempt'
const cookie = (name, value, ttl) =>
  name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + ttl
const next = (to, headers = new Headers()) => {
  headers.set('Location', to)
  return new Response(null, { status: 303, headers })
}
const base64 = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
async function sign(env, input) {
  const k = await crypto.subtle.importKey(
    'raw',
    bytes(env.SESSION_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return hex(await crypto.subtle.sign('HMAC', k, bytes(input)))
}
async function attach(env, headers, name, id, ttl) {
  const value = id + '.' + (await sign(env, name + id))
  headers.append('Set-Cookie', cookie(name, value, ttl))
}
async function read(req, env, name) {
  const field = (req.headers.get('cookie') || '')
    .split(/;\s*/)
    .find((k) => k.startsWith(name + '='))
    ?.slice(name.length + 1)
  if (!field || !/^[\da-f]{64}\.[\da-f]{64}$/.test(field)) return
  const [id, sig] = field.split('.')
  if ((await sign(env, name + id)) === sig) return id
}
const csrf = (env, id) => sign(env, 'csrf:' + id)
async function dingRequest(url, options) {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 12000)
  try {
    return await fetch(url, { ...options, signal: abort.signal })
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
async function profile(env, code) {
  const { corpId, clientId } = settings(env)
  const opts = { redirect: 'manual' }
  const exchange = await dingRequest('https://api.dingtalk.com/v1.0/oauth2/userAccessToken', {
    ...opts,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId,
      clientSecret: env.DING_SECRET,
      code,
      grantType: 'authorization_code',
    }),
  })
  if (!exchange) return 'exchange'
  if (!exchange.ok) return 'token'
  const result = await exchange.json()
  if (!result.accessToken) return 'token'
  if (result.corpId !== corpId) return 'org'
  const response = await dingRequest('https://api.dingtalk.com/v1.0/contact/users/me', {
    ...opts,
    headers: { 'x-acs-dingtalk-access-token': result.accessToken },
  })
  if (!response) return 'profile'
  if (!response.ok) return 'info'
  const { openId: open, nick, name, unionId } = await response.json()
  if (!open || typeof open !== 'string' || open.length > 256) return 'info'
  const fingerprint = await hash([corpId, clientId, open].join('\n'))
  if (automatic(env)) return enroll(env, fingerprint, unionId)
  const member = await identify(env, fingerprint)
  if (!member) return 'owner'
  if (team(env)) return member
  const nickname = [nick, name].find(
    (s) => typeof s === 'string' && s.trim() && s.trim().length <= 100 && !/[\x00-\x1f\x7f]/.test(s)
  )
  return nickname ? { ...member, nickname: nickname.trim() } : 'info'
}
async function callback(req, env, url) {
  const id = await read(req, env, guestCookie)
  const q = url.searchParams
  const state = q.get('state')
  if (!id || !state || state.length !== 43) return next('/#login-state')
  const pending = await row(
    env.DB,
    'DELETE FROM pending WHERE id=? AND state=? AND until>? RETURNING id',
    id,
    await hash(state),
    Date.now()
  )
  if (!pending) return next('/#login-state')
  const code = q.get('authCode') || q.get('code')
  if (!code || code.length > 1024 || q.has('error')) return next('/#login-cancelled')
  let error
  try {
    error = await profile(env, code)
  } catch {
    error = 'network'
  }
  if (typeof error === 'string') return next('/#login-' + error)
  const sid = random()
  await env.DB.batch([
    stmt(
      env.DB,
      'INSERT INTO sessions(id,until,nickname) VALUES(?,?,?)',
      sid,
      Date.now() + 28800000,
      error.nickname ?? null
    ),
    ...(team(env)
      ? [stmt(env.DB, 'INSERT INTO user_sessions VALUES(?,?,?)', sid, error.id, error.rev)]
      : []),
  ])
  const headers = new Headers()
  await attach(env, headers, loginCookie, sid, 28800)
  headers.append('Set-Cookie', cookie(guestCookie, '', 0))
  return next('/', headers)
}
async function start(req, env, url) {
  const id = await read(req, env, guestCookie)
  check(id && req.headers.get('x-csrf-token') === (await csrf(env, id)), '请重新打开应用。', 401)
  const state = base64(crypto.getRandomValues(new Uint8Array(32)))
  const db = env.DB,
    now = Date.now()
  const batch = await db.batch([
    stmt(db, 'DELETE FROM pending WHERE until<=?', now),
    stmt(db, 'DELETE FROM sessions WHERE until<=?', now),
    stmt(db, 'DELETE FROM challenges WHERE until<=?', now),
    stmt(
      db,
      'INSERT OR REPLACE INTO pending SELECT ?,?,? WHERE (SELECT count(*) FROM pending)<100',
      id,
      await hash(state),
      now + 600000
    ),
  ])
  check(batch[3].meta.changes === 1, '登录次数过多，请稍候再试。', 429)
  const { clientId, corpId } = settings(env)
  const query = new URLSearchParams({
    redirect_uri: url.origin + '/ding/callback',
    response_type: 'code',
    client_id: clientId,
    scope: 'openid corpid',
    prompt: 'consent',
    corpId,
    state,
  })
  return Response.json({
    url: 'https://login.dingtalk.com/oauth2/auth?' + query.toString().replaceAll('+', '%20'),
  })
}
const importPublic = (s) =>
  crypto.subtle.importKey('spki', decode(s), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
async function config(req, env, s, actor) {
  const { clientId, corpId } = settings(env)
  const h = new Headers()
  const id = s?.id || (await read(req, env, guestCookie)) || random()
  if (!s) await attach(env, h, guestCookie, id, 600)
  const pub = req.headers.get('x-fleet-public')
  if (s && pub && pub.length <= 160 && (await importPublic(pub).catch(() => false))) {
    const view = random(24)
    await env.DB.batch([
      stmt(
        env.DB,
        'DELETE FROM pages WHERE session=? AND rowid NOT IN (SELECT rowid FROM pages WHERE session=? ORDER BY rowid DESC LIMIT 7)',
        id,
        id
      ),
      stmt(env.DB, 'INSERT INTO pages VALUES(?,?,?)', view, id, pub),
    ])
    h.set('X-Fleet-View', view)
  }
  return Response.json(
    {
      service: 'fleet-java-scan',
      mode: 'production',
      accounts: {},
      user: s ? actor : null,
      csrf: await csrf(env, id),
      ding: {
        corpId,
        clientId,
        scan: true,
        test: !team(env),
        ...(automatic(env) ? { automatic: true } : {}),
      },
    },
    { headers: h }
  )
}
// Recover only a live, registered page before dispatching a command. The challenge is single-use.
async function recover(req, env, url, h) {
  const view = req.headers.get('x-fleet-view')
  if (!/^[a-f0-9]{48}$/.test(view || '')) return
  const db = env.DB,
    now = Date.now()
  const s = await row(
    db,
    'SELECT s.id,s.until,s.nickname,p.pub FROM pages p JOIN sessions s ON p.session=s.id WHERE p.id=? AND s.until>?',
    view,
    now
  )
  if (!s) return
  const proof = req.headers.get('x-fleet-proof')
  const route = req.method + ' ' + url.pathname + url.search
  if (!proof) {
    const nonce = random(24)
    await db.batch([
      stmt(db, 'DELETE FROM challenges WHERE until<=?', now),
      stmt(db, 'INSERT INTO challenges VALUES(?,?,?,?)', nonce, view, route, now + 15000),
    ])
    h.set('X-Fleet-Challenge', nonce)
    return
  }
  if (proof.length > 160) return
  const [nonce, sig] = proof.split('.')
  if (
    !sig ||
    !(await row(
      db,
      'DELETE FROM challenges WHERE id=? AND page=? AND route=? AND until>? RETURNING id',
      nonce,
      view,
      route,
      now
    ))
  )
    return
  try {
    if (
      !(await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        await importPublic(s.pub),
        decode(sig),
        bytes(nonce)
      ))
    )
      return
  } catch {
    return
  }
  const valid = await row(db, 'SELECT * FROM sessions WHERE id=? AND until>?', s.id, Date.now())
  if (!valid) return
  await attach(env, h, loginCookie, s.id, Math.ceil((valid.until - Date.now()) / 1000))
  return valid
}
export async function authorize(req, env, url, run) {
  const path = url.pathname,
    write = req.method === 'POST'
  if (!write && path === '/ding/callback') return callback(req, env, url)
  check(
    req.headers.get('sec-fetch-site') !== 'cross-site' &&
      (!(req.headers.has('origin') || write) || req.headers.get('origin') === url.origin),
    '请从原页面操作。',
    403
  )
  if (write && path === '/api/v1/scan/start') return start(req, env, url)
  const id = await read(req, env, loginCookie)
  const headers = new Headers()
  let s = id && (await row(env.DB, 'SELECT * FROM sessions WHERE id=? AND until>?', id, Date.now()))
  if (!write && path === '/api/v1/config') {
    const who = await current(env, s)
    return config(req, env, who ? s : null, who)
  }
  if (!s) s = await recover(req, env, url, headers)
  const actor = await current(env, s)
  if (!actor) return Response.json({ error: '请重新连接。' }, { status: 401, headers })
  if (write)
    check(req.headers.get('x-csrf-token') === (await csrf(env, s.id)), '登录状态变化，请重新连接。', 401)
  if (write && path === '/api/v1/logout') {
    await stmt(env.DB, 'DELETE FROM sessions WHERE id=?', s.id).run()
    return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie(loginCookie, '', 0) } })
  }
  const result = await run(actor)
  if (headers.has('set-cookie')) result.headers.set('Set-Cookie', headers.get('set-cookie'))
  return result
}
