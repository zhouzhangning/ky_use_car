import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { command, history, snapshot, board, choices } from '../deploy/cloudflare/fleet.mjs'
import { identity } from '../deploy/cloudflare/identity.mjs'
import { launch, syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { random } from '../deploy/cloudflare/common.mjs'
const root = resolve('deploy/cloudflare')
const { Miniflare } = createRequire(import.meta.url)(
  resolve(root, 'node_modules/miniflare')
)
const mf = new Miniflare({
  host: '127.0.0.1',
  modules: true,
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("offline")}}',
  d1Databases: ['DB'],
})
const original = global.fetch,
  posts = [],
  forms = []
const u = { id: 'scan-owner', name: '测试人员', hr: true, rev: 1 }
const env = { FLEET_MODE: 'owner', OA_OWNER: 'testOwner', DING_SECRET: 'isolated', WORK_NOTICES: 'on' }
global.fetch = async (url, req) => {
  const p = new URL(url)
  if (p.pathname.endsWith('/accessToken')) return Response.json({ accessToken: 'fake', expireIn: 7200 })
  if (p.pathname.endsWith('/processInstances')) {
    if (req.method === 'POST')
      return Response.json({ instanceId: 'x' + forms.push(JSON.parse(req.body)) })
    const id = p.searchParams.get('processInstanceId')
    return Response.json({
      result: {
        ...forms[Number(id.slice(1)) - 1],
        processInstanceId: id,
        status: 'COMPLETED',
        result: 'agree',
        operationRecords: [{ userId: env.OA_OWNER, result: 'agree', type: 'EXECUTE_TASK_NORMAL' }],
      },
    })
  }
  if (p.pathname.endsWith('asyncsend_v2'))
    return Response.json({ errcode: 0, task_id: posts.push(JSON.parse(req.body).msg.text.content) })
  if (p.pathname.endsWith('getsendresult'))
    return Response.json({ errcode: 0, send_result: { unread_user_id_list: [env.OA_OWNER] } })
  throw Error('network blocked')
}
async function run() {
  const db = (env.DB = await mf.getD1Database('DB'))
  const read = (f) =>
    readFileSync(resolve(root, f), 'utf8')
      .replace(/^--.*$/gm, '')
      .trim()
  await db.exec(read('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const f of ['approval.sql', 'upgrade4.sql', 'upgrade7.sql'])
    for (const s of read(f).split(/;\s*(?=CREATE |DROP )/)) await db.prepare(s).run()
  let day = 1
  let prefix = '2099-04-'
  const at = (s) => prefix + String(day).padStart(2, '0') + 'T' + s
  const get = async (id, t) => (await history(db, id, at(t), u)).trip
  const cmd = async (action, t, body = {}) =>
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
  const act = async (id, t, action, body = {}) =>
    cmd(action, t, { id, rev: (await get(id, t)).rev, ...body })
  const apply = async (start, end, method = 'company', t = '08:00') => {
    const id = await cmd('apply', t, {
      scope: 'personal',
      method,
      start: at(start),
      end: at(end),
      remark: '模拟',
    })
    await launch(env, u, id)
    await syncApprovals(env)
    assert.equal((await get(id, t)).oa, 'approved')
    return id
  }
  const book = async (start, end, car = 1, t = '08:00') => {
    const id = await apply(start, end, 'company', t)
    await act(id, t, 'assign', { car })
    return id
  }
  const info = async (t) => board(await snapshot(db, at(t), false, { user: u }), u)
  const attempt = async (p) => {
    try {
      await p
      return 'ok'
    } catch (e) {
      if (!e.status) throw e
      return e.status + ' ' + e.message
    }
  }
  const tick = async (t) => {
    const old = posts.length
    for (let i = 0; i < 5; i++) {
      await notify(env, at(t))
      if (!(await db.prepare("SELECT key FROM notices WHERE status='pending' LIMIT 1").first())) break
    }
    return posts.slice(old)
  }
  const close = async (id, t) => act(id, t, 'receive', { keys: 1 })
  const { statistics } = await import('../deploy/cloudflare/statistics.mjs')
  const key = () => at('').slice(0, 10)
  const rawApply = async (method, t = '08:05', start = '10:05', end = '10:20') => {
    const id = await cmd('apply', t, {
      scope: 'personal',
      method,
      start: at(start),
      end: at(end),
      remark: '测试',
    })
    await launch(env, u, id)
    return id
  }
  const reviewer = async (id, clock) => {
    const x = await get(id, clock)
    assert.equal(x.state, 'pending')
    assert.equal(x.filingReview, true)
    assert.equal(x.oa, 'approved')
    assert.equal(x.label, '留档待核实')
    assert.ok(!(await info(clock)).plan.some((t) => t.id === id))
    const counts = await statistics(
      db,
      new URLSearchParams({ from: key(), to: key() }),
      prefix + '30T12:00'
    )
    assert.ok(!counts.rows.some((t) => t.method !== 'company'))
  }
  if (process.argv.includes('--handover')) {
    // Give the OA poller and dispatch commands the same deterministic China clock.
    const clock = (t) => {
      Date.now = () => Date.parse(at(t) + '+08:00')
    }
    for (const method of ['private', 'other']) {
      for (const [start, end, cancel] of [
        ['10:00', '10:00', false],
        ['10:05', '10:05', false],
        ['10:05', '10:06', false],
        ['10:05', '10:12', true],
      ]) {
        for (const receiptFirst of [true, false]) {
          clock('08:00')
          const car = await book('09:00', '10:00')
          const id = await rawApply(method, '08:05', start, '10:30')
          clock(start)
          if (receiptFirst) await syncApprovals(env)
          clock(end)
          if (cancel) await act(car, end, 'cancel', { keys: 1, note: '核实未领车' })
          else await close(car, end)
          if (!receiptFirst) await syncApprovals(env)
          const review = !cancel && end > start
          const result = await get(id, '11:00')
          assert.equal(result.oa, 'approved')
          assert.equal(result.state, review ? 'pending' : 'done')
          assert.equal(
            (await info('11:00')).active.some((x) => x.id === id),
            review
          )
          const log = await history(db, id, at('11:00'), u)
          assert.equal(
            log.events.filter((e) => e.action === 'filingclear').length,
            Number(receiptFirst && !review)
          )
          const q = new URLSearchParams({ from: key(), to: key() })
          const counts = await statistics(db, q, prefix + '30T12:00')
          assert.equal(
            counts.rows.some((x) => x.method === method),
            !review
          )
          day++
        }
      }
      console.log(
        'PASS ' +
          method +
          ' simultaneous handover, adjacency, one minute overlap and verified cancellation in both orders'
      )
    }
    const { reportData } = await import('../deploy/cloudflare/reports.mjs')
    for (const method of ['private', 'other']) {
      for (const when of ['08:05', '10:21']) {
        clock('08:00')
        const car = await book('09:00', '10:00')
        const id = await rawApply(method)
        clock(when)
        await syncApprovals(env)
        const q = new URLSearchParams({ from: key(), to: key() })
        day++
        clock('08:00')
        const desk = await info('08:00')
        assert.ok(desk.active.some((x) => x.id === id && x.filingReview))
        const stats = await statistics(db, q, at('08:00'))
        assert.deepEqual(stats.rows, [])
        const detail = new URLSearchParams({ ...Object.fromEntries(q), version: stats.version, page: 1 })
        assert.deepEqual((await statistics(db, detail, at('08:00'), true)).rows, [])
        const report = await (await reportData(db, q, at('08:00'), false, u)).json()
        assert.equal(report.archived, 0)
        assert.equal(report.approvalOnly, 1)
        assert.match(await attempt(act(id, '08:00', 'archive', { note: '仍未收车' })), /^409/)
        await close(car, '08:01')
        assert.equal((await get(id, '08:02')).filingReview, true)
        await act(id, '08:03', 'archive', { note: '核实为登记延迟' })
        assert.equal((await statistics(db, q, at('08:04'))).rows.length, 2)
        day++
      }
      console.log(
        'PASS ' +
          method +
          ' overnight receipt order, HR queue, report, summary, drilldown and explicit review'
      )
    }
    clock('08:00')
    const ride = await book('09:00', '10:00')
    await tick('08:01')
    const fault = await act(ride, '09:20', 'issue', {
      car: 1,
      scope: 'personal',
      kind: '车辆故障',
      detail: '途中故障',
    })
    assert.equal((await tick('09:21')).filter((s) => s.includes('已停用')).length, 1)
    assert.deepEqual(await tick('09:45'), [])
    const employee = { ...u, hr: false }
    for (const t of ['10:00', '10:16']) {
      assert.equal((await tick(t)).filter((s) => s.includes('请勿驾驶，请联系 HR 安排收车')).length, 1)
      assert.deepEqual(await tick(t), [])
      const d = board(await snapshot(db, at(t), false, { user: employee }), employee)
      assert.ok(d.reminders.some((x) => x.id === ride && x.held))
    }
    await close(ride, '10:35')
    await cmd('resolve', '10:36', { id: fault, keys: 1, note: '已恢复' })
    assert.deepEqual(await tick('10:37'), [])
    console.log('PASS ordinary mid-trip fault, due and overdue only once, no instruction after return')
    day++
    clock('08:00')
    await book('10:10', '11:00')
    const earlier = await apply('09:00', '10:00', 'company', '09:05')
    const list = async (overdue) =>
      choices(await snapshot(db, at('10:12'), false, { user: u, assignment: earlier, overdue }), earlier)
        .cars
    assert.ok((await list(false)).every((c) => !c.reason))
    assert.ok((await list(true)).every((c) => c.reason))
    assert.match(await attempt(act(earlier, '10:12', 'assign', { car: 1, handover: 'overdue' })), /^409/)
    await act(earlier, '10:12', 'assign', { car: 1, handover: 'returned' })
    console.log('PASS original return and overdue car choices agree with submission')
    return
  }
  for (const method of ['private', 'other']) {
    const c = await book('09:00', '10:00')
    assert.match(await attempt(rawApply(method, '10:30')), /^409/)
    await close(c, '10:35')
    assert.match(await attempt(rawApply(method, '10:36')), /^409/)
    const edge = await apply('10:35', '11:00', method, '11:01')
    assert.equal((await get(edge, '11:02')).state, 'done')
    console.log(
      'PASS ' + method + ' same interval rejected before and after return; exact adjacency accepted'
    )
    day++
    for (const order of ['approval-first', 'return-first']) {
      const car = await book('09:00', '10:00')
      const id = await rawApply(method)
      if (order === 'approval-first') {
        await syncApprovals(env)
        assert.equal((await get(id, '08:06')).state, 'done')
      }
      await close(car, '10:35')
      await syncApprovals(env)
      await reviewer(id, '10:36')
      assert.equal((await get(car, '10:36')).state, 'done')
      assert.match(
        await attempt(act(id, '10:37', 'cancel', { scope: 'personal', note: '测试' })),
        /^409/
      )
      assert.match(
        await attempt(act(id, '10:38', 'archive', { scope: 'personal', note: '测试' })),
        /^403/
      )
      assert.match(await attempt(act(id, '10:39', 'archive', { note: ' ' })), /^400/)
      const approved = await db.prepare('SELECT * FROM trip_oa WHERE trip=?').bind(id).first()
      if (order === 'return-first') {
        await act(id, '10:40', 'decline', { note: '核实后退回' })
        assert.equal((await get(id, '10:41')).state, 'declined')
      } else {
        const log = await history(db, id, at('10:39'), u)
        assert.ok(log.events.some((e) => e.action === 'filingcheck'))
        await act(id, '10:40', 'archive', { note: '员工10点交车，登记延迟' })
        assert.match((await get(id, '10:41')).note, /登记延迟/)
      }
      assert.deepEqual(await db.prepare('SELECT * FROM trip_oa WHERE trip=?').bind(id).first(), approved)
      console.log('PASS ' + method + ' ' + order + ' HR review, scope, audit and unchanged OA receipt')
      day++
    }
  }
  const c = await apply('09:00', '10:00', 'company', '09:10')
  const filing = await apply('10:10', '10:30', 'private', '09:15')
  await act(c, '10:45', 'assign', { car: 1, handover: 'overdue' })
  assert.equal((await get(c, '10:46')).state, 'late')
  await reviewer(filing, '10:46')
  assert.match(await attempt(act(filing, '10:46', 'archive', { note: '未收车' })), /^409/)
  await close(c, '10:50')
  await act(filing, '10:51', 'decline', { note: '重叠退回' })
  console.log('PASS actual overdue backfill allowed, conflicting filing held until HR review')
  day++
  const x = await book('09:00', '10:00')
  const f1 = await apply('10:00', '10:15', 'private')
  const f2 = await apply('10:15', '10:30', 'other')
  const f3 = await apply('10:30', '11:00', 'private')
  await close(x, '10:30')
  for (const id of [f1, f2]) {
    assert.equal((await get(id, '10:31')).filingReview, true)
    assert.equal(
      (await history(db, id, at('10:31'), u)).events.filter((t) => t.action === 'filingcheck').length,
      1
    )
  }
  assert.equal((await get(f3, '10:31')).state, 'done')
  console.log(
    'PASS multiple impacted filings are isolated, one audit event per trip, exact end excluded'
  )
  day++
  const p = (await info('08:00')).policy
  await cmd('policy', '08:05', { rev: p.rev, horizon: '15', maxAdvance: 3, lead: 30 })
  day += 9
  const then = key()
  day -= 9
  const j = await cmd('apply', '08:10', {
    scope: 'personal',
    method: 'company',
    start: then + 'T13:00',
    end: then + 'T16:00',
  })
  await launch(env, u, j)
  await syncApprovals(env)
  await act(j, '08:15', 'assign', { car: 2 })
  await cmd('policy', '08:20', { rev: p.rev + 1, horizon: '7', maxAdvance: 3, lead: 30 })
  const res = await info('08:25')
  assert.equal(res.policy.used, 1)
  assert.ok(res.plan.some((t) => t.id === j) && res.policy.last < then)
  assert.match(
    await attempt(
      cmd('apply', '08:25', {
        scope: 'personal',
        method: 'company',
        start: then + 'T16:00',
        end: then + 'T17:00',
      })
    ),
    /^400/
  )
  day += 9
  assert.equal((await get(j, '13:01')).state, 'out')
  await close(j, '15:40')
  console.log('PASS shortening horizon preserves old booking and quota while blocking new bookings')
  prefix = '2025-04-'
  day = 1
  const w = await book('09:00', '10:00')
  const o = await rawApply('other')
  await syncApprovals(env)
  await reviewer(o, '10:31')
  await close(w, '10:32')
  console.log('PASS late OA receipt rechecks unreturned company vehicle')
}
const realNow = Date.now
try {
  await run()
} finally {
  Date.now = realNow
  global.fetch = original
  await mf.dispose()
}
