// Test the built cloud application. No real browser session, API, or wall-clock waits.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { board } from '../deploy/cloudflare/fleet.mjs'
const require = createRequire(import.meta.url)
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
try {
  for (const hr of [false, true]) {
    const user = { id: 'a'.repeat(32), name: '用车测试人员', rev: 1, hr, admin: hr }
    const trip = {
      id: 1,
      uid: user.id,
      person: user.name,
      method: 'company',
      purpose: '交付设备',
      start: now,
      end: '2026-12-16T11:00',
      rev: 1,
      note: '',
    }
    const page = await browser.newPage({ viewport: { width: hr ? 1360 : 320, height: 760 } })
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    let review = { checkedAt: now, jobs: [], exceptions: [], warnings: [] }
    let boards = 0,
      histories = 0,
      checks = 0,
      state = '',
      failHistory = false,
      wrongAccount = false
    await page.addInitScript(() => {
      // Keep network timeouts and animations real. Advance only the long polling timers.
      let seq = -1
      const timers = new Map()
      for (const type of ['Timeout', 'Interval']) {
        const add = window['set' + type],
          clear = window['clear' + type]
        window['set' + type] = (fn, ms, ...args) => {
          if (![30000, 60000, 120000, 300000].includes(ms)) return add(fn, ms, ...args)
          const id = seq--
          timers.set(id, { fn, ms, type })
          return id
        }
        window['clear' + type] = (id) => {
          if (!timers.delete(id)) clear(id)
        }
      }
      window.delays = () =>
        [...timers.values()]
          .map((v) => v.ms / 1000)
          .sort((a, b) => a - b)
          .join(',')
      window.fire = (ms) => {
        const entry = [...timers.entries()].find(([, item]) => item.ms === ms * 1000)
        if (!entry) throw Error('Timer missing ' + ms + ' / ' + window.delays())
        const [id, item] = entry
        if (item.type === 'Timeout') timers.delete(id)
        return item.fn()
      }
      window.setHidden = (value) => {
        Object.defineProperty(document, 'hidden', { value, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      }
    })
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url()),
        p = url.pathname
      const send = (json) => route.fulfill({ json })
      if (p === '/' || p === '/icons.svg' || p.startsWith('/assets/'))
        return route.fulfill({ path: dist + (p === '/' ? '/index.html' : p) })
      if (p === '/api/v1/config')
        return send({
          user,
          service: 'fleet-java-scan',
          mode: 'production',
          accounts: {},
          csrf: 'mock',
          ding: { test: false, scan: true, automatic: true },
        })
      if (p === '/api/v1/board') {
        if (url.searchParams.get('current') !== '1') errors.push('polled history')
        boards++
        const actor =
          url.searchParams.get('scope') === 'personal' ? { ...user, hr: false, admin: false } : user
        const trips = state ? [{ ...trip, state, label: state, car: state === 'out' ? 1 : null }] : []
        return send({ ...board({ ...sample, trips }, actor), workNotices: false })
      }
      if (p === '/api/v1/mine/history') {
        histories++
        if (failHistory) return route.fulfill({ status: 503, json: { error: '记录读取失败' } })
        return send({
          owner: wrongAccount ? 'someone-else' : user.id,
          trips: [{ ...trip, id: 9, purpose: '只在展开时显示', state: 'done', label: '已归还' }],
        })
      }
      if (p === '/api/v1/hr/review') {
        checks++
        return send(review)
      }
      errors.push(p)
      return route.abort()
    })
    await page.goto('https://refresh.example.invalid/')
    const delay = async (expected) => {
      try {
        await page.waitForFunction((s) => window.delays() === s, expected, { timeout: 7000 })
      } catch {
        throw Error(
          'Expected ' +
            expected +
            ', got ' +
            (await page.evaluate(() => window.delays())) +
            ' ' +
            errors.join(',')
        )
      }
    }
    const fire = (ms) => page.evaluate((v) => window.fire(v), ms)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    await page.locator('nav').waitFor()
    assert.equal(boards, 1)
    if (hr) {
      await delay('30,60,300')
      await fire(30)
      await delay('30,60,300')
      assert.equal(boards, 2)
      await fire(300)
      await delay('300,300')
      await page.evaluate(() => document.dispatchEvent(new Event('keydown')))
      await delay('30,60,300')
      assert.equal(boards, 3)
      await page.evaluate(() => window.setHidden(true))
      await delay('60')
      const before = checks
      await fire(60)
      assert.equal(checks, before)
      await page.evaluate(() => window.setHidden(false))
      await delay('30,60,300')
      assert.equal(boards, 4)
      assert.equal(checks, before + 1)
      const banner = page.locator('#dispatch-sync-alert [role="alert"]')
      assert.equal(await banner.count(), 0)
      review.jobs = [
        { name: 'directory', checked: '2026-12-16T09:54', result: 'ok' },
        { name: 'availability', checked: now, result: 'delivery' },
      ]
      review.exceptions = [
        { id: 15, person: '模拟', status: 'uncertain', end: now, message: '发起回执不明' },
      ]
      await btn('核查').click()
      await banner.waitFor()
      assert.match(await banner.innerText(), /原单.*成员同步.*未按时更新.*钉钉预警未确认送达/s)
      await page.setViewportSize({ width: 320, height: 740 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await btn('查看明细').click()
      await page.getByText('发起回执不明', { exact: false }).waitFor()
      await page.setViewportSize({ width: 1360, height: 760 })
      review = {
        checkedAt: now,
        jobs: [{ name: 'oa', checked: now, result: 'ok' }],
        exceptions: [],
        warnings: [],
      }
      await btn('核查').click()
      await banner.waitFor({ state: 'detached' })
      console.log('PASS HR warnings, review link, mobile width and automatic clearing')
      await btn('个人用车').click()
      await delay('120,300')
      assert.equal(histories, 0)
    } else {
      await delay('120,300')
      await page.locator('#why').fill('草稿保留')
      await fire(120)
      await delay('120,300')
      assert.equal(boards, 2)
      await fire(300)
      await delay('300')
      await fire(300)
      await delay('300')
      assert.equal(boards, 3)
      await page.evaluate(() => document.dispatchEvent(new Event('pointerdown')))
      await delay('120,300')
      assert.equal(boards, 4)
      await page.evaluate(() => window.setHidden(true))
      await delay('')
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      assert.equal(boards, 4)
      await page.evaluate(() => window.setHidden(false))
      await delay('120,300')
      assert.equal(boards, 5)
      state = 'approving'
      await btn('刷新').click()
      await delay('30,300')
      assert.equal(await page.locator('#why').inputValue(), '草稿保留')
      await btn('我的用车').click()
      await page.locator('.mytrip').waitFor()
      await delay('30,300')
      await fire(300)
      await delay('30')
      state = 'pending'
      await fire(30)
      await delay('30')
      state = 'out'
      await fire(30)
      await delay('60')
      state = ''
      await fire(60)
      await delay('300')
      await page.getByText('有新结果，点击查看').waitFor()
      assert.equal(histories, 0)
      const summary = page.locator('.trip-history summary')
      failHistory = true
      await summary.click()
      await btn('重试').waitFor()
      failHistory = false
      await btn('重试').click()
      await page.getByText('只在展开时显示').waitFor()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      if (process.env.FLEET_SHOTS)
        await page.screenshot({ path: resolve(process.env.FLEET_SHOTS, 'history103.png') })
      assert.equal(histories, 2)
      await delay('120,300')
      await fire(120)
      await delay('120,300')
      assert.equal(histories, 2)
      await summary.click()
      await page.getByText('只在展开时显示').waitFor({ state: 'detached' })
      wrongAccount = true
      await summary.click()
      await btn('重新连接').waitFor()
      assert.equal(await page.getByText('只在展开时显示').count(), 0)
    }
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      hr
        ? 'HR panel, idle, hidden, personal switch'
        : 'employee clock, hidden, draft, manual, history, retry, account switch',
      { boards, histories, checks }
    )
    await page.close()
  }
} finally {
  await browser.close()
}
