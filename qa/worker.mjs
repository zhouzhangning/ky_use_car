import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import worker from '../deploy/cloudflare/worker.mjs'
import pages from '../deploy/pages/site/_worker.js'
import { command, board, alerts, limit, snapshot } from '../deploy/cloudflare/fleet.mjs'
import { random, hash } from '../deploy/cloudflare/common.mjs'
import { phoneTransport } from '../frontend/src/phoneSession.ts'
const folder = resolve(import.meta.dirname, '../deploy/cloudflare')
const require = createRequire(resolve(folder, 'package.json'))
const savedRuntime = resolve(
  import.meta.dirname,
  '../../.cache/verify-free-1213/cf/node_modules/miniflare'
)
const { Miniflare } = require(
  process.env.MINIFLARE_DIR || (existsSync(savedRuntime) ? savedRuntime : 'miniflare')
)
const mf = new Miniflare({
  modules: true,
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("local")}}',
  d1Databases: ['DB'],
  host: '127.0.0.1',
})
const primary = 'https://fleet-worker.example.invalid'
const entry = 'https://fleet-entry.example.invalid'
const origin = process.argv.includes('--pages') ? entry : primary
const DB = await mf.getD1Database('DB')
const env = { DB, DING_SECRET: 'test', OWNER_HASH: '0'.repeat(64), SESSION_KEY: random() }
env.OA_OWNER = 'test-owner'
let oaMode = 'RUNNING',
  starts = 0
const receipts = new Map()
const jar = new Map(),
  real = global.fetch
let csrf = '',
  omit = false,
  corp = '',
  owner = 'anonymous'
const send = phoneTransport()
global.fetch = async (url, init = {}) => {
  if (url.startsWith('https://api.dingtalk.com/')) assert.equal(init.redirect, 'manual')
  if (url === 'https://api.dingtalk.com/v1.0/oauth2/userAccessToken')
    return Response.json({ accessToken: 'test', corpId: corp })
  if (url === 'https://api.dingtalk.com/v1.0/contact/users/me')
    return Response.json({ openId: owner, nick: '周宁' })
  if (url === 'https://api.dingtalk.com/v1.0/oauth2/accessToken')
    return Response.json({ accessToken: 'app', expireIn: 7200 })
  if (url.startsWith('https://api.dingtalk.com/v1.0/workflow/processInstances')) {
    const u = new URL(url)
    assert.equal(u.pathname, '/v1.0/workflow/processInstances')
    assert.equal(init.headers['x-acs-dingtalk-access-token'], 'app')
    if (init.method === 'POST') {
      const form = JSON.parse(init.body)
      assert.equal(form.originatorUserId, env.OA_OWNER)
      assert.equal(form.deptId, 1)
      assert.match(form.processCode, /^PROC-/)
      assert.equal(form.approvers, undefined)
      assert.deepEqual(
        form.formComponentValues.map((f) => f.name),
        ['用车时间', '用车事由', '申请单号']
      )
      const instanceId = 'test-oa-' + ++starts
      if (oaMode === 'ERROR') return Response.json({ code: 'denied' }, { status: 403 })
      receipts.set(instanceId, form)
      if (oaMode === 'TIMEOUT') throw Error('Response lost')
      return Response.json({ instanceId })
    }
    const instanceId = u.searchParams.get('processInstanceId')
    const form = structuredClone(receipts.get(instanceId))
    assert(form)
    if (oaMode === 'FORGED') form.formComponentValues[1].value = 'wrong'
    if (oaMode === 'OTHER') form.originatorUserId = 'wrong'
    if (oaMode === 'NETWORK') throw Error('Read error')
    return Response.json({
      result: {
        ...form,
        businessId: 'TEST-' + instanceId,
        status: ['RUNNING', 'TERMINATED'].includes(oaMode) ? oaMode : 'COMPLETED',
        result: oaMode === 'REFUSE' ? 'refuse' : 'agree',
        tasks: ['AUTO', 'HISTORY'].includes(oaMode)
          ? []
          : [{ userId: env.OA_OWNER, status: 'COMPLETED', result: 'AGREE' }],
        operationRecords: ['AUTO', 'HISTORY', 'AGREE', 'FORGED', 'OTHER'].includes(oaMode)
          ? [
              {
                userId: env.OA_OWNER,
                type: oaMode === 'AUTO' ? 'EXECUTE_TASK_AUTO' : 'EXECUTE_TASK_NORMAL',
                result: 'AGREE',
              },
            ]
          : [],
      },
    })
  }
  assert(url.startsWith('/'))
  const headers = new Headers(init.headers)
  if (!omit) headers.set('Cookie', [...jar].map(([k, v]) => k + '=' + v).join('; '))
  if (!headers.has('Origin')) headers.set('Origin', origin)
  const req = new Request(origin + url, { ...init, headers })
  const res =
    origin === entry
      ? await pages.fetch(req, { FLEET: { fetch: (request) => worker.fetch(request, env) } })
      : await worker.fetch(req, env)
  for (const h of res.headers.getSetCookie()) {
    assert(h.includes('Secure; HttpOnly; SameSite=Lax'))
    const [name, v] = h.split(';')[0].split('=')
    if (v) jar.set(name, v)
    else jar.delete(name)
  }
  return res
}
async function call(path, body, expected = 200) {
  const opt = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': csrf },
        body: JSON.stringify(body),
      }
    : {}
  const res = await send('/api/v1/' + path, opt)
  if (res.status !== expected)
    throw Error(path.split('?')[0] + ' ' + res.status + ' ' + (await res.json()).error)
  if (!res.headers.get('content-type')?.includes('application/json')) return res
  const data = await res.json()
  if (path === 'config') csrf = data.csrf
  return data
}
const cmd = (action, p = {}, expect = 200) =>
  call('commands', { action, token: random(16), ...p }, expect)
const input = { start: 'now', durationMinutes: 60, purpose: '自用车' }
const read = () => call('board?day=')
async function oauth() {
  const auth = new URL((await call('scan/start', {})).url)
  assert.equal(auth.searchParams.get('redirect_uri'), origin + '/ding/callback')
  const path = '/ding/callback?state=' + auth.searchParams.get('state') + '&authCode=local'
  const res = await fetch(path)
  assert.equal((await fetch(path)).headers.get('location'), '/#login-state')
  return res.headers.get('location')
}
try {
  const schema = readFileSync(resolve(folder, 'schema.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .replaceAll('; ', ';\n')
    .trim()
  await DB.exec(schema)
  const migration = readFileSync(resolve(folder, 'approval.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .trim()
  for (let i = 0; i < 2; i++)
    for (const sql of migration.split(/;\s*(?=CREATE )/)) await DB.prepare(sql).run()
  const extra = readFileSync(resolve(folder, 'upgrade4.sql'), 'utf8')
    .replace(/^--.*$/gm, '')
    .trim()
  for (let i = 0; i < 2; i++)
    for (const sql of extra.split(/;\s*(?=CREATE )/)) await DB.prepare(sql).run()
  for (let i = 0; i < 2; i++)
    for (const sql of readFileSync(resolve(folder, 'upgrade7.sql'), 'utf8')
      .replace(/^--.*$/gm, '')
      .split(/;\s*(?=CREATE )/))
      await DB.prepare(sql).run()
  async function poll(mode) {
    oaMode = mode
    await DB.prepare("UPDATE trip_oa SET due=0 WHERE status='review'").run()
    await worker.scheduled({}, env)
  }
  assert.equal(
    (await pages.fetch(new Request('https://preview.fleet-entry.example.invalid/'), {})).status,
    404
  )
  assert.equal(
    (await worker.fetch(new Request('https://fake.fleet-entry.example.invalid/'), env)).status,
    403
  )
  assert.equal((await pages.fetch(new Request(entry + '/'), {})).status, 503)
  assert.equal(
    (
      await worker.fetch(
        new Request(origin + '/api/v1/config', {
          headers: { Origin: origin === entry ? primary : entry },
        }),
        env
      )
    ).status,
    403
  )
  const cfg = await call('config')
  assert.equal(cfg.user, null)
  await call('board', null, 401)
  await call('hr/export', null, 401)
  assert.equal(
    (await fetch('/api/v1/config', { headers: { Origin: 'https://else.invalid' } })).status,
    403
  )
  assert.equal(await oauth(), '/#login-org')
  corp = cfg.ding.corpId
  env.OWNER_HASH = await hash([corp, cfg.ding.clientId, 'bound'].join('\n'))
  assert.equal(await oauth(), '/#login-owner')
  owner = 'bound'
  assert.equal(await oauth(), '/')
  const user = (await call('config')).user
  assert(user.hr)
  assert.equal(user.name, '周宁')
  const personal = await call('board?scope=personal')
  assert.equal(personal.user.hr, false)
  assert.equal(personal.active, undefined)
  await call('hr/statistics?scope=personal', null, 403)
  await cmd('retire', { scope: 'personal', car: 1, note: '测试' }, 403)
  assert.equal((await read()).cars.length, 3)
  omit = true
  assert.equal((await read()).mine.length, 0)
  const token = random(16)
  const { id } = await cmd('apply', { ...input, token })
  omit = false
  assert.equal((await cmd('apply', { ...input, token })).id, id)
  await cmd('apply', { ...input, purpose: 'different', token }, 409)
  await cmd('apply', input, 409)
  assert.equal(starts, 1)
  assert.equal(receipts.get('test-oa-1').formComponentValues[1].value, '自用车')
  assert.equal((await read()).mine[0].state, 'approving')
  assert.equal((await read()).active.filter((t) => t.state === 'pending').length, 0)
  await call('hr/choices?id=' + id, null, 409)
  for (const action of ['assign', 'move', 'cancel', 'pickup', 'oaapproved'])
    await cmd(action, { id, rev: 1, car: 1, oa: 'approved' }, 409)
  await assert.rejects(
    DB.prepare("UPDATE trips SET car=1,state='booked' WHERE id=?").bind(id).run(),
    /OA_APPROVAL_REQUIRED/
  )
  for (const mode of ['FORGED', 'AUTO', 'OTHER', 'NETWORK']) {
    await poll(mode)
    assert.equal((await read()).mine[0].state, 'confirming')
    await cmd('assign', { id, rev: 1, car: 1 }, 409)
  }
  await poll('AGREE')
  assert.equal((await read()).mine[0].state, 'pending')
  assert.equal((await read()).mine[0].oaNumber, 'TEST-test-oa-1')
  await cmd('move', { id, rev: 2, ...input }, 409)
  const issue = await cmd('issue', { car: 1, kind: '维修保养', detail: '检查' })
  assert((await call('hr/choices?id=' + id)).cars[0].reason)
  await cmd('assign', { id, rev: 2, car: 1 }, 409)
  await cmd('resolve', { id: issue.id, note: '完成' })
  assert.deepEqual(
    (await call('hr/vehicle?id=1')).events.map((t) => t.action),
    ['resolve', 'issue']
  )
  await call('hr/vehicle?id=1&scope=personal', null, 403)
  await cmd('assign', { id, rev: 2, car: 1 })
  assert.equal((await read()).cars[0].status, '预约用车中')
  await cmd('pickup', { id, rev: 3 }, 409)
  const t = (await read()).mine[0]
  assert.equal(t.state, 'out')
  const later = new Date(Date.parse(t.end + 'Z') + 60000).toISOString().slice(0, 16)
  for (const [time, phase] of [
    [new Date(Date.parse(t.end + 'Z') - 60000).toISOString().slice(0, 16), 'soon'],
    [t.end, 'due'],
    [later, 'overdue'],
  ])
    assert.equal(alerts(await snapshot(DB, time), user)[0].phase, phase)
  assert((await (await call('return.ics?id=' + id)).text()).includes('BEGIN:VALARM'))
  await cmd('return', { id, rev: 3 }, 409)
  await cmd('receive', { id, rev: 3 }, 400)
  await cmd('receive', { id, rev: 3, keys: 1 })
  assert.equal((await read()).cars[0].status, '在库')
  assert.equal((await call('hr/history?id=' + id)).events.length, 4)
  await cmd('policy', { horizon: 'month', lead: 15, rev: 1 })
  assert.equal(limit('2028-01-31', 'month'), '2028-02-29')
  const day = (await read()).policy.last
  const future = { start: day + 'T14:00', end: day + 'T15:00' }
  const jobs = [(await cmd('apply', { ...future, purpose: '出差0' })).id]
  await cmd('apply', { ...future, purpose: '出差0。' }, 409)
  await poll('AGREE')
  await cmd('apply', { ...future, purpose: '另一事由' }, 409)
  // Competing reservations require three distinct employees, not three requests by the owner.
  for (let i = 1; i < 3; i++) {
    const job = await command(
      DB,
      { ...user, id: 'traveler' + i, hr: false },
      { action: 'apply', ...future, token: random(16), purpose: '出差' + i },
      t.start
    )
    await DB.batch([
      DB.prepare("UPDATE trip_oa SET status='approved',instance=? WHERE trip=?").bind(
        'fixture' + i,
        job.id
      ),
      DB.prepare('UPDATE trips SET rev=2 WHERE id=?').bind(job.id),
    ])
    jobs.push(job.id)
  }
  const race = await Promise.allSettled(
    jobs.map((job, i) =>
      command(
        DB,
        { ...user, id: 'hr' + i },
        { action: 'assign', token: random(16), car: 1, rev: 2, id: job },
        t.start
      )
    )
  )
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  for (const result of race) if (result.status === 'rejected') assert.equal(result.reason.status, 409)
  const data = await read()
  const reservation = data.active.find((x) => x.car === 1)
  assert.equal(data.cars[0].status, '在库')
  await assert.rejects(
    command(
      DB,
      { ...user, id: reservation.uid },
      { action: 'pickup', id: reservation.id, rev: 3, token: random(16) },
      t.start
    ),
    (e) => e.status === 409
  )
  await cmd('swap', { id: reservation.id, rev: 3, car: 2, keys: 1 })
  await cmd('cancel', { id: reservation.id, rev: 4, keys: 1, note: '测试' })
  const pending = data.active.filter((x) => x.state === 'pending')
  await cmd('decline', { id: pending[0].id, rev: 2, note: '测试' })
  await cmd('move', { id: pending[1].id, rev: 2, ...future, end: day + 'T16:00' }, 409)
  await cmd('decline', { id: pending[1].id, rev: 2, note: '测试结束' })
  await cmd('add', { plate: '测试车04' })
  assert.equal((await read()).cars.length, 4)
  assert((await call('hr/month?month=' + day.slice(0, 7))).days.length >= 28)
  const report = await call('hr/report?page=1')
  assert.equal(report.total, 4)
  await call('hr/export?format=xlsx&signature=bad', null, 409)
  const file = await call('hr/export?format=xlsx&signature=' + report.signature)
  writeFileSync(
    resolve(process.env.FLEET_QA_DIR || tmpdir(), 'zz-fleet-cloud-check.xlsx'),
    new Uint8Array(await file.arrayBuffer())
  )
  assert(
    (await (await call('hr/export?format=csv&signature=' + report.signature)).text()).includes('出差2')
  )
  for (const [mode, state] of [
    ['REFUSE', 'declined'],
    ['TERMINATED', 'cancelled'],
    ['ERROR', 'sendfailed'],
    ['TIMEOUT', 'confirming'],
  ]) {
    oaMode = mode
    const before = starts,
      value = { ...future, purpose: '验证' + mode, token: random(16) }
    const receipt = await cmd('apply', value)
    await cmd('apply', value)
    assert.equal(starts, before + 1)
    await poll(mode)
    const item = (await read()).mine.find((t) => t.id === receipt.id)
    assert.equal(item.state, state)
    await cmd('assign', { id: item.id, car: 1, rev: item.rev }, 409)
    if (mode === 'ERROR') {
      await cmd('apply', { ...future, purpose: '重填' }, 409)
      await call('hr/reconcile', { operation: 'dismiss', id: item.id })
    }
    if (mode === 'TIMEOUT') {
      await call('hr/reconcile', { operation: 'retry', id: item.id }, 409)
      await call('hr/reconcile', { operation: 'dismiss', id: item.id })
      assert.equal((await read()).mine.find((t) => t.id === item.id).state, 'cancelled')
    }
  }
  const noOA = env.OA_OWNER
  oaMode = 'RUNNING'
  const review = await cmd('apply', { ...future, purpose: '仅操作记录可核验人工审批' })
  await poll('HISTORY')
  await poll('HISTORY')
  const verified = (await read()).mine.find((t) => t.id === review.id)
  assert.equal(verified.oa, 'approved')
  assert.equal(verified.state, 'pending')
  assert.equal(verified.car, null)
  await DB.prepare("INSERT INTO jobs4 VALUES('verify',NULL,'requested')").run()
  await worker.scheduled({}, env)
  assert.equal(
    (await DB.prepare("SELECT result FROM jobs4 WHERE name='verify'").first()).result,
    'approved'
  )
  assert.equal(
    (await call('hr/history?id=' + review.id)).events.filter((e) => e.action === 'oaapproved').length,
    1
  )
  const past = { start: '2021-06-01T08:00', end: '2021-06-01T09:00', purpose: '其它 · 送资料' }
  const old = (await cmd('apply', past)).id
  const fields = receipts.get('test-oa-' + starts).formComponentValues
  assert.match(fields[0].value, /补申请/)
  assert.equal(fields[1].value, past.purpose)
  await cmd('assign', { id: old, rev: 1, car: 1, handover: 'returned' }, 409)
  await poll('AGREE')
  assert.equal((await read()).active.find((x) => x.id === old).state, 'pending')
  const options = await call('hr/choices?id=' + old)
  assert.equal(options.cars[0].reason, '')
  await cmd('assign', { id: old, rev: 2, car: 1, handover: 'returned' })
  const retroTrip = (await read()).mine.find((x) => x.id === old)
  assert.deepEqual(
    [retroTrip.state, retroTrip.finished, retroTrip.purpose, retroTrip.delay],
    ['done', past.end, past.purpose, 0]
  )
  // A picked-up pre-migration vehicle must still be returnable without an OA instance.
  const earlier = starts
  await DB.prepare(
    "INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,car,picked) VALUES(9000,'scan-owner','本人','旧行程',?,?,'out',3,'',3,?)"
  )
    .bind(t.start, t.end, t.start)
    .run()
  await cmd('receive', { id: 9000, rev: 3, keys: 1 })
  assert.equal((await read()).mine.find((t) => t.id === 9000).state, 'done')
  assert.equal((await read()).mine.find((t) => t.id === 9000).person, '周宁')
  const current = await call('board?current=1')
  assert.ok(!current.mine.some((t) => t.id === 9000))
  const archived = (await call('mine/history')).trips.find((t) => t.id === 9000)
  assert.equal(archived.state, 'done')
  assert.equal(archived.person, '周宁')
  assert.equal(earlier, starts)
  for (const [index, method] of ['private', 'other'].entries()) {
    const day = '2020-04-0' + (index + 1)
    const job = await cmd('apply', {
      scope: 'personal',
      method,
      start: day + 'T09:00',
      end: day + 'T10:00',
      remark: '客户现场',
    })
    assert.equal(
      receipts.get('test-oa-' + starts).formComponentValues[1].value,
      (index ? '其它' : '自用车') + ' · 客户现场'
    )
    await poll('AGREE')
    const trip = (await read()).mine.find((x) => x.id === job.id)
    assert.equal(trip.state, 'done')
    assert.equal(trip.car, null)
    assert.match(trip.label, /已留档/)
    assert.equal(
      (await DB.prepare('SELECT count(*) n FROM notices WHERE trip=?').bind(job.id).first()).n,
      0
    )
    await cmd('assign', { id: job.id, rev: trip.rev, car: 1 }, 409)
  }
  const totals = await call('hr/statistics?from=2020-04-01&to=2020-04-02')
  assert.deepEqual(
    totals.rows.map((t) => t.method),
    ['other', 'private']
  )
  env.OA_OWNER = ''
  await cmd('apply', { ...input, purpose: 'no configuration' }, 503)
  env.OA_OWNER = noOA
  await call('logout', {})
  await call('board', null, 401)
  console.log(
    'PASS: OA required/manual/rejected/withdrawn/forged/duplicate/timeouts, D1 local, mocked DingTalk org/owner/replay, secure session and recovery, dispatch race, vehicle holds, immediate and future booking, alerts, return, inspection, policy, calendar, reports, logout'
  )
} finally {
  global.fetch = real
  await mf.dispose()
}
