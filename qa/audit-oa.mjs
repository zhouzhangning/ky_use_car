// Isolated audit. Synthetic identities and local D1 only. No outbound OA calls.
// Observations (not assertions of desired behaviour) can be compared across releases.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { board, choices, command, snapshot } from '../deploy/cloudflare/fleet.mjs'
import { random, row, stmt } from '../deploy/cloudflare/common.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { report, reportData } from '../deploy/cloudflare/reports.mjs'

const root = resolve(import.meta.dirname, '../deploy/cloudflare')
const require = createRequire(resolve(root, 'package.json'))
const saved = resolve(root, '../../../.cache/verify-free-1213/cf/node_modules/miniflare')
const { Miniflare } = require(process.env.MINIFLARE_DIR || (existsSync(saved) ? saved : 'miniflare'))
const runtime = new Miniflare({
  modules: true,
  host: '127.0.0.1',
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("local")}}',
  d1Databases: ['DB'],
})
const real = globalThis.fetch
const output = { snapshot: [] }
const now = '2026-12-13T10:00'
const user = (id, hr = false) => ({ id, name: id, hr, rev: 1 })
const hr = user('hr', true)
const driver = user('driver')
const run = (db, who, data) => command(db, who, { token: random(16), ...data }, now)
const observe = async (promise) => {
  try {
    await promise
    return 200
  } catch (err) {
    if (!err.status) throw err
    return err.status
  }
}
try {
  const db = await runtime.getD1Database('DB')
  const source = (file) =>
    readFileSync(resolve(root, file), 'utf8')
      .replace(/^--.*$/gm, '')
      .trim()
  await db.exec(source('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const sql of source('approval.sql').split(/;\s*(?=CREATE )/)) await db.prepare(sql).run()
  for (const f of ['upgrade4.sql', 'upgrade7.sql'])
    for (const sql of source(f).split(/;\s*(?=CREATE )/)) await db.prepare(sql).run()
  let previous = 0
  for (const size of [50, 500, 1000, 2000, 5000]) {
    await stmt(
      db,
      `WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i+1 FROM n WHERE i<?)
      INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,finished,car)
      SELECT 10000+i,CASE WHEN i=1 THEN 'driver' ELSE 'other' END,'person','sample',
      '2025-01-01T08:00','2025-01-01T09:00','done',1,'','2025-01-01T09:00',1 FROM n`,
      previous + 1,
      size
    ).run()
    previous = size
    let reads
    const meter = {
      prepare: db.prepare.bind(db),
      batch: async (statements) => {
        const res = await db.batch(statements)
        reads = res.map((r) => r.meta.rows_read)
        return res
      },
    }
    const data = await snapshot(meter, now, false, { user: driver })
    const total = reads.reduce((a, b) => a + b, 0)
    const frequent = await snapshot(meter, now, false, { user: user('other', true) })
    const fullHistoryReads = reads.reduce((a, b) => a + b, 0)
    assert.equal(frequent.trips.length, Math.min(50, size - 1))
    if (size > 500)
      assert.equal(
        fullHistoryReads,
        output.snapshot[1].fullHistoryReads,
        'fixed history must not grow with the fleet archive'
      )
    output.snapshot.push({
      size,
      total,
      fullHistoryReads,
      fullReturned: frequent.trips.length,
      tripsReturned: data.trips.length,
      myHistory: board(data, driver).mine.length,
      assumedDailyRows: total * 3880,
    })
  }
  const everything = await snapshot(db, now, true)
  output.actualDriverRows = everything.trips.filter((t) => t.uid === driver.id).length
  const narrowDB = {
    prepare: db.prepare.bind(db),
    batch: async (parts) => {
      const r = await db.batch(parts)
      output.narrowReport = { loaded: r[1].results.length, scanned: r[1].meta.rows_read }
      return r
    },
  }
  const reportResponse = await reportData(
    narrowDB,
    new URLSearchParams({ from: '2026-12-01' }),
    now,
    false
  )
  output.narrowReport.matched = (await reportResponse.json()).total
  const seed = async (id, uid, oa = 'approved', day = '2026-12-13') => {
    await db.batch([
      stmt(
        db,
        `INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note)
        VALUES(?,?,?,?,?,?,'pending',1,'')`,
        id,
        uid,
        uid,
        'sample' + id,
        day + 'T09:00',
        day + 'T11:00'
      ),
      stmt(
        db,
        `INSERT INTO trip_oa(trip,status,instance,due) VALUES(?,?,?,0)`,
        id,
        oa,
        ['sending', 'queued'].includes(oa) ? null : 'mock' + id
      ),
    ])
  }
  const assign = (id, car) => ({ action: 'assign', id, car, rev: 1 })
  const pickup = (id) => ({ action: 'pickup', id, rev: 2 })
  // All three operators read the same version. Hold their writes until the last read finishes.
  for (const i of [1, 2, 3]) await seed(20000 + i, 'driver' + i)
  let arrivals = 0,
    release
  const gate = new Promise((ok) => {
    release = ok
  })
  const concurrent = {
    prepare: db.prepare.bind(db),
    batch: async (statements) => {
      const result = await db.batch(statements)
      if (statements.length === 6 && arrivals < 3) {
        if (++arrivals === 3) release()
        await gate
      }
      return result
    },
  }
  output.differentCars = (
    await Promise.all(
      [1, 2, 3].map((i) => observe(run(concurrent, user('hr' + i, true), assign(20000 + i, i))))
    )
  ).sort()
  output.committed = (await row(db, "SELECT count(*) AS n FROM trips WHERE state='booked'")).n
  const booked = (await db.prepare("SELECT id FROM trips WHERE state='booked'").all()).results
  for (const t of booked)
    await run(db, hr, { action: 'cancel', keys: 1, id: t.id, rev: 2, note: 'local reset' })
  for (const i of [1, 2, 3]) await seed(23000 + i, 'different' + i)
  arrivals = 0
  const sameGate = new Promise((ok) => {
    release = ok
  })
  const contend = {
    prepare: db.prepare.bind(db),
    batch: async (statements) => {
      const result = await db.batch(statements)
      if (statements.length === 6 && arrivals < 3) {
        if (++arrivals === 3) release()
        await sameGate
      }
      return result
    },
  }
  output.sameCar = (
    await Promise.all(
      [1, 2, 3].map((i) => observe(run(contend, user('hr' + i, true), assign(23000 + i, 1))))
    )
  ).sort()
  assert.deepEqual(output.sameCar, [200, 409, 409])
  const winner = await row(db, "SELECT id FROM trips WHERE state='booked'")
  await run(db, hr, { action: 'cancel', keys: 1, id: winner.id, rev: 2, note: 'test cleanup' })
  for (const i of [1, 2]) await seed(21000 + i, driver.id)
  output.sameDriver = []
  for (const i of [1, 2]) {
    output.sameDriver.push({
      car: i,
      assign: await observe(run(db, hr, assign(21000 + i, i))),
      pickup: await observe(run(db, driver, pickup(21000 + i))),
    })
  }
  output.drivingCars = (
    await row(db, "SELECT count(*) AS n FROM trips WHERE state='booked' AND uid=?", driver.id)
  ).n
  const late = async (minute) => {
    const d = await snapshot(db, '2026-12-13T11:' + minute)
    const result = await (await report(d, new URLSearchParams({ state: 'late' }))).json()
    return { delay: result.rows[0]?.delay, signature: result.signature }
  }
  const t1 = await late('01'),
    t2 = await late('11')
  output.export = { delays: [t1.delay, t2.delay], sameSignature: t1.signature === t2.signature }
  await seed(22000, 'unused')
  const unaffected = user('unrelated')
  const before = choices(await snapshot(db, now), 22000).cars[2].reason
  const status = await observe(
    run(db, unaffected, { action: 'issue', car: 3, kind: '其他异常', detail: 'local sample' })
  )
  const after = choices(await snapshot(db, now), 22000).cars[2].reason
  output.unrelatedReport = { status, before, after }
  const owner = 'scan-owner'
  for (let i = 1; i <= 20; i++) await seed(30000 + i, owner, 'review', '2099-01-01')
  await seed(31000, owner, 'review', '2020-01-01')
  await seed(31001, owner, 'queued', '2099-01-01')
  await seed(31002, owner, 'sending', '2099-01-01')
  const asked = []
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/oauth2/accessToken'))
      return Response.json({ accessToken: 'mock', expireIn: 7200 })
    if (init.method !== 'GET' || !url.includes('/workflow/processInstances?'))
      throw Error('Unexpected request')
    asked.push(new URL(url).searchParams.get('processInstanceId'))
    return Response.json({ result: { status: 'RUNNING', originatorUserId: 'owner' } })
  }
  const env = { DB: db, OA_OWNER: 'owner', DING_SECRET: 'mock' }
  await syncApprovals(env, true)
  output.cron = { requests: asked.length }
  await syncApprovals(env)
  output.boardExtra = asked.length - output.cron.requests
  await db
    .prepare('UPDATE trip_oa SET due=? WHERE trip BETWEEN 30001 AND 30020')
    .bind(Date.now() + 60000)
    .run()
  const was = asked.length
  await syncApprovals(env, true)
  output.expiredOnly = {
    requests: asked.length - was,
    statuses: (
      await db.prepare('SELECT trip,status,error FROM trip_oa WHERE trip>=31000 ORDER BY trip').all()
    ).results,
  }
  // Contrast a different approver with conflicting task and operation evidence.
  for (const id of [32001, 32002]) await seed(id, owner, 'review', '2099-01-01')
  globalThis.fetch = async (url, init) => {
    if (init.method !== 'GET') throw Error('Read-only mock expected')
    const ref = new URL(url).searchParams.get('processInstanceId')
    const id = Number(ref.slice(4))
    const approver = id === 32001 ? 'supervisor' : 'owner'
    return Response.json({
      result: {
        originatorUserId: 'owner',
        processInstanceId: ref,
        status: 'COMPLETED',
        result: 'agree',
        formComponentValues: [
          { name: '用车时间', value: '2099-01-01 09:00 至 2099-01-01 11:00' },
          { name: '用车事由', value: 'sample' + id },
          { name: '申请单号', value: 'YC' + id },
        ],
        tasks: [{ userId: approver, status: 'COMPLETED', result: 'AGREE' }],
        operationRecords: [
          {
            userId: approver,
            type: id === 32001 ? 'EXECUTE_TASK_NORMAL' : 'EXECUTE_TASK_AUTO',
            result: 'AGREE',
          },
        ],
      },
    })
  }
  await syncApprovals(env, true)
  output.simulatedApprovers = (
    await db
      .prepare('SELECT trip,status,error FROM trip_oa WHERE trip IN (32001,32002) ORDER BY trip')
      .all()
  ).results
  // Local application acceptance only, no submission to any OA API.
  const immediate = { action: 'apply', start: 'now', durationMinutes: 60, purpose: 'sample' }
  const first = await run(db, user(owner), immediate)
  await stmt(db, "UPDATE trip_oa SET status='uncertain' WHERE trip=?", first.id).run()
  output.repeatAfterAmbiguous = {
    sameMinute: await observe(run(db, user(owner), immediate)),
    nextMinute: await observe(
      command(db, user(owner), { ...immediate, token: random(16) }, '2026-12-13T10:01')
    ),
  }

  const recent = await snapshot(db, now, false, { user: driver })
  output.recentDriverRows = recent.trips.filter((t) => t.uid === driver.id).length
  assert.equal(output.committed, 3)
  assert.equal(output.drivingCars, 1)
  assert.equal(output.export.sameSignature, false)
  assert.equal(output.unrelatedReport.after, '')
  assert.equal(output.repeatAfterAmbiguous.nextMinute, 409)
  assert.equal(output.expiredOnly.requests, 1)
  assert.equal(output.narrowReport.loaded, 0)
  assert.ok(output.snapshot.every((r) => r.myHistory === 1 && r.total < 300))
  assert.ok(output.simulatedApprovers.every((r) => r.status === 'review'))
  console.log(JSON.stringify(output, null, 2))
} finally {
  globalThis.fetch = real
  await runtime.dispose()
}
