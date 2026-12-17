import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { board } from '../deploy/cloudflare/fleet.mjs'
import { report } from '../deploy/cloudflare/reports.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require(
  require.resolve('playwright', {
    paths: [resolve(import.meta.dirname, '../../.qa'), import.meta.dirname],
  })
)
const dist = resolve(import.meta.dirname, '../frontend/dist-cloud')
const output = process.env.FLEET_QA_DIR || resolve(import.meta.dirname, '../../.cache')
const now = '2026-12-13T14:22'
const sample = {
  now,
  revision: 2,
  policy: { first: '2026-12-13', last: '2026-12-27', lead: 30, horizon: '15', label: '15 天', rev: 1 },
  cars: [1, 2, 3].map((id) => ({ id, plate: '测试车0' + id })),
  issues: [],
  recent: [],
  trips: [
    {
      id: 4,
      uid: 'employee',
      person: '测试员工',
      purpose: '测试申请',
      state: 'pending',
      label: '待派车',
      rev: 2,
      start: '2026-12-14T13:30',
      end: '2026-12-14T14:30',
      oa: 'approved',
      oaNumber: '012345678901234567890',
      note: '',
    },
  ],
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
})
try {
  for (const [width, hr, test] of [
    [1360, true, true],
    [390, true, true],
    [360, true, true],
    [1360, true, false],
    [390, false, false],
    [360, false, false],
    [320, false, false],
    [360, true, false],
    [320, true, false],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } })
    const user = { id: test ? 'scan-owner' : hr ? 'hr' : 'employee', name: '测试用户', hr, rev: 1 }
    const errors = []
    const fixture = structuredClone(sample),
      exception = hr && !test
    let received,
      blockOverdue = false
    const applications = []
    if (exception) {
      fixture.trips[0].identityBlocked = 1
      fixture.trips.push({
        ...fixture.trips[0],
        uid: 'account2',
        id: 5,
        state: 'out',
        label: '用车中',
        car: 1,
        plate: '测试车01',
        start: '2026-12-13T13:30',
        end: '2026-12-13T15:50',
        picked: '2026-12-13T13:30',
        rev: 4,
      })
    }
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url()),
        p = url.pathname
      if (p === '/' || p === '/icons.svg' || p.startsWith('/assets/'))
        return route.fulfill({ path: dist + (p === '/' ? '/index.html' : p) })
      const send = (json) => route.fulfill({ json })
      if (p === '/api/v1/config')
        return send({
          user,
          service: 'fleet-java-scan',
          mode: 'production',
          accounts: {},
          csrf: 'mock',
          ding: { test, scan: true },
        })
      if (p === '/api/v1/board') {
        const actor = url.searchParams.get('scope') === 'personal' ? { ...user, hr: false, admin: false } : user
        return send({ ...board(fixture, actor), workNotices: true })
      }
      if (p === '/api/v1/commands' && route.request().postDataJSON().action === 'apply') {
        applications.push(route.request().postDataJSON())
        return send({ id: 101, oa: 'review' })
      }
      if (p === '/api/v1/hr/choices' && test)
        return send({
          trip: fixture.trips[0],
          cars: fixture.cars.map((car) => ({
            ...car,
            reason:
              blockOverdue && url.searchParams.get('handover') === 'overdue'
                ? '申请人已安排用车或尚未完成交接'
                : '',
            ...(car.id === 1 && width === 360 ? { holdSince: '2026-12-13T14:08', held: true } : {}),
          })),
        })
      if (p === '/api/v1/commands' && test) {
        received = route.request().postDataJSON()
        return send({ id: received.id })
      }
      if (p === '/api/v1/commands' && exception) {
        received = route.request().postDataJSON()
        Object.assign(fixture.trips[1], {
          state: 'done',
          label: '已归还',
          finished: now,
          note: received.note,
          rev: 5,
        })
        return send({ id: 5 })
      }
      if (p === '/api/v1/hr/review')
        return send({
          jobs: [{ name: 'oa', result: 'ok', checked: now }],
          exceptions: [
            {
              id: 8,
              person: '测试用户',
              message: '审批回执不明',
              status: 'uncertain',
              end: '2026-12-15T12:30',
            },
          ],
          warnings: [],
        })
      if (p === '/api/v1/hr/report')
        return send(await (await report(sample, url.searchParams, false)).json())
      if (p === '/api/v1/reminders') return send([])
      errors.push(p)
      return route.abort()
    })
    await page.goto('https://ui.example.invalid/')
    await page.locator('nav').waitFor()
    const select = async (name) => page.locator('nav').getByRole('button', { name, exact: true }).click()
    const fit = async () =>
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        'overflow ' + width + ' ' + (await page.locator('h1').first().innerText())
      )
    if (hr) {
      await select('今日调度')
      await page.getByText('核对后关闭', { exact: true }).waitFor()
      assert.equal(await page.getByText('重试发起', { exact: true }).count(), 0)
      await fit()
      if (exception) {
        assert.equal(await page.getByRole('button', { name: '分配车辆' }).count(), 0)
        await page.getByRole('button', { name: '异常收车' }).click()
        const dialog = page.locator('dialog')
        await dialog.locator('textarea').fill('现场交还，已核对钥匙')
        await dialog.locator('button.primary').click()
        assert.equal(received, undefined)
        await dialog.locator('input[name=keys]').check()
        await fit()
        if (width === 360)
          await page.screenshot({
            path: resolve(output, 'cloud7-receive.png'),
          })
        await dialog.locator('button.primary').click()
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(received.action, 'receive')
        assert.equal(received.keys, 1)
        assert.equal(received.id, 5)
        assert.equal(received.rev, 4)
        assert.equal(await page.getByRole('button', { name: '退回', exact: true }).count(), 0)
        await fit()
      }
      await select('统计与导出')
      await page.getByText(/有效派车/).waitFor()
      assert.equal(await page.locator('input[name=from]').inputValue(), '2026-12-01')
      assert.equal(await page.locator('input[name=to]').inputValue(), '2026-12-31')
      await fit()
      await select('车队管理')
      await page.getByText('车队规则').or(page.getByText('用车规则')).first().waitFor()
      await fit()
      await select('个人用车')
    } else {
      assert.equal(await page.getByText('今日调度').count(), 0)
      await select('我的用车')
      await page.getByText('测试申请', { exact: false }).first().waitFor()
      await fit()
      await select('用车申请')
    }
    await page.getByText('提交钉钉审批').waitFor()
    await fit()
    await page.getByRole('button', { name: '预约 / 自选时间' }).click()
    await page.locator('input[name=startDay]').waitFor()
    await fit()
    const form = page.locator('#request')
    const company = form.getByRole('button', { name: '申请公司车', exact: true })
    const own = form.getByRole('button', { name: '自用车', exact: true })
    const other = form.getByRole('button', { name: '其它', exact: true })
    const note = form.locator('[name=purpose]')
    assert.equal(await company.getAttribute('aria-pressed'), 'true')
    assert.equal(await note.count(), 1)
    if (!hr) {
      await form.getByText('现在出发', { exact: true }).click()
      if (width === 390)
        await page.screenshot({
          path: resolve(output, 'cloud81-employee.png'),
        })
      await other.click()
      await note.fill('  ')
      await form.locator('button.primary').click()
      await form.getByText('请填写备注。').waitFor()
      assert.equal(applications.length, 0)
      await note.fill('  接送客户  ')
      await own.click()
      assert.equal(await note.count(), 1)
      await other.click()
      assert.equal((await note.inputValue()).trim(), '接送客户')
      await page.getByText('全部日期', { exact: true }).click()
      await page.getByRole('button', { name: '上月' }).click()
      await page.locator('[data-date="2026-11-12"]').click()
      await page.locator('dialog .primary').last().click()
      await form.getByText('实际归还', { exact: true }).waitFor()
      await fit()
      if (width === 390)
        await page.screenshot({ path: resolve(output, 'cloud81-other.png') })
      if (width === 360) await own.click()
      if (width === 320) {
        await form.locator('[name=startDay]').fill('2026-12-13')
        await form.locator('[name=startTime]').fill('14:00')
        await form.getByText(/实际出行时间/).waitFor()
      }
      await form.getByRole('button', { name: '提交钉钉补申请' }).click()
      await form.waitFor({ state: 'hidden' })
      assert.equal(applications.length, 1)
      assert.equal(applications[0].method, width === 360 ? 'private' : 'other')
      assert.equal(applications[0].scope, 'personal')
      assert.equal(applications[0].remark, '接送客户')
      assert.equal(applications[0].start, width === 320 ? '2026-12-13T14:00' : '2026-11-12T14:22')
      assert.equal(applications[0].end, width === 320 ? '2026-12-13T15:00' : '2026-11-12T15:22')
      await select('用车申请')
      assert.equal(await company.getAttribute('aria-pressed'), 'true')
      await other.click()
      assert.equal(await note.inputValue(), '')
      await own.click()
      await form.locator('button.primary').click()
      await form.waitFor({ state: 'hidden' })
      assert.equal(applications[1].method, 'private')
      assert.equal(applications[1].start, 'now')
      assert.notEqual(applications[0].token, applications[1].token)
    }
    if (test) {
      const archived = width === 390,
        delayed = width === 360
      Object.assign(fixture.trips[0], {
        retro: archived ? 'returned' : 'using',
        label: '补申请 · 待核实',
        start: archived ? '2021-12-01T12:00' : '2026-12-13T14:00',
        end: archived ? '2021-12-01T13:00' : delayed ? '2026-12-13T14:15' : '2026-12-13T15:00',
        purpose: '其它 · 接送客户',
      })
      if (delayed)
        fixture.issues.push({
          id: 17,
          car: 1,
          plate: '测试车01',
          kind: '车辆故障',
          detail: '途中检修',
          opened: '2026-12-13T14:08',
          reporter: 'HR',
          verifyKeys: true,
        })
      await select('HR 管理')
      await page.locator('.queue').getByRole('button', { name: '核实补申请' }).click()
      const dialog = page.locator('dialog')
      await dialog.locator('[name=car]').first().check()
      const commit = dialog.getByRole('button', { name: /确认并归档|确认补派|登记占用并保留停用/ })
      await commit.click()
      assert.equal(received, undefined)
      if (delayed) {
        blockOverdue = true
        await dialog.locator('[name=handover][value=overdue]').check()
        await dialog.getByText(/暂不能补派/).waitFor()
        assert.equal(await dialog.locator('[name=car]:enabled').count(), 0)
        assert.equal(await dialog.locator('[name=car]:checked').count(), 0)
        assert.equal(await commit.count(), 0)
        await dialog.locator('[name=handover][value=returned]').check()
        await dialog.locator('[name=car]:enabled').first().check()
        blockOverdue = false
      }
      await dialog.locator('[name=handover]').last().check()
      if (delayed) {
        await dialog.getByText(/本次登记不会解除停用/).waitFor()
        await dialog.locator('[name=car]').last().check()
        assert.equal(await dialog.locator('[name=handover]:checked').count(), 0)
        await dialog.locator('[name=car]').first().check()
        await dialog.locator('[name=handover]').last().check()
      }
      assert.equal(
        (await commit.innerText()).trim(),
        archived ? '确认并归档' : delayed ? '登记占用并保留停用' : '确认补派'
      )
      if (delayed)
        await page.screenshot({ path: resolve(output, 'cloud82-late.png') })
      if (archived) await page.waitForTimeout(350) // Let the native required-field hint fade.
      if (archived)
        await page.screenshot({ path: resolve(output, 'cloud81-hr.png') })
      await fit()
      await commit.click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(received.handover, archived ? 'returned' : delayed ? 'overdue' : 'using')
      assert.equal(received.car, 1)
      if (delayed) {
        received = undefined
        await select('车队管理')
        await page.getByRole('button', { name: '恢复使用' }).click()
        await dialog.locator('textarea').fill('现场核对车钥匙')
        await dialog.getByText(/若 测试车01 仍在外/).waitFor()
        await dialog.getByRole('button', { name: '确认处理' }).click()
        assert.equal(received, undefined)
        await dialog.locator('[name=keys]').check()
        await fit()
        await page.screenshot({ path: resolve(output, 'cloud82-resolve.png') })
        await dialog.getByRole('button', { name: '确认处理' }).click()
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(received.action, 'resolve')
        assert.equal(received.keys, 1)
        assert.equal(received.id, 17)
      }
    }
    assert.deepEqual(errors, [])
    console.log('PASS cloud UI', width, hr ? 'HR' : 'employee', test ? 'owner' : 'team')
    await page.close()
  }
} finally {
  await browser.close()
}
