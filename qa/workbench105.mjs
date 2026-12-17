// The browser runs the built app. Only DingTalk and its native bridge are simulated.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { row, stmt } from '../deploy/cloudflare/common.mjs'
const require = createRequire(import.meta.url)
const headers = { 'X-Fleet-Entry': 'dingtalk', 'X-Fleet-Initial': 'current' }
export async function run(context) {
  const { env, db, worker, login, site, lookup, mock, patches } = context
  const jar = new Map()
  let csrf = ''
  async function enter(data, status = 200, extra = {}) {
    const path = data ? 'dingtalk/login' : 'config'
    const response = await worker.fetch(
      new Request(site + '/api/v1/' + path, {
        method: data ? 'POST' : 'GET',
        body: data && JSON.stringify(data),
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'X-CSRF-TOKEN': csrf,
          Origin: site,
          Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '),
          ...extra,
        },
      }),
      env
    )
    assert.equal(response.status, status, path)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    for (const cookie of response.headers.getSetCookie()) {
      assert.match(cookie, /Secure; HttpOnly/)
      const [name, value] = cookie.split(';')[0].split('=')
      if (value) jar.set(name, value)
      else jar.delete(name)
    }
    const result = await response.json()
    if (result.csrf) csrf = result.csrf
    if (!data || status !== 200) {
      assert.ok(!result.user && !result.initialBoard, 'old session leaked before verification')
      if (!data) assert.equal(result.ding.workbench, true)
    } else {
      assert.equal(result.initialBoard.user.id, result.user.id)
      assert.ok(!JSON.stringify(result).includes(data.code))
    }
    return result
  }
  const request = (id, extra) => ({ corpId: env.CORP_ID, code: mock.issue(id, extra) })
  const ticket = request('person')
  await enter(ticket, 401)
  await enter()
  await enter(ticket, 403, { Origin: 'https://other.example.invalid' })
  await enter(ticket, 401, { 'X-CSRF-TOKEN': 'incorrect' })
  await enter({ ...ticket, corpId: 'different' }, 403)
  await enter({ corpId: env.CORP_ID, code: '' }, 400)
  const first = await enter({ ...ticket, userid: 'root', hr: true })
  assert.equal(first.user.hr, false)
  assert.equal(first.user.admin, false)
  const uid = first.user.id
  const session = () =>
    row(db, 'SELECT id,until FROM sessions s JOIN user_sessions u ON s.id=u.session WHERE u.uid=?', uid)
  const original = await session()
  await enter()
  await enter(ticket, 503)
  assert.equal((await enter(request('person'))).user.id, uid)
  assert.deepEqual(await session(), original)
  await enter()
  const switched = await enter(request('root'))
  assert.equal(switched.user.admin, true)
  assert.equal(await session(), null)
  const immutable = (await lookup('person')).login_hash
  const originalWeb = await login('person')
  assert.equal(originalWeb.user.id, uid)
  const binding = (await row(db, 'SELECT login_hash FROM workbench_web105 WHERE uid=?', uid)).login_hash
  assert.match(binding, /^[a-f0-9]{64}$/)
  await enter()
  assert.equal((await enter(request('person'))).user.id, uid)
  assert.equal((await lookup('person')).login_hash, immutable)
  await assert.rejects(
    stmt(db, "UPDATE workbench_web105 SET login_hash='changed' WHERE uid=?", uid).run()
  )
  await assert.rejects(stmt(db, "UPDATE directory SET login_hash='changed' WHERE uid=?", uid).run())
  await login('duplicate', '/#login-conflict')
  const webFirst = await login('other')
  await enter()
  assert.equal((await enter(request('other'))).user.id, webFirst.user.id)
  assert.notEqual(webFirst.user.id, uid)
  assert.equal((await row(db, 'SELECT COUNT(*) n FROM directory')).n, 3)
  console.log(
    'PASS workbench and OAuth in both orders, no duplicate users, session reuse, switch and revocation'
  )
  await enter()
  for (const bad of [
    request('inactive'),
    request('outside'),
    request('external'),
    request('other', { unionid: 'union-person' }),
    request('other', { corpId: 'other-org' }),
  ])
    await enter(bad, 403)
  await enter(request('other', { unionid: undefined }), 503)
  await enter(request('timeout'), 503)
  await stmt(db, 'UPDATE directory SET active=0 WHERE uid=?', uid).run()
  await enter(request('person'), 403)
  patches.staffhr = { name: '模拟调度' }
  const staff = await enter(request('staffhr'))
  assert.equal(staff.user.hr, true)
  patches.staffhr.dept_id_list = [22]
  await enter()
  const moved = await enter(request('staffhr'))
  assert.equal(moved.user.hr, false)
  assert.equal(moved.user.id, staff.user.id)
  assert.equal(moved.initialBoard.active, undefined)
  console.log(
    'PASS invalid code, wrong org, authority boundary, transfer, deactivated user, replay and CSRF'
  )
  if (!process.argv.includes('--api-only')) await browserChecks(context)
  assert.equal(mock.sent.length, 0)
  assert.equal(context.receipts.size, 0)
  assert.equal((await row(db, 'SELECT COUNT(*) n FROM trips')).n, 0)
}
async function browserChecks({ worker, site, env, mock, db, patches }) {
  const { chromium } = require(
    require.resolve('playwright', {
      paths: [resolve(import.meta.dirname, '../../.qa'), import.meta.dirname],
    })
  )
  const dist = resolve(import.meta.dirname, '../frontend/dist-cloud')
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  })
  try {
    for (const width of [390, 1360]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        userAgent:
          (width === 390
            ? 'Mozilla/5.0 (Linux; Android 14) Mobile'
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)') + ' DingTalk/7.6',
      })
      page.setDefaultTimeout(16000)
      const errors = [],
        paths = []
      let employee = 'root',
        broken = false,
        calls = 0,
        oauth = 0
      const ordinary = 'entry' + width
      patches[ordinary] = { name: '测试员工' }
      page.on('pageerror', (e) => errors.push(e.message))
      // Exercise the actual bundled JSAPI adapter. Only replace the host's native calls.
      await page.addInitScript(() => {
        window.__useNativeSDK = true
        window.__ddSDK = {
          setAPI() {},
          async invokeAPI(name, { corpId, clientId }) {
            if (name !== 'runtime.permission.requestAuthCodeV2') throw Error('unexpected JSAPI')
            return { code: await window.mockAuthorize(corpId, clientId) }
          },
        }
      })
      await page.exposeFunction('mockAuthorize', (org, client) => {
        calls++
        if (org !== env.CORP_ID || client !== env.CLIENT_ID) errors.push('unexpected app or org')
        if (broken) throw Error('unsupported')
        return mock.issue(employee)
      })
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url()),
          path = url.pathname
        if (url.origin === 'https://login.dingtalk.com') {
          oauth++
          const callback = new URL(url.searchParams.get('redirect_uri'))
          callback.searchParams.set('state', url.searchParams.get('state'))
          callback.searchParams.set('authCode', ordinary)
          return route.fulfill({ status: 302, headers: { location: callback.href } })
        }
        if (url.origin !== site) {
          errors.push('unexpected host')
          return route.abort()
        }
        if (path === '/' || path === '/icons.svg' || path.startsWith('/assets/'))
          return route.fulfill({ path: dist + (path === '/' ? '/index.html' : path) })
        paths.push(path)
        if (path.includes('commands')) errors.push('unexpected command')
        const response = await worker.fetch(
          new Request(url.href, {
            method: req.method(),
            headers: await req.allHeaders(),
            body: req.postData() || undefined,
          }),
          env
        )
        const out = Object.fromEntries(response.headers)
        if (out['set-cookie']) out['set-cookie'] = response.headers.getSetCookie().join('\n')
        if (path === '/api/v1/config' && !oauth) {
          const c = await response.clone().json()
          if (c.user || c.initialBoard) errors.push('unverified session returned data')
        }
        const data = await response.text()
        return route.fulfill({ status: response.status, headers: out, body: data })
      })
      const identity = async (name) => {
        await page.locator('.account b span').filter({ hasText: name }).waitFor()
        assert.equal(await page.locator('.account b span').innerText(), name)
      }
      const btn = (name) => page.getByRole('button', { name, exact: true })
      const hidden = (value) =>
        page.evaluate((v) => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: v })
          document.dispatchEvent(new Event('visibilitychange'))
        }, value)
      await page.goto(site)
      await identity('员工root')
      await btn('今日调度').waitFor()
      assert.equal(calls, 1)
      assert.ok(!paths.includes('/api/v1/board'))
      await page.reload()
      await identity('员工root')
      assert.equal(calls, 2)
      await page.context().clearCookies()
      await page.reload()
      await identity('员工root')
      assert.equal(calls, 3)
      await hidden(true)
      await page.locator('main').waitFor({ state: 'detached' })
      employee = ordinary
      await hidden(false)
      await identity('测试员工')
      assert.equal(await btn('今日调度').count(), 0)
      assert.equal(await btn('HR 管理').count(), 0)
      await page.locator('#why').fill('本人的草稿')
      await hidden(true)
      await hidden(false)
      await identity('测试员工')
      assert.equal(await page.locator('#why').inputValue(), '本人的草稿')
      await stmt(db, 'UPDATE sessions SET until=0').run()
      const before = calls
      const restored = page.waitForResponse((r) => r.url().endsWith('/dingtalk/login') && r.ok())
      await btn('刷新').click()
      await restored
      await identity('测试员工')
      assert.equal(calls, before + 1)
      assert.equal(await page.locator('#why').inputValue(), '本人的草稿')
      employee = 'other'
      await hidden(true)
      await hidden(false)
      await identity('同名员工')
      assert.equal(await page.locator('#why').inputValue(), '')
      employee = 'person'
      await page.reload()
      await page.getByText(/用车账号已停用/).waitFor()
      assert.equal(await page.locator('main').count(), 0)
      assert.equal(await btn('钉钉授权登录').count(), 0)
      employee = ordinary
      await btn('重新确认钉钉身份').click()
      await identity('测试员工')
      const beforeLogout = calls
      await btn('退出').click()
      await btn('使用当前钉钉账号登录').waitFor()
      assert.equal(calls, beforeLogout)
      await btn('使用当前钉钉账号登录').click()
      await identity('测试员工')
      assert.equal(oauth, 0)
      assert.equal(paths.filter((p) => p.includes('scan/start')).length, 0)
      await page.goto(site + '/?corpid=other-org')
      await page.getByText(/请切换到应用所属企业/).waitFor()
      assert.equal(await page.locator('main').count(), 0)
      broken = true
      await page.goto(site)
      await page.getByText(/未能自动确认钉钉身份/).waitFor()
      assert.equal(oauth, 0)
      await btn('钉钉授权登录').click()
      await identity('测试员工')
      assert.equal(oauth, 1)
      assert.equal(paths.filter((p) => p.includes('scan/start')).length, 1)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      assert.deepEqual(errors, [])
      await page.close()
      console.log(
        'PASS workbench browser',
        width,
        'no redirects, lost cookies, foreground switch, expiry, own draft, logout, disabled, fallback once'
      )
    }
  } finally {
    await browser.close()
  }
}
