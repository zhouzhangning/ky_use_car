// No real credentials, requests or timers. Hold responses until the DOM proves what the user sees.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readdirSync } from 'node:fs'
import { board } from '../deploy/cloudflare/fleet.mjs'
import worker from '../deploy/cloudflare/worker.mjs'
import pages from '../deploy/pages/site/_worker.js'
const require = createRequire(import.meta.url)
const { chromium } = require(
  require.resolve('playwright', {
    paths: [resolve(import.meta.dirname, '../../.qa'), import.meta.dirname],
  })
)
const dist = resolve(import.meta.dirname, '../frontend/dist-cloud')
const site = 'https://fleet-entry.example.invalid'
const asset = (path, type, status = 200, headers = {}) =>
  pages.fetch(new Request(site + path), {
    FLEET: {
      fetch: (req) =>
        worker.fetch(req, {
          ASSETS: {
            fetch: () => new Response('test', { status, headers: { 'Content-Type': type, ...headers } }),
          },
        }),
    },
  })
const files = readdirSync(resolve(dist, 'assets')).filter((f) => /\.(js|css)$/.test(f))
assert.ok(files.some((f) => f.endsWith('.js')) && files.some((f) => f.endsWith('.css')))
for (const file of files) {
  const res = await asset(
    '/assets/' + file,
    file.endsWith('.js') ? 'text/javascript' : 'text/css; charset=utf-8'
  )
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', file)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
}
for (const args of [
  ['/', 'text/html'],
  ['/icons.svg', 'image/svg+xml'],
  ['/assets/index.js', 'application/javascript'],
  ['/assets/example-12345678.js', 'text/html'],
  ['/assets/example-12345678.js', 'application/javascript', 404],
  ['/assets/example-12345678.js', 'application/javascript', 200, { 'set-cookie': 's=1' }],
  ['/api/v1/board', 'application/json'],
])
  assert.equal((await asset(...args)).headers.get('cache-control'), 'private, no-store')
console.log('PASS only successful fingerprinted scripts and styles are immutable', files.length)

const now = '2026-12-16T10:00'
const sample = {
  now,
  revision: 1,
  policy: {
    first: '2026-12-16',
    last: '2026-12-30',
    lead: 30,
    horizon: '15',
    label: '15 天',
    rev: 1,
    maxAdvance: 3,
  },
  cars: [{ id: 1, plate: '测试车01' }],
  issues: [],
  recent: [],
  trips: [],
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
})
try {
  for (const hr of [false, true]) {
    const user = { id: 'a'.repeat(32), name: '模拟用户', hr, admin: hr, rev: 1 }
    const page = await browser.newPage({ viewport: { width: hr ? 1360 : 320, height: 844 } })
    page.setDefaultTimeout(10000)
    const errors = [],
      paths = [],
      commands = []
    page.on('pageerror', (e) => errors.push(e.message))
    const gates = []
    const hold = () => {
      const gate = Promise.withResolvers(),
        started = Promise.withResolvers()
      gates.push({ gate, started })
      return { started: started.promise, send: gate.resolve }
    }
    const js = Promise.withResolvers()
    let name = user.name
    const reply = (actor, day) => ({ ...board(sample, actor, day), workNotices: false })
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        p = url.pathname
      if (p === '/' || p === '/icons.svg' || p.startsWith('/assets/')) {
        if (p.endsWith('.js')) await js.promise
        return route.fulfill({ path: dist + (p === '/' ? '/index.html' : p) })
      }
      paths.push(p)
      const send = (json) => route.fulfill({ json })
      if (p === '/api/v1/config') {
        if (req.headers()['x-fleet-initial'] !== 'current') errors.push('Missing initial request')
        return send({
          user,
          service: 'fleet-java-scan',
          csrf: 'mock',
          mode: 'production',
          accounts: {},
          ding: { test: false, scan: true, automatic: true },
          initialBoard: reply(user),
        })
      }
      if (p === '/api/v1/board') {
        const actor = { ...user, name }
        if (url.searchParams.get('scope') === 'personal')
          Object.assign(actor, { hr: false, admin: false })
        const block = gates.shift()
        if (block) {
          block.started.resolve(url)
          const result = await block.gate.promise
          if (result === 'offline') return route.abort('internetdisconnected')
          if (result === 'revoked') return route.fulfill({ status: 401, json: { error: '请重新连接' } })
          if (result === 'wrong') actor.id = 'b'.repeat(32)
        }
        return send(reply(actor, url.searchParams.get('day')))
      }
      if (p === '/api/v1/commands') {
        commands.push(req.postDataJSON())
        name = '提交后更新'
        return send({ id: 1, oa: 'review' })
      }
      if (p === '/api/v1/hr/report')
        return send({ rows: [], counts: {}, total: 0, summary: [], page: 1, pages: 1, late: 0 })
      if (p === '/api/v1/hr/review') return send({ jobs: [], exceptions: [], warnings: [] })
      errors.push(p)
      return route.abort()
    })
    const tab = (name) => page.locator('nav').getByRole('button', { name, exact: true }).click()
    const title = (name) => page.getByRole('heading', { name, exact: true, level: 1 }).waitFor()
    const count = () => paths.filter((p) => p === '/api/v1/board').length
    const settled = () => page.locator('.board-sync,main.empty').waitFor({ state: 'detached' })
    const retry = () => page.getByRole('button', { name: '重试', exact: true }).click()
    const fit = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.goto(site, { waitUntil: 'commit' })
    await page.getByText('正在打开用车工作台…', { exact: true }).waitFor()
    js.resolve()
    await title(hr ? '今日调度' : '申请用车')
    assert.equal(count(), 0)
    assert.equal(paths.filter((p) => p === '/api/v1/config').length, 1)
    if (!hr) {
      const blocked = hold()
      await tab('我的用车')
      await title('我的用车')
      assert.equal((await blocked.started).searchParams.get('scope'), 'personal')
      await tab('用车申请')
      await title('申请用车')
      await tab('我的用车')
      await title('我的用车')
      await page.locator('.board-sync').waitFor()
      await fit()
      blocked.send('offline')
      await page.getByText(/更新失败.*上次更新.*10:00/).waitFor()
      await fit()
      assert.equal(count(), 1)
      await retry()
      await settled()
      await page.locator('main > .warn').waitFor({ state: 'detached' })
      assert.equal(count(), 2)
      const old = hold()
      await tab('用车申请')
      await old.started
      await page.locator('#why').fill('模拟提交')
      await page.locator('#request button.primary').click()
      await page.getByText('提交后更新', { exact: true }).waitFor()
      await title('我的用车')
      assert.equal(commands.length, 1)
      assert.equal(commands[0].scope, 'personal')
      assert.equal(count(), 4)
      const received = page.waitForResponse((r) => r.url().includes('/board?'))
      old.send()
      await (await received).finished()
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      )
      assert.equal(await page.locator('.account b span').innerText(), '提交后更新')
      await title('我的用车')
      const mismatch = hold()
      await tab('用车申请')
      await mismatch.started
      mismatch.send('wrong')
      await page.getByRole('button', { name: '重新连接' }).waitFor()
      assert.equal(await page.locator('main').count(), 0)
    } else {
      const tomorrow = hold()
      const date = page.getByLabel('排期日期')
      await date.fill('2026-12-17')
      assert.equal((await tomorrow.started).searchParams.get('day'), '2026-12-17')
      assert.equal(await date.inputValue(), '2026-12-17', 'selected date reverted during a slow read')
      await page.getByText('正在加载排期…', { exact: true }).waitFor()
      assert.equal(await page.locator('.roster .lane').count(), 0)
      await date.dispatchEvent('change')
      const slow = hold()
      await tab('统计与导出')
      assert.equal((await slow.started).searchParams.get('day'), '')
      assert.equal(count(), 2, 'duplicate date event should not make a second identical read')
      await title('统计与导出')
      await page.getByText('无匹配记录', { exact: true }).waitFor()
      assert.equal(paths.filter((p) => p === '/api/v1/hr/report').length, 1)
      slow.send()
      await settled()
      const outdated = page.waitForResponse((r) => r.url().includes('day=2026-12-17'))
      tomorrow.send()
      await (await outdated).finished()
      await title('统计与导出')
      const management = hold()
      await tab('车队管理')
      assert.equal((await management.started).searchParams.get('management'), '1')
      await page.getByText(/正在加载车队管理/).waitFor()
      assert.equal(await page.locator('#filters').count(), 0)
      await tab('今日调度')
      await title('今日调度')
      await settled()
      assert.equal(await page.getByLabel('排期日期').inputValue(), '2026-12-16')
      management.send('offline')
      const scoped = hold()
      await tab('个人用车')
      assert.equal((await scoped.started).searchParams.get('scope'), 'personal')
      await page.locator('main.empty').waitFor()
      assert.equal(await page.locator('main h1').count(), 0)
      scoped.send('offline')
      await page.getByText(/已返回原页面/).waitFor()
      await title('今日调度')
      await retry()
      await title('申请用车')
      assert.equal(
        await page
          .locator('.account b')
          .innerText()
          .then((t) => t.includes('HR')),
        false
      )
      const revoked = hold()
      await tab('HR 管理')
      await revoked.started
      revoked.send('revoked')
      await page.getByRole('button', { name: '重新连接' }).waitFor()
      assert.equal(await page.locator('main').count(), 0)
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log(
      'PASS',
      hr
        ? 'parallel report, scope isolation, retry and revoked login'
        : 'one initial read, instant tabs, coalescing, offline, fresh post-write and account switch'
    )
  }
} finally {
  await browser.close()
}
