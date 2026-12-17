// Test locally built assets with deterministic data and intercepted API requests only.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { board } from '../deploy/cloudflare/fleet.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require(
  require.resolve('playwright', {
    paths: [resolve(import.meta.dirname, '../../.qa'), import.meta.dirname],
  })
)
const dist = resolve(import.meta.dirname, '../frontend/dist-cloud')
const review = process.argv.includes('--review')
const mobile = review || process.argv.includes('--mobile')
let width = 390
const out = resolve(
  process.env.FLEET_QA_DIR || resolve(import.meta.dirname, '../../.qa/cloud93'),
  mobile ? 'mobile' : 'screens'
)
mkdirSync(out, { recursive: true })
const now = '2026-12-14T09:00'
const actor = { id: 'scan-owner', name: mobile ? '周宁宁（测试）' : '周宁', hr: true, rev: 1 }
const cars = ['测试车01', '测试车02', '测试车03', '测试车04'].map((plate, i) => ({ plate, id: i + 1 }))
if (mobile)
  cars.forEach((c, i) => {
    c.plate = '浙A·D1000' + i
  })
const names = [actor.name, '许曼', '沈明', '宋远', '林佳', '陈安']
const date = (n) => new Date(Date.parse('2026-12-14T00:00Z') + n * 86400000).toISOString().slice(0, 10)
const trips = [],
  issues = []
function reserve(car, d, t, e, name, method = 'company') {
  const id = trips.length + 1
  const state = car
    ? d === 0 && t <= '09:00'
      ? 'out'
      : 'booked'
    : method === 'company'
      ? 'pending'
      : 'done'
  trips.push({
    id,
    method,
    state,
    rev: 1,
    person: name,
    uid: name === actor.name ? actor.id : 'u' + id,
    car,
    plate: cars[car - 1]?.plate,
    label: { pending: '待派车', done: '已留档', booked: '已派车', out: '预约用车中' }[state],
    purpose: '申请公司车',
    oa: 'approved',
    start: date(d) + 'T' + t,
    end: e === '24:00' ? date(d + 1) + 'T00:00' : date(d) + 'T' + e,
  })
}
reserve(1, 0, '08:00', '12:00', names[0])
reserve(2, 0, '09:30', '14:00', names[1])
reserve(3, 0, '10:00', '16:00', names[2])
reserve(4, 0, '13:00', '15:00', names[3])
reserve(null, 0, '10:00', '13:00', names[4], 'private')
reserve(null, 0, '12:00', '15:00', names[5])
for (let i = 1; i <= 4; i++) {
  reserve(i, 1, '00:00', '24:00', names[i])
  reserve(i, 2, '00:00', i === 4 ? '23:45' : '24:00', names[i])
  if (i <= 2) reserve(i, 3, '21:00', '24:00', names[i])
  else reserve(i, 4, '00:00', '03:00', names[i])
}
for (let d = 5; d < 31; d++)
  for (const c of cars) {
    if ((c.id + d) % 4 === 0) continue
    const a = 8 + ((c.id * d) % 6)
    reserve(
      c.id,
      d,
      String(a).padStart(2, '0') + ':00',
      String(a + 3 + (c.id % 3)) + ':00',
      names[1 + ((c.id + d) % 5)]
    )
  }
issues.push({
  id: 1,
  car: 2,
  kind: '维修保养',
  plate: cars[1].plate,
  reporter: actor.name,
  detail: '例行保养与轮胎检查',
  opened: date(4) + 'T09:00',
  plannedEnd: date(4) + 'T14:00',
})
const base = {
  cars,
  issues,
  trips,
  recent: [],
  now,
  revision: 4,
  policy: {
    horizon: 'month',
    first: date(0),
    last: date(30),
    label: '1 个月',
    maxAdvance: 3,
    rev: 1,
    lead: 30,
  },
}
const history = []
for (let d = 1; d <= 95; d++)
  for (let j = 0; j < 6; j++) {
    const who = (d + j) % 6
    if ((d * 3 + j) % 5 === 0) continue
    history.push({
      d: date(-d),
      method: j < 4 ? 'company' : j === 4 ? 'private' : 'other',
      car: j < 4 ? j + 1 : null,
      uid: 'u' + who,
      person: names[who],
      n: d % 10 === 0 ? 2 : 1,
    })
  }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
})
const errors = [],
  posts = []
async function run() {
  const p = await browser.newPage(
    mobile
      ? {
          viewport: { width, height: 844 },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 1,
          userAgent:
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/132.0.0.0 Mobile Safari/537.36 DingTalk/7.6',
        }
      : { viewport: { width: 1440, height: 900 } }
  )
  p.setDefaultTimeout(10000)
  await p.addInitScript(() => {
    const original = window.setInterval
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 60000) window.pollScreen = fn
      return original(fn, ms, ...args)
    }
  })
  const poll = () => p.evaluate(() => window.pollScreen())
  const filed = { ...trips[4], purpose: '自用车' }
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/*', async (r) => {
    const url = new URL(r.request().url()),
      path = url.pathname,
      q = url.searchParams,
      send = (json) => r.fulfill({ json })
    if (path === '/' || path.startsWith('/assets/') || path === '/icons.svg')
      return r.fulfill({ path: dist + (path === '/' ? '/index.html' : path) })
    if (path === '/api/v1/config')
      return send({
        user: actor,
        service: 'fleet-java-scan',
        mode: 'production',
        accounts: {},
        csrf: 'offline',
        ding: { scan: true, test: true },
      })
    if (path === '/api/v1/board')
      return send({
        ...board(base, { ...actor, hr: q.get('scope') !== 'personal' }, q.get('day')),
        workNotices: true,
      })
    if (path === '/api/v1/hr/month') return send({ days: [] })
    if (path === '/api/v1/hr/choices') {
      const trip = trips.find((t) => t.id === Number(q.get('id')))
      return send({
        trip,
        cars: cars.map((c) => ({ ...c, reason: c.id === trip.car ? '当前车辆' : '' })),
      })
    }
    if (path === '/api/v1/hr/vehicle')
      return send({
        events: [
          { seq: 1, happened: now, action: 'maintenance', actor: actor.name, detail: '轮胎检查' },
        ],
        more: false,
      })
    if (path === '/api/v1/hr/review') return send({ exceptions: [], jobs: [], warnings: [] })
    if (path === '/api/v1/reminders') return send([])
    if (path === '/api/v1/commands') {
      const payload = r.request().postDataJSON()
      posts.push(payload)
      if (payload.action === 'void') {
        Object.assign(filed, { state: 'cancelled', label: '已作废' })
        base.revision++
      }
      return send({ id: 1 })
    }
    if (path === '/api/v1/hr/report')
      return send({
        rows: mobile ? [filed] : [],
        counts: {},
        summary: [],
        page: 1,
        pages: 1,
        total: mobile ? 1 : 0,
      })
    if (path.endsWith('hr/statistics') || path.endsWith('hr/records')) {
      const rows = history.filter(
        (x) =>
          x.d >= q.get('from') &&
          x.d <= q.get('to') &&
          ['uid', 'car', 'method'].every((k) => !q.has(k) || String(x[k]) === q.get(k))
      )
      if (path.endsWith('records')) {
        const n = (+q.get('page') - 1) * 9
        return send({
          rows: rows
            .flatMap((x) => Array(x.n).fill(x))
            .slice(n, n + 9)
            .map((x, i) => ({ ...x, id: i + n + 1, start: x.d + 'T08:00', end: x.d + 'T09:00' })),
        })
      }
      return send({ rows, version: 1, cars })
    }
    return r.abort()
  })
  const shot = async (name) => {
    await p.locator('.el-message').first().waitFor({ state: 'hidden', timeout: 8000 })
    await p.waitForTimeout(220)
    await p.screenshot({ path: resolve(out, name + '.png') })
  }
  const button = (name, el = p) => el.getByRole('button', { name, exact: true })
  const click = (name) => button(name).first().click()
  const nav = (name) => button(name, p.locator('nav')).click()
  const dialog = p.locator('dialog')
  const commit = async () => {
    await dialog.locator('button.primary').last().click()
    await dialog.waitFor({ state: 'hidden' })
  }
  if (review) {
    const tap = async (name, el = p) => button(name, el).first().tap()
    const reserveDay = date(9)
    const oldDay = date(-1)
    base.trips = []
    trips.length = 0
    issues.length = 0
    reserve(2, 9, '13:00', '16:00', actor.name)
    reserve(null, 0, '07:00', '08:00', actor.name, 'private')
    Object.assign(trips[1], {
      state: 'pending',
      purpose: '自用车',
      label: '留档待核实',
      filingReview: true,
      retro: 'returned',
      note: '与公司车交接时间重叠，待 HR 核实。',
    })
    reserve(4, -1, '11:00', '14:00', actor.name)
    Object.assign(trips[2], { state: 'done', finished: oldDay + 'T13:30' })
    base.trips = trips
    cars[3].retired = date(0) + 'T08:30'
    issues.push({
      id: 1,
      car: 2,
      kind: '维修保养',
      opened: oldDay + 'T09:00',
      closed: oldDay + 'T10:00',
      plannedEnd: oldDay + 'T10:30',
    })
    Object.assign(base.policy, { horizon: '15', last: date(14), label: '15 天' })
    await p.goto('https://offline.invalid/')
    await p.locator('.tripline').first().waitFor()
    await tap('核实留档')
    await shot('review-dialog')
    assert.ok(await dialog.locator('textarea').evaluate((e) => e.required))
    await dialog.locator('textarea').fill('已核对实际交还时间')
    await commit()
    assert.equal(posts.at(-1).action, 'archive')
    assert.equal(posts.at(-1).note, '已核对实际交还时间')
    await nav('统计与导出')
    await tap('信息大屏')
    await p.locator('[data-span="15"]').tap()
    const target = p.locator('[data-jump="' + reserveDay + '"]')
    await target.tap()
    await shot('policy-before')
    Object.assign(base.policy, { horizon: '7', last: date(6), label: '7 天' })
    base.revision++
    await poll()
    await p.locator('[data-span="15"]').tap()
    assert.match(await target.innerText(), /有安排/)
    assert.ok(await p.locator('[data-jump="' + date(8) + '"]').isDisabled())
    await target.tap()
    assert.match(await p.locator('.measure').innerText(), /23 日/)
    assert.match(await p.locator('.tripRow').nth(1).innerText(), /13:00–16:00/)
    await shot('policy-after')
    await p.locator('.dayCar').nth(1).tap()
    assert.match(await p.locator('.sheet').innerText(), /未开放新申请/)
    await p.locator('.sheetHead button').tap()
    await p.locator('#close').tap()
    await nav('今日调度')
    await tap('月历')
    await dialog.locator('[data-date="' + reserveDay + '"]').tap()
    await dialog.getByText(/仅供查看/).waitFor()
    await shot('readonly-calendar')
    await tap('查看当日调度', dialog)
    await p.locator('.roster .block').first().waitFor()
    const field = p.locator('[aria-label="排期日期"]')
    await field.fill(oldDay)
    await field.dispatchEvent('change')
    await p
      .locator('.roster')
      .getByText(/已移出/)
      .waitFor()
    const roster = p.locator('.roster')
    assert.match(await roster.innerText(), /维修保养/)
    // Compact mobile lanes show the driver, with the time in the slot's title.
    const slot = roster.locator('.lane').filter({ hasText: '已移出' }).locator('button.block')
    assert.ok(await slot.isVisible())
    assert.match(await slot.getAttribute('title'), /11:00–13:30/)
    assert.match(await slot.innerText(), /周宁宁/)
    assert.doesNotMatch(await p.locator('.fleet-line').innerText(), /D10003/)
    await roster.scrollIntoViewIfNeeded()
    await shot('retired-history')
    await nav('个人用车')
    await nav('我的用车')
    const own = p.locator('.mytrip').filter({ hasText: '留档待核实' })
    assert.doesNotMatch(await own.innerText(), /取消申请|等待 HR 核实实际车辆|等待 HR 审批派车/)
    await nav('用车申请')
    await tap('全部日期')
    assert.ok(await dialog.locator('[data-date="' + reserveDay + '"]').isDisabled())
    await shot('personal-limit')
    assert.deepEqual(errors, [])
    console.log(
      'PASS HR review dialog, readonly schedule before/after reduction, historical car and maintenance, personal restriction'
    )
    return
  }
  if (mobile) {
    Object.assign(base.policy, { horizon: '15', last: date(14), label: '15 天' })
    // The initial mobile dataset only contains bookings inside the 15 day policy.
    base.trips = trips.filter((t) => t.start.slice(0, 10) <= date(14))
    const flags = []
    const tap = async (n, el = p) => button(n, el).first().tap()
    const inspect = async (name, photo = false) => {
      await p.waitForTimeout(100)
      const defects = await p.evaluate(() => {
        const root = document.querySelector('dialog[open], .wall') || document.documentElement
        const out = []
        if (
          root.scrollWidth > root.clientWidth + 2 ||
          root.getBoundingClientRect().width > innerWidth + 2
        )
          out.push('viewport ' + root.scrollWidth + '/' + root.clientWidth)
        for (const e of root.querySelectorAll(
          'button,input,textarea,select,summary,.headbar,.fleet-item,.hToolbar,.tripline,.rangeHead,.title,.date-grid,.tabs5,.datepair,.carName,.account b'
        )) {
          const rect = e.getBoundingClientRect()
          if (
            !rect.width ||
            !rect.height ||
            e.closest(
              '.scrollTable,.scroll,.stripJump,.innerTable,.hScroll,.track,.gauge,.dategrid,.plot,.road,.el-message'
            )
          )
            continue
          if (e.closest('details:not([open])') && !e.matches('summary')) continue
          const left = rect.left,
            right = rect.right
          if (
            left < -1 ||
            right > innerWidth + 1 ||
            (e.clientWidth &&
              e.scrollWidth > e.clientWidth + 3 &&
              getComputedStyle(e).textOverflow !== 'ellipsis' &&
              !e.matches('input,textarea,select'))
          ) {
            out.push([
              e.tagName,
              e.className || e.textContent.slice(0, 14),
              Math.round(left),
              Math.round(right),
              e.clientWidth,
              e.scrollWidth,
            ])
          }
        }
        for (const item of document.querySelectorAll(
          '.calendar-commit button,.pop.large .pages button'
        )) {
          const r = item.getBoundingClientRect()
          if (
            r.height &&
            (r.top < 0 ||
              r.bottom > innerHeight + 1 ||
              !item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
          )
            out.push(['button not reachable', item.textContent, r.top, r.bottom])
        }
        const t = document.querySelector('.innerTable')
        if (t && t.scrollWidth > t.clientWidth + 1)
          out.push('table overflow ' + t.scrollWidth + '/' + t.clientWidth)
        return out.slice(0, 6)
      })
      if (defects.length) flags.push([width, name, defects])
      if (photo || defects.length)
        await p.screenshot({ path: resolve(out, width + '-' + name + '.png') })
    }
    for (const [w, h] of [
      [320, 568],
      [360, 720],
      [390, 844],
      [430, 932],
      [768, 1024],
    ]) {
      width = w
      Object.assign(filed, trips[4], { purpose: '自用车' })
      await p.setViewportSize({ width: w, height: h })
      await p.goto('https://offline.invalid/')
      await p.locator('.mytrip').first().waitFor()
      await inspect('mine', w === 320 || w === 390)
      await tap('确认还车')
      await dialog.locator('[name=parking]').fill('地下停车场 B1-318')
      await inspect('return', w === 390)
      await tap('关闭', dialog)
      await tap('用车申请', p.locator('nav'))
      await p.locator('#request').waitFor()
      await tap('预约 / 自选时间')
      await inspect('apply', w === 320 || w === 390)
      await tap('全部日期')
      await dialog.locator('[data-mode=pm]').tap()
      await inspect('calendar', w === 320 || w === 390)
      await dialog.locator('[data-date="2026-12-15"]').tap()
      await dialog.locator('button.primary').last().tap()
      await p.getByText(/暂无全程可用/).waitFor()
      await tap('HR 管理', p.locator('nav'))
      await p.locator('.tripline').first().waitFor()
      await inspect('hr', w === 320 || w === 390)
      await tap('月历')
      await dialog.locator('[data-mode=exact]').tap()
      await inspect('hr-calendar', w === 320 || w === 390)
      await tap('关闭', dialog)
      const trip = p.locator('.tripline').first()
      await trip.scrollIntoViewIfNeeded()
      await trip.locator('summary').tap()
      await inspect('more', w === 320 || w === 390)
      await trip.locator('summary').tap()
      await tap('提醒还车', trip)
      await inspect('remind')
      await tap('关闭', dialog)
      await tap('确认收车', trip)
      await dialog.locator('textarea').fill('电量 100%，已收回车钥匙')
      await p.setViewportSize({ width: w, height: Math.min(h, 388) })
      await dialog.locator('[name=keys]').check()
      await dialog.locator('.wide.primary').scrollIntoViewIfNeeded()
      await inspect('receive', w === 390)
      await p.setViewportSize({ width: w, height: h })
      await tap('关闭', dialog)
      await tap('车队管理', p.locator('nav'))
      await button('修改规则').waitFor()
      await inspect('fleet', w === 320 || w === 390)
      await tap('保养')
      await dialog.locator('input[type=checkbox]').uncheck()
      await inspect('maintenance', w === 320 || w === 390)
      await tap('关闭', dialog)
      await tap('统计与导出', p.locator('nav'))
      await button('信息大屏').waitFor()
      await inspect('report', w === 320 || w === 390)
      await tap('作废')
      await inspect('void', w === 320 || w === 390)
      await dialog.locator('textarea').fill('行程变更')
      await tap('确认作废', dialog)
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(posts.at(-1).action, 'void')
      assert.equal(posts.at(-1).scope, undefined)
      assert.equal(posts.at(-1).note, '行程变更')
      await p.locator('tbody').getByText('已作废').waitFor()
      await p.locator('.el-message').first().waitFor({ state: 'hidden' })
      await tap('信息大屏')
      await p.locator('.dayCar').first().waitFor()
      await inspect('wall', w === 320 || w === 390)
      const days = p.locator('.stripJump [data-jump]')
      assert.equal(await days.count(), 7)
      await p.locator('.paging [aria-label="下一组"]').tap()
      assert.equal(await days.first().getAttribute('data-jump'), date(7))
      await tap('今天', p.locator('.paging'))
      for (const n of [15, 31, 7]) {
        await p.locator('[data-span="' + n + '"]').tap()
        assert.equal(await days.count(), n)
        assert.equal(await p.locator('.stripJump button:disabled').count(), Math.max(0, n - 15))
        assert.equal(await days.first().getAttribute('data-jump'), date(0))
        assert.match(await days.nth(1).innerText(), /全天满/)
        await inspect('wall-' + n, w === 320 || w === 390)
        await days.nth(Math.min(n - 1, 14)).tap()
        assert.equal(
          await p.locator('.stripJump .active').getAttribute('data-jump'),
          date(Math.min(n - 1, 14))
        )
        await p.locator('.dayCar').first().tap()
        assert.match(
          await p.locator('.sheet h3').first().innerText(),
          new RegExp(String(14 + Math.min(n - 1, 14)) + ' 日')
        )
        await p.locator('.sheetHead button').tap()
        await tap('今天', p.locator('.paging'))
      }
      await p.locator('.dayCar').first().tap()
      await p.locator('.sheet').waitFor()
      await inspect('sheet')
      await p.locator('.sheetHead button').tap()
      await tap('历史用车')
      await p.locator('[data-total]').waitFor()
      await inspect('history', w === 320 || w === 390)
      await p.locator('[data-chart=vehicle]').tap()
      await p.locator('[data-vrank]').first().tap()
      await p.locator('.drill tbody tr').first().waitFor()
      await inspect('detail', w === 320 || w === 390)
      if (await p.locator('.pages button').last().isEnabled()) {
        await p.locator('.pages button').last().tap()
        await p.locator('.pages button').first().tap()
      }
      await p.locator('.popTop button').tap()
      await p.locator('#close').tap()
      // Confirm the phone presents the original handover before allowing a correction.
      const first = trips[0]
      first.feedback = '停放：地下停车场 A-01 · 充电：已充满'
      await tap('今日调度', p.locator('nav'))
      await trip.getByText(/地下停车场 A-01/).waitFor()
      await trip.locator('summary').tap()
      await tap('改派车辆', trip)
      await dialog.locator('[name=car]').nth(1).check()
      await dialog.getByText(/反馈为误填/).waitFor()
      assert.equal(await dialog.locator('[name=keys]').isChecked(), false)
      await inspect('swap-feedback', w === 320 || w === 390)
      await dialog.locator('[name=keys]').check()
      await commit()
      assert.equal(posts.at(-1).action, 'swap')
      assert.equal(posts.at(-1).ackFeedback, 1)
      assert.equal(posts.at(-1).keys, 1)
      delete first.feedback
      const before = { ...first }
      Object.assign(first, { end: now, held: 1, maintenance: 1 })
      issues.push({
        ...issues[0],
        id: 2,
        car: 1,
        plate: cars[0].plate,
        opened: now,
        plannedEnd: date(0) + 'T11:00',
      })
      await tap('车队管理', p.locator('nav'))
      await p.getByText('请先办理收车', { exact: true }).waitFor()
      await tap('个人用车', p.locator('nav'))
      const tip = p.locator('.return-tip').first()
      await tip.getByText(/请勿驾驶/).waitFor()
      assert.equal(await tip.locator('button').count(), 0)
      await inspect('held-due', w === 320 || w === 390)
      issues.pop()
      base.trips[0] = trips[0] = before
      console.log('touch', w, h, 'layout findings', JSON.stringify(flags.filter((x) => x[0] === w)))
    }
    assert.deepEqual(errors, [])
    assert.equal(flags.length, 0)
    console.log(
      'PASS mobile navigation, employee / HR dialogs, phone height with keyboard, vehicle management, wall and history'
    )
    return
  }
  await p.goto('https://offline.invalid/')
  await shot('desk')
  await click('月历')
  await p.locator('[data-date="2026-12-15"]').waitFor()
  assert.match(await dialog.innerText(), /许曼/)
  await shot('hr-calendar')
  await click('关闭')
  await click('提醒还车')
  await shot('remind')
  await commit()
  assert.equal(posts.at(-1).action, 'remind')
  await click('确认收车')
  await dialog.locator('textarea').fill('电量已满')
  await dialog.locator('[name=keys]').check()
  await shot('receive')
  await commit()
  assert.equal(posts.at(-1).note, '电量已满')
  await nav('个人用车')
  await click('确认还车')
  await dialog.locator('[name=parking]').fill('B1')
  await dialog.locator('[name=charge]').selectOption({ label: '充电中' })
  await shot('feedback')
  await commit()
  assert.equal(posts.at(-1).scope, 'personal')
  await click('申请用车')
  await click('全部日期')
  assert.doesNotMatch(await dialog.innerText(), /许曼|沈明/)
  const cell = (d) => p.locator('[data-date="' + date(d) + '"]')
  assert.match(await cell(1).innerText(), /全天满/)
  assert.match(await cell(2).innerText(), /有空/)
  await cell(2).click()
  await p.locator('[data-mode=am]').click()
  assert.match(await cell(2).innerText(), /上午满/)
  await p.setViewportSize({ width: 360, height: 800 })
  await shot('mobile-calendar')
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  await click('关闭')
  await click('预约 / 自选时间')
  const fill = async (name, s) => {
    const x = p.locator('#request [name=' + name + ']')
    await x.fill(s)
    await x.dispatchEvent('change')
  }
  await fill('startDay', date(3))
  await fill('startTime', '22:00')
  await fill('endDay', date(4))
  await fill('endTime', '02:00')
  await p.getByText(/暂无全程可用/).waitFor()
  await shot('cross-day')
  assert.equal(await p.locator('#request button.wide.primary').isDisabled(), false)
  await click('自用车')
  assert.equal(await p.getByText(/暂无全程可用/).count(), 0)
  await nav('HR 管理')
  await nav('车队管理')
  await click('记录')
  await dialog.getByText(/轮胎检查/).waitFor()
  await click('关闭')
  await shot('management')
  await click('修改规则')
  await dialog.locator('[name=horizon]').selectOption('15')
  await shot('policy')
  await dialog.locator('[name=maxAdvance]').fill('5')
  await commit()
  assert.equal(posts.at(-1).maxAdvance, 5)
  await click('保养')
  await dialog.locator('[type=datetime-local]').fill('2026-12-15T08:00')
  await dialog.locator('[name=note]').fill('例保')
  await shot('maintenance')
  await commit()
  assert.equal(posts.at(-1).start, 'now')
  await click('删除')
  await dialog.locator('textarea').fill('置换')
  await shot('retire')
  await commit()
  assert.equal(posts.at(-1).action, 'retire')
  await p.setViewportSize({ width: 1440, height: 900 })
  await nav('统计与导出')
  await click('信息大屏')
  await p.locator('.dategrid').waitFor()
  assert.equal(await p.locator('.dateLine button').count(), 31)
  await shot('overview')
  await click('按车分屏')
  assert.equal(await p.locator('.carBoard').count(), 4)
  await shot('tiles')
  await p.locator('.carId').nth(1).click()
  await p.locator('.gaps').first().click()
  base.cars = cars.slice(1)
  await poll()
  assert.equal(await p.locator('.sheetHead h2').innerText(), cars[1].plate)
  assert.equal(await p.locator('.carId b').innerText(), cars[1].plate)
  base.cars = cars.slice(2)
  await poll()
  assert.equal(await p.locator('.sheet').count(), 0)
  assert.equal(await p.locator('.carBoard').count(), 2)
  base.cars = cars
  await poll()
  assert.equal(await p.locator('.carBoard').count(), 4)
  console.log('PASS detail and zoom retain vehicle ID through removal and close on removal of target')
  await click('三轴合看')
  await p.locator('.multi.rendered canvas').waitFor()
  await shot('space')
  await p.locator('.solid').first().click()
  await p.locator('.sheet').waitFor()
  await p.keyboard.press('Escape')
  await click('单日明细')
  await p.locator('.dayCar').first().waitFor()
  await shot('day')
  await click('隐藏姓名')
  const checkHidden = async () => {
    await poll()
    await p.locator('.dategrid').waitFor()
    assert.equal(await p.locator('#privacy').innerText(), '显示姓名')
    const visible = await p.locator('.wall').innerText()
    assert.ok(!names.some((name) => visible.includes(name)))
  }
  base.policy.last = date(6)
  await checkHidden()
  assert.equal(await p.locator('.dateLine button').count(), 7)
  await p.locator('[data-span="15"]').click()
  const outside = p.locator('[data-day="' + date(9) + '"]')
  assert.ok(await outside.isEnabled())
  await outside.click()
  assert.match(await p.locator('.digRows').innerText(), /未开放新申请/)
  assert.doesNotMatch(await p.locator('.wall').innerText(), /许曼|沈明|周宁|宋远|林佳|陈安/)
  await shot('hr-readonly')
  base.policy.first = date(1)
  base.now = date(1) + 'T00:01'
  await checkHidden()
  assert.equal(await p.locator('.dateLine button').first().getAttribute('data-day'), date(1))
  base.policy.first = date(0)
  base.policy.last = date(30)
  base.now = now
  await checkHidden()
  console.log('PASS masked names survive policy changes and midnight')
  assert.doesNotMatch(await p.locator('.wall').innerText(), /许曼|沈明|周宁/)
  await click('历史用车')
  await p.locator('[data-total]').waitFor()
  const total = async () => Number(await p.locator('[data-total]').innerText())
  const sum = (days) => history.filter((x) => x.d >= date(-days)).reduce((s, x) => s + x.n, 0)
  assert.equal(await total(), sum(91))
  assert.doesNotMatch(await p.locator('.history').innerText(), /许曼|沈明|周宁/)
  await click('显示姓名')
  await shot('history')
  await p.locator('[data-range="1"]').click()
  await p.waitForFunction(
    (n) => Number(document.querySelector('[data-total]')?.textContent) === n,
    sum(30)
  )
  await p.locator('[data-chart=vehicle]').click()
  await p.locator('[data-vrank]').first().click()
  await p.locator('.drill tbody tr').first().waitFor()
  await click('下一页')
  await p.getByText('YC00010').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('[data-person] [data-lane]').first().click()
  await p.locator('.drill tbody tr').first().waitFor()
  await shot('detail')
  await p.keyboard.press('Escape')
  await p.setViewportSize({ width: 390, height: 844 })
  await shot('phone-history')
  await p.locator('#close').click()
  assert.deepEqual(errors, [])
  console.log(
    'PASS browser role separation, reminders, feedback, maintenance, quota, day gaps, cross-day continuity, four views including WebGL, name masking, monthly and quarterly history and pagination'
  )
}
try {
  await run()
} catch (e) {
  console.error(errors)
  await browser
    .contexts()[0]
    .pages()[0]
    .screenshot({ path: resolve(out, 'failure.png') })
  throw e
} finally {
  await browser.close()
}
