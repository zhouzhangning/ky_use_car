// The browser runs the built app. Only DingTalk and its native bridge are simulated.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  const noDB = await worker.fetch(
    new Request(site + '/api/v1/config', {
      headers: { ...headers, Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ') },
    }),
    {
      ...env,
      DB: {
        prepare() {
          throw Error('guest bootstrap should not read a session')
        },
      },
    }
  )
  assert.equal(noDB.status, 200)
  const guest = await noDB.json()
  assert.ok(guest.ding.workbench && !guest.user && !guest.initialBoard)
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
  const html = readFileSync(dist + '/index.html', 'utf8')
  const homePage = (headers, template = html) =>
    worker.fetch(new Request(site + '/', { headers }), {
      ...env,
      DB: {
        prepare() {
          throw Error('HTML must never read a session')
        },
      },
      ASSETS: {
        fetch: async () => new Response(template, { headers: { 'Content-Type': 'text/html' } }),
      },
    })
  const home = await homePage({})
  assert.ok(home.headers.has('content-security-policy'))
  assert.equal(await home.text(), html)
  const uaHeader = { 'User-Agent': 'DingTalk/7.6.0' }
  for (const headers of [
    { Cookie: '__Host-FleetAttempt=pending' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Origin: 'https://other.example.invalid' },
    { Purpose: 'prefetch' },
  ]) {
    const response = await homePage({ ...uaHeader, ...headers })
    assert.equal(await response.text(), html)
    assert.equal(response.headers.has('Set-Cookie'), false)
  }
  const legacy = await homePage(uaHeader, '<head></head>')
  assert.equal(await legacy.text(), '<head></head>')
  assert.equal(legacy.headers.has('Set-Cookie'), false)
  const entry = await homePage(uaHeader)
  assert.equal(entry.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(entry.headers.get('Content-Security-Policy'), home.headers.get('Content-Security-Policy'))
  assert.match(entry.headers.get('Set-Cookie'), /^__Host-FleetAttempt=\S+; Path=\/; Secure; HttpOnly/)
  const markup = await entry.text()
  assert.match(markup, /rel="modulepreload" crossorigin href="\/assets\/dingBridge-/)
  const guest = JSON.parse(decodeURIComponent(markup.match(/name="fleet-entry" content="([^"]+)"/)[1]))
  assert.deepEqual(Object.keys(guest).sort(), ['accounts', 'csrf', 'ding', 'mode', 'service', 'user'])
  assert.equal(guest.user, null)
  assert.ok(guest.ding.workbench && guest.ding.automatic)
  assert.ok(!markup.includes(env.SESSION_KEY) && !markup.includes(env.DING_SECRET))
  console.log('PASS private guest HTML, no session reads, ordinary browser, OAuth, legacy and prefetch')
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  })
  try {
    for (const [platform, width, ua] of [
      ['android', 390, 'Linux; Android 14'],
      ['ios', 393, 'iPhone; CPU iPhone OS 17_5 like Mac OS X'],
      ['harmony', 400, 'OpenHarmony 5.0; ArkWeb'],
      ['pc', 1360, 'Windows NT 10.0; Win64; x64'],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        userAgent: 'Mozilla/5.0 (' + ua + ') AppleWebKit/537.36 DingTalk/7.6.0',
      })
      page.setDefaultTimeout(16000)
      const errors = [],
        paths = []
      let employee = 'root',
        broken = false,
        calls = 0,
        oauth = 0,
        dropCookie = false,
        latency = 0,
        originalPage = false
      const ordinary = 'entry' + width
      let adapterRequested
      const adapterStarted = new Promise((resolve) => {
        adapterRequested = resolve
      })
      patches[ordinary] = { name: '测试员工' }
      page.on('pageerror', (e) => errors.push(e.message))
      // Leave SDK construction, platform discovery and bridge startup to the production bundle.
      // Only replace what the host app exposes to the webview.
      await page.addInitScript((os) => {
        const request = async (name, { corpId, clientId }) => {
          if (name === (os === 'pc' ? 'config' : 'runtime.permission.requestJsApis')) return {}
          if (name === 'biz.contact.complexPicker') {
            window.pickerCalls = (window.pickerCalls || 0) + 1
            Object.defineProperty(document, 'hidden', { configurable: true, value: true })
            document.dispatchEvent(new Event('visibilitychange'))
            return new Promise((resolve) => {
              window.finishPick = (emplId) => {
                delete window.finishPick
                resolve({
                  users: emplId ? [{ emplId }] : [],
                  departments: [],
                  selectedCount: emplId ? 1 : 0,
                })
              }
            })
          }
          if (name !== 'runtime.permission.requestAuthCodeV2') throw Error('unexpected JSAPI')
          return { code: await window.mockAuthorize(corpId, clientId) }
        }
        const bad = { errorCode: '2', errorMessage: 'unavailable' }
        if (os === 'android') {
          window.nuva = {
            require: () => (success, fail, group, api, data) =>
              request(group + '.' + api, data).then(success, () => fail(bad)),
          }
        } else if (os === 'ios') {
          window.WebViewJavascriptBridge = {
            init() {},
            callHandler: (api, data, callback) =>
              request(api, data).then(
                (result) => callback({ errorCode: '0', result }),
                () => callback(bad)
              ),
          }
        } else if (os === 'harmony') {
          window.DingTalkJSBridge = {
            init() {},
            call: (api, data, callback) =>
              request(api, data).then(
                (body) => callback({ success: true, body }),
                () => callback({ success: false, body: bad })
              ),
          }
        } else {
          const hostOrigin = 'https://test.dingtalk.com'
          window.name = JSON.stringify({ containerId: 'qa', hostOrigin, hostVersion: '7.6.0' })
          window.dingtalk = { platform: { invokeAPI() {} } }
          const post = window.postMessage.bind(window)
          window.postMessage = (data, origin, ...rest) => {
            if (origin !== hostOrigin || data?.type !== 'request') return post(data, origin, ...rest)
            const send = (success, body) =>
              window.dispatchEvent(
                new MessageEvent('message', {
                  origin: hostOrigin,
                  data: { type: 'response', msgId: data.msgId, success, body },
                })
              )
            request(data.methodName, data.body).then(
              (x) => send(true, x),
              () => send(false, bad)
            )
          }
        }
      }, platform)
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
        if (latency) await new Promise((resolve) => setTimeout(resolve, latency))
        if (path === '/') {
          const response = await homePage(originalPage ? {} : await req.allHeaders())
          const out = Object.fromEntries(response.headers)
          if (dropCookie) delete out['set-cookie']
          const body = await response.text()
          if (oauth && body.includes('name="fleet-entry"')) errors.push('OAuth cookie overwritten')
          return route.fulfill({ body, headers: out })
        }
        if (path.startsWith('/assets/dingBridge-')) adapterRequested(true)
        if (path.startsWith('/assets/index-') && path.endsWith('.js') && !paths.length) {
          const concurrent = await Promise.race([
            adapterStarted,
            new Promise((resolve) => setTimeout(resolve, 3500, false)),
          ])
          if (!concurrent || calls !== 0)
            errors.push('SDK must download alongside the main bundle without requesting a code')
        }
        if (path === '/icons.svg' || path.startsWith('/assets/'))
          return route.fulfill({ path: dist + path })
        paths.push(path)
        if (path.endsWith('/hr/people/copies') && req.method() !== 'GET')
          errors.push('selection must not save a list')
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
      const lookups = () => paths.filter((path) => path.endsWith('/hr/people/lookup')).length
      const openPicker = async () => {
        await btn('添加人员').click()
        await page.waitForFunction(() => !!window.finishPick)
        await page.locator('main, dialog').first().waitFor({ state: 'detached' })
      }
      const finishPick = (id) => page.evaluate((id) => window.finishPick(id), id)
      async function checkPicking() {
        const before = calls
        await btn('车队管理').click()
        await btn('管理人员').click()
        await btn('审批抄送 · 0 人').click()
        await btn('编辑名单').click()
        // DingTalk can deliver the selection on either side of visibilitychange.
        await openPicker()
        await finishPick('root')
        await page.waitForTimeout(100)
        assert.equal(lookups(), 0)
        await hidden(false)
        await identity('员工root')
        await btn('核对变更（1）').waitFor({ timeout: 5000 })
        await openPicker()
        await hidden(false)
        await identity('员工root')
        await finishPick('other')
        await btn('核对变更（2）').click()
        await page.getByText('新增 2 人', { exact: true }).waitFor()
        await btn('返回修改').click()
        await openPicker()
        latency = 150
        const checking = page.waitForRequest((req) => req.url().endsWith(loginPath))
        await hidden(false)
        await checking
        await finishPick('staffhr')
        assert.equal(await page.locator('dialog').count(), 0)
        await identity('员工root')
        await btn('核对变更（3）').waitFor()
        latency = 0
        await openPicker()
        await finishPick(null)
        await hidden(false)
        await identity('员工root')
        await btn('返回编辑').click()
        await btn('核对变更（3）').waitFor()
        assert.equal(lookups(), 3)
        assert.equal(calls, before + 4)
        assert.equal(await page.evaluate(() => window.pickerCalls), 4)
        console.log('PASS workbench revalidation, early/late selection and cancel', platform)
      }
      await page.goto(site)
      await page.locator('.account b span, .login [role=alert]').first().waitFor()
      assert.equal(
        calls,
        1,
        platform +
          ' native calls, page: ' +
          (await page.locator('.login [role=alert]').allTextContents()).join(' ')
      )
      await identity('员工root')
      await btn('今日调度').waitFor()
      assert.equal(calls, 1)
      const loginPath = '/api/v1/dingtalk/login'
      const openingPaths = () => paths.filter((path) => path !== '/api/v1/hr/review')
      assert.deepEqual(openingPaths(), [loginPath])
      assert.equal(await page.locator('meta[name="fleet-entry"]').count(), 0)
      await page.reload()
      await identity('员工root')
      assert.equal(calls, 2)
      assert.deepEqual(openingPaths(), [loginPath, loginPath])
      assert.ok(paths.includes('/api/v1/hr/review'), 'HR review should load independently')
      if (platform === 'ios' || platform === 'harmony') {
        dropCookie = platform === 'ios'
        originalPage = platform === 'harmony'
        await page.reload()
        await identity('员工root')
        assert.equal(calls, dropCookie ? 4 : 3)
        assert.deepEqual(openingPaths().slice(2), [
          ...(dropCookie ? [loginPath] : []),
          '/api/v1/config',
          loginPath,
        ])
        assert.equal(oauth, 0)
        dropCookie = originalPage = false
        await checkPicking()
        await openPicker()
        if (platform === 'ios') {
          broken = true
          await finishPick('other')
          await hidden(false)
          await page.getByText(/未能从钉钉客户端取得免登码/).waitFor()
          assert.equal(await page.locator('dialog,main').count(), 0)
          broken = false
          await btn('重新确认钉钉身份').click()
          await identity('员工root')
        } else {
          employee = 'second'
          await hidden(false)
          await identity('员工second')
          await finishPick('other')
        }
        assert.equal(await page.locator('dialog').count(), 0)
        assert.equal(lookups(), 3, 'failed login or a different admin must abandon the picker')
        assert.deepEqual(errors, [])
        await page.close()
        console.log(
          'PASS open, reopen, single request and',
          platform === 'ios' ? 'missing cookie' : 'legacy HTML',
          platform
        )
        continue
      }
      await page.context().clearCookies()
      await page.reload()
      await identity('员工root')
      assert.equal(calls, 3)
      if (platform === 'android' && process.argv.includes('--timing')) {
        // Alternate the old config round trip and optimized HTML with identical
        // synthetic delays on every request. Both paths still verify the current user.
        latency = 300
        const normal = [],
          optimized = []
        for (const legacy of [true, false, false, true, true, false, false, true, true, false]) {
          originalPage = legacy
          const start = openingPaths().length
          await page.reload({ waitUntil: 'domcontentloaded' })
          const elapsed = await page.waitForFunction(() => {
            if (document.querySelector('.account b span')?.textContent !== '员工root') return
            const login = performance
              .getEntriesByType('resource')
              .find((r) => r.name.endsWith('/api/v1/dingtalk/login'))
            if (login) return [Math.round(login.startTime), Math.round(performance.now())]
          })
          ;(legacy ? normal : optimized).push(await elapsed.jsonValue())
          assert.deepEqual(
            openingPaths().slice(start),
            legacy ? ['/api/v1/config', loginPath] : [loginPath]
          )
        }
        latency = 0
        originalPage = false
        console.log('Synthetic 300ms per request, [start login, visible account] (ms)', {
          normal,
          optimized,
        })
      }
      await checkPicking()
      await openPicker()
      await finishPick('root')
      employee = ordinary
      await hidden(false)
      await identity('测试员工')
      assert.equal(await page.locator('dialog').count(), 0)
      assert.equal(lookups(), 3, 'discard pending selection on account switch')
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
      await page.getByText(/未能从钉钉客户端取得免登码/).waitFor()
      assert.equal(await page.locator('.login button.primary').innerText(), '钉钉授权登录')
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
