import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { row } from '../deploy/cloudflare/common.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
const require = createRequire(import.meta.url)
export async function run({ env, worker, db, login, site, patches, mock }) {
  const { chromium } = require(
    require.resolve('playwright', {
      paths: [
        resolve(import.meta.dirname, '../../.qa'),
        import.meta.dirname,
        resolve(import.meta.dirname, '..'),
      ],
    })
  )
  const dist = resolve(import.meta.dirname, '../frontend/dist-cloud')
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  })
  patches.A = { name: '模拟同事甲' }
  patches.B = { name: '模拟同事乙' }
  await login('root')
  try {
    for (const width of [390, 1360, 320]) {
      const total = async () => (await row(db, 'SELECT count(*) n FROM trips')).n
      const initial = await total()
      const shot = async (page, kind) => {
        const fit = await page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('dialog,dialog form')].every(
            (n) => n.scrollWidth <= n.clientWidth + 1
          )
        )
        assert.ok(fit, 'viewport overflow ' + kind + ' ' + width)
        if (process.env.FLEET_SHOTS)
          await page.screenshot({
            path: resolve(process.env.FLEET_SHOTS, kind + '-' + width + '.png'),
            fullPage: kind !== 'close',
          })
      }
      let code = 'A'
      const tabs = await browser.newContext({ viewport: { width, height: 844 } })
      tabs.setDefaultTimeout(10000)
      const errors = [],
        pathLog = []
      await tabs.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url()),
          p = url.pathname
        if (url.origin === 'https://login.dingtalk.com' && p === '/oauth2/auth') {
          const redirect = new URL(url.searchParams.get('redirect_uri'))
          assert.equal(redirect.origin, site)
          redirect.searchParams.set('state', url.searchParams.get('state'))
          redirect.searchParams.set('authCode', code)
          return route.fulfill({ status: 302, headers: { location: redirect.href } })
        }
        if (url.origin !== site) {
          errors.push('Unexpected host')
          return route.abort()
        }
        if (p === '/' || p === '/icons.svg' || p.startsWith('/assets/'))
          return route.fulfill({ path: dist + (p === '/' ? '/index.html' : p) })
        const headers = await req.allHeaders()
        const response = await worker.fetch(
          new Request(url.href, { method: req.method(), headers, body: req.postData() || undefined }),
          env
        )
        const out = Object.fromEntries(response.headers)
        if (out['set-cookie']) out['set-cookie'] = response.headers.getSetCookie().join('\n')
        const data = await response.text()
        pathLog.push([
          p,
          response.status,
          ['/api/v1/config', '/api/v1/board'].includes(p) ? JSON.parse(data).user?.name || '-' : '',
        ])
        return route.fulfill({ status: response.status, headers: out, body: data })
      })
      const open = () => tabs.newPage()
      const first = await open()
      first.on('pageerror', (e) => errors.push(e.message))
      const start = async (page, name) => {
        await page.getByRole('button', { name: '钉钉授权登录', exact: true }).click()
        await page.getByText(name, { exact: true }).waitFor()
        await page.locator('#why').waitFor()
      }
      try {
        await first.goto(site)
        await start(first, '模拟同事甲')
        assert.equal(pathLog.some(([path]) => path === '/api/v1/board'), false, 'extra startup round trip')
        const note = '甲的未提交备注-模拟项目'
        const method = (name) => first.getByRole('button', { name, exact: true })
        const duration = (minutes) => first.locator('[data-act="duration"][data-id="' + minutes + '"]')
        const other = width === 390 ? '自用车' : '其它'
        await method(other).click()
        await method('预约 / 自选时间').click()
        const departure = first.locator('[name=startTime]')
        await departure.fill('15:37')
        await departure.dispatchEvent('change')
        await duration(240).click()
        assert.equal(await method(other).getAttribute('aria-pressed'), 'true')
        assert.equal(await departure.inputValue(), '15:37')
        assert.equal(await duration(240).getAttribute('aria-pressed'), 'true')
        await first.locator('#why').fill(note)
        const next = await open()
        await next.goto(site)
        await next.getByText('模拟同事甲', { exact: true }).waitFor()
        await next.getByRole('button', { name: '退出', exact: true }).click()
        await next.getByRole('button', { name: '钉钉授权登录', exact: true }).waitFor()
        code = 'B'
        await start(next, '模拟同事乙')
        const clean = (await next.locator('#why').inputValue()) === ''
        await first.bringToFront()
        await first.evaluate(() => window.dispatchEvent(new Event('online')))
        await first.getByRole('button', { name: '重新连接' }).click()
        await first.getByText('模拟同事乙', { exact: true }).waitFor()
        await first.locator('#why').waitFor()
        const oldDraftVisible = (await first.locator('#why').inputValue()) === note
        assert.equal(oldDraftVisible, false)
        assert.equal(await first.locator('#why').inputValue(), '')
        assert.ok(clean)
        assert.equal(await method('申请公司车').getAttribute('aria-pressed'), 'true')
        assert.equal(await method('现在出发').getAttribute('aria-pressed'), 'true')
        assert.equal(await duration(60).getAttribute('aria-pressed'), 'true')
        await shot(first, 'account')
        await first.reload()
        await first.getByText('模拟同事乙', { exact: true }).waitFor()
        const afterReload = await first.locator('#why').inputValue()
        assert.equal(afterReload, '')
        assert.equal(await total(), initial)
        console.log('PASS account switch resets method, time, duration and notes without creating a trip', width)
        await next.close()
        const ownNote = '乙的待确认申请'
        await first.locator('#why').fill(ownNote)
        patches.B.manager_userid = 'supervisor' + width
        await first.locator('#request button.primary').click()
        await first.getByText(/钉钉人员信息已更新/).waitFor()
        await first.getByRole('button', { name: '重新连接' }).click()
        await first.getByText('模拟同事乙', { exact: true }).waitFor()
        await first.locator('#why').waitFor()
        assert.equal(await first.locator('#why').inputValue(), ownNote)
        assert.equal(await total(), initial)
        mock.reviewer('wrong')
        const response = first.waitForResponse((r) => r.url().endsWith('/api/v1/commands'))
        await first.locator('#request button.primary').click()
        const reply = await response
        assert.equal(reply.status(), 200)
        const { id } = await reply.json()
        await syncApprovals(env, true)
        assert.equal((await row(db, 'SELECT error FROM trip_oa WHERE trip=?', id)).error, 'manual_check')
        await first.getByRole('button', { name: '退出', exact: true }).click()
        const auth = first.getByRole('button', { name: '钉钉授权登录', exact: true })
        await auth.waitFor()
        code = 'root'
        await auth.click()
        const close = first.getByRole('button', { name: '核实后关闭', exact: true })
        await close.click()
        const dialog = first.locator('dialog[open]')
        const confirm = dialog.getByRole('button', { name: '确认关闭本地申请' })
        assert.ok(await confirm.isDisabled())
        await dialog.locator('textarea').fill('已核对，未派车，重新申请')
        assert.ok(await confirm.isDisabled())
        await dialog.locator('input[type=checkbox]').check()
        await shot(first, 'close')
        await confirm.click()
        await dialog.waitFor({ state: 'detached' })
        await close.waitFor({ state: 'detached' })
        const trip = await row(db, 'SELECT state,note FROM trips WHERE id=?', id)
        assert.equal(trip.state, 'cancelled')
        assert.match(trip.note, /已核对，未派车/)
        assert.deepEqual(errors, [])
        console.log('PASS same-account draft restored after transfer and HR verified close', width)
      } finally {
        if (errors.length) console.log('flow', JSON.stringify(pathLog))
        await tabs.close()
      }
    }
  } finally {
    await browser.close()
  }
}
