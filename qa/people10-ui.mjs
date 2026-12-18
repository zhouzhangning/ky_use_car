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
        ccGrant: '',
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
    const page = await browser.newPage({ viewport: { width, height: width === 320 ? 640 : 844 } })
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
      if (p === '/api/v1/hr/people') {
        if (!user.admin) errors.push('unauthorized call')
        if (route.request().method() === 'POST') {
          const { id, rev, operation, scope } = route.request().postDataJSON()
          const m = people.find((x) => x.id === id)
          if (m.rev !== rev || scope !== 'hr' || id !== people[2].id) errors.push('incorrect target')
          if (operation === 'copy') {
            const { enabled, grant } = route.request().postDataJSON()
            if (grant !== m.ccGrant || ![0, 1].includes(enabled)) errors.push('incorrect copy state')
            m.ccGrant = enabled ? 'a'.repeat(32) : ''
            return send({
              grant: m.ccGrant,
              message: enabled ? '已开启审批通过抄送' : '已取消审批通过抄送',
            })
          }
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
          people: people.filter((x) => x.name.includes(q) || String(x.department) === q),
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
            ...document.querySelectorAll('dialog,dialog form,.people,.controls'),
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
        const copy = dialog.getByRole('checkbox', { name: '周小妍 审批通过抄送' })
        assert.equal(await copy.isChecked(), false)
        await copy.click()
        await dialog.getByText('周小妍 · 已开启审批通过抄送').waitFor()
        assert.equal(await copy.isChecked(), true)
        await dialog.getByRole('searchbox').fill('26')
        await button('查询').click()
        await dialog.getByText('赵明', { exact: true }).waitFor({ state: 'detached' })
        assert.equal(await copy.isChecked(), true)
        await copy.click()
        await dialog.getByText('周小妍 · 已取消审批通过抄送').waitFor()
        assert.equal(await copy.isChecked(), false)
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
