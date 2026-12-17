// Called by team10 in a disposable D1 with no live DingTalk requests.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { nowChina, random, row, stmt } from '../deploy/cloudflare/common.mjs'
import { command, snapshot, board, choices } from '../deploy/cloudflare/fleet.mjs'
import { identity } from '../deploy/cloudflare/identity.mjs'
const bump = (t, minutes) => new Date(Date.parse(t + 'Z') + minutes * 60000).toISOString().slice(0, 16)

export async function run({ env, db, login, receipts, mock, site }) {
  const admin = await login('root'),
    hr = await login('staffhr'),
    staff = await login('person')
  const now = nowChina(),
    at = (n) => bump(now, n)
  const note = '本地模拟张师傅借车'
  const data = { car: 1, start: at(-1440), end: at(90), note }
  const api = async (client = admin) => client.call('board?current=1&management=1')
  const state = async (n) =>
    board(await snapshot(db, at(n), false, { offline: true, multi: true, user: admin.user }), admin.user)
  await staff.cmd('loan', data, 403)
  await admin.cmd('loan', { ...data, scope: 'personal' }, 403)
  await hr.cmd('loan', { ...data, start: at(90) }, 400)
  await hr.cmd('loan', { ...data, end: at(-1) }, 400)
  await hr.cmd('loan', { ...data, car: 123 }, 409)
  const token = random(16)
  const { id } = await hr.cmd('loan', { ...data, token })
  assert.equal((await hr.cmd('loan', { ...data, token })).id, id)
  assert.equal((await api()).loans.length, 1)
  assert.equal((await api()).cars[0].status, '线下借出')
  for (const result of [await api(staff), await admin.call('board?scope=personal')]) {
    assert.ok(!result.loans && !JSON.stringify(result).includes(note))
    assert.equal(result.plan.find((x) => x.kind === 'loan').name, '已占用')
    assert.equal(result.cars[0].alerts.length, 0)
  }
  await staff.call('hr/vehicle?id=1', undefined, 403)
  await admin.cmd('loan', data, 409)
  await admin.cmd('retire', { car: 1, note }, 409)
  await admin.cmd('maintenance', { car: 1, start: at(10), end: at(20), note }, 409)
  const ref = { id, car: 1, rev: 1 }
  await staff.cmd('release', ref, 403)
  await admin.cmd('reloan', { ...ref, ...data, end: at(100) })
  await hr.cmd('release', ref, 409)
  await hr.cmd('reloan', { ...ref, ...data }, 409)
  assert.equal((await state(99)).cars[0].status, '线下借出')
  assert.equal((await state(100)).cars[0].status, '在库')
  assert.equal((await state(100)).loans.length, 0)
  assert.ok((await admin.call('hr/month?month=' + now.slice(0, 7))).days[+now.slice(8, 10) - 1].loans)
  await hr.cmd('release', { ...ref, rev: 2 })
  assert.equal((await api()).cars[0].status, '在库')
  assert.deepEqual(
    (await admin.call('hr/vehicle?id=1')).events.map((e) => e.action),
    ['release', 'reloan', 'loan']
  )
  await admin.cmd('loan', data, 409) // actual earlier occupancy cannot be overwritten
  const future = { car: 1, start: at(20), end: at(90) }
  const next = await admin.cmd('loan', future)
  assert.equal((await state(19)).cars[0].status, '在库')
  assert.equal((await state(20)).cars[0].status, '线下借出')
  await hr.cmd('release', { id: next.id, car: 1, rev: 1 })
  assert.equal((await state(20)).cars[0].status, '在库')
  const same = await Promise.allSettled([admin.cmd('loan', future), hr.cmd('loan', future)])
  assert.equal(same.filter((x) => x.status === 'fulfilled').length, 1)
  assert.match(same.find((x) => x.status === 'rejected').reason.message, /409/)
  assert.equal((await api()).loans.length, 1)
  await admin.cmd('maintenance', { car: 2, start: at(12), end: at(100), note })
  await hr.cmd('loan', { ...future, car: 2 }, 409)
  assert.equal((await row(db, 'SELECT count(*) n FROM trips')).n, 0)
  console.log(
    'PASS HR-only loans, late entry, privacy, retries, concurrent edits, automatic and early release, maintenance, history'
  )
  if (!process.argv.includes('--api-only')) await ui(site, admin, at)
  assert.equal(mock.sent.length, 0)
  assert.equal(receipts.size, 0)

  const submit = async (who, action, fields, n = 0) =>
    command(
      db,
      who,
      { action, token: random(16), ...fields },
      at(n),
      action === 'apply' ? await identity(env, who) : null,
      env
    )
  const apply = async (start, end) =>
    (await submit(staff.user, 'apply', { start: at(start), end: at(end), purpose: '本地模拟' })).id
  const approve = async (id) => {
    await stmt(db, "UPDATE trip_oa SET status='approved',instance=? WHERE trip=?", 'mock' + id, id).run()
    return { id, rev: 1, car: 1 }
  }
  const clash = async (p) => assert.rejects(p, (e) => e.status === 409 && /线下借车/.test(e.message))
  const ticket = await approve(await apply(10, 30))
  assert.match((await hr.call('hr/choices?id=' + ticket.id)).cars[0].reason, /线下借车/)
  await clash(submit(hr.user, 'assign', ticket))
  await submit(hr.user, 'assign', { ...ticket, car: 3 })
  await clash(submit(hr.user, 'swap', { ...ticket, rev: 2, keys: 1 }))
  await hr.cmd('loan', { ...future, car: 3 }, 409)
  const later = await approve(await apply(90, 120))
  await submit(hr.user, 'assign', later)
  await submit(hr.user, 'loan', { car: 1, start: at(120), end: at(160) })
  await submit(hr.user, 'receive', { id: ticket.id, rev: 2, keys: 1 }, 30)
  await clash(submit(hr.user, 'adjust', { id: later.id, rev: 2, end: at(130) }, 91))
  // A second day must not hide an overlap between a late return and a past loan.
  assert.equal((await state(150)).cars[0].status, '超时待收车')
  await clash(submit(hr.user, 'adjust', { id: later.id, rev: 2, end: at(3120) }, 3000))
  const retro = await approve(await apply(-180, -60))
  const past = await snapshot(db, at(1500), false, {
    multi: true,
    offline: true,
    assignment: retro.id,
    user: hr.user,
  })
  assert.match(choices(past, retro.id).cars[0].reason, /线下借车/)
  await clash(submit(hr.user, 'assign', { ...retro, handover: 'returned' }, 1500))
  await hr.cmd('loan', { car: 1, start: at(91), end: at(102) }, 409)
  const racing = await approve(await apply(190, 210))
  const decisions = await Promise.allSettled([
    submit(hr.user, 'assign', racing),
    submit(admin.user, 'loan', { car: 1, start: at(200), end: at(220) }),
  ])
  assert.equal(decisions.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(decisions.find((x) => x.status === 'rejected').reason.status, 409)
  await assert.rejects(submit(hr.user, 'loan', { car: 3, start: at(12), end: at(80) }, 35), /已有用车/)
  console.log('PASS dispatch, swaps, backfill, extension conflicts and adjacent intervals')
}
async function ui(site, admin, at) {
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
  try {
    for (const width of [390, 1360]) {
      const p = await browser.newPage({ viewport: { width, height: 844 } })
      p.setDefaultTimeout(9000)
      const errors = []
      p.on('pageerror', (e) => errors.push(e.message))
      await p.route('**/*', async (r) => {
        const req = r.request(),
          u = new URL(req.url()),
          path = u.pathname
        if (u.origin !== site) return r.abort()
        if (path === '/' || path === '/icons.svg' || path.startsWith('/assets/'))
          return r.fulfill({ path: dist + (path === '/' ? '/index.html' : path) })
        try {
          const json = await admin.call(
            path.slice('/api/v1/'.length) + u.search,
            req.postDataJSON() || undefined
          )
          return r.fulfill({ json })
        } catch (e) {
          errors.push(e.message)
          return r.fulfill({ status: 409, json: { error: e.message } })
        }
      })
      const btn = (name) => p.getByRole('button', { name, exact: true })
      await p.goto(site)
      await btn('车队管理').click()
      await btn('线下借车').nth(2).click()
      const active = width === 390
      const release = active ? '提前释放' : '取消计划'
      await p.locator('input[name="start"]').fill(at(active ? -60 : 15))
      await p.locator('input[name="end"]').fill(at(160))
      await p.locator('textarea[name="note"]').fill('本地界面验收')
      if (process.env.FLEET_QA_DIR)
        await p.screenshot({ path: resolve(process.env.FLEET_QA_DIR, 'loan-modal-' + width + '.png') })
      await btn('确认占用').click()
      const loan = p.locator('.offline-loans article').filter({ hasText: '本地界面验收' })
      await loan.getByText(active ? '借出中' : '待借出').waitFor()
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      if (process.env.FLEET_QA_DIR)
        await p.screenshot({
          path: resolve(process.env.FLEET_QA_DIR, 'loan-board-' + width + '.png'),
          fullPage: true,
        })
      await loan.getByText('修改').click()
      await p.locator('input[name="end"]').fill(at(175))
      await btn('保存修改').click()
      await loan.getByText(new RegExp(at(175).slice(11))).waitFor()
      await loan.getByText(release).click()
      await btn('确认' + release).click()
      await loan.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
      await p.close()
      console.log('PASS built HR interface on width ' + width)
    }
  } finally {
    await browser.close()
  }
}
