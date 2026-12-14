// Runs on pilot6's disposable D1 instance with its synthetic directory and intercepted messages.
import assert from 'node:assert/strict'
import { command, history, snapshot, board, choices, reminders } from '../deploy/cloudflare/fleet.mjs'
import { identity } from '../deploy/cloudflare/identity.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { random, row } from '../deploy/cloudflare/common.mjs'
import { reportData } from '../deploy/cloudflare/reports.mjs'

export async function checkDispatch(env, messages) {
  const db = env.DB
  const [a, b, hr] = [1, 4, 100].map((i) => ({
    id: 'local' + i,
    name: 'sample' + i,
    rev: 1,
    hr: i === 100,
  }))
  const at = (t) => '2099-03-10T' + t
  const run = async (actor, action, fields, when = '09:00') =>
    command(
      db,
      actor,
      { token: random(16), action, ...fields },
      at(when),
      action === 'apply' ? await identity(env, actor) : null,
      env
    )
  const apply = async (user, start, end) =>
    (await run(user, 'apply', { purpose: 'demo', start: at(start), end: at(end) })).id
  const get = async (id, t) => (await history(db, id, at(t))).trip
  const fails = async (p, status = 409) => assert.rejects(p, (e) => e.status === status)
  const flush = async (t) => {
    for (let n = 0; n < 10; n++) {
      await notify(env, at(t))
      if (!(await row(db, "SELECT 1 unfinished FROM notices WHERE status='pending' LIMIT 1"))) return
    }
    assert.fail('queue did not drain')
  }
  const id = await apply(a, '09:15', '10:00')
  const second = await apply(b, '10:30', '11:30')
  await run(hr, 'assign', { id, rev: 1, car: 1 })
  await run(hr, 'assign', { id: second, rev: 1, car: 1 })
  assert.equal((await get(id, '09:14')).state, 'booked')
  assert.equal((await get(id, '09:15')).state, 'out')
  assert.equal((await get(id, '09:16')).picked, null)
  await fails(run(hr, 'receive', { id, rev: 2, keys: 1 }, '09:14'))
  await fails(run(a, 'receive', { id, rev: 2, keys: 1 }, '09:30'), 403)
  await fails(run(a, 'cancel', { id, rev: 2, keys: 1, note: 'test' }, '09:30'), 403)
  await fails(run(hr, 'swap', { id, rev: 2, car: 3 }, '09:30'))
  await run(a, 'extend', { id, rev: 2, end: at('10:30') }, '09:30')
  const granted = await get(id, '09:35')
  assert.equal(granted.end, at('10:30'))
  assert.equal(granted.originalEnd, at('10:00'))
  await fails(run(b, 'extend', { id, rev: 3, end: at('11:00') }, '09:35'), 403)
  await run(a, 'extend', { id, rev: 3, end: at('11:00') }, '09:35')
  const pending = await get(id, '09:36')
  assert.equal(pending.requested, at('11:00'))
  assert.equal(pending.end, at('10:30'))
  await fails(run(hr, 'grant', { id, rev: 4 }, '09:36'))
  await flush('09:36')
  assert.ok(messages.some((x) => x.recipient === 'staff100' && x.text.includes('申请延期')))
  await flush('10:30')
  assert.equal((await get(second, '10:30')).state, 'blocked')
  assert.equal((await get(id, '10:31')).state, 'late')
  await fails(run(hr, 'receive', { id: second, rev: 2, keys: 1 }, '10:31'))
  await flush('10:45')
  await flush('10:46')
  assert.equal(
    messages.filter((x) => x.recipient === 'staff100' && x.text.includes('15 分钟')).length,
    1
  )
  assert.ok(messages.some((x) => x.recipient === 'staff4' && x.text.includes('尚未交接')))
  assert.equal((await reminders(db, b, at('10:46'), true)).length, 0)
  const boardNow = board(await snapshot(db, at('10:46')), hr)
  assert.match(boardNow.active.find((t) => t.id === id).extensionConflict, /冲突/)
  assert.equal(boardNow.cars[0].status, '超时待收车')
  await run(hr, 'swap', { id: second, rev: 2, car: 2, keys: 1 }, '10:46')
  await run(hr, 'grant', { id, rev: 4 }, '10:47')
  assert.equal((await get(id, '10:48')).end, at('11:00'))
  await run(a, 'extend', { id, rev: 5, end: at('11:01') }, '10:49')
  assert.equal((await get(id, '10:49')).requested, at('11:01'))
  await run(hr, 'deny', { id, rev: 6, note: '交接' }, '10:49')
  const after = await get(id, '10:50')
  assert.equal(after.end, at('11:00'))
  assert.equal(after.requested, null)
  await run(hr, 'adjust', { id, rev: 7, end: at('11:20') }, '10:51')
  await run(a, 'extend', { id, rev: 8, end: '2099-03-11T00:05' }, '10:52')
  await run(hr, 'receive', { id, rev: 9, keys: 1 }, '10:53')
  assert.equal((await get(id, '10:54')).requested, null)
  assert.equal((await get(id, '10:54')).state, 'done')
  await fails(run(hr, 'cancel', { id: second, rev: 3, note: '未领车' }, '11:50'))
  const race = await Promise.allSettled(
    ['员工未领车', '行程变更'].map((note) =>
      run(hr, 'cancel', { id: second, rev: 3, keys: 1, note }, '11:50')
    )
  )
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal((await get(second, '11:51')).state, 'cancelled')
  const results = await (
    await reportData(
      db,
      new URLSearchParams({ from: '2099-03-10', to: '2099-03-10' }),
      at('11:55'),
      false
    )
  ).json()
  assert.equal(results.unused, 1)
  assert.equal(results.counts.done, 1)
  assert.equal(results.reservations, 1)
  assert.equal((await row(db, 'SELECT count(*) n FROM extensions')).n, 1)
  const late = await apply(a, '12:00', '12:30')
  await run(hr, 'assign', { id: late, rev: 1, car: 3 }, '11:50')
  await run(a, 'extend', { id: late, rev: 2, end: at('12:45') }, '12:31')
  assert.equal((await get(late, '12:32')).requested, at('12:45'))
  await run(hr, 'grant', { id: late, rev: 3 }, '12:32')
  assert.ok((await history(db, late, at('12:32'))).events.some((e) => e.detail.includes('超时')))
  const issue = await run(
    a,
    'issue',
    { id: late, rev: 4, car: 3, kind: '车辆故障', detail: '测试' },
    '12:33'
  )
  await run(hr, 'receive', { id: late, rev: 4, keys: 1 }, '12:34')
  assert.equal(
    (
      await row(
        db,
        "SELECT key FROM notices WHERE phase='hrissue' AND rev=? AND uid='local100'",
        issue.id
      )
    ).key,
    'duty:null:' + issue.id + ':hrissue:1:staff100:local100'
  )
  await flush('12:35')
  const incident = await row(
    db,
    "SELECT key,status,code FROM notices WHERE phase='hrissue' AND rev=? AND uid='local100'",
    issue.id
  )
  assert.ok(
    ['accepted', 'delivered', 'unconfirmed'].includes(incident?.status),
    JSON.stringify(incident)
  )
  assert.ok(messages.some((m) => m.recipient === 'staff100' && m.text.includes('异常上报')))
  const last = await apply(b, '13:00', '13:30')
  assert.equal(choices(await snapshot(db, at('12:35')), last).cars[2].reason, '异常停用')
  await run(hr, 'resolve', { id: issue.id, note: '恢复' }, '12:36')
  assert.equal(choices(await snapshot(db, at('12:37')), last).cars[2].reason, '')
  await run(hr, 'assign', { id: last, rev: 1, car: 3 }, '12:40')
  await run(hr, 'receive', { id: last, rev: 2, keys: 1 }, '13:20')
  assert.equal((await reminders(db, hr, at('13:31'), true)).length, 0)
}
