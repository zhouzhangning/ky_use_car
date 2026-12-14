// Runs only against a disposable local D1 database. All remote requests are replaced.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import worker from '../deploy/cloudflare/worker.mjs'
import { hash, random, stmt, row, nowChina } from '../deploy/cloudflare/common.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
import { identity, approvalIdentity } from '../deploy/cloudflare/identity.mjs'
const folder = resolve(import.meta.dirname, '../deploy/cloudflare')
const require = createRequire(resolve(folder, 'package.json'))
const fallback = resolve(folder, '../../../.cache/verify-free-1213/cf/node_modules/miniflare')
const { Miniflare } = require(
  process.env.MINIFLARE_DIR || (existsSync(fallback) ? fallback : 'miniflare')
)
const mf = new Miniflare({
  host: '127.0.0.1',
  modules: true,
  compatibilityDate: '2026-07-01',
  script: 'export default {fetch(){return new Response("local")}}',
  d1Databases: ['DB'],
})
const real = global.fetch
const env = {
  FLEET_MODE: 'team',
  CORP_ID: 'corp-team',
  CLIENT_ID: 'app-team',
  APP_HOST: 'team.example.invalid',
  DING_SECRET: 'mock',
  SESSION_KEY: random(),
  PROCESS_CODE: 'PROC-TEAM',
  HR_SELF_PROCESS_CODE: 'PROC-HR-SELF',
  WORK_NOTICES: 'on',
  AGENT_ID: 123,
}
const site = 'https://' + env.APP_HOST
const receipts = new Map(),
  messages = []
let reviewer = 'chief',
  origin = 'staff0'
global.fetch = async (url, init) => {
  const req = init.body ? JSON.parse(init.body) : {}
  const name = new URL(url)
  switch (name.pathname) {
    case '/v1.0/oauth2/userAccessToken':
      assert.equal(req.clientId, env.CLIENT_ID)
      return Response.json({ accessToken: req.code, corpId: env.CORP_ID })
    case '/v1.0/contact/users/me':
      return Response.json({ openId: init.headers['x-acs-dingtalk-access-token'] })
    case '/v1.0/oauth2/accessToken':
      return Response.json({ accessToken: 'sample', expireIn: 7200 })
    case '/v1.0/workflow/processInstances': {
      if (init.method === 'POST') {
        assert.equal(
          req.processCode,
          origin === 'staff102' ? env.HR_SELF_PROCESS_CODE : env.PROCESS_CODE
        )
        assert.equal(req.originatorUserId, origin)
        assert.equal(req.deptId, 24)
        const instanceId = 'sample' + receipts.size
        receipts.set(instanceId, req)
        return Response.json({ instanceId })
      }
      const id = name.searchParams.get('processInstanceId')
      assert.ok(receipts.has(id))
      return Response.json({
        result: {
          ...receipts.get(id),
          processInstanceId: id,
          businessId: '12345678901234567890',
          status: 'COMPLETED',
          result: 'agree',
          operationRecords: [{ type: 'EXECUTE_TASK_NORMAL', userId: reviewer, result: 'agree' }],
        },
      })
    }
    case '/topapi/message/corpconversation/asyncsend_v2':
      assert.equal(req.userid_list, 'staff0')
      assert.equal(req.agent_id, 123)
      assert.equal(req.to_all_user, false)
      assert.equal(req.dept_id_list, undefined)
      messages.push(req.msg.text.content)
      return Response.json({ errcode: 0, task_id: messages.length })
    case '/topapi/message/corpconversation/getsendresult':
      return Response.json({ errcode: 0, send_result: { unread_user_id_list: ['staff0'] } })
    default:
      throw Error('unexpected outbound request')
  }
}
const login = async (i) => {
  const jar = new Map()
  let csrf = ''
  async function request(path, payload, status = 200) {
    const headers = {
      Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '),
      Origin: site,
      'Content-Type': 'application/json',
      'X-CSRF-TOKEN': csrf,
    }
    const res = await worker.fetch(
      new Request(site + path, {
        method: payload ? 'POST' : 'GET',
        headers,
        body: payload && JSON.stringify(payload),
      }),
      env
    )
    for (const h of res.headers.getSetCookie()) {
      const [k, v] = h.split(';')[0].split('=')
      if (v) jar.set(k, v)
      else jar.delete(k)
    }
    if (res.status !== status)
      throw Error(path + ' ' + res.status + ' expected ' + status + ' ' + (await res.text()))
    if (status === 303) return res.headers.get('location')
    const result = await res.json()
    if (result.csrf) csrf = result.csrf
    return result
  }
  const call = (path, ...more) => request('/api/v1/' + path, ...more)
  await call('config')
  const url = new URL((await call('scan/start', {})).url)
  const redirect = await request(
    '/ding/callback?authCode=user' + i + '&state=' + url.searchParams.get('state'),
    undefined,
    303
  )
  if (i === 999) {
    assert.equal(redirect, '/#login-owner')
    return
  }
  assert.equal(redirect, '/')
  const { user } = await call('config')
  assert.equal(user.id, 'local' + i)
  assert.equal(user.hr, i >= 100)
  return {
    call,
    cmd: (action, fields, status) => call('commands', { action, token: random(16), ...fields }, status),
  }
}
try {
  const db = (env.DB = await mf.getD1Database('DB'))
  const source = (f) =>
    readFileSync(resolve(folder, f), 'utf8')
      .replace(/^--.*$/gm, '')
      .trim()
  await db.exec(source('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const f of ['approval.sql', 'upgrade4.sql', 'upgrade7.sql'])
    for (const sql of source(f).split(/;\s*(?=CREATE )/)) await db.prepare(sql).run()
  for (let n = 0; n < 103; n += 20) {
    const ops = []
    for (let i = n; i < Math.min(103, n + 20); i++) {
      const key = await hash([env.CORP_ID, env.CLIENT_ID, 'user' + i].join('\n'))
      ops.push(
        stmt(
          db,
          'INSERT INTO directory(uid,display_name,ding,department,reviewer,login_hash,hr) VALUES(?,?,?,?,?,?,?)',
          'local' + i,
          'sample' + i,
          'staff' + i,
          24,
          'chief',
          key,
          i >= 100 ? 1 : 0
        )
      )
    }
    await db.batch(ops)
  }
  await login(999)
  const sessions = []
  for (let i = 0; i < 103; i += 5) {
    const batch = await Promise.all(Array.from({ length: Math.min(103 - i, 5) }, (_, j) => login(i + j)))
    sessions.push(...batch)
  }
  const a = sessions[0],
    other = sessions[1],
    hr = sessions[100]
  const { id } = await a.cmd('apply', { start: 'now', durationMinutes: 60, purpose: 'local only' })
  assert.equal(receipts.size, 1)
  await other.call('hr/report', undefined, 403)
  await other.call('hr/history?id=' + id, undefined, 403)
  await other.cmd('assign', { id, rev: 1, car: 1 }, 403)
  await other.cmd('cancel', { id, rev: 1, note: 'test' }, 403)
  await other.call('hr/reconcile', { operation: 'check', id }, 403)
  assert.equal((await other.call('board')).mine.length, 0)
  reviewer = 'someone'
  await syncApprovals(env, true)
  assert.equal((await a.call('board')).mine[0].state, 'confirming')
  await hr.cmd('assign', { id, car: 1, rev: 1 }, 409)
  reviewer = 'chief'
  await hr.call('hr/reconcile', { operation: 'check', id })
  assert.equal((await hr.call('board')).active[0].state, 'pending')
  assert.equal((await row(db, 'SELECT reviewer FROM oa_receipts WHERE trip=?', id)).reviewer, 'chief')
  const flag = await other.cmd('issue', { kind: '其他异常', car: 1, detail: 'check' })
  assert.equal((await a.call('board')).cars[0].status, '在库')
  await other.cmd('hold', { id: flag.id }, 403)
  await hr.cmd('hold', { id: flag.id })
  await hr.cmd('assign', { id, car: 1, rev: 2 }, 409)
  await hr.cmd('resolve', { id: flag.id, note: 'ready' })
  await hr.cmd('assign', { id, car: 1, rev: 2 })
  const hidden = await other.call('board')
  assert.equal(hidden.cars[0].slots[0].person, null)
  assert.equal(hidden.cars[0].slots[0].id, null)
  assert.equal(hidden.active, undefined)
  await notify(env)
  await hr.cmd('swap', { keys: 1, id, car: 2, rev: 3 })
  await notify(env)
  await other.cmd('pickup', { id, rev: 4 }, 403)
  await a.cmd('pickup', { id, rev: 4 }, 403)
  await a.cmd('cancel', { id, rev: 4, keys: 1, note: 'test' }, 403)
  const t = (await a.call('board')).mine[0]
  const shift = (min) => new Date(Date.parse(t.end + 'Z') + 60000 * min).toISOString().slice(0, 16)
  await Promise.all([notify(env, shift(-25)), notify(env, shift(-25))])
  await notify(env, shift(-24))
  await notify(env, shift(5))
  await notify(env, shift(6))
  assert.equal(messages.length, 4)
  assert.ok(messages.every((m) => !m.includes('local only')))
  await notify(env, shift(15))
  await notify(env, shift(20))
  assert.equal(messages.length, 5)
  await a.cmd('return', { id, rev: 4 }, 403)
  await a.cmd('receive', { id, rev: 4, keys: 1 }, 403)
  await hr.cmd('receive', { id, rev: 4, keys: 1 })
  await notify(env, shift(25))
  assert.equal(messages.length, 5)
  await db.prepare("UPDATE notices SET due=0 WHERE status='accepted'").run()
  await notify(env)
  assert.equal((await row(db, "SELECT count(*) n FROM notices WHERE status='delivered'")).n, 4)
  await notify(env)
  assert.equal((await row(db, "SELECT count(*) n FROM notices WHERE status='delivered'")).n, 5)
  const report = await hr.call('hr/report')
  assert.equal(report.counts.done, 1)
  await db.prepare("UPDATE directory SET hr=0 WHERE uid='local100'").run()
  await hr.call('hr/report', undefined, 401)
  await db.prepare("UPDATE directory SET active=0 WHERE uid='local0'").run()
  await a.call('board', undefined, 401)
  assert.equal((await sessions[101].call('hr/report')).total, 1)
  // A dedicated HR template allows the requester to manually approve their own trip.
  const hrUser = { id: 'local102', rev: 1, hr: true }
  assert.equal((await identity({ ...env, HR_SELF_PROCESS_CODE: undefined }, hrUser)).reviewer, 'chief')
  assert.equal((await identity(env, { ...hrUser, id: 'local1' })).reviewer, 'chief')
  await assert.rejects(
    identity({ ...env, HR_SELF_PROCESS_CODE: env.PROCESS_CODE }, hrUser),
    (e) => e.status === 503
  )
  const owner = sessions[102]
  origin = 'staff102'
  const mine = await owner.cmd('apply', { start: 'now', durationMinutes: 60, purpose: 'HR 用车' })
  assert.equal(receipts.size, 2)
  const route = await approvalIdentity(env, { uid: hrUser.id, trip: mine.id })
  assert.equal(route.reviewer, origin)
  assert.equal(route.template, 'PROC-HR-SELF')
  assert.equal(
    await approvalIdentity(
      { ...env, HR_SELF_PROCESS_CODE: undefined },
      { uid: hrUser.id, trip: mine.id }
    ),
    null
  )
  await owner.cmd('assign', { id: mine.id, rev: 1, car: 3 }, 409)
  await syncApprovals(env, true)
  assert.equal((await owner.call('board')).mine[0].state, 'confirming')
  reviewer = origin
  await owner.call('hr/reconcile', { operation: 'check', id: mine.id })
  const order = (await owner.call('board')).mine[0]
  assert.equal(order.oa, 'approved')
  assert.equal(order.state, 'pending')
  await owner.cmd('assign', { id: mine.id, rev: 2, car: 3 })
  await owner.cmd('swap', { keys: 1, id: mine.id, rev: 3, car: 1 })
  await owner.cmd('receive', { id: mine.id, keys: 1, rev: 4 })
  const done = await owner.call('hr/history?id=' + mine.id)
  assert.equal(done.trip.state, 'done')
  assert.equal(
    (await row(db, 'SELECT reviewer FROM oa_receipts WHERE trip=?', mine.id)).reviewer,
    origin
  )
  await db.prepare("UPDATE directory SET hr=0 WHERE uid='local102'").run()
  assert.equal(await approvalIdentity(env, { uid: hrUser.id, trip: mine.id }), null)
  assert.equal(done.trip.manager, 'sample102')
  assert.equal(done.trip.validator, 'sample102')
  assert.deepEqual(
    done.events.map((e) => e.action),
    ['apply', 'oaapproved', 'assign', 'swap', 'receive']
  )
  assert.equal(receipts.size, 2)
  console.log(
    'PASS HR own OA, assignment, swap, one-step return and audit, 100 simulated employees + 3 HR, independent OAuth sessions, nonmember blocked, permissions, supervisor approval, private data, issue review, 5 single-recipient notifications including de-duplication and receipts, employee/HR revocation'
  )
} finally {
  global.fetch = real
  await mf.dispose()
}
