import assert from 'node:assert/strict'
import { row } from '../deploy/cloudflare/common.mjs'

export async function run({ env, db, login, patches, lookup }) {
  env.TEAM_ACCESS.fixedReviewer = 'second'
  const head = await login('root')
  const second = await login('second')
  const staff = await login('person')
  const other = await login('other')
  const request = (who, m, operation, status = 200) =>
    who.call('hr/people', { id: m.uid, rev: m.rev, operation, scope: 'hr' }, status)
  const act = async (who, id, operation, status) => request(who, await lookup(id), operation, status)
  const info = await head.call('hr/people')
  assert.ok(info.canAssignAdmins)
  assert.ok(info.people.filter((p) => p.primary).length === 2)
  assert.ok(info.people.filter((p) => p.name === '同名员工').length === 2)
  assert.doesNotMatch(JSON.stringify(info), /union_hash|login_hash|"ding"|"chief"/)
  await act(staff, 'other', 'promote', 403)
  await act(head, 'root', 'revoke', 403)
  await act(head, 'second', 'disable', 403)
  const before = await lookup('person')
  await act(head, 'person', 'promote')
  await request(second, before, 'promote', 409)
  await staff.call('board', undefined, 401)
  await other.call('board')
  assert.equal((await lookup('other')).hr, 0)
  let assigned = await login('person')
  assert.ok(assigned.user.hr && assigned.user.admin)
  assert.equal((await assigned.call('hr/people')).canAssignAdmins, false)
  assert.equal((await lookup('person')).reviewer, 'second')
  await act(second, 'person', 'sync')
  await assigned.call('hr/people')
  await act(assigned, 'person', 'revoke', 403)
  await act(assigned, 'root', 'disable', 403)
  await act(assigned, 'other', 'promote', 403)
  await act(assigned, 'other', 'grant')
  const dispatcher = await login('other')
  assert.ok(dispatcher.user.hr && !dispatcher.user.admin)
  await dispatcher.call('hr/people', undefined, 403)
  await act(dispatcher, 'person', 'revoke', 403)
  await act(second, 'other', 'promote')
  await dispatcher.call('board', undefined, 401)
  await act(assigned, 'other', 'grant', 403)
  await act(assigned, 'other', 'disable', 403)
  await act(assigned, 'other', 'revoke', 403)
  await act(second, 'person', 'grant')
  await assigned.call('hr/people', undefined, 401)
  const downgraded = await login('person')
  assert.ok(downgraded.user.hr && !downgraded.user.admin)
  await act(second, 'person', 'revoke')
  await downgraded.call('board', undefined, 401)
  assert.ok(!(await login('person')).user.hr)
  console.log(
    'PASS existing HR preserved, two protected admins, same names, grants, delegation boundaries, revocation and session invalidation'
  )
  await act(head, 'other', 'disable')
  await act(head, 'other', 'restore')
  assert.equal((await login('other')).user.hr, false)
  await act(second, 'person', 'promote')
  assigned = await login('person')
  patches.person.dept_id_list = [22]
  await act(head, 'person', 'sync')
  await assigned.call('board', undefined, 401)
  assert.equal((await login('person')).user.hr, false)
  await act(head, 'person', 'grant')
  assert.equal((await login('person')).user.admin, false)
  patches.other.error = 88
  await act(second, 'other', 'promote', 503)
  delete patches.other.error
  assert.equal((await lookup('other')).hr, 0)
  const target = await lookup('other')
  const results = await Promise.allSettled([
    request(head, target, 'promote'),
    request(second, target, 'grant'),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /409 expected 200/)
  assert.equal((await lookup('other')).rev, target.rev + 1)
  assert.ok(
    (await row(db, "SELECT count(*) n FROM events WHERE action='member' AND detail LIKE '设为管理员%'"))
      .n >= 3
  )
  assert.equal((await row(db, 'SELECT count(*) n FROM trip_oa')).n, 0)
  console.log(
    'PASS demotion on department change and suspension, no privilege revival, race, audit and OA isolation'
  )
}
