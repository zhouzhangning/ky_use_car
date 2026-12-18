import assert from 'node:assert/strict'
import { row, stmt } from '../deploy/cloudflare/common.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { saveCopies } from '../deploy/cloudflare/people.mjs'
import worker from '../deploy/cloudflare/worker.mjs'

export async function run({ env, db, login, mock, receipts, patches, lookup }) {
  const admin = await login('root')
  const sender = await login('sender')
  const dispatcher = await login('staffhr')
  const watcher = await login('watcher')
  const route = 'hr/people/copies'
  const roster = () => admin.call(route)
  const pick = async (who) => {
    const m = (await admin.call('hr/people')).people.find((p) => p.id === who.user.id)
    assert.ok(!('ccGrant' in m))
    const cc = await roster()
    return {
      ...m,
      version: cc.version,
      count: cc.recipients.length,
      listed: cc.recipients.some((x) => x.id === m.id),
    }
  }
  const payload = (m, enabled) => ({
    scope: 'hr',
    version: m.version,
    add: enabled ? [{ id: m.id, rev: m.rev }] : [],
    remove: enabled ? [] : [m.id],
    clear: !enabled && m.count === 1 ? 1 : 0,
  })
  const set = (actor, m, enabled, status = 200) => actor.call(route, payload(m, enabled), status)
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
  assert.equal(m.listed, false)
  const second = await login('second')
  const old = { scope: 'hr', operation: 'copy', id: m.id, rev: m.rev, grant: '', enabled: 1 }
  await admin.call('hr/people', old, 403)
  const target = await lookup('staffhr')
  await admin.call('hr/people', { id: target.uid, rev: target.rev, operation: 'promote', scope: 'hr' })
  const delegated = await login('staffhr')
  const info = await delegated.call('hr/people')
  assert.equal(info.canAssignAdmins, false)
  assert.ok(!('copyCount' in info))
  assert.ok(info.people.every((x) => !('ccGrant' in x)))
  await delegated.call(route, undefined, 403)
  await delegated.call(route + '?history=1', undefined, 403)
  await delegated.call('hr/people', old, 403)
  await set(delegated, m, true, 403)
  const find = async (ding, status) => delegated.call('hr/people/lookup', { scope: 'hr', ding }, status)
  const found = await find('watcher')
  assert.deepEqual(
    found.people.map((p) => p.id),
    [m.id]
  )
  assert.ok(!JSON.stringify(found).includes('"ding"'))
  await find('not-yet-enrolled', 404)
  await find(['watcher'], 400)
  assert.ok((await delegated.call('hr/people/departments')).departments.some((d) => d.department === 21))
  const home = 'https://' + env.APP_HOST + '/?from=workbench'
  const sign = (actor, url, status) => actor.call('hr/people/picker', { scope: 'hr', url }, status)
  await sign(sender, home, 403)
  await sign(admin, 'https://not-company.example/', 400)
  const auth = await sign(delegated, home)
  const { createHash } = await import('node:crypto')
  assert.equal(
    auth.signature,
    createHash('sha1')
      .update(
        'jsapi_ticket=local-ticket&noncestr=' +
          auth.nonceStr +
          '&timestamp=' +
          auth.timeStamp +
          '&url=' +
          home
      )
      .digest('hex')
  )
  assert.ok(!JSON.stringify(auth).includes('local-ticket'))
  const downgrade = await lookup('staffhr')
  await admin.call('hr/people', {
    id: downgrade.uid,
    rev: downgrade.rev,
    operation: 'grant',
    scope: 'hr',
  })
  const duty = await login('staffhr')
  const bad = payload(m, true)
  await admin.call(route, { ...bad, add: [...bad.add, ...bad.add] }, 400)
  await admin.call(route, { ...bad, add: [...bad.add, { id: admin.user.id, rev: 777 }] }, 409)
  assert.equal((await roster()).recipients.length, 0)
  await admin.call(route, { ...bad, scope: 'personal' }, 403)
  await set(sender, m, true, 403)
  await set(duty, m, true, 403)
  // Simulate a concurrent edit after the first request's directory checks and before its D1 commit.
  const competing = {
    prepare: db.prepare.bind(db),
    async batch(statements) {
      await second.call(route, { ...bad, add: [{ id: admin.user.id, rev: admin.user.rev }] })
      return db.batch(statements)
    },
  }
  await assert.rejects(saveCopies({ ...env, DB: competing }, admin.user, bad), { status: 409 })
  assert.deepEqual((await roster()).recipients.map((p) => p.id), [admin.user.id])
  assert.equal((await admin.call(route + '?history=1')).history.length, 1)
  await set(admin, await pick(admin), false)
  patches.watcher = { error: 500 }
  await admin.call(route, bad, 503)
  assert.equal((await roster()).recipients.length, 0)
  delete patches.watcher
  const both = { ...bad, add: [...bad.add, { id: admin.user.id, rev: admin.user.rev }] }
  await second.call(route, both)
  await set(admin, m, true, 409)
  const bothNow = await roster()
  assert.equal(bothNow.recipients.length, 2)
  assert.equal((await admin.call('hr/people')).copyCount, 2)
  const clear = {
    scope: 'hr',
    add: [],
    remove: bothNow.recipients.map((x) => x.id),
    version: bothNow.version,
  }
  await admin.call(route, clear, 400)
  const history = (await admin.call(route + '?history=1')).history
  assert.match(history[0].detail, /员工watcher/)
  assert.equal(history[0].actor, second.user.name)
  assert.ok(
    !(await admin.call('board?management=1')).recent.some((x) => x.detail?.includes('员工watcher'))
  )
  console.log(
    'PASS owners, hidden metadata, stale or invalid batch, protected clear, private audit, signed picker, lookup'
  )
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
  const previous = await pick(watcher)
  await set(admin, previous, false)
  await set(admin, await pick(watcher), true)
  await set(admin, previous, false, 409)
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
  assert.equal((await pick(watcher)).listed, false)
  assert.match((await admin.call(route + '?history=1')).history[0].detail, /自动移除/)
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
