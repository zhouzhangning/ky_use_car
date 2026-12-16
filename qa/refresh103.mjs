import assert from 'node:assert/strict'
import { stmt } from '../deploy/cloudflare/common.mjs'

export async function run({ db, login, apply, ready }) {
  const admin = await login('root')
  const staff = await login('person')
  const other = await login('other')
  const uid = staff.user.id
  const history = () => staff.call('mine/history')
  assert.equal((await ready()).version, 'cloud-10.3')
  assert.deepEqual(await history(), { owner: uid, trips: [] })
  const { id } = await apply(staff)
  await stmt(
    db,
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<64)
     INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,finished)
     SELECT i+100,?, '员工','已结束','2024-01-01T09:00','2024-01-01T10:00',
     CASE i WHEN 60 THEN 'cancelled' WHEN 61 THEN 'declined' WHEN 62 THEN 'pending' ELSE 'done' END,
     4,'','2024-01-01T10:00' FROM n`,
    uid
  ).run()
  await stmt(
    db,
    `INSERT INTO approval_identity(trip,origin,department,reviewer,template)
      SELECT id,CASE WHEN id=164 THEN 'wrong' ELSE 'person' END,21,'chief','PROC-TEST'
      FROM trips WHERE id>=101`
  ).run()
  const full = await staff.call('board?scope=personal')
  const current = await staff.call('board?scope=personal&current=1')
  assert.equal(full.mine.length, 50)
  assert.deepEqual(
    current.mine.map((t) => [t.id, t.state]),
    [[id, 'approving']]
  )
  for (const field of ['plan', 'cars', 'reminders', 'policy'])
    assert.deepEqual(current[field], full[field])
  const past = await staff.call('board?day=2024-01-01&scope=personal&current=1')
  assert.deepEqual(
    past.mine.map((t) => t.id),
    [id]
  )
  const result = await history()
  assert.equal(result.owner, uid)
  assert.equal(result.trips.length, 50)
  assert.ok(result.trips.every((t, i) => t.uid === uid && t.id === 163 - i))
  assert.deepEqual(
    result.trips.slice(0, 4).map((t) => t.state),
    ['done', 'expired', 'declined', 'cancelled']
  )
  for (const actor of [admin, other]) {
    assert.deepEqual((await actor.call('mine/history')).trips, [])
    await actor.call('mine/history?uid=' + uid, undefined, 400)
  }
  await stmt(db, 'UPDATE directory SET active=0,rev=rev+1 WHERE uid=?', uid).run()
  await staff.call('mine/history', undefined, 401)
  console.log(
    'PASS live board preserves older approvals, legacy client, 50 closed records, expiry, identity and revocation'
  )
}
