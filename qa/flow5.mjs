// Offline review of the built cloud client and business code. No requests to real accounts.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { board, command, snapshot, choices } from '../deploy/cloudflare/fleet.mjs'
import { random, row, stmt } from '../deploy/cloudflare/common.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { launch, syncApprovals, reconcile } from '../deploy/cloudflare/approval.mjs'
import { reportData } from '../deploy/cloudflare/reports.mjs'
const root = resolve(import.meta.dirname, '..')
const folder = resolve(root, 'deploy/cloudflare')
const dist = resolve(root, 'frontend/dist-cloud')
const require = createRequire(resolve(folder, 'package.json'))
const fallback = resolve(root, '../.cache/verify-free-1213/cf/node_modules/miniflare')
const { Miniflare } = require(
  process.env.MINIFLARE_DIR || (existsSync(fallback) ? fallback : 'miniflare')
)
const { chromium } = require(require.resolve('playwright', { paths: [resolve(root, '../.qa'), root] }))
const mf = new Miniflare({
  host: '127.0.0.1',
  modules: true,
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("local")}}',
  d1Databases: ['DB'],
})
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
})
const output = {}
const real = global.fetch
const U = (id, hr = false) => ({ id, name: id, hr, rev: 1 })
const alice = U('scan-owner'),
  hr = U('调度员', true)
const at = (t) => '2026-12-13T' + t,
  next = (t) => '2026-12-14T' + t
const start = at('09:00'),
  end = at('10:00')
const fakeForms = new Map(),
  messages = []
const env = { FLEET_MODE: 'owner', OA_OWNER: 'mock-owner', WORK_NOTICES: 'on', DING_SECRET: 'local' }
let oa = 'agree'
global.fetch = async (url, opt) => {
  const path = new URL(url)
  if (path.pathname.endsWith('/accessToken'))
    return Response.json({ accessToken: 'mock', expireIn: 7200 })
  if (path.pathname.endsWith('/processInstances')) {
    if (opt.method === 'POST') {
      if (oa === 'failed') return Response.json({ code: 'mockfailure' }, { status: 400 })
      const key = 'local' + fakeForms.size
      fakeForms.set(key, JSON.parse(opt.body))
      return Response.json({ instanceId: key })
    }
    const key = path.searchParams.get('processInstanceId')
    return Response.json({
      result: {
        ...fakeForms.get(key),
        processInstanceId: key,
        status: 'COMPLETED',
        result: 'agree',
        operationRecords: [{ type: 'EXECUTE_TASK_NORMAL', userId: 'mock-owner', result: 'agree' }],
      },
    })
  }
  if (path.pathname.endsWith('asyncsend_v2')) {
    const req = JSON.parse(opt.body)
    messages.push(req.msg.text.content)
    return Response.json({ errcode: 0, task_id: messages.length })
  }
  if (path.pathname.endsWith('getsendresult'))
    return Response.json({ errcode: 0, send_result: { unread_user_id_list: ['mock-owner'] } })
  throw Error('Unexpected request')
}
try {
  const db = (env.DB = await mf.getD1Database('DB'))
  const source = (f) =>
    readFileSync(resolve(folder, f), 'utf8')
      .replace(/^--.*$/gm, '')
      .trim()
  await db.exec(source('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const f of ['approval.sql', 'upgrade4.sql', 'upgrade7.sql'])
    for (const sql of source(f).split(/;\s*(?=CREATE )/)) await db.prepare(sql).run()
  const apply = (user, data, time = start) => command(db, user, { ...data, token: random(16) }, time)
  const attempt = async (promise) => {
    try {
      await promise
      return 200
    } catch (e) {
      if (!e.status) throw e
      return [e.status, e.message]
    }
  }
  const make = async (purpose, time = start) => {
    const x = await apply(alice, { action: 'apply', start: 'now', durationMinutes: 60, purpose }, time)
    await launch(env, alice, x.id)
    return x.id
  }
  const data = (time, user = hr) => snapshot(db, time, false, { user })
  const state = async (id, time) => (await data(time, alice)).trips.find((t) => t.id === id)?.state
  const first = await make('现场服务')
  const blocked = await attempt(make('现场服务。'))
  assert.equal(blocked[0], 409)
  const second = await make('其它时间', at('10:00'))
  await syncApprovals(env, true)
  output.overlap = {
    changedText: blocked[0],
    adjacent: fakeForms.size === 2,
    approved: [await state(first, start), await state(second, start)],
  }
  output.shortWindow = { at0955: await state(first, at('09:55')), at1000: await state(first, end) }
  const assigned = await apply(hr, { id: first, action: 'assign', rev: 2, car: 1 }, at('09:55'))
  assert.deepEqual(output.overlap.approved, ['pending', 'pending'])
  assert.equal((await attempt(make('已批准后改事由')))[0], 409)
  assert.equal((await attempt(make('部分重叠', at('09:17'))))[0], 409)
  await notify(env, at('09:55'))
  await apply(hr, { id: first, action: 'cancel', keys: 1, rev: 3, note: '车辆调整' }, at('09:56'))
  await apply(hr, { id: second, action: 'decline', rev: 2, note: '无可用车辆' }, at('09:56'))
  await notify(env, at('09:57'))
  output.messagesAfterAssignCancelAndDecline = messages.slice()
  assert.equal(
    messages.length,
    3,
    'A fresh dispatch near the deadline already tells the employee when to return'
  )
  output.savedOAAfterHRDecline = await row(
    db,
    'SELECT state,status,note FROM trips JOIN trip_oa ON trip=id WHERE id=?',
    second
  )
  oa = 'failed'
  const failed = await make('重试测试', '2098-01-01T09:00')
  const failureStatus = await state(failed, '2098-01-01T09:00')
  oa = 'agree'
  const originalCount = fakeForms.size
  const resubmit = await attempt(make('重试测试', '2098-01-01T09:01'))
  assert.equal(resubmit[0], 409)
  await reconcile(env, hr, failed, 'retry')
  output.retry = {
    before: failureStatus,
    resubmit: resubmit[0],
    instancesAfterResubmissionAndRetry: fakeForms.size - originalCount,
  }
  await syncApprovals(env, true)
  const seed = async (
    id,
    user,
    from,
    to,
    car = null,
    stage = 'pending',
    picked = null,
    finished = null
  ) => {
    await db.batch([
      stmt(
        db,
        `INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,car,picked,finished)
   VALUES(?,?,?,?,?,?,?,1,'',?,?,?)`,
        id,
        user.id,
        user.name,
        '样例' + id,
        from,
        to,
        stage,
        car,
        picked,
        finished
      ),
      stmt(
        db,
        "INSERT INTO trip_oa(trip,instance,status,due) VALUES(?,?,'approved',0)",
        id,
        'demo' + id
      ),
    ])
  }
  const ui = async (who, d, fn, width = 390) => {
    const p = await browser.newPage({ viewport: { width, height: 844 } })
    const errors = []
    p.setDefaultTimeout(5000)
    p.on('pageerror', (e) => errors.push(e.message))
    await p.route('**/*', async (r) => {
      const url = new URL(r.request().url()),
        path = url.pathname
      if (path === '/' || path === '/icons.svg' || path.startsWith('/assets/'))
        return r.fulfill({ path: dist + (path === '/' ? '/index.html' : path) })
      const send = (json) => r.fulfill({ json })
      if (path === '/api/v1/config')
        return send({
          service: 'fleet-java-scan',
          mode: 'production',
          ding: { test: false, scan: true },
          user: who,
          csrf: 'local',
          accounts: {},
        })
      if (path === '/api/v1/board')
        return send({ ...board(d, who, url.searchParams.get('day')), workNotices: true })
      if (path === '/api/v1/hr/review') return send({ jobs: [], warnings: [], exceptions: [] })
      if (path === '/api/v1/hr/choices') return send(choices(d, Number(url.searchParams.get('id'))))
      if (path === '/api/v1/reminders') return send([])
      if (path === '/api/v1/commands')
        return r.fulfill({ status: 409, json: { error: '仅观察界面，不提交' } })
      return r.abort()
    })
    await p.goto('https://local.example.invalid/')
    await p.locator('nav').waitFor()
    await fn(p)
    if (errors.length) throw Error(errors[0])
    await p.close()
  }
  const viewer = U('访客甲')
  const soon = U('第一位申请人')
  await seed(101, soon, at('09:05'), at('10:05'), 1, 'booked')
  await seed(102, U('第二位申请人'), at('15:00'), at('16:00'), 1, 'booked')
  await seed(110, viewer, at('09:03'), at('09:30'))
  for (let i = 1; i <= 5; i++) await seed(110 + i, U('预约人' + i), next('10:00'), next('11:00'))
  const active = await data(start)
  // Exclude the separate far-future retry scenario for a six-item queue.
  const roster = { ...active, trips: active.trips.filter((t) => t.id >= 100) }
  await ui(
    hr,
    roster,
    async (p) => {
      output.next = await p.locator('.fleet-item .details p').first().innerText()
      await p.getByRole('button', { name: '分配车辆' }).first().click()
      await p.locator('dialog .pick').first().waitFor()
      output.assignChoices = {
        total: await p.locator('dialog input[type=radio]').count(),
        checked: await p.locator('dialog input:checked').count(),
      }
      await p.getByRole('button', { name: '关闭', exact: true }).click()
      output.firstQueue = await p.locator('.queue article .ref').allTextContents()
      await p.getByRole('button', { name: '下页', exact: true }).click()
      output.secondQueue = await p.locator('.queue article .ref').allTextContents()
      await p.getByRole('button', { name: '后一天' }).click()
      await p.waitForFunction(
        () => document.querySelector('input[aria-label="排期日期"]').value === '2026-12-14'
      )
      output.afterDateChange = {
        day: await p.locator('input[aria-label="排期日期"]').inputValue(),
        queue: await p.locator('.queue article .ref').allTextContents(),
      }
    },
    1360
  )
  await ui(hr, { ...roster, cars: roster.cars.slice(0, 1) }, async (p) => {
    await p.getByRole('button', { name: '分配车辆' }).first().click()
    await p.locator('dialog .pick').waitFor()
    assert.equal(await p.locator('dialog input:checked').count(), 0)
    assert.equal(await p.locator('dialog input:disabled').count(), 1)
    assert.equal(await p.getByRole('button', { name: '确认派车' }).count(), 0)
  })
  await ui(hr, { ...roster, cars: roster.cars.slice(1, 2) }, async (p) => {
    await p.getByRole('button', { name: '分配车辆' }).first().click()
    await p.locator('dialog input:checked').waitFor({ state: 'attached' })
    output.onlyCarPreselected = await p.locator('dialog input:checked').inputValue()
    assert.equal(output.onlyCarPreselected, '2')
  })
  const dualRole = { ...viewer, hr: true }
  await ui(dualRole, roster, async (p) => {
    await p.locator('nav').getByText('个人用车', { exact: true }).click()
    await p.locator('.mytrip').first().waitFor()
    assert.equal(await p.locator('h1').first().innerText(), '我的用车')
    await p.getByRole('button', { name: '申请用车', exact: true }).click()
    await p.locator('#request').waitFor()
    output.hrPersonal = true
    assert.equal(await p.locator('.mytrip').getByRole('button', { name: '分配车辆' }).count(), 0)
    await p.locator('nav').getByText('HR 管理', { exact: true }).click()
    await p.locator('.queue').getByRole('button', { name: '分配车辆' }).first().click()
    await p.locator('dialog .pick').first().waitFor()
  })
  const actingHR = { ...alice, hr: true }
  await ui(viewer, roster, async (p) => {
    await p.screenshot({ path: resolve(import.meta.dirname, '../../.cache/flow5-staff.png') })
    const heading = await p.locator('h1').first().innerText()
    const myFirstItemY = Math.round((await p.locator('article.mytrip').first().boundingBox()).y)
    assert.equal(heading, '我的用车')
    assert.equal(await p.locator('.mytrip').getByText('分配车辆').count(), 0)
    await p.locator('nav').getByText('用车申请', { exact: true }).click()
    await p.locator('#request .primary').waitFor()
    await p.screenshot({ path: resolve(import.meta.dirname, '../../.cache/flow5-form.png') })
    output.employee = {
      heading,
      submitY: Math.round((await p.locator('#request .primary').boundingBox()).y),
      myFirstItemY,
      dateInputs: await p.locator('input[type="date"]').count(),
      dateButtons: await p.locator('.week button').count(),
    }
    assert.equal(output.employee.dateButtons, 0)
    assert.equal(output.employee.dateInputs, 0)
    await p.getByText('全部日期', { exact: true }).click()
    await p.locator('[data-date="2026-12-27"]').click()
    await p.locator('dialog .primary').last().click()
    assert.equal(await p.locator('input[name=startDay]').inputValue(), '2026-12-27')
    assert.equal(await p.locator('input[name=endDay]').inputValue(), '2026-12-27')
    await p.getByRole('button', { name: '现在出发' }).click()
    assert.match(await p.locator('.booking-brief').innerText(), /09:00/)
    await p.getByRole('button', { name: '预约 / 自选时间' }).click()
    await p.locator('input[name=startTime]').fill('23:30')
    await p.locator('input[name=startTime]').dispatchEvent('change')
    assert.equal(await p.locator('input[name=endDay]').inputValue(), '2026-12-14')
    assert.equal(await p.locator('input[name=endTime]').inputValue(), '00:30')
    output.employee.lastDayAndOvernight = true
  })
  await ui(hr, roster, async (p) => {
    output.hrMobile = { heading: await p.locator('h1').first().innerText() }
    await p.locator('nav').getByText('今日调度', { exact: true }).click()
    await p.locator('.queue article').first().waitFor()
    await p.screenshot({ path: resolve(import.meta.dirname, '../../.cache/flow5-hr.png') })
    output.hrMobile.assignButtonY = Math.round(
      (await p.getByRole('button', { name: '分配车辆' }).first().boundingBox()).y
    )
  })
  const hold = await apply(
    hr,
    { action: 'issue', car: 1, kind: '车辆故障', detail: '样例停用' },
    at('09:06')
  )
  const blockedView = await data(at('09:07'), soon)
  await ui(soon, blockedView, async (p) => {
    assert.equal(await p.getByRole('button', { name: /确认取车|确认收车|取消用车/ }).count(), 0)
    assert.equal(await p.getByRole('button', { name: '确认还车', exact: true }).count(), 1)
    assert.match(await p.locator('.mytrip .warn').first().innerText(), /停用/)
    await p.getByRole('button', { name: '故障上报' }).click()
    assert.ok(await p.locator('dialog select[name=car]').isDisabled())
    await p.getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal(await p.getByRole('button', { name: '申请延期' }).count(), 0)
  })
  await apply(hr, { action: 'resolve', id: hold.id, note: '恢复' }, at('09:08'))
  await ui(soon, await data(at('09:09'), soon), async (p) => {
    await p.locator('.mytrip').getByRole('button', { name: '申请延期' }).click()
    await p.getByRole('button', { name: '延长 1 小时' }).click()
    assert.match(await p.locator('dialog').innerText(), /11:05/)
    await p.getByRole('button', { name: '自定义' }).click()
    await p.locator('dialog input[name=end]').fill(next('09:30'))
    await p.screenshot({ path: resolve(import.meta.dirname, '../../.cache/cloud7-extension.png') })
  })
  const future = U('未来客户')
  await seed(130, alice, start, end, 2, 'out', start)
  await seed(131, future, next('13:00'), next('14:00'))
  output.future = { out: choices(await data(at('09:44')), 131).cars[1].reason }
  const ret = await data(at('09:46'), alice)
  await ui(actingHR, ret, async (p) => {
    await p.locator('nav').getByText('HR 管理', { exact: true }).waitFor()
    await p.locator('.mytrip').getByRole('button', { name: '确认还车' }).waitFor()
    assert.equal(await p.getByRole('button', { name: '确认收车' }).count(), 0)
    await p.locator('nav').getByText('HR 管理', { exact: true }).click()
    await p
      .locator('.tripline')
      .filter({ hasText: alice.name })
      .getByRole('button', { name: '确认收车' })
      .click()
    await p.locator('dialog input[name=keys]').check()
    output.hrSelfInspection = true
  })
  await apply(hr, { id: 130, action: 'receive', rev: 1, keys: 1 }, at('09:51'))
  await apply(soon, { id: 101, action: 'extend', rev: 1, end: at('11:35') }, at('09:52'))
  const review = await data(at('09:53'))
  await ui(hr, review, async (p) => {
    await p
      .getByRole('button', { name: /延期.*1/ })
      .first()
      .click()
    await p.getByRole('button', { name: '拒绝延期' }).click()
    await p.locator('dialog textarea').fill('请核实车辆情况')
    await p.getByRole('button', { name: '关闭', exact: true }).click()
    await p.locator('.tripline summary').first().click()
    await p.locator('.tripline').first().getByRole('button', { name: '取消用车' }).click()
    await p.locator('dialog select').selectOption({ label: '员工未领车' })
    await p.locator('dialog input[name=keys]').check()
    await p.screenshot({ path: resolve(import.meta.dirname, '../../.cache/cloud7-cancel.png') })
  })
  await apply(hr, { id: 101, action: 'deny', rev: 2, note: '请核实车辆情况' }, at('09:53'))
  assert.match((await data(at('09:53'), soon)).trips.find((t) => t.id === 101).note, /请核实车辆情况/)
  const h = U('用车HR', true)
  await seed(145, h, start, end)
  const self = []
  for (const [j, action] of ['assign', 'receive'].entries())
    self.push(await attempt(apply(h, { id: 145, keys: 1, car: 3, rev: j + 1, action }, at('09:5' + j))))
  output.hrOwnAfterApproval = self
  const stale = U('行程卡住')
  await seed(150, stale, at('07:00'), at('08:00'), 3, 'out', at('07:00'))
  output.future.late = choices(await data(at('10:30')), 131).cars[2].reason
  await seed(151, U('跨日员工'), at('23:00'), next('10:00'))
  const month = await data(at('10:30'))
  output.queuePastDueVisible = board(month, hr).active.some((t) => t.id === 110)
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1001)
     INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note)
     SELECT 10000+i,'archive','archive','历史样本','2025-01-01T08:00','2025-01-01T09:00','cancelled',1,'' FROM n`
    )
    .run()
  output.statusReport = {
    actual: (await row(db, "SELECT COUNT(*) n FROM trips WHERE start LIKE '2025-%' AND state='done'")).n,
    response: await attempt(
      reportData(
        db,
        new URLSearchParams({ from: '2025-01-01', to: '2025-12-31', state: 'done' }),
        start,
        false
      )
    ),
  }
  assert.equal(output.statusReport.response, 200)
  const period = { from: '2025-01-01', to: '2025-12-31' }
  const blank = await (
    await reportData(db, new URLSearchParams({ ...period, state: 'done' }), start, false)
  ).json()
  assert.equal(blank.total, 0)
  assert.equal(
    (
      await attempt(reportData(db, new URLSearchParams({ ...period, state: 'cancelled' }), start, false))
    )[0],
    422
  )
  const fullReport = await (
    await reportData(db, new URLSearchParams({ from: '2026-01-01' }), at('09:38'), false)
  ).json()
  for (const [state, count] of Object.entries(fullReport.counts)) {
    const filtered = await (
      await reportData(db, new URLSearchParams({ from: '2026-01-01', state }), at('09:38'), false)
    ).json()
    assert.equal(filtered.total, count)
    assert.ok(filtered.rows.every((x) => x.state === state))
  }
  output.statusReport.statesChecked = Object.keys(fullReport.counts)
  output.retry.activeApproved = (await data('2098-01-01T09:02')).trips.filter(
    (t) => [failed].includes(t.id) && t.state === 'pending'
  ).length
  const trapped = await row(db, "SELECT count(*) n FROM notices WHERE phase IN ('cancel','decline')")
  output.staffBusinessCancelDeclineNotices = trapped.n
  assert.equal(output.retry.instancesAfterResubmissionAndRetry, 1)
  assert.equal(output.retry.activeApproved, 1)
  assert.match(output.next, /09:05/)
  assert.equal(output.firstQueue[0].trim(), 'YC00110')
  const concurrent = U('测试并发')
  const cross = { action: 'apply', start: at('23:30'), end: next('01:00') }
  const conflicts = await Promise.all(
    ['出差', '出差。', '外勤'].map((purpose) => attempt(apply(concurrent, { ...cross, purpose })))
  )
  assert.deepEqual(conflicts.map((x) => (x === 200 ? 200 : x[0])).sort(), [200, 409, 409])
  assert.equal(
    (
      await attempt(
        apply(concurrent, { ...cross, start: next('00:59'), end: next('02:00'), purpose: '跨日' })
      )
    )[0],
    409
  )
  assert.equal(
    await attempt(
      apply(concurrent, { ...cross, start: next('01:00'), end: next('02:00'), purpose: '相邻' })
    ),
    200
  )
  output.concurrent = [200, 409, 409]
  // Old data may have a second live request from before the guard was introduced.
  await seed(290, alice, '2098-01-01T09:01', '2098-01-01T10:01')
  await db.prepare("UPDATE trip_oa SET status='failed',instance=NULL WHERE trip=290").run()
  assert.equal((await attempt(reconcile(env, hr, 290, 'retry')))[0], 409)
  assert.equal((await row(db, 'SELECT count(*) n FROM approval_ops WHERE trip=290')).n, 0)
  assert.equal(output.hrMobile.heading, '今日调度')
  assert.deepEqual(self, [200, 200])
  assert.equal(output.staffBusinessCancelDeclineNotices, 2)
  assert.ok(output.messagesAfterAssignCancelAndDecline.some((m) => m.includes('取消')))
  assert.ok(output.messagesAfterAssignCancelAndDecline.some((m) => m.includes('未派车')))
  console.log(JSON.stringify(output))
} finally {
  global.fetch = real
  await browser.close()
  await mf.dispose()
}
