// Isolated D1 with deterministic clocks and intercepted DingTalk delivery.
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { command, history, board, snapshot, reminders, choices } from '../deploy/cloudflare/fleet.mjs'
import { random, stmt, row } from '../deploy/cloudflare/common.mjs'
import { identity } from '../deploy/cloudflare/identity.mjs'
import { reportData } from '../deploy/cloudflare/reports.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
const require = createRequire(import.meta.url)

const root = resolve(import.meta.dirname, '../deploy/cloudflare')
const fallback = resolve(root, '../../../.cache/verify-free-1213/cf/node_modules/miniflare')
const { Miniflare } = require(existsSync(fallback) ? fallback : resolve(root, 'node_modules/miniflare'))
const mf = new Miniflare({
  host: '127.0.0.1',
  modules: true,
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("isolated")}}',
  d1Databases: ['DB'],
})
const raw = global.fetch
const env = {
  FLEET_MODE: 'team',
  APPROVAL_MODE: 'hr',
  WORK_NOTICES: 'on',
  HR_NOTICES: 'on',
  DING_SECRET: 'isolated',
  CORP_ID: 'team',
  CLIENT_ID: 'test',
  PROCESS_CODE: 'PROC-DEMO',
  APP_HOST: 'local.invalid',
  AGENT_ID: 1,
}
const [a, b, c, h, k] = ['a', 'b', 'c', 'h', 'k'].map((id, i) => ({
  id,
  name: id.toUpperCase(),
  hr: i > 2,
  rev: 1,
}))
let db, day
const messages = []
const at = (t) => '2099-05-' + String(day).padStart(2, '0') + 'T' + t
global.fetch = async (url, req) => {
  const p = new URL(url).pathname
  if (p.endsWith('/accessToken')) return Response.json({ accessToken: 'fake', expireIn: 7200 })
  if (p.endsWith('asyncsend_v2')) {
    const body = JSON.parse(req.body)
    messages.push([body.userid_list, body.msg.text.content.split('\n').at(-1)])
    return Response.json({ errcode: 0, task_id: messages.length })
  }
  if (p.endsWith('getsendresult'))
    return Response.json({ errcode: 0, send_result: { unread_user_id_list: ['a', 'b', 'c', 'h', 'k'] } })
  throw Error('network is disabled')
}
const run = async (u, action, body, t = '08:00') =>
  (
    await command(
      db,
      u,
      { action, token: random(16), ...body },
      at(t),
      action === 'apply' ? await identity(env, u) : null,
      env
    )
  ).id
const book = async (u, start, end, car = 1) => {
  const id = await run(u, 'apply', { start: at(start), end: at(end), purpose: 'simulated' })
  if (car) await run(h, 'assign', { id, rev: 1, car })
  return id
}
const trip = async (id, t) => (await history(db, id, at(t))).trip
const act = async (id, t, action, body = {}, u = h) =>
  run(u, action, { id, rev: (await trip(id, t)).rev, ...body }, t)
const receive = (id, t) => act(id, t, 'receive', { keys: 1 })
const extend = (id, t, end, u = a) => act(id, t, 'extend', { end: at(end) }, u)
const cancel = (id, t) => act(id, t, 'cancel', { keys: 1, note: '员工未领车' })
const seen = async (fn) => {
  try {
    await fn
    return 200
  } catch (e) {
    if (!e.status) throw e
    return e.status
  }
}
const report = async (t, query = {}) =>
  (
    await reportData(
      db,
      new URLSearchParams({ from: at(t).slice(0, 10), to: at(t).slice(0, 10), ...query }),
      at(t),
      false
    )
  ).json()
const dash = async (t, u = h) => board(await snapshot(db, at(t), false, { user: u, multi: true }), u)
const tick = async (t) => {
  const prev = messages.length
  for (let i = 0; i < 10; i++) {
    await notify(env, at(t))
    if (!(await row(db, "SELECT key FROM notices WHERE status='pending' LIMIT 1")))
      return messages.slice(prev)
  }
  assert.fail('Pending notice queue did not drain')
}
const read = (f) =>
  readFileSync(resolve(root, f), 'utf8')
    .replace(/^--.*$/gm, '')
    .trim()
const stop = (t, car = 1) => run(h, 'issue', { car, kind: '车辆故障', detail: '测试' }, t)
const restore = (id, t) => run(h, 'resolve', { id, note: '检修完成' }, t)
const sent = (out, u, pattern) => out.filter(([who, msg]) => who === u.id && pattern.test(msg)).length
const group = process.argv[2]
assert.ok(
  !group ||
    [
      'handover',
      'holds',
      'notices',
      'combined',
      'retro',
      'audit',
      'cloud9',
      'cloud91',
      'cloud92',
      'cloud93',
    ].includes(group)
)
try {
  db = env.DB = await mf.getD1Database('DB')
  await db.exec(read('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const f of ['approval.sql', 'upgrade4.sql', 'upgrade7.sql', '../pilot/hr-dispatch.sql'])
    for (const s of read(f).split(/;\s*(?=CREATE |DROP )/)) await db.prepare(s).run()
  await db.batch(
    [a, b, c, h, k].map((u) =>
      stmt(
        db,
        'INSERT INTO directory(uid,login_hash,display_name,ding,department,reviewer,hr) VALUES(?,?,?,?,1,?,?)',
        u.id,
        u.id,
        u.name,
        u.id,
        'r',
        +u.hr
      )
    )
  )

  if (!group || group === 'handover') {
    day = 1
    const x = await book(a, '09:00', '10:00'),
      y = await book(b, '10:00', '10:30'),
      z = await book(c, '10:30', '11:30')
    await tick('08:05')
    assert.equal(sent(await tick('10:01'), b, /请勿取车/), 1)
    await receive(x, '10:40')
    const missed = await trip(y, '10:41')
    assert.equal(missed.label, '待核实未领车')
    assert.equal(missed.delay, null)
    assert.equal((await trip(z, '10:41')).state, 'blocked')
    assert.equal(await seen(receive(y, '10:42')), 409)
    assert.equal(await seen(extend(y, '10:43', '11:00', b)), 409)
    const changes = await tick('10:46')
    assert.equal(sent(changes, b, /归还|还车/), 0)
    assert.equal(sent(changes, h, /核实是否未领车/), 1)
    assert.deepEqual(await reminders(db, b, at('10:46'), true), [])
    assert.equal((await report('10:46', { state: 'blocked' })).total, 2)
    await cancel(y, '10:47')
    const resumed = await tick('10:48')
    assert.equal(sent(resumed, c, /交接等待已解除/), 1)
    assert.equal(sent(await tick('10:49'), c, /交接等待已解除/), 0)
    assert.equal((await trip(z, '10:49')).state, 'out')
    const r = await report('10:49')
    assert.deepEqual([r.counts.done, r.unused, r.late], [1, 1, 1])
    await receive(z, '11:20')
    console.log('PASS missed handover, HR disposition, reports and recovery')

    day = 2
    const p = await book(a, '09:00', '10:00'),
      q = await book(a, '10:00', '11:00', 2)
    await tick('08:05')
    assert.equal(sent(await tick('10:00'), a, /请勿取车/), 1)
    await receive(p, '10:05')
    assert.equal(sent(await tick('10:06'), a, /测试车02 交接等待已解除/), 1)
    await receive(q, '10:45')
    day = 3
    const n = await book(a, '09:00', '10:00'),
      m = await book(b, '10:00', '10:15')
    await cancel(n, '10:15')
    assert.equal((await trip(m, '10:16')).label, '待核实未领车')
    await cancel(m, '10:17')
    console.log('PASS same person across cars, exact cutoff without a cron tick')
  }

  if (!group || group === 'holds') {
    day = 4
    const x = await book(a, '09:00', '10:00')
    const suspension = await stop('08:25')
    assert.equal(sent(await tick('08:26'), a, /已停用/), 1)
    const second = await stop('09:05')
    await restore(suspension, '09:06')
    assert.equal((await trip(x, '09:31')).state, 'blocked')
    assert.equal(await seen(extend(x, '09:32', '10:30')), 409)
    assert.equal(await seen(receive(x, '09:45')), 409)
    assert.deepEqual((await dash('10:16', a)).reminders, [])
    assert.equal(sent(await tick('10:16'), a, /归还|还车/), 0)
    await restore(second, '10:18')
    assert.equal((await trip(x, '10:19')).label, '待核实未领车')
    assert.equal((await report('10:19')).late, 0)
    await cancel(x, '10:20')
    console.log('PASS continuous holds before departure and after the cutoff')

    day = 5
    const y = await book(a, '09:00', '10:00')
    await tick('08:05')
    await extend(y, '09:03', '11:30')
    const mid = await stop('09:04')
    assert.equal(await seen(extend(y, '09:04', '10:15')), 409)
    assert.equal(await seen(act(y, '09:04', 'grant')), 409)
    await act(y, '09:04', 'deny', { note: '故障' })
    assert.equal(sent(await tick('09:05'), a, /已停用/), 1)
    assert.equal((await trip(y, '09:06')).state, 'out')
    await receive(y, '09:10')
    assert.equal((await dash('09:11')).cars[0].status, '停用')
    await restore(mid, '09:12')

    day = 6
    const z = await book(a, '09:00', '10:00')
    await tick('08:05')
    const late = await stop('10:02')
    assert.equal(sent(await tick('10:03'), a, /已停用/), 1)
    await receive(z, '10:10')
    await restore(late, '10:12')
    console.log('PASS in-use stop, denial before delivery, overdue stop and physical return')
  }

  if (!group || group === 'notices') {
    day = 7
    const x = await book(a, '09:00', '11:00')
    await tick('08:05')
    await act(x, '09:03', 'swap', { car: 2, keys: 1 })
    await extend(x, '09:03', '13:00')
    const sentNow = await tick('09:04')
    assert.equal(sent(sentNow, a, /已改派 测试车02/), 1)
    assert.equal(sent(sentNow, a, /测试车01/), 0)
    assert.equal(await seen(act(x, '09:05', 'swap', { car: 1, keys: 1 })), 400)
    await receive(x, '09:10')
    day = 8
    const y = await book(a, '09:00', '10:00')
    await tick('08:03')
    const first = await tick('10:15')
    await extend(y, '10:16', '11:00')
    const next = await tick('10:17')
    await act(y, '10:18', 'deny', { note: '核实中' })
    const last = await tick('10:19')
    for (const u of [h, k]) assert.equal(sent([...first, ...next, ...last], u, /已超时 15/), 1)
    await act(y, '10:21', 'adjust', { end: at('11:00') })
    assert.equal(sent(await tick('11:15'), h, /已超时 15/), 1)
    await receive(y, '11:20')
    console.log('PASS swap survives extension, HR once per person and actual deadline')

    day = 9
    const z = await book(a, '09:00', '10:00')
    const pause = await stop('08:50')
    await restore(pause, '09:05')
    const restored = await tick('09:06')
    assert.equal(sent(restored, a, /已停用/), 0)
    assert.equal(sent(restored, a, /解除/), 1)
    const again = await stop('09:10')
    await receive(z, '09:11')
    assert.equal(sent(await tick('09:12'), a, /已停用|归还/), 0)
    await restore(again, '09:15')
    console.log('PASS no stale stop after release or return')
  }

  if (!group || group === 'combined') {
    day = 10
    const prev = await book(a, '09:00', '10:00')
    const later = await book(b, '10:00', '11:00')
    await tick('08:03')
    await tick('10:01')
    const issue = await stop('10:02')
    await tick('10:03')
    await receive(prev, '10:04')
    assert.equal((await trip(later, '10:05')).state, 'blocked')
    assert.equal(sent(await tick('10:05'), b, /等待已解除|归还/), 0)
    await restore(issue, '10:06')
    const restored = await tick('10:07')
    assert.equal(sent(restored, b, /解除/), 1)
    assert.equal((await trip(later, '10:07')).state, 'out')
    await receive(later, '10:45')
    day = 11
    const u = await book(a, '09:00', '10:00')
    const v = await book(b, '10:00', '10:20')
    await tick('08:00')
    const other = await stop('09:45')
    await tick('10:01')
    await restore(other, '10:02')
    await receive(u, '10:02')
    const once = await tick('10:03')
    assert.equal(sent(once, b, /./), 1)
    assert.equal(sent(once, b, /解除/), 1)
    assert.equal(sent(once, b, /请勿取车/), 0)
    await receive(v, '10:15')
    console.log('PASS hold during wait and reverse release order, one current instruction')
    day = 12
    const old = await book(a, '09:00', '10:00')
    await tick('08:00')
    const early = await stop('08:30')
    await act(old, '09:04', 'swap', { car: 2, keys: 1 })
    await restore(early, '09:04')
    await extend(old, '09:04', '10:30')
    const fresh = await tick('09:05')
    assert.equal(sent(fresh, a, /测试车01|请勿取车/), 0)
    assert.equal(sent(fresh, a, /已改派 测试车02/), 1)
    assert.equal(await seen(act(old, '09:06', 'swap', { car: 1, keys: 1 })), 400)
    await act(old, '09:07', 'swap', { car: 1, keys: 1, note: '已核实尚未交车' })
    assert.match((await history(db, old, at('09:08'))).events.at(-1).detail, /已核实尚未交车/)
    await cancel(old, '09:09')
    assert.equal(sent(await tick('09:10'), a, /已改派|已停用/), 0)
    console.log('PASS stop, swap, extension, required verification reason and stale cancellation')
  }
  if (!group || group === 'retro') {
    day = 15
    const past = (u, start, end, purpose = '自用车') =>
      run(u, 'apply', { start: at(start), end: at(end), purpose }, '12:00')
    const confirm = (id, car, mode = 'returned', time = '12:03', actor = h) =>
      act(id, time, 'assign', { car, handover: mode }, actor)
    const eligible = async (id) =>
      choices(await snapshot(db, at('12:02'), false, { assignment: id, multi: true }), id).cars
    assert.equal(await seen(past(a, '08:00', '09:00', '其它 ·  ')), 400)
    const first = await past(a, '08:00', '09:00')
    assert.equal((await trip(first, '12:01')).retro, 'returned')
    assert.equal(await seen(confirm(first, 1, 'overdue')), 409)
    assert.equal((await trip(first, '12:01')).state, 'pending')
    assert.equal(sent(await tick('12:01'), h, /补申请/), 1)
    assert.equal(await seen(confirm(first, 1, 'returned', '12:02', a)), 403)
    assert.equal(await seen(confirm(first, 1, 'using')), 409)
    assert.equal(await seen(act(first, '12:02', 'assign', { car: 1 })), 409)
    await confirm(first, 1)
    const recorded = await trip(first, '12:04')
    assert.deepEqual(
      [recorded.state, recorded.picked, recorded.finished, recorded.checked, recorded.delay],
      ['done', at('08:00'), at('09:00'), at('12:03'), 0]
    )
    const out = await tick('12:04')
    assert.equal(sent(out, a, /已核实归档/), 1)
    assert.equal(sent(out, a, /领取|请还车/), 0)
    assert.equal((await dash('12:05')).cars[0].status, '在库')
    const done = await report('12:05', { state: 'done' })
    assert.equal(done.late, 0)
    const date = at('12:05').slice(0, 10)
    const params = new URLSearchParams({
      from: date,
      to: date,
      state: 'done',
      signature: done.signature,
      format: 'csv',
    })
    const csv = await (await reportData(db, params, at('12:05'), true)).text()
    const [header, data] = csv.split('\r\n').map((line) => line.split(',').map((v) => v.slice(1, -1)))
    assert.equal(data[header.indexOf('确认收车')], at('12:03'))
    assert.equal(data[header.indexOf('实际交还')], at('09:00'))
    assert.equal(await seen(past(a, '08:59', '09:10')), 409)
    const other = await past(b, '08:45', '09:10', '其它 · 送资料')
    assert.match((await eligible(other))[0].reason, /已有用车/)
    assert.equal(await seen(confirm(other, 1)), 409)
    await confirm(other, 2)
    const adjacent = await past(c, '09:00', '09:30')
    await confirm(adjacent, 1)
    console.log('PASS closed retro, approval, no ghost trip, same person/car, adjacent and reporting')

    day = 16
    const current = await past(a, '11:30', '12:30', '其它 · 外勤')
    assert.equal(await seen(confirm(current, 1)), 409)
    await confirm(current, 1, 'using')
    assert.equal((await trip(current, '12:04')).state, 'out')
    const archived = await past(b, '09:10', '10:00')
    await confirm(archived, 1)
    assert.equal((await dash('12:04')).cars[0].status, '预约用车中')
    assert.equal(await seen(cancel(current, '12:05')), 409)
    assert.equal(sent(await tick('12:06'), a, /已补派/), 1)
    assert.equal(sent(await tick('12:30'), a, /已到还车时间/), 1)
    await receive(current, '12:31')
    const boundary = await past(b, '11:00', '12:15')
    assert.equal(await seen(confirm(boundary, 2, 'using', '12:16')), 409)
    await confirm(boundary, 2, 'returned', '12:17')
    const normal = await run(
      c,
      'apply',
      { start: at('13:00'), end: at('14:00'), purpose: '自用车' },
      '12:00'
    )
    assert.equal((await trip(normal, '14:01')).state, 'expired')
    assert.equal(await seen(confirm(normal, 2, 'returned', '14:01')), 409)
    console.log(
      'PASS in-use retro, normal reminders, no premature archive and no revival of expired bookings'
    )
    day = 17
    const fault = await stop('08:30')
    await restore(fault, '09:30')
    const clash = await past(c, '08:35', '08:45')
    assert.match((await eligible(clash))[0].reason, /停用/)
    assert.equal(await seen(confirm(clash, 1)), 409)
    await confirm(clash, 2)
    const nowHeld = await stop('11:30')
    const historical = await past(a, '10:00', '11:00')
    await confirm(historical, 1)
    assert.equal((await dash('12:30')).cars[0].status, '停用')
    await restore(nowHeld, '12:31')
    const old = await run(
      b,
      'apply',
      { start: '2020-11-30T23:20', end: '2020-12-01T00:20', purpose: '自用车' },
      '12:35'
    )
    assert.equal((await dash('12:36')).active.find((t) => t.id === old).state, 'pending')
    const race = await Promise.all(
      [h, k].map((u) =>
        seen(run(u, 'assign', { id: old, rev: 1, car: 1, handover: 'returned' }, '12:38'))
      )
    )
    assert.deepEqual(race.sort(), [200, 409])
    assert.equal((await trip(old, '12:40')).finished, '2020-12-01T00:20')
    console.log(
      'PASS actual hold window, unrelated current hold, no lookback limit, concurrent HR archive'
    )
    day = 18
    const rush = await past(a, '11:50', '12:40')
    await confirm(rush, 1, 'using')
    await extend(rush, '12:04', '13:00')
    assert.equal(sent(await tick('12:05'), a, /已补派.*13:00/), 1)
    await receive(rush, '12:34')
    day = 19
    const delayed = await past(b, '11:50', '12:10')
    assert.equal((await trip(delayed, '12:40')).retro, 'using')
    const later = await run(
      a,
      'apply',
      { start: at('12:12'), end: at('12:30'), purpose: '自用车' },
      '12:33'
    )
    await confirm(later, 1, 'returned', '12:35')
    assert.equal(await seen(confirm(delayed, 1, 'overdue', '12:40')), 409)
    await confirm(delayed, 2, 'overdue', '12:40')
    assert.equal((await trip(delayed, '12:41')).state, 'late')
    const overdue = await tick('12:41')
    assert.equal(sent(overdue, b, /仍未确认收车/), 1)
    assert.equal(sent(overdue, b, /已补派/), 0)
    assert.equal(sent(overdue, h, /已超时/), 1)
    await receive(delayed, '12:45')
    assert.equal((await trip(delayed, '12:45')).delay, 35)
    console.log(
      'PASS extension before notification, delayed approval, overdue conflict window and recovery'
    )
  }
  if (!group || group === 'audit') {
    const apply = (u, start, end, clock) =>
      run(u, 'apply', { start: at(start), end: at(end), purpose: '自用车' }, clock)
    const register = (id, time, handover = 'using', car = 1) =>
      act(id, time, 'assign', { car, handover })
    const offered = async (id, t) =>
      choices(await snapshot(db, at(t), false, { assignment: id, multi: true }), id).cars[0]
    const availability = async (id, t) => (await trip(id, t)).slotStart
    day = 20
    const a1 = await apply(a, '09:00', '10:00', '09:05')
    const issue = await stop('09:15')
    assert.ok((await dash('09:16')).issues.find((i) => i.id === issue).verifyKeys)
    assert.equal(await seen(restore(issue, '09:17')), 409)
    const choice = await offered(a1, '09:18')
    assert.deepEqual([choice.reason, choice.held, choice.holdSince], ['', true, at('09:15')])
    await register(a1, '09:19')
    assert.equal((await dash('09:19')).cars[0].status, '停用')
    assert.equal(await seen(extend(a1, '09:19', '10:30')), 409)
    const paused = await tick('09:20')
    assert.equal(sent(paused, a, /已停用/), 1)
    assert.equal(sent(paused, a, /已补派|领取钥匙/), 0)
    await restore(issue, '09:21')
    const other = await apply(b, '09:45', '10:45', '09:25')
    assert.equal((await dash('09:35')).cars[0].status, '预约用车中')
    assert.equal((await dash('09:35', a)).reminders[0].id, a1)
    assert.equal(await seen(act(other, '09:40', 'assign', { car: 1 })), 409)
    assert.equal(sent(await tick('09:41'), b, /已派车/), 0)
    assert.equal(sent(await tick('10:00'), a, /已到还车时间/), 1)
    await receive(a1, '10:00')
    await act(other, '10:01', 'assign', { car: 1 })
    assert.equal(await availability(other, '10:02'), at('10:01'))
    await receive(other, '10:30')
    console.log(
      'PASS unverified release blocked, mid-trip hold preserved, no competing dispatch, reminder and return'
    )

    day = 21
    const f = await stop('09:15')
    await restore(f, '09:21')
    const x = await apply(a, '09:00', '10:00', '09:22')
    assert.equal((await offered(x, '09:23')).holdSince, at('09:15'))
    await register(x, '09:24')
    const heldAgain = await stop('09:25')
    await tick('09:26')
    assert.equal((await dash('10:00', a)).reminders[0].id, x)
    const due = await tick('10:00')
    assert.equal(sent(due, a, /请勿驾驶，请联系 HR 安排收车/), 1)
    await receive(x, '10:01')
    assert.equal((await dash('10:02')).cars[0].status, '停用')
    assert.equal((await dash('10:02', a)).reminders.length, 0)
    await restore(heldAgain, '10:03')
    const late = await stop('11:10')
    const done = await apply(b, '11:00', '11:20', '11:30')
    await register(done, '11:31', 'returned')
    assert.equal((await trip(done, '11:32')).finished, at('11:20'))
    assert.equal((await dash('11:32')).cars[0].status, '停用')
    const invalid = await apply(c, '11:10', '11:40', '11:41')
    assert.equal(await seen(register(invalid, '11:42', 'returned')), 409)
    await restore(late, '11:43')
    assert.equal(await seen(register(invalid, '11:44', 'returned')), 409)
    console.log(
      'PASS repaired and open incidents, actual return, no release by archive, hold at departure remains blocked'
    )

    for (const first of [true, false]) {
      day = first ? 22 : 23
      const ordinary = await apply(a, '09:00', '11:00', '08:15')
      const past = await apply(b, '09:00', '09:40', '09:45')
      if (first) await register(past, '10:00', 'returned')
      const assigned = first ? '10:02' : '10:00'
      await act(ordinary, assigned, 'assign', { car: 1 })
      if (!first) await register(past, '10:02', 'returned')
      const running = await trip(ordinary, '10:05')
      assert.deepEqual(
        [running.start, running.slotStart, running.picked],
        [at('09:00'), at(assigned), null]
      )
      await receive(ordinary, '10:45')
      const slots = (await dash('10:46')).cars[0].slots
      assert.equal(slots.length, 2)
      assert.ok(slots.some((x) => x.start === at(assigned) && x.end === at('10:45')))
      assert.ok(slots.some((x) => x.start === at('09:00') && x.end === at('09:40')))
      const adjacent = await apply(a, '09:40', assigned, '10:47')
      await register(adjacent, '10:48', 'returned')
      const conflict = await apply(c, '10:02', '10:12', '10:49')
      assert.equal(await seen(register(conflict, '10:50', 'returned')), 409)
      assert.equal((await report('10:51')).counts.done, 3)
    }
    console.log(
      'PASS both processing orders, no false pickup, adjacent same-person backfill, genuine conflict kept'
    )
    day = 24
    const prev = await book(a, '09:00', '10:00')
    const next = await book(a, '10:00', '11:00', 2)
    await receive(prev, '10:20')
    assert.equal(await availability(next, '10:21'), at('10:20'))
    await act(next, '10:25', 'swap', { car: 3, keys: 1 })
    await receive(next, '10:45')
    assert.equal(await availability(next, '10:46'), at('10:25'))
    const before = await apply(b, '10:00', '10:25', '10:47')
    await register(before, '10:48', 'returned', 3)
    const inside = await apply(c, '10:24', '10:26', '10:49')
    assert.equal(await seen(register(inside, '10:50', 'returned', 3)), 409)
    console.log('PASS same-person delayed handover, subsequent swap and historical overlap')
    day = 25
    const pending = await apply(a, '08:00', '09:00', '08:05')
    const issue1 = await stop('08:15')
    const issue2 = await stop('08:16')
    await restore(issue1, '08:50')
    assert.equal(await seen(restore(issue2, '09:01')), 409)
    await run(h, 'resolve', { id: issue2, keys: 1, note: '车和钥匙已收回' }, '09:02')
    await register(pending, '09:03', 'returned')
    assert.equal((await trip(pending, '09:04')).finished, at('09:00'))
    const start = at('23:30')
    day = 26
    const end = at('01:30')
    day = 25
    const across = await run(b, 'apply', { start, end, purpose: '自用车' }, '16:00')
    day = 26
    assert.equal((await trip(across, '00:20')).retro, null)
    await act(across, '00:20', 'assign', { car: 2 })
    const midnight = await apply(a, '00:01', '00:20', '00:21')
    await register(midnight, '00:22', 'returned', 2)
    assert.equal(await availability(across, '00:23'), at('00:20'))
    await receive(across, '00:45')
    console.log('PASS final hold release with custody check, overdue archive, cross-midnight assignment')
  }
  if (group === 'cloud9') {
    day = 28
    const apply = (u, start, end, method = 'company', remark = '测试', clock = '08:00') =>
      run(u, 'apply', { start: at(start), end: at(end), method, remark }, clock)
    const admin = (act, car, note = '测试') => run(h, act, { car, note })
    const service = (car, s, e) => run(h, 'maintenance', { car, start: at(s), end: at(e), note: '例保' })
    assert.equal(await seen(apply(a, '08:10', '09:00', 'other', '')), 400)
    assert.equal(
      await seen(
        run(h, 'policy', { rev: 1, horizon: '15', lead: 15, maxAdvance: 1, scope: 'personal' })
      ),
      403
    )
    await run(h, 'policy', { rev: 1, horizon: '15', lead: 15, maxAdvance: 1 })
    const pair = await Promise.allSettled([apply(a, '12:00', '13:00'), apply(a, '14:00', '15:00')])
    assert.equal(pair.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal(pair.find((x) => x.status === 'rejected').reason.status, 409)
    assert.equal((await dash('08:01', a)).policy.used, 1)
    const non = await apply(a, '10:00', '11:00', 'private')
    assert.equal(await seen(act(non, '08:01', 'assign', { car: 1 })), 409)
    await act(non, '08:02', 'archive')
    assert.equal((await trip(non, '08:03')).state, 'done')
    assert.equal(await seen(apply(a, '10:00', '10:30', 'other')), 409)
    const other = await apply(a, '06:00', '07:00', 'other')
    await act(other, '08:03', 'archive')
    assert.equal((await trip(other, '08:04')).retro, 'returned')
    await cancel(pair.find((x) => x.status === 'fulfilled').value, '08:05')
    assert.equal((await dash('08:06', a)).policy.used, 0)
    console.log(
      'PASS advance cap under concurrency, release, mode isolation, duplicate prevention and retro filing'
    )
    const id = await apply(a, '09:00', '10:00')
    await act(id, '08:10', 'assign', { car: 1 })
    assert.equal(await seen(admin('retire', 1)), 409)
    assert.equal(await seen(service(1, '09:59', '11:30')), 409)
    const plan = await service(1, '10:00', '12:00')
    const pending = await apply(b, '11:00', '12:30')
    assert.equal(await seen(act(pending, '08:22', 'assign', { car: 1 })), 409)
    assert.equal(await seen(service(1, '11:00', '14:00')), 409)
    const personal = await dash('09:01', c)
    assert.equal(personal.active, undefined)
    assert.equal(personal.plan.filter((x) => x.kind === 'ride').length, 1)
    assert(!personal.plan.some((x) => x.name === a.name || x.id || x.kind === 'private'))
    assert.equal(personal.cars[0].alerts.length, 0)
    assert.equal(await seen(act(id, '09:02', 'adjust', { end: at('10:30') })), 409)
    assert.equal(await seen(act(id, '09:03', 'feedback', {}, b)), 403)
    const rev = (await trip(id, '09:04')).rev
    await act(id, '09:05', 'feedback', { parking: 'B1', charge: '充电中', note: '入口旁' }, a)
    const active = await trip(id, '09:06')
    assert.equal(active.state, 'out')
    assert.equal(active.rev, rev)
    assert.match(active.feedback, /充电中/)
    assert.equal(await seen(act(id, '09:06', 'feedback', {}, a)), 409)
    await act(id, '09:07', 'remind')
    assert.equal(await seen(act(id, '09:07', 'remind')), 409)
    assert.equal(sent(await tick('09:08'), a, /HR 提醒还车/), 1)
    assert.equal((await reminders(db, a, at('09:46'), true)).length, 1)
    await act(id, '09:47', 'remind')
    await act(id, '09:48', 'receive', { keys: 1, note: '电量已满' })
    assert.equal(sent(await tick('09:49'), a, /HR 提醒还车/), 0)
    const closed = await trip(id, '09:50')
    assert.equal(closed.note, '电量已满')
    assert.match(closed.feedback, /B1/)
    assert.equal((await dash('10:01')).cars[0].status, '停用')
    assert.equal((await dash('12:01')).cars[0].status, '停用')
    assert.equal(await seen(restore(plan, '12:01')), 409)
    await run(h, 'resolve', { id: plan, note: '完成', keys: 1 }, '12:02')
    assert.equal((await dash('12:02')).cars[0].status, '在库')
    const cancelled = await service(3, '17:00', '18:00')
    await restore(cancelled, '12:03')
    await run(h, 'retire', { car: 1, note: '置换' }, '12:04')
    assert.equal((await dash('12:05')).cars.length, 2)
    assert.equal((await trip(id, '12:05')).plate, '测试车01')
    assert.equal(await seen(run(h, 'add', { plate: '测试车01' }, '12:06')), 400)
    await run(h, 'restore', { car: 1, note: '重新启用' }, '12:07')
    assert.equal((await dash('12:08')).cars.length, 3)
    console.log(
      'PASS planned maintenance, HR custody, reminder recipient and invalidation, feedback, return notes and vehicle removal'
    )
    const { statistics } = await import('../deploy/cloudflare/statistics.mjs')
    const q = new URLSearchParams({ from: '2099-05-28', to: '2099-05-28' })
    const totals = await statistics(db, q, '2099-05-29T00:00')
    assert.equal(
      totals.rows.reduce((s, t) => s + t.n, 0),
      3
    )
    q.set('version', String(totals.version))
    q.set('page', '1')
    q.set('car', '1')
    const detail = await statistics(db, q, '2099-05-29T00:00', true)
    assert.deepEqual(
      detail.rows.map((t) => t.id),
      [id]
    )
    const data = await report('12:10')
    const csv = await reportData(
      db,
      new URLSearchParams({
        from: '2099-05-28',
        to: '2099-05-28',
        format: 'csv',
        signature: data.signature,
      }),
      at('12:10'),
      true
    )
    const content = await csv.text()
    assert.match(content, /充电中/)
    assert.match(content, /电量已满/)
    const xlsx = await reportData(
      db,
      new URLSearchParams({
        from: '2099-05-28',
        to: '2099-05-28',
        format: 'xlsx',
        signature: data.signature,
      }),
      at('12:10'),
      true
    )
    const { unzipSync, strFromU8 } = require(resolve(root, 'node_modules/fflate'))
    const sheet = strFromU8(
      unzipSync(new Uint8Array(await xlsx.arrayBuffer()))['xl/worksheets/sheet1.xml']
    )
    assert.match(sheet, /充电中/)
    assert.match(sheet, /电量已满/)
    console.log('PASS history rollups and filtered detail, CSV and XLSX feedback and HR note')
  }
  if (group === 'cloud91') {
    const service = () =>
      run(h, 'maintenance', { car: 1, start: at('10:00'), end: at('11:00'), note: '计划保养' })
    const noncar = async (u, method, start, end) => {
      const id = await run(u, 'apply', { method, remark: '其它用车', start: at(start), end: at(end) })
      await act(id, '08:01', 'archive')
    }
    const feedback = (id, t, parking) => act(id, t, 'feedback', { parking, charge: '已充满' }, a)
    day = 20
    const x = await book(a, '09:00', '10:00')
    await noncar(a, 'private', '10:00', '11:00')
    await extend(x, '09:25', '10:40')
    const pending = await trip(x, '09:26')
    assert.equal(pending.end, at('10:00'))
    assert.equal(pending.requested, at('10:40'))
    assert.equal(await seen(act(x, '09:27', 'grant')), 409)
    await act(x, '09:28', 'deny', { note: '时段冲突' })
    assert.equal(await seen(act(x, '09:29', 'adjust', { end: at('10:15') })), 409)
    await receive(x, '09:55')
    day = 21
    const y = await book(a, '09:00', '10:00')
    await noncar(a, 'other', '10:30', '11:20')
    await noncar(b, 'private', '10:00', '11:00')
    await extend(y, '09:10', '10:30')
    assert.equal((await trip(y, '09:11')).end, at('10:30'))
    assert.equal(await seen(act(y, '09:12', 'adjust', { end: at('10:31') })), 409)
    assert.equal(await seen(act(y, '11:30', 'adjust', { end: at('11:40') })), 409)
    await extend(y, '11:31', '11:50')
    const waiting = (await dash('11:32')).active.find((t) => t.id === y)
    assert.match(waiting.extensionConflict, /本人其他申请冲突/)
    assert.equal(await seen(act(y, '11:33', 'grant')), 409)
    await receive(y, '11:35')
    console.log(
      'PASS private and other archives block conflicting extensions and HR edits, including elapsed conflicts and exact boundaries'
    )

    day = 22
    const f = await book(a, '09:00', '10:00')
    const rev = (await trip(f, '09:05')).rev
    await feedback(f, '09:10', 'A-01')
    for (const action of ['swap', 'cancel'])
      assert.equal(
        await seen(run(h, action, { id: f, rev, car: 2, keys: 1, note: '未交车' }, '09:12')),
        409
      )
    await act(f, '09:13', 'swap', { car: 2, keys: 1, ackFeedback: 1 })
    const next = await trip(f, '09:14')
    assert.equal(next.car, 2)
    assert.equal(next.feedback, null)
    await feedback(f, '09:40', 'B-02')
    await receive(f, '09:45')
    const logged = await history(db, f, at('09:46'))
    assert.match(logged.trip.feedback, /B-02/)
    assert.doesNotMatch(logged.trip.feedback, /A-01/)
    assert.equal(logged.events.filter((e) => e.action === 'feedback').length, 2)
    const exported = await reportData(
      db,
      new URLSearchParams({
        from: at('08:00').slice(0, 10),
        to: at('08:00').slice(0, 10),
        format: 'csv',
        signature: (await report('09:46')).signature,
      }),
      at('09:46'),
      true
    )
    const csv = await exported.text()
    assert.match(csv, /B-02/)
    assert.doesNotMatch(csv, /A-01/)
    const cancelled = await book(a, '11:00', '11:30')
    await feedback(cancelled, '11:02', '误报')
    await act(cancelled, '11:03', 'cancel', { keys: 1, ackFeedback: 1, note: '经核实未领车' })
    assert.equal((await trip(cancelled, '11:04')).feedback, null)
    console.log(
      'PASS stale swap/cancel blocked, new car accepts fresh feedback, exported details match, earlier feedback retained in history'
    )

    day = 23
    const m = await service()
    const z = await run(a, 'apply', { method: 'company', start: at('09:00'), end: at('12:30') }, '09:20')
    const bad = await run(
      b,
      'apply',
      { method: 'company', start: at('10:00'), end: at('11:30') },
      '10:07'
    )
    const register = (id, t) => act(id, t, 'assign', { car: 1, handover: 'using' })
    assert.equal(await seen(register(bad, '10:08')), 409)
    const opts = choices(
      await snapshot(db, at('10:10'), false, { user: h, multi: true, assignment: z }),
      z
    )
    const first = opts.cars.find((c) => c.id === 1)
    assert.ok(first.held && first.holdSince && !first.reason)
    await register(z, '10:10')
    assert.equal((await trip(z, '10:11')).state, 'out')
    assert.equal((await dash('10:11')).cars[0].status, '停用')
    assert.equal(await seen(restore(m, '10:15')), 409)
    assert.equal(await seen(run(h, 'resolve', { id: m, keys: 1, note: '不能提前恢复' }, '10:16')), 409)
    assert.equal((await trip(z, '11:01')).held, 1)
    assert.equal(sent(await tick('12:30'), a, /请勿驾驶/), 1)
    await receive(z, '12:32')
    assert.equal((await dash('12:33')).cars[0].status, '停用')
    await run(h, 'resolve', { id: m, keys: 1, note: '核实收车' }, '12:35')
    assert.equal((await dash('12:36')).cars[0].status, '在库')
    await cancel(bad, '12:37')
    day = 24
    const m2 = await service()
    const z2 = await run(
      a,
      'apply',
      { method: 'company', start: at('09:00'), end: at('10:15') },
      '09:40'
    )
    await act(z2, '11:03', 'assign', { car: 1, handover: 'overdue' })
    assert.equal((await trip(z2, '11:04')).state, 'late')
    assert.equal((await trip(z2, '11:04')).held, 1)
    await receive(z2, '11:10')
    await run(h, 'resolve', { id: m2, keys: 1, note: '核实收车' }, '11:11')
    console.log(
      'PASS in-use backfill during and after scheduled service, custody and stop retained until separately verified'
    )

    day = 25
    const m3 = await service()
    const before = await book(a, '09:00', '10:00')
    const after = await book(b, '11:00', '12:00')
    await tick('08:10')
    const due = await tick('10:00')
    assert.equal(sent(due, a, /请勿驾驶/), 1)
    assert.equal(sent(due, b, /请勿驾驶|请还车/), 0)
    assert.equal((await reminders(db, a, at('10:00'), true))[0].held, true)
    assert.equal(sent(await tick('10:20'), a, /仍待收车/), 1)
    assert.equal(sent(await tick('10:21'), a, /仍待收车/), 0)
    assert.equal((await trip(after, '11:02')).state, 'blocked')
    assert.equal((await reminders(db, b, at('11:02'), true)).length, 0)
    await receive(before, '11:05')
    assert.equal((await trip(after, '11:05')).state, 'blocked')
    await run(h, 'resolve', { id: m3, keys: 1, note: '已核实' }, '11:07')
    assert.equal((await trip(after, '11:07')).slotStart, at('11:07'))
    assert.equal((await reminders(db, a, at('11:08'), true)).length, 0)
    await receive(after, '11:50')
    console.log(
      'PASS scheduled service retains due and overdue reminders, no duplicate or wrong recipient, subsequent trip waits for both releases'
    )
  }
  if (group === 'cloud92') {
    day = 26
    const service = await run(h, 'maintenance', {
      car: 1,
      start: at('10:00'),
      end: at('11:00'),
      note: '例保',
    })
    const first = await book(a, '09:00', '10:00')
    const second = await book(b, '11:00', '12:00')
    await tick('08:02')
    await receive(first, '10:05')
    assert.equal(sent(await tick('10:59'), b, /请勿取车/), 0)
    assert.equal(sent(await tick('11:00'), b, /保养.*请勿取车/), 1)
    for (const time of ['11:01', '11:20']) assert.equal(sent(await tick(time), b, /请勿取车/), 0)
    await run(h, 'resolve', { id: service, keys: 1, note: '已核实' }, '11:21')
    const out = await tick('11:22')
    assert.equal(sent(out, b, /停用已解除/), 1)
    assert.equal(sent(out, b, /请勿取车/), 0)
    assert.equal((await trip(second, '11:22')).slotStart, at('11:21'))
    console.log('PASS maintenance overrun warns the next driver once, with release after confirmation')
    const { plan } = await dash('11:23')
    assert.ok(plan.some((t) => t.completed && t.id === first && t.end === at('10:05')))
    assert.ok(plan.some((t) => t.completed && t.kind === 'service' && t.end === at('11:21')))
    assert.ok(!(await dash('11:23', b)).plan.some((t) => t.completed || t.name === a.name))
    assert.equal(await seen(act(first, '11:24', 'void', { note: '误作废' })), 409)
    await receive(second, '11:50')
    console.log('PASS HR sees returned trips and closed service, personal plan does not disclose them')
    day = 27
    for (const [u, method] of [
      [a, 'private'],
      [b, 'other'],
    ]) {
      const spec = { start: at('13:00'), end: at('16:00'), remark: '测试' }
      const id = await run(u, 'apply', { method, ...spec })
      await act(id, '08:01', 'archive')
      const note = { note: '临时取消行程' }
      assert.equal(await seen(act(id, '08:02', 'void', note, u)), 403)
      assert.equal(await seen(act(id, '08:02', 'void', { ...note, scope: 'personal' })), 403)
      assert.equal(await seen(act(id, '08:02', 'void', { note: ' ' })), 400)
      assert.equal(await seen(act(id, '13:00', 'void', note)), 409)
      assert.equal(await seen(run(u, 'apply', { method: 'company', ...spec }, '08:03')), 409)
      await act(id, '08:04', 'void', note)
      assert.equal(await seen(act(id, '08:05', 'void', note)), 409)
      assert.equal((await trip(id, '08:05')).label, '已作废')
      assert.equal(sent(await tick('08:06'), u, /留档.*作废/), 1)
      assert.equal((await report('08:06')).archived || 0, 0)
      assert.ok(!(await dash('08:06')).plan.some((t) => t.id === id))
      await run(u, 'apply', { method: 'company', ...spec }, '08:07')
    }
    console.log(
      'PASS HR void for both non-fleet methods, mandatory reason, time, scope, audit and reuse'
    )
  }
  if (group === 'cloud93') {
    const { monthData } = await import('../deploy/cloudflare/fleet.mjs')
    const plan = () =>
      run(h, 'maintenance', { car: 1, start: at('10:00'), end: at('11:00'), note: '保养' })
    const finish = (id, t) => run(h, 'resolve', { id, keys: 1, note: '结束' }, t)
    for (const order of ['service-first', 'fault-first', 'cancel', 'swap']) {
      day = 1 + ['service-first', 'fault-first', 'cancel', 'swap'].indexOf(order)
      const m = await plan()
      const next = await book(b, '11:15', '12:15')
      assert.equal(sent(await tick('08:10'), b, /已派车/), 1)
      const issue = await stop('10:15')
      if (order === 'cancel' || order === 'swap') {
        if (order === 'cancel') await cancel(next, '10:16')
        else await act(next, '10:16', 'swap', { keys: 1, car: 2 })
        const change = await tick('10:17')
        assert.equal(sent(change, b, /已停用/), 0)
        assert.equal(sent(change, b, order === 'swap' ? /已改派/ : /已取消/), 1)
        await finish(m, '10:55')
        await finish(issue, '11:10')
        assert.equal(sent(await tick('11:15'), b, /停用|暂停/), 0)
        if (order === 'swap') await receive(next, '11:55')
        continue
      }
      const alerts = await tick('10:16')
      assert.equal(sent(alerts, b, /停用.*请勿取车/), 1)
      assert.equal(sent(alerts, a, /请勿取车/), 0)
      await finish(order === 'service-first' ? m : issue, '10:50')
      const resumed = await tick('10:51')
      assert.equal(sent(resumed, b, /停用已解除/), order === 'service-first' ? 0 : 1)
      if (order === 'fault-first') await finish(m, '10:55')
      const due = await tick('11:15')
      assert.equal(sent(due, b, /请勿取车|停用已解除/), 0)
      assert.equal((await trip(next, '11:15')).state, order === 'service-first' ? 'blocked' : 'out')
      if (order === 'service-first') {
        await finish(issue, '11:20')
        assert.equal(sent(await tick('11:21'), b, /停用已解除/), 1)
      }
      await receive(next, '11:55')
    }
    console.log(
      'PASS overlapping service and fault, both release orders, no stale warning after cancel or swap'
    )
    day = 5
    const first = at('').slice(0, 10)
    const flag = await run(
      a,
      'issue',
      { scope: 'personal', car: 1, kind: '其他异常', detail: '核查' },
      '10:00'
    )
    day = 6
    const second = at('').slice(0, 10)
    await run(h, 'hold', { id: flag }, '09:00')
    await finish(flag, '10:00')
    const use = await book(b, '11:00', '14:00', 0)
    await act(use, '10:05', 'assign', { car: 1 })
    await receive(use, '13:30')
    const future = await run(
      h,
      'maintenance',
      { car: 1, start: at('15:00'), end: at('16:00'), note: '取消测试' },
      '13:40'
    )
    await finish(future, '14:00')
    day = 7
    const calendar = await monthData(db, first.slice(0, 7), at('08:00'))
    assert.deepEqual(
      calendar.days.slice(4, 6).map((x) => [x.trips, x.paused]),
      [
        [0, 0],
        [1, 1],
      ]
    )
    const past = async (key, user = h) =>
      board(await snapshot(db, at('09:00'), false, { user, day: key, multi: true }), user, key)
    const record = await past(second)
    assert.deepEqual(
      record.plan.filter((t) => t.kind === 'service').map((t) => [t.start, t.end]),
      [[second + 'T09:00', second + 'T10:00']]
    )
    assert.ok(!(await past(first)).plan.some((t) => t.kind === 'service'))
    console.log(
      'PASS history uses confirmation time, excludes cancelled plans and retains closed intervals'
    )
    await run(h, 'retire', { car: 1, note: '移出' })
    const removed = await past(second)
    assert.ok(!removed.cars.some((t) => t.id === 1))
    assert.deepEqual(
      removed.historicalCars.map((t) => [t.id, t.slots[0].id]),
      [[1, use]]
    )
    assert.equal((await past(second, a)).historicalCars.length, 0)
    assert.equal((await past(first)).historicalCars.length, 0)
    const ask = await book(c, '11:00', '12:00', 0)
    assert.equal(await seen(act(ask, '09:01', 'assign', { car: 1 })), 409)
    await run(h, 'restore', { car: 1, note: '恢复' }, '09:02')
    assert.equal((await past(second)).historicalCars.length, 0)
    assert.equal((await past(second)).cars.filter((t) => t.id === 1).length, 1)
    console.log(
      'PASS removed vehicle is only visible as HR history, never assignable; restoration creates one row'
    )
  }
} finally {
  global.fetch = raw
  await mf.dispose()
}
