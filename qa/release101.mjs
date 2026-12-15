import assert from 'node:assert/strict'
import { row, random } from '../deploy/cloudflare/common.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'

// Isolated D1. Each change of role below uses the real management endpoint.
export async function run({ env, db, worker, login, patches, ready, apply, lookup, mock, receipts }) {
  const head = await login('root')
  const staff = await login('staff')
  const review = (who, id, operation, extra = {}, status = 200) =>
    who.call('hr/reconcile', { id, operation, ...extra }, status)
  const read = (id) =>
    row(
      db,
      'SELECT t.state,t.note,t.rev,o.status,o.instance,o.error FROM trips t JOIN trip_oa o ON o.trip=t.id WHERE t.id=?',
      id
    )
  const events = (id, action) =>
    row(db, 'SELECT count(*) n FROM events WHERE trip=? AND action=?', id, action)
  const exception = async (id) => (await admin.call('hr/review')).exceptions.find((x) => x.id === id)
  const act = async (ding, operation) => {
    const { uid, rev } = await lookup(ding)
    return admin.call('hr/people', { id: uid, rev, operation, scope: 'hr' })
  }
  env.WORK_NOTICES = env.HR_NOTICES = 'on'
  const first = await apply(staff)
  await syncApprovals(env, true)
  assert.equal(
    (await row(db, "SELECT count(*) n FROM notices WHERE phase='hrpending' AND trip=?", first.id)).n,
    1
  )
  // Remove the only registered admin while their message is still in the queue.
  env.TEAM_ACCESS.admins = ['second']
  await head.call('hr/people', undefined, 401)
  assert.equal((await ready()).directoryReady, false)
  const employee = await login('other')
  await apply(employee, 409)
  await notify(env)
  assert.deepEqual(mock.sent, [])
  const admin = await login('second')
  const original = (await admin.call('hr/people')).people.find((p) => p.id === head.user.id)
  assert.ok(!original.hr && !original.admin && original.needsSync)
  assert.equal((await ready()).directoryReady, true)
  await apply(employee)
  await syncApprovals(env, true)
  await notify(env)
  assert.deepEqual(mock.sent, ['second'])
  assert.equal((await login('root')).user.hr, false)
  console.log(
    'PASS admin turnover blocks new applications without a dispatcher, filters old and new messages'
  )
  env.WORK_NOTICES = env.HR_NOTICES = 'off'
  const transferred = await login('transfer')
  patches.transfer = { dept_id_list: [22], manager_userid: 'chief2' }
  const starts = receipts.size
  await apply(transferred, 401)
  assert.equal(receipts.size, starts)
  assert.equal(await row(db, 'SELECT id FROM trips WHERE uid=?', transferred.user.id), null)
  const reconnected = await login('transfer')
  mock.reviewer('chief2')
  const token = random(16)
  const submit = () =>
    reconnected.cmd('apply', { token, start: 'now', durationMinutes: 60, purpose: '新主管' })
  const correct = await submit()
  patches.transfer.error = 88
  assert.equal((await submit()).id, correct.id)
  assert.equal(receipts.size, starts + 1)
  assert.equal(
    (await row(db, 'SELECT reviewer FROM approval_identity WHERE trip=?', correct.id)).reviewer,
    'chief2'
  )
  assert.equal(
    (await row(db, 'SELECT department FROM approval_identity WHERE trip=?', correct.id)).department,
    22
  )
  await syncApprovals(env, true)
  assert.equal((await read(correct.id)).status, 'approved')
  const offline = await login('offline')
  patches.offline = { error: 88 }
  await apply(offline, 503)
  assert.equal((await lookup('offline')).active, 1)
  console.log(
    'PASS transfer before submit, fresh manager and department, retry idempotency, directory failure'
  )
  const blocked = await login('conflict')
  const req = await apply(blocked)
  await syncApprovals(env, true)
  const conflict = await exception(req.id)
  assert.equal(conflict.issue, 'manual_check')
  const closeData = {
    issue: conflict.issue,
    rev: conflict.rev,
    confirmed: 1,
    reason: '已核对原审批，未交车',
  }
  await review(blocked, req.id, 'close', closeData, 403)
  await review(admin, req.id, 'close', { ...closeData, confirmed: 0 }, 409)
  await review(admin, req.id, 'close', { ...closeData, reason: ' ' }, 400)
  await review(admin, req.id, 'close', { ...closeData, rev: 10 }, 409)
  await review(admin, req.id, 'close', { ...closeData, issue: 'identity_mismatch' }, 409)
  await review(admin, req.id, 'check')
  await apply(blocked, 409)
  await login('operator')
  await act('operator', 'grant')
  const race = async (id, operation, extra = {}) => {
    if (!(await lookup('operator')).hr) await act('operator', 'grant')
    const hr = await login('operator')
    const before = await read(id)
    const prior = await row(db, 'SELECT * FROM approval_ops WHERE trip=?', id)
    const startCount = receipts.size
    let revoked = false
    // Pause exactly after the original request has read the operator and target.
    const hook = {
      prepare: db.prepare.bind(db),
      batch: async (data) => {
        if (!revoked && data.length > 1) {
          revoked = true
          env.DB = db
          try {
            await act('operator', 'revoke')
          } finally {
            env.DB = hook
          }
        }
        return db.batch(data)
      },
    }
    env.DB = hook
    try {
      await review(hr, id, operation, extra, 409)
    } finally {
      env.DB = db
    }
    assert.ok(revoked)
    assert.equal((await lookup('operator')).hr, 0)
    assert.deepEqual(await read(id), before)
    assert.deepEqual(await row(db, 'SELECT * FROM approval_ops WHERE trip=?', id), prior)
    assert.equal(receipts.size, startCount)
    assert.equal((await events(id, 'dismiss')).n, 0)
  }
  await race(req.id, 'check')
  await race(req.id, 'close', closeData)
  await act('operator', 'grant')
  const previousHR = await login('operator')
  mock.reviewer('chief')
  mock.beforePoll = async () => {
    await act('operator', 'revoke')
  }
  await review(previousHR, req.id, 'check')
  assert.equal((await read(req.id)).status, 'review')
  assert.equal((await events(req.id, 'oaapproved')).n, 0)
  const snapshot = await read(req.id)
  // A normal agreeing response returns after HR has already closed the local order.
  mock.beforePoll = async () => {
    await review(admin, req.id, 'close', closeData)
  }
  await review(admin, req.id, 'check')
  mock.beforePoll = async () => {}
  const closed = await read(req.id)
  assert.equal(closed.state, 'cancelled')
  assert.equal(closed.instance, snapshot.instance)
  assert.equal(closed.error, 'manual_check')
  assert.ok(closed.note.includes(closeData.reason))
  assert.equal((await events(req.id, 'dismiss')).n, 1)
  assert.equal((await events(req.id, 'oaapproved')).n, 0)
  assert.equal(await row(db, 'SELECT * FROM oa_receipts WHERE trip=?', req.id), null)
  await review(admin, req.id, 'close', closeData, 409)
  assert.equal(await exception(req.id), undefined)
  const replacement = await apply(blocked)
  await review(admin, replacement.id, 'close', closeData, 409)
  await syncApprovals(env, true)
  assert.equal((await read(replacement.id)).status, 'approved')
  console.log(
    'PASS explicit reason and confirmation, rejected stale close, delayed receipt, preserved evidence, rebooking'
  )
  env.HR_SELF_PROCESS_CODE = 'PROC-SELF'
  const former = await login('staffhr')
  const own = await apply(former)
  await act('staffhr', 'revoke')
  await syncApprovals(env, true)
  const lost = await exception(own.id)
  assert.equal(lost.issue, 'identity_mismatch')
  await review(admin, own.id, 'close', { ...closeData, rev: lost.rev, issue: lost.issue })
  assert.equal((await read(own.id)).state, 'cancelled')
  const renewed = await apply(await login('staffhr'))
  assert.equal(
    (await row(db, 'SELECT reviewer FROM approval_identity WHERE trip=?', renewed.id)).reviewer,
    'chief'
  )
  console.log('PASS HR self-review revoked, safe local closure and normal supervisor on new request')
  mock.failure = 'timeout'
  const uncertain = await apply(await login('timeoutOA'))
  mock.failure = 'failed'
  const failed = await apply(await login('failedOA'))
  const changed = await apply(await login('changedOA'))
  patches.changedOA = { manager_userid: 'changedChief' }
  mock.failure = ''
  const beforeRetry = receipts.size
  await review(admin, changed.id, 'retry', {}, 409)
  await review(admin, changed.id, 'retry', {}, 409)
  assert.equal((await read(changed.id)).status, 'failed')
  assert.equal(receipts.size, beforeRetry)
  await review(admin, changed.id, 'dismiss')
  await race(uncertain.id, 'dismiss')
  await race(failed.id, 'retry')
  await review(admin, uncertain.id, 'dismiss')
  assert.equal((await events(uncertain.id, 'dismiss')).n, 1)
  await review(admin, failed.id, 'retry')
  assert.equal((await read(failed.id)).status, 'review')
  assert.equal((await row(db, 'SELECT attempts FROM approval_ops WHERE trip=?', failed.id)).attempts, 1)
  console.log(
    'PASS revocation before check, close, dismiss and retry, in-flight poll and authorized recovery'
  )
}
