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
const now = '2026-12-13T14:22'
const sample = {
  now,
  revision: 1,
  policy: {
    first: '2026-12-13',
    last: '2026-12-27',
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
  for (const [width, role] of [
    [1360, 'admin'],
    [390, 'admin'],
    [320, 'admin'],
    [375, 'delegated'],
    [360, 'hr'],
    [390, 'staff'],
  ]) {
    const user = {
      id: 'a'.repeat(32),
      name: '王晓明',
      hr: role !== 'staff',
      admin: role === 'admin' || role === 'delegated',
      rev: 1,
      needsReviewer: role === 'staff',
    }
    const applications = []
    const errors = [],
      actions = []
    const people = ['王晓明', '赵明', '周小妍', '测试员工名字很长用于检查移动端换行后的按钮位置'].map(
      (name, i) => ({
        id: i ? String(i).repeat(32) : user.id,
        name,
        active: true,
        rev: 1,
        hr: i < 2,
        admin: !i,
        primary: !i && role === 'admin',
        department: i === 2 ? 26 : 12,
        checked: Date.UTC(2026, 11, 13, 3, 30),
        approval: i === 3 ? '缺少审批人' : '已匹配审批人',
        issue: i === 3 ? '通讯录核验失败，请检查权限或稍后重试' : '',
      })
    )
    const native = width === 390 && role === 'admin'
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 640 : 844 },
      ...(native
        ? { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 DingTalk/7.6.0' }
        : {}),
    })
    let recipients = [],
      saves = 0,
      signed = 0,
      lookups = 0
    if (native)
      await page.addInitScript(() => {
        window.nuva = {
          require: () => (ok, fail, group, api, data) => {
            if (
              group + '.' + api === 'runtime.permission.requestJsApis' &&
              data.corpId === 'test-org' &&
              data.jsApiList.includes('biz.contact.complexPicker')
            )
              return ok({})
            if (
              group + '.' + api === 'biz.contact.complexPicker' &&
              data.corpId === 'test-org' &&
              data.appId === '12' &&
              data.multiple === false &&
              data.maxUsers === 1 &&
              !data.responseUserOnly
            ) {
              if (window.delaySelection) {
                window.lateSelection = () => ok({ users: [{ emplId: 'staff' }] })
                return
              }
              if (window.returnDepartment)
                return ok({ departments: [{ id: 26 }], users: [{ emplId: 'staff' }], selectedCount: 1 })
              return ok({
                users: [{ emplId: 'staff', name: '错误姓名' }],
                departments: [],
                selectedCount: 1,
              })
            }
            fail({ errorCode: '2', errorMessage: 'unexpected JSAPI' })
          },
        }
      })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(6500)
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
          ding: { test: false, scan: true, automatic: true },
        })
      if (p === '/api/v1/board') {
        const actor =
          url.searchParams.get('scope') === 'personal' ? { ...user, hr: false, admin: false } : user
        return send({ ...board(sample, actor), approvalRequired: true, workNotices: false })
      }
      if (p === '/api/v1/hr/review') return send({ jobs: [], exceptions: [], warnings: [] })
      if (p === '/api/v1/reminders') return send([])
      if (p === '/api/v1/commands') {
        applications.push(route.request().postDataJSON())
        return send({ id: 1 })
      }
      if (p === '/api/v1/hr/people/picker') {
        signed++
        return send({
          corpId: 'test-org',
          agentId: '12',
          signature: 'signature',
          nonceStr: 'abc',
          timeStamp: 100,
        })
      }
      if (p === '/api/v1/hr/people/lookup') {
        lookups++
        assert.equal(route.request().postDataJSON().ding, 'staff')
        return send({ people: [people[2]] })
      }
      if (p === '/api/v1/hr/people/departments')
        return send({
          departments: [
            { department: 12, count: 3 },
            { department: 26, count: 1 },
          ],
        })
      if (p === '/api/v1/hr/people/copies') {
        assert.equal(role, 'admin')
        if (url.searchParams.has('history'))
          return send({
            history: [{ seq: 1, actor: user.name, happened: now, detail: '新增 · 周小妍' }],
          })
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON()
          assert.deepEqual(body, {
            scope: 'hr',
            version: String(saves),
            add: saves ? [] : [{ id: people[2].id, rev: 1 }],
            remove: saves ? [people[2].id] : [],
            clear: saves ? 1 : 0,
          })
          recipients = saves ? [] : [people[2]]
          saves++
        }
        return send({ version: String(saves), recipients })
      }
      if (p === '/api/v1/hr/people') {
        if (!user.admin) errors.push('unauthorized call')
        if (route.request().method() === 'POST') {
          const { id, rev, operation, scope } = route.request().postDataJSON()
          const m = people.find((x) => x.id === id)
          if (m.rev !== rev || scope !== 'hr' || id !== people[2].id) errors.push('incorrect target')
          assert.notEqual(operation, 'copy')
          if (operation !== 'sync') m.rev++
          if (['grant', 'revoke', 'promote'].includes(operation)) {
            m.hr = operation !== 'revoke'
            m.admin = operation === 'promote'
          }
          if (operation === 'disable' || operation === 'restore') m.active = operation === 'restore'
          actions.push(operation)
          return send({ message: '已核验' })
        }
        const q = url.searchParams.get('q')
        return send({
          canAssignAdmins: role === 'admin',
          ...(role === 'admin' ? { copyCount: recipients.length } : {}),
          people: people.filter((x) =>
            url.searchParams.has('department')
              ? String(x.department) === url.searchParams.get('department')
              : x.name.includes(q) || String(x.department) === q || x.id.slice(0, 8) === q
          ),
          more: false,
        })
      }
      errors.push(p)
      return route.abort()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const fit = async () =>
      assert.deepEqual(
        await page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              'dialog,dialog form,.people,.controls,.leaf,.tree,.cc-list,.tools'
            ),
          ]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.className || e.tagName)
        ),
        []
      )
    await page.goto('https://ui.example.invalid/')
    await page.locator('nav').waitFor()
    assert.equal((await page.locator('header .brand').innerText()).trim(), '用车申请Plus')
    assert.ok((await page.title()).includes('用车申请Plus'))
    if (user.hr) {
      await button('车队管理').click()
      await page.getByRole('heading', { name: '车队管理' }).waitFor()
      await fit()
      if (user.admin) {
        await button('管理人员').click()
        const dialog = page.locator('dialog')
        await dialog.getByText('周小妍', { exact: true }).waitFor()
        assert.equal(
          await dialog.locator('article').first().getByText('停用', { exact: true }).count(),
          0
        )
        await fit()
        if (process.env.PEOPLE_SCREENSHOTS)
          await page.screenshot({
            path: resolve(process.env.PEOPLE_SCREENSHOTS, 'people-' + width + '.png'),
          })
        assert.equal(await dialog.getByRole('checkbox').count(), 0)
        await button('组织架构').click()
        if (!native) {
          await dialog.getByRole('button', { name: /部门 26/ }).click()
          await fit()
          await button('查看').click()
        }
        await button('全部人员').waitFor()
        assert.equal(await dialog.locator('article').count(), 1)
        assert.match(await dialog.innerText(), /周小妍/)
        await button('全部人员').click()
        if (role === 'admin') {
          await button('审批抄送 · 0 人').click()
          await button('编辑名单').click()
          assert.ok(await button('核对变更').isDisabled())
          if (native) {
            await page.evaluate(() => (window.delaySelection = true))
            await button('添加人员').click()
            await page.waitForFunction(() => !!window.lateSelection)
            await button('改用已登记人员').click()
            await page.evaluate(() => {
              window.delaySelection = false
              window.lateSelection()
            })
            await dialog.getByRole('button', { name: /部门 26/ }).click()
            await button('添加').waitFor()
            assert.equal(lookups, 1)
            await button('返回编辑').click()
            await page.evaluate(() => (window.returnDepartment = true))
            await button('添加人员').click()
            await dialog.getByText(/不能选择整个部门/).waitFor()
            assert.equal(lookups, 1)
            await button('返回编辑').click()
            await page.evaluate(() => (window.returnDepartment = false))
          }
          await button('添加人员').click()
          if (!native) {
            await dialog.getByRole('searchbox').fill('周小妍')
            await button('查询').click()
            await button('添加').click()
          }
          await dialog.getByText('待新增', { exact: true }).waitFor()
          await fit()
          await button('取消').click()
          await button('继续编辑').click()
          await button('核对变更（1）').click()
          await fit()
          assert.equal(saves, 0)
          await button('确认保存').click()
          await button('变更记录').click()
          await dialog.getByText('新增 · 周小妍').waitFor()
          await button('返回审批抄送').click()
          await button('编辑名单').click()
          await button('移除').click()
          await button('撤销').click()
          assert.ok(await button('核对变更').isDisabled())
          await button('移除').click()
          await button('核对变更（1）').click()
          await button('确认清空名单').click()
          await dialog.getByText('暂未设置收件人').waitFor()
          assert.equal(saves, 2)
          assert.equal(signed, native ? 1 : 0)
          assert.equal(lookups, native ? 2 : 0)
          await button('返回人员与权限').click()
        } else assert.equal(await dialog.getByText(/审批抄送/).count(), 0)
        await dialog.getByRole('searchbox').fill('26')
        await button('查询').click()
        await dialog.getByText('赵明', { exact: true }).waitFor({ state: 'detached' })
        assert.equal(await dialog.getByRole('checkbox').count(), 0)
        await button('改角色').click()
        assert.ok(await button('保存角色').isDisabled())
        assert.equal(await dialog.getByRole('radio').count(), role === 'admin' ? 3 : 2)
        await fit()
        if (process.env.PEOPLE_SCREENSHOTS)
          await page.screenshot({
            path: resolve(process.env.PEOPLE_SCREENSHOTS, 'roles-' + width + '.png'),
          })
        await dialog.getByRole('radio', { name: /^调度员/ }).check()
        await button('取消').click()
        assert.deepEqual(actions, [])
        const changes = role === 'admin' ? ['管理员', '调度员', '员工'] : ['调度员', '员工']
        for (const label of changes) {
          await button('改角色').click()
          await dialog.getByRole('radio', { name: new RegExp('^' + label) }).check()
          await button('保存角色').click()
          await dialog
            .getByText('周小妍 · 已设为' + label + '，请本人重新登录', { exact: true })
            .waitFor()
          await dialog.locator('.person-name small').filter({ hasText: label }).waitFor()
          await fit()
        }
        for (const label of ['停用', '恢复', '同步']) {
          await button(label).click()
          if (label !== '同步') {
            await fit()
            await button('确认' + label).click()
          }
          await dialog.getByText('周小妍 · 已核验', { exact: true }).waitFor()
          await dialog.getByText('周小妍', { exact: true }).waitFor()
        }
        assert.deepEqual(actions, [
          ...(role === 'admin' ? ['promote'] : []),
          'grant',
          'revoke',
          'disable',
          'restore',
          'sync',
        ])
        await button('关闭').click()
      } else assert.equal(await button('管理人员').count(), 0)
      await button('个人用车').click()
      await button('HR 管理').waitFor()
      assert.equal(await button('管理人员').count(), 0)
      await button('自用车').click()
      const plate = page.locator('#private-plate')
      const sendApply = page.locator('#request button.primary')
      await fit()
      await sendApply.click()
      assert.equal(await plate.evaluate((input) => input.validity.valueMissing), true)
      await plate.fill('   ')
      await sendApply.click()
      await page.getByText(/请填写完整的自用车车牌号/).waitFor()
      assert.equal(applications.length, 0)
      await plate.fill(' 浙a12345 ')
      await button('其它').click()
      assert.equal(await plate.count(), 0)
      await button('申请公司车').click()
      assert.equal(await plate.count(), 0)
      if (role === 'admin') await button('自用车').click()
      await sendApply.click()
      await page.locator('.mine-grid').waitFor()
      assert.equal(applications.length, 1)
      assert.equal(applications[0].privatePlate, role === 'admin' ? '浙A12345' : undefined)
    } else {
      await page.getByText(/尚未匹配审批人/).waitFor()
      assert.ok(await page.locator('#request button.primary').isDisabled())
      assert.equal(await button('车队管理').count(), 0)
    }
    await fit()
    assert.deepEqual(errors, [])
    await page.close()
    console.log('PASS people UI', width, role)
  }
} finally {
  await browser.close()
}
