import { body, check, hash, random, bytes, hex, row, stmt } from './common.mjs'
import { settings, team, identify, current, automatic } from './identity.mjs'
import { enroll, workbenchMember } from './people.mjs'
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
  const headers = new Headers()
  const { id: sid } = await createSession(env, error, headers)
  // A completed, explicit OAuth fallback may open this session once without
  // re-running the failed JS bridge. Never accept a client-supplied bypass flag.
  if (automatic(env)) await attach(env, headers, guestCookie, await sign(env, 'oauth:' + sid), 60)
  else headers.append('Set-Cookie', cookie(guestCookie, '', 0))
  return next('/', headers)
}
async function createSession(env, member, headers, previous = null) {
  const sid = random()
  const now = Date.now()
  await env.DB.batch([
    ...(previous ? [stmt(env.DB, 'DELETE FROM sessions WHERE id=?', previous)] : []),
    stmt(env.DB, 'DELETE FROM sessions WHERE until<=?', now),
    stmt(
      env.DB,
      'INSERT INTO sessions(id,until,nickname) VALUES(?,?,?)',
      sid,
      now + 28800000,
      member.nickname ?? null
    ),
    ...(team(env)
      ? [stmt(env.DB, 'INSERT INTO user_sessions VALUES(?,?,?)', sid, member.id, member.rev)]
      : []),
  ])
  await attach(env, headers, loginCookie, sid, 28800)
  return { id: sid }
}
async function workbenchLogin(req, env, id, openBoard) {
  const guest = await read(req, env, guestCookie)
  check(guest && req.headers.get('x-csrf-token') === (await csrf(env, guest)), '请重新打开应用。', 401)
  const { corpId, code } = await body(req)
  check(corpId === env.CORP_ID, '请切换到应用所属企业。', 403)
  check(typeof code === 'string' && /^[^\s\x00-\x1f]{1,1024}$/.test(code), '免登授权码无效。')
  const [previous, member] = await Promise.all([
    id && row(env.DB, 'SELECT * FROM sessions WHERE id=? AND until>?', id, Date.now()),
    workbenchMember(env, code),
  ])
  if (typeof member === 'string') {
    const retryable = ['token', 'directory', 'info'].includes(member)
    const error =
      {
        org: '请切换到应用所属企业。',
        disabled: '用车账号已停用，请联系系统管理员。',
        inactive: '钉钉账号尚未激活或已停用。',
        scope: '当前账号不在用车开放范围内。',
        missing: '未在企业通讯录中找到当前员工。',
        department: '无法确定所属部门，请联系管理员。',
        conflict: '员工身份与原绑定不一致，请联系管理员核对。',
        token: '钉钉未能验证本次免登码。请点「钉钉授权登录」继续。',
        info: '钉钉返回的员工身份信息不完整。请点「钉钉授权登录」继续。',
        directory: '暂时无法核验钉钉通讯录。请稍后重试或联系管理员。',
      }[member] || '无法确认当前账号的用车权限，请联系管理员。'
    const headers = new Headers()
    if (!retryable && previous) {
      await stmt(env.DB, 'DELETE FROM sessions WHERE id=?', previous.id).run()
      headers.append('Set-Cookie', cookie(loginCookie, '', 0))
    }
    return Response.json({ error }, { status: retryable ? 503 : 403, headers })
  }
  const h = new Headers()
  const active = previous?.until > Date.now() && (await current(env, previous))
  const same = active && active.id === member.id && active.rev === member.rev
  const session = same ? previous : await createSession(env, member, h, previous?.id)
  const actor = same ? active : await current(env, session)
  check(actor && actor.id === member.id, '人员权限已变化，请重试。', 403)
  h.append('Set-Cookie', cookie(guestCookie, '', 0))
  return config(req, env, session, actor, openBoard, h, true)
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
// A normal workbench launch can carry the same guest configuration as GET /config.
// Never consume or overwrite a pending OAuth attempt, even if a login cookie exists.
export async function workbenchHome(req, env, asset) {
  if (
    asset.status !== 200 ||
    !asset.headers.get('content-type')?.startsWith('text/html') ||
    req.headers.get('cookie')?.includes(guestCookie + '=') ||
    req.headers.get('sec-fetch-site') === 'cross-site' ||
    (req.headers.has('origin') && req.headers.get('origin') !== new URL(req.url).origin) ||
    /prefetch/i.test(req.headers.get('sec-purpose') || req.headers.get('purpose') || '')
  )
    return asset
  const html = await asset.text()
  const headers = new Headers({ 'Content-Type': 'text/html; charset=UTF-8' })
  const marker = /<!--fleet-preload:([\w.,/-]+)-->/
  if (!marker.test(html)) return new Response(html, { headers })
  const guest = await config(req, env, null, null, undefined, headers, true)
  const entry = encodeURIComponent(await guest.text())
  const page = html.replace(marker, (_, files) => {
    const links = files
      .split(',')
      .filter((file) => /^assets\/[\w-]+\.js$/.test(file))
      .map((file) => `<link rel="modulepreload" crossorigin href="/${file}">`)
      .join('')
    return links + `<meta name="fleet-entry" content="${entry}">`
  })
  return new Response(page, { headers })
}
const importPublic = (s) =>
  crypto.subtle.importKey('spki', decode(s), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
async function config(req, env, s, actor, openBoard, h = new Headers(), workbench = false) {
  const { clientId, corpId } = settings(env)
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
      initialBoard: s && actor && openBoard ? await openBoard(actor) : undefined,
      csrf: await csrf(env, id),
      ding: {
        corpId,
        clientId,
        scan: true,
        test: !team(env),
        ...(workbench ? { workbench: true } : {}),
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
export async function authorize(req, env, url, run, openBoard) {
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
  const opening = !write && path === '/api/v1/config'
  const workbench = opening && automatic(env) && req.headers.get('x-fleet-entry') === 'dingtalk'
  let confirmed = false
  if (opening && automatic(env)) {
    const attempt = id && (await read(req, env, guestCookie))
    confirmed = !!attempt && attempt === (await sign(env, 'oauth:' + id))
    // Without a signed OAuth return the old session may belong to someone else.
    // Defer its lookup to the native login request. Only public config is allowed here.
    if (workbench && !confirmed) return config(req, env, null, null, undefined, headers, true)
  }
  if (write && path === '/api/v1/dingtalk/login') {
    check(automatic(env) && !url.search, '该入口未启用。', 404)
    return workbenchLogin(req, env, id, openBoard)
  }
  let s = id && (await row(env.DB, 'SELECT * FROM sessions WHERE id=? AND until>?', id, Date.now()))
  if (opening) {
    if (confirmed && s) headers.append('Set-Cookie', cookie(guestCookie, '', 0))
    const who = await current(env, s)
    return config(req, env, who ? s : null, who, openBoard, headers, workbench)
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
