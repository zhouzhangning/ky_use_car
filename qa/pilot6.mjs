// Runs only against a disposable local D1 database. All remote requests are replaced.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import worker from '../deploy/cloudflare/worker.mjs'
import { hash, random, stmt, row } from '../deploy/cloudflare/common.mjs'
import { notify } from '../deploy/cloudflare/notices.mjs'
import { checkDispatch } from './dispatch7.mjs'
import { syncApprovals } from '../deploy/cloudflare/approval.mjs'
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
  HR_NOTICES: 'on',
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
      assert.ok(req.userid_list)
      assert.equal(req.agent_id, 123)
      assert.equal(req.to_all_user, false)
      assert.equal(req.dept_id_list, undefined)
      messages.push({ recipient: req.userid_list, text: req.msg.text.content })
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
  const out = { mode: 'isolated local D1, synthetic accounts and mocked DingTalk only' }
  const checkReady = async () => await (await worker.fetch(new Request(site + '/ready'), env)).json()
  out.emptyTeamReady = await checkReady()
  assert.equal(out.emptyTeamReady.ready, false)
  for (const i of [0, 1, 2, 3, 4, 100, 101]) {
    const key = await hash([env.CORP_ID, env.CLIENT_ID, 'user' + i].join('\n'))
    await stmt(
      db,
      'INSERT INTO directory(uid,display_name,ding,department,reviewer,login_hash,hr) VALUES(?,?,?,?,?,?,?)',
      'local' + i,
      'sample' + i,
      'staff' + i,
      24,
      'chief',
      key,
      i >= 100 ? 1 : 0
    ).run()
  }
  const [a, b, c, d, e, hr, peer] = await Promise.all([0, 1, 2, 3, 4, 100, 101].map(login))
  const submit = async (who, i) => {
    origin = 'staff' + i
    const x = await who.cmd('apply', { start: 'now', durationMinutes: 60, purpose: 'sample-' + i })
    assert.equal(x.oa, 'review')
    return x.id
  }
  const disable = (i) =>
    stmt(db, 'UPDATE directory SET active=0,rev=rev+1 WHERE uid=?', 'local' + i).run()
  const state = async (id) =>
    await row(
      db,
      'SELECT t.state,a.status approval FROM trips t JOIN trip_oa a ON t.id=a.trip WHERE t.id=?',
      id
    )
  const notices = async (id) =>
    (await stmt(db, 'SELECT phase,status,code FROM notices WHERE trip=? ORDER BY created', id).all())
      .results
  const observed = async (action) => {
    try {
      await action()
      return 200
    } catch (err) {
      const m = err.message.match(/ (4\d\d) expected 200 /)
      if (!m) throw err
      return Number(m[1])
    }
  }
  const id = await submit(a, 0)
  await syncApprovals(env, true)
  out.afterApproval = { state: await state(id), noticeQueue: await notices(id) }
  const activeReady = await checkReady()
  assert.ok(activeReady.ready && activeReady.directoryReady && activeReady.hrNotices)
  const tasks = async (pattern, hrList = ['staff100', 'staff101']) => {
    const before = messages.length
    await Promise.all([notify(env), notify(env)])
    const fresh = messages.slice(before)
    assert.deepEqual(fresh.map((x) => x.recipient).sort(), hrList)
    assert.ok(fresh.every((x) => pattern.test(x.text) && !x.text.includes('sample-')))
    return fresh.length
  }
  out.hrPending = await tasks(/安排车辆/)
  out.teamDispatch = (
    await Promise.all([hr, peer].map((who) => observed(() => who.cmd('assign', { id, rev: 2, car: 1 }))))
  ).sort()
  assert.deepEqual(out.teamDispatch, [200, 409])
  assert.equal((await notices(id)).filter((n) => n.phase === 'assign').length, 1)
  const incident = await peer.cmd('issue', { car: 1, kind: '车辆故障', detail: 'isolation' })
  await notify(env)
  const holdBoard = await a.call('board')
  out.held = {
    car: holdBoard.cars[0].status,
    notice: messages.at(-1),
    notices: await notices(id),
    pickup: await observed(() => a.cmd('pickup', { id, rev: 3 })),
  }
  assert.equal(out.held.pickup, 403)
  assert.match(out.held.notice.text, /停用/)
  assert.equal(messages.filter((m) => m.text.includes('已派车')).length, 0)
  assert.equal(out.held.notices.find((n) => n.phase === 'assign').status, 'skipped')
  const hold2 = await peer.cmd('issue', { car: 1, kind: '维修保养', detail: 'second' })
  await peer.cmd('resolve', { id: hold2.id, note: 'still blocked' })
  await notify(env)
  assert.equal(messages.length, 3)
  await peer.cmd('resolve', { id: incident.id, note: 'local resolved' })
  await notify(env)
  assert.match(messages.at(-1).text, /解除/)
  await a.cmd('receive', { id, rev: 3, keys: 1 }, 403)
  await hr.cmd('cancel', { id, rev: 3, note: 'missing keys' }, 409)
  await disable(0)
  const second = await submit(b, 1)
  await syncApprovals(env, true)
  out.disabledInUse = {
    originalSession: await observed(() => a.call('board')),
    dispatchReturn: await observed(() => hr.cmd('return', { id, rev: 4 })),
    dispatchInspect: await observed(() => hr.cmd('accept', { id, rev: 4 })),
    state: await state(id),
    nextChoice: (await peer.call('hr/choices?id=' + second)).cars[0].reason,
  }
  assert.equal(out.disabledInUse.originalSession, 401)
  assert.equal(out.disabledInUse.dispatchReturn, 409)
  assert.equal(out.disabledInUse.dispatchInspect, 409)
  const blocked = (await hr.call('board')).active.find((t) => t.id === id)
  assert.equal(blocked.identityBlocked, 1)
  await b.cmd('receive', { id, rev: 3, keys: 1 }, 403)
  await hr.cmd('receive', { id, rev: 3, note: 'test' }, 400)
  await hr.cmd('receive', { id, rev: 3, note: '  ', keys: 1 }, 400)
  assert.ok((await peer.call('hr/choices?id=' + second)).cars[0].reason)
  await hr.cmd('receive', { id, rev: 3, keys: 1, note: 'keys and car verified' })
  await peer.cmd('receive', { id, rev: 3, keys: 1, note: 'late' }, 409)
  assert.equal((await peer.call('hr/choices?id=' + second)).cars[0].reason, '')
  const log = (await hr.call('hr/history?id=' + id)).events
  out.recovered = {
    state: (await state(id)).state,
    operations: log.slice(-2).map((x) => x.action),
    reasonRecorded: log.at(-1).detail.includes('keys and car verified'),
  }
  assert.equal(out.recovered.state, 'done')
  assert.ok(out.recovered.reasonRecorded)
  await tasks(/安排车辆/)
  await peer.cmd('assign', { id: second, rev: 2, car: 1 })
  await notify(env)
  assert.equal(messages.at(-1).recipient, 'staff1')
  assert.match(messages.at(-1).text, /已派车/)
  const report = await e.cmd('issue', { car: 1, kind: '其他异常', detail: 'inspect' })
  await hr.cmd('hold', { id: report.id })
  await notify(env)
  assert.ok(messages.some((m) => m.recipient === 'staff1' && m.text.includes('请勿取车')))
  out.sentCorrection = true
  await hr.cmd('resolve', { id: report.id, note: 'fixed' })
  await notify(env)
  await b.cmd('return', { id: second, rev: 3 }, 403)
  await peer.cmd('receive', { id: second, rev: 3, keys: 1 })
  assert.equal((await state(second)).state, 'done')
  const third = await submit(c, 2)
  await disable(2)
  await syncApprovals(env, true)
  out.disabledBeforeDecision = {
    session: await observed(() => c.call('board')),
    afterDecision: await state(third),
    dispatch: await observed(() => hr.cmd('assign', { id: third, rev: 2, car: 3 })),
  }
  await notify(env)
  out.disabledBeforeDecision.result = await state(third)
  out.disabledBeforeDecision.notices = await notices(third)
  out.disabledBeforeDecision.beforeEmployeeNotice = (await hr.call('hr/review')).warnings.filter(
    (x) => x.trip === third
  )
  assert.equal(out.disabledBeforeDecision.dispatch, 409)
  assert.equal(out.disabledBeforeDecision.result.state, 'pending')
  assert.equal((await hr.call('board')).active.find((t) => t.id === third).identityBlocked, 1)
  assert.match(messages.at(-1).text, /身份有变/)
  await hr.cmd('decline', { id: third, rev: 2, note: 'inactive' })
  await notify(env)
  out.disabledBeforeDecision.warningAfterDecline = (await hr.call('hr/review')).warnings.some(
    (w) => w.trip === third && w.code === 'identity'
  )
  assert.ok(out.disabledBeforeDecision.warningAfterDecline)
  const fourth = await submit(d, 3)
  await syncApprovals(env, true)
  await hr.cmd('assign', { id: fourth, rev: 2, car: 2 })
  const savedIdentity = (await row(db, 'SELECT origin FROM approval_identity WHERE trip=?', fourth))
    .origin
  // An administrator replaces the directory mapping while a notice is still in the queue.
  await db.prepare("UPDATE directory SET ding='reassigned-user',rev=rev+1 WHERE uid='local3'").run()
  const before = messages.length
  await notify(env)
  out.changedDirectory = {
    savedIdentity,
    oldSession: await observed(() => d.call('board')),
    noticeRecipient: messages[before]?.recipient ?? null,
    queue: await notices(fourth),
  }
  assert.equal(out.changedDirectory.noticeRecipient, null)
  assert.ok(
    (await hr.call('hr/review')).warnings.some((w) => w.trip === fourth && w.code === 'identity')
  )
  await hr.cmd('swap', { id: fourth, car: 1, rev: 3 }, 409)
  const relogged = await login(3)
  assert.equal((await relogged.call('board')).mine.length, 0)
  await relogged.cmd('pickup', { id: fourth, rev: 3 }, 403)
  await hr.cmd('cancel', { id: fourth, rev: 3, keys: 1, note: 'mapping changed' })
  const fifth = await submit(e, 4)
  await syncApprovals(env, true)
  await e.cmd('cancel', { id: fifth, rev: 2, note: 'local cancelled' })
  out.cancelledByEmployee = { state: await state(fifth), notices: await notices(fifth) }
  await db.prepare("UPDATE directory SET hr=0,rev=rev+1 WHERE uid='local101'").run()
  for (let i = 0; i < 3; i++) await notify(env)
  out.hrCancel = messages.filter((m) => m.text.includes('员工已取消')).map((m) => m.recipient)
  assert.deepEqual(out.hrCancel, ['staff100'])
  assert.equal(
    messages.filter((m) => ['reassigned-user', 'staff3', 'staff2'].includes(m.recipient)).length,
    0
  )
  for (const sql of source('../pilot/hr-dispatch.sql').split(/;\s*(?=DROP )/))
    await db.prepare(sql).run()
  env.APPROVAL_MODE = 'hr'
  assert.ok((await checkReady()).ready)
  const direct = await b.cmd('apply', { start: 'now', durationMinutes: 60, purpose: 'hr dispatch' })
  assert.equal((await b.call('board')).mine.find((t) => t.id === direct.id).direct, 1)
  assert.equal(await row(db, 'SELECT trip FROM trip_oa WHERE trip=?', direct.id), null)
  await b.cmd('assign', { id: direct.id, rev: 1, car: 2 }, 403)
  await hr.cmd('assign', { id: direct.id, rev: 1, car: 2 })
  await hr.cmd('receive', { id: direct.id, rev: 2, keys: 1 })
  await checkDispatch(env, messages)
  out.dispatch7 = 'passed'
  await db.prepare("UPDATE directory SET hr=0,rev=rev+1 WHERE uid='local100'").run()
  out.readyWithoutHR = await checkReady()
  assert.equal(out.readyWithoutHR.ready, false)
  out.noticeCount = messages.length
  console.log(JSON.stringify(out))
} finally {
  global.fetch = real
  await mf.dispose()
}
