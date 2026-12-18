import assert from 'node:assert/strict'
import { row, stmt } from '../deploy/cloudflare/common.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import worker from '../deploy/cloudflare/worker.mjs'

export async function run({ env, db, login, mock, receipts, patches, lookup }) {
  const admin = await login('root')
  const sender = await login('sender')
  const dispatcher = await login('staffhr')
  const watcher = await login('watcher')
  const pick = async (who) => (await admin.call('hr/people')).people.find((m) => m.id === who.user.id)
  const set = (actor, m, enabled, status = 200) =>
    actor.call(
      'hr/people',
      {
        id: m.id,
        rev: m.rev,
        operation: 'copy',
        scope: 'hr',
        grant: m.ccGrant,
        enabled: Number(enabled),
      },
      status
    )
  const apply = (who, method, extra = {}, status = 200) =>
    who.cmd(
      'apply',
      {
        start: 'now',
        durationMinutes: 60,
        method,
        remark: '私密备注',
        ...extra,
      },
      status
    )
  const check = async (id) => {
    await stmt(db, 'UPDATE trip_oa SET due=0 WHERE trip=?', id).run()
    await syncApprovals(env, true)
  }
  const copies = async (id) =>
    (await stmt(db, "SELECT * FROM notices WHERE phase='approvalcc' AND trip=?", id).all()).results
  assert.equal(env.WORK_NOTICES, 'off')
  assert.equal(env.HR_NOTICES, 'off')
  assert.equal(dispatcher.user.admin, false)
  const m = await pick(watcher)
  assert.equal(m.ccGrant, '')
  await set(sender, m, true, 403)
  await set(dispatcher, m, true, 403)
  await set(admin, m, true)
  await set(admin, m, true, 409)
  await set(admin, await pick(admin), true)
  assert.equal((await watcher.call('board')).user.hr, false)
  await watcher.call('hr/people', undefined, 403)
  assert.equal((await lookup('watcher')).rev, m.rev)
  for (const privatePlate of [undefined, '  ', '浙A\n12345', '-.-.', '全是汉字', 12345]) {
    await apply(sender, 'private', { privatePlate }, 400)
  }
  assert.equal(receipts.size, 0)
  const first = await apply(sender, 'private', { privatePlate: ' 浙ａ·12345 ' })
  const form = receipts.get('oa0').formComponentValues
  assert.equal(form.length, 3)
  assert.equal(form[1].value, '自用车 车牌：浙A·12345 · 私密备注')
  assert.equal((await copies(first.id)).length, 0)
  mock.reviewer('unexpected')
  await check(first.id)
  assert.equal((await copies(first.id)).length, 0)
  mock.reviewer('chief')
  await check(first.id)
  assert.equal((await row(db, 'SELECT state FROM trips WHERE id=?', first.id)).state, 'done')
  assert.equal((await copies(first.id)).length, 2)
  await Promise.all([notify(env), notify(env)])
  assert.deepEqual([...mock.sent].sort(), ['root', 'watcher'])
  for (const msg of mock.messages) {
    assert.equal(msg.to_all_user, false)
    assert.match(msg.msg.text.content, /审批已通过.*员工sender.*自用车.*浙A·12345.*YC\d+/s)
    assert.ok(!msg.msg.text.content.includes('私密备注'))
  }
  await stmt(db, "UPDATE notices SET due=0 WHERE phase='approvalcc'").run()
  await check(first.id)
  await notify(env)
  assert.ok((await copies(first.id)).every((n) => n.status === 'delivered'))
  assert.equal(mock.sent.length, 2)
  console.log(
    'PASS required plate, OA form, self and ordinary recipients, admin-only grants, concurrent send and receipt'
  )

  const company = await apply(await login('caruser'), 'company', { privatePlate: '不应进入公司车' })
  await check(company.id)
  assert.equal((await row(db, 'SELECT state FROM trips WHERE id=?', company.id)).state, 'pending')
  assert.equal((await copies(company.id)).length, 2)
  const old = await pick(watcher)
  await set(admin, old, false)
  await set(admin, await pick(watcher), true)
  await set(admin, old, false, 409)
  await stmt(db, 'UPDATE trips SET rev=rev+1 WHERE id=?', company.id).run()
  await notify(env)
  assert.deepEqual(mock.sent.slice(2), ['root'])
  assert.match(mock.messages[2].msg.text.content, /公司车/)
  assert.doesNotMatch(receipts.get('oa1').formComponentValues[1].value, /不应进入/)
  const other = await apply(await login('noncar'), 'other')
  await stmt(db, 'UPDATE trip_oa SET due=0 WHERE trip=?', other.id).run()
  await worker.scheduled({}, env)
  assert.deepEqual(mock.sent.slice(3).sort(), ['root', 'watcher'])
  assert.match(mock.messages[3].msg.text.content, /其它/)
  mock.decision = 'refuse'
  const refused = await apply(await login('declined'), 'company')
  await check(refused.id)
  assert.equal((await copies(refused.id)).length, 0)
  mock.decision = ''
  const pending = await apply(await login('another'), 'company')
  await check(pending.id)
  await set(admin, await pick(admin), false)
  patches.watcher = { dept_id_list: [22] }
  await admin.call('hr/people', { id: m.id, rev: m.rev, operation: 'sync', scope: 'hr' })
  assert.equal((await pick(watcher)).ccGrant, '')
  await notify(env)
  assert.equal(mock.sent.length, 5)
  assert.ok((await copies(pending.id)).every((n) => n.status === 'skipped'))
  const empty = await apply(await login('last'), 'private', { privatePlate: '苏AD12345' })
  await check(empty.id)
  assert.equal((await copies(empty.id)).length, 0)
  await set(admin, await pick(watcher), true)
  await notify(env)
  assert.equal(mock.sent.length, 5)
  const current = await pick(watcher)
  await admin.call('hr/people', { id: current.id, rev: current.rev, operation: 'disable', scope: 'hr' })
  assert.equal((await row(db, 'SELECT count(*) n FROM approval_cc')).n, 0)
  console.log(
    'PASS all methods, no dispatch dependency, reassignment, revocation, rejection, department change, empty default'
  )
}
