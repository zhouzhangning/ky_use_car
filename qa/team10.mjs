// Runs only against a disposable local D1 database. All remote requests are replaced.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import worker from '../deploy/cloudflare/worker.mjs'
import { hash, random, stmt, row } from '../deploy/cloudflare/common.mjs'
import { prepare } from '../deploy/pilot/prepare.mjs'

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

const sample = JSON.parse(readFileSync(resolve(folder, '../pilot/config.auto.example.json'), 'utf8'))
const input = {
  ...sample,
  worker: 'team-qa',
  pages: 'team-pages',
  host: 'team.example.invalid',
  database: 'team-db',
  databaseId: '00000000-0000-4000-8000-000000000002',
  corpId: 'test-org',
  clientId: 'test-app',
  agentId: 12,
  processCode: 'PROC-TEST',
  enrollment: {
    ...sample.enrollment,
    admins: ['root', 'second'],
    hr: ['staffhr'],
    departments: [21, 22],
    users: ['special'],
  },
}
const config = await prepare(input)
for (const patch of [
  { admins: [] },
  { departments: [], users: [] },
  { allStaff: true },
  { reviewerByUser: { a: 'a' } },
  { unknown: 'x' },
  { departmentByUser: { multi: 0 } },
  { admins: ['a', 'a'] },
])
  await assert.rejects(prepare({ ...input, enrollment: { ...input.enrollment, ...patch } }))
await assert.rejects(prepare({ ...input, members: [] }))
await assert.rejects(prepare({ ...input, processCode: '' }))
assert.ok(!config.sql.includes('INSERT INTO directory'))
const env = { ...config.worker.vars, DING_SECRET: 'isolated', SESSION_KEY: random() }
const site = 'https://' + env.APP_HOST
const patches = {
  outside: { dept_id_list: [55] },
  special: { dept_id_list: [55] },
  multi: { dept_id_list: [21, 22] },
  inactive: { active: false },
  malformed: { active: null },
  noChief: { manager_userid: '' },
  self: { manager_userid: 'self' },
  person: { name: '同名员工' },
  other: { name: '同名员工' },
  root: { manager_userid: '' },
}
let approver = 'chief'
const receipts = new Map()
const mock = {
  codes: new Map(),
  issue(id, extra = {}) {
    const code = random(16)
    this.codes.set(code, { userid: id, unionid: 'union-' + id, sys: true, ...extra })
    return code
  },
  sent: [],
  messages: [],
  failure: '',
  async beforePoll() {},
  reviewer: (id) => {
    approver = id
  },
}
global.fetch = async (url, init) => {
  const path = new URL(url)
  const req = init.body ? JSON.parse(init.body) : {}
  const reply = (result) => Response.json({ errcode: '0', result })
  switch (path.pathname) {
    case '/v1.0/oauth2/userAccessToken':
      return Response.json({
        accessToken: req.code,
        corpId: req.code === 'foreign' ? 'foreign' : input.corpId,
      })
    case '/v1.0/contact/users/me': {
      const code = init.headers['x-acs-dingtalk-access-token']
      return Response.json({
        openId: 'open-' + (code === 'reused' ? 'person' : code),
        unionId: code === 'noUnion' ? undefined : 'union-' + (code === 'duplicate' ? 'person' : code),
        name: 'wrong',
      })
    }
    case '/v1.0/oauth2/accessToken':
      return Response.json({ accessToken: 'stub', expireIn: 7200 })
    case '/v1.0/oauth2/jsapiTickets':
      assert.equal(init.method, 'POST')
      assert.equal(init.headers['x-acs-dingtalk-access-token'], 'stub')
      return Response.json({ jsapiTicket: 'local-ticket', expireIn: 7200 })
    case '/topapi/v2/user/getuserinfo': {
      assert.equal(path.origin, 'https://oapi.dingtalk.com')
      assert.equal(path.searchParams.get('access_token'), 'stub')
      assert.equal(init.method, 'POST')
      assert.equal(init.redirect, 'manual')
      assert.deepEqual(Object.keys(req), ['code'])
      const identity = mock.codes.get(req.code)
      mock.codes.delete(req.code)
      return identity ? reply(identity) : Response.json({ errcode: 40078 })
    }
    case '/topapi/user/getbyunionid': {
      assert.equal(path.searchParams.get('access_token'), 'stub')
      const id = req.unionid.slice(6)
      if (id === 'timeout') throw Error('unavailable')
      return reply({ userid: id, contact_type: id === 'external' ? 1 : '0' })
    }
    case '/topapi/v2/user/get': {
      const id = req.userid
      assert.equal(req.language, 'zh_CN')
      if (patches[id]?.error) return Response.json({ errcode: patches[id].error })
      return reply({
        userid: id,
        unionid: 'union-' + id,
        name: '员工' + id,
        active: true,
        dept_id_list: [21],
        manager_userid: 'chief',
        admin: true,
        boss: true,
        ...patches[id],
      })
    }
    case '/topapi/message/corpconversation/asyncsend_v2':
      mock.messages.push(req)
      mock.sent.push(req.userid_list)
      return Response.json({ errcode: 0, task_id: mock.sent.length })
    case '/topapi/message/corpconversation/getsendresult':
      return Response.json({
        errcode: 0,
        send_result: { unread_user_id_list: [mock.sent[req.task_id - 1]] },
      })
    case '/v1.0/workflow/processInstances': {
      if (init.method === 'POST') {
        if (mock.failure === 'timeout') throw Error('mock timeout')
        if (mock.failure === 'failed') return Response.json({ code: 'test.reject' }, { status: 400 })
        const instanceId = 'oa' + receipts.size
        receipts.set(instanceId, req)
        return Response.json({ instanceId })
      }
      const id = path.searchParams.get('processInstanceId')
      await mock.beforePoll()
      return Response.json({
        result: {
          ...receipts.get(id),
          processInstanceId: id,
          status: 'COMPLETED',
          result: mock.decision || 'agree',
          businessId: '12345678',
          operationRecords: [{ type: 'EXECUTE_TASK_NORMAL', userId: approver, result: 'agree' }],
        },
      })
    }
    default:
      throw Error('unexpected endpoint')
  }
}
const login = async (i, expected = '/') => {
  const jar = new Map()
  let csrf = ''
  async function request(path, payload, status = 200, extra = {}) {
    const headers = {
      ...extra,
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
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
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
    '/ding/callback?authCode=' + i + '&state=' + url.searchParams.get('state'),
    undefined,
    303
  )
  assert.equal(redirect, expected, i + ' redirected to ' + redirect)
  if (expected !== '/') return
  const { user } = await call('config')
  assert.ok(user)
  return {
    call,
    user,
    cmd: (action, fields, status) => call('commands', { action, token: random(16), ...fields }, status),
  }
}

async function run() {
  const db = (env.DB = await mf.getD1Database('DB'))
  const source = (f) =>
    readFileSync(resolve(folder, f), 'utf8')
      .replace(/^--.*$/gm, '')
      .trim()
  const script = async (s) => {
    for (const sql of s
      .replace(/^--.*$/gm, '')
      .trim()
      .split(/;\s*(?=CREATE |DROP )/))
      await db.prepare(sql).run()
  }
  await db.exec(source('schema.sql').replace(/\s+/g, ' ').replaceAll('; ', ';\n'))
  for (const file of ['approval', 'upgrade4', 'upgrade7']) await script(source(file + '.sql'))
  const ready = async () => (await worker.fetch(new Request(site + '/ready'), env)).json()
  const lookup = (id) => row(db, 'SELECT * FROM directory WHERE ding=?', id)
  const apply = (who, status = 200) =>
    who.cmd('apply', { start: 'now', durationMinutes: 60, purpose: '本地验收' }, status)
  assert.equal((await ready()).ready, false)
  if (process.argv.includes('--roles')) {
    // Exercise the upgrade of a pre-existing team without using any live directory data.
    await script(config.sql.split('CREATE TABLE IF NOT EXISTS workbench_web105')[0].replace(/^  delegated INTEGER.*$/m, ''))
    await db
      .prepare(
        "INSERT INTO directory(uid,login_hash,display_name,ding,department,reviewer,hr) VALUES('old','old','历史账号','old',21,'chief',1)"
      )
      .run()
    await db
      .prepare(
        "INSERT INTO member_sync(uid,union_hash,managed,checked,next_check) VALUES('old','historical',0,1,0)"
      )
      .run()
    assert.equal((await ready()).ready, false)
    await script(source('../pilot/admin102.sql'))
    assert.equal((await ready()).ready, false)
    await script(source('../pilot/enrollment.sql'))
    await script(source('../pilot/enrollment.sql'))
    assert.equal((await lookup('old')).login_hash, 'old')
    assert.equal((await row(db, "SELECT delegated FROM member_sync WHERE uid='old'")).delegated, 0)
    assert.equal((await lookup('old')).hr, 1)
    assert.equal((await ready()).ready, true)
    const suite = await import('./roles102.mjs')
    return suite.run({ env, db, login, patches, lookup })
  }
  await script(config.sql)
  assert.equal((await ready()).bootstrap, true)
  if (process.argv.includes('--copies')) {
    const suite = await import('./copies107.mjs')
    return suite.run({ env, db, login, mock, receipts, patches, lookup })
  }
  if (process.argv.includes('--loans')) {
    const suite = await import('./loans106.mjs')
    return suite.run({ env, db, worker, login, site, mock, receipts, patches })
  }
  if (process.argv.includes('--workbench')) {
    const suite = await import('./workbench105.mjs')
    return suite.run({ env, db, worker, login, site, patches, lookup, mock, receipts })
  }
  if (process.argv.includes('--refresh')) {
    const suite = await import('./refresh103.mjs')
    return suite.run({ db, login, apply, ready })
  }
  if (process.argv.includes('--release') || process.argv.includes('--login')) {
    const suite = process.argv.includes('--login')
      ? await import('./login101.mjs')
      : await import('./release101.mjs')
    return suite.run({ env, db, worker, login, site, patches, ready, apply, lookup, mock, receipts })
  }
  for (const [id, code] of Object.entries({
    foreign: 'org',
    external: 'scope',
    outside: 'scope',
    inactive: 'inactive',
    multi: 'department',
    noUnion: 'directory',
    timeout: 'directory',
    malformed: 'directory',
  }))
    await login(id, '/#login-' + code)
  assert.equal((await row(db, 'SELECT count(*) n FROM directory')).n, 0)
  console.log(
    'PASS configuration, empty database, tenant, external contact, scope, inactive, ambiguous department, incomplete and failed lookups'
  )
  const [a, b] = await Promise.all([login('person'), login('person')])
  assert.equal(a.user.id, b.user.id)
  assert.equal(a.user.name, '同名员工')
  assert.equal(a.user.admin, false)
  assert.equal(a.user.hr, false)
  await apply(a, 409)
  await login('reused', '/#login-conflict')
  await login('duplicate', '/#login-conflict')
  assert.notEqual((await login('other')).user.id, a.user.id)
  await login('special')
  await a.call('hr/people', undefined, 403)
  const admin = await login('root')
  assert.ok(admin.user.hr && admin.user.admin)
  assert.ok((await ready()).directoryReady)
  const list = (q = '') => admin.call('hr/people?q=' + encodeURIComponent(q))
  const op = (who, m, operation, status = 200, scope = 'hr') =>
    who.call('hr/people', { id: m.uid, rev: m.rev, operation, scope }, status)
  const sync = async (id, status) => op(admin, await lookup(id), 'sync', status)
  const result = await list('同名')
  assert.equal(result.people.length, 2)
  assert.equal((await list(a.user.id.slice(0, 8))).people[0].id, a.user.id)
  const policy = env.TEAM_ACCESS
  delete env.TEAM_ACCESS
  assert.equal((await ready()).ready, false)
  await a.call('board', undefined, 401)
  await login('person', '/#login-owner')
  env.TEAM_ACCESS = policy
  assert.equal((await list('55')).people.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /login_hash|union_hash|chief|union-|open-|"ding"/)
  assert.equal((await admin.call('board?scope=personal')).user.admin, false)
  await admin.call('hr/people?scope=personal', undefined, 403)
  await op(admin, await lookup('person'), 'grant', 403, 'personal')
  await op(admin, await lookup('root'), 'disable', 403)
  await login('second')
  await op(admin, await lookup('second'), 'revoke', 403)
  await op(a, await lookup('person'), 'grant', 403)
  const initial = await login('staffhr')
  assert.ok(initial.user.hr && !initial.user.admin)
  await initial.call('hr/people', undefined, 403)
  await op(admin, await lookup('staffhr'), 'revoke')
  assert.equal((await login('staffhr')).user.hr, false)
  console.log(
    'PASS duplicate login, same name, identity collisions, bootstrap, role separation, protection of administrators and privacy'
  )
  const origin = await lookup('person')
  patches.other.error = 88
  await op(admin, await lookup('other'), 'grant', 503)
  delete patches.other.error
  patches.other.name = '员工改名'
  await op(admin, await lookup('other'), 'grant', 409)
  assert.equal((await lookup('other')).hr, 0)
  await op(admin, origin, 'grant')
  await a.call('board', undefined, 401)
  await b.call('board', undefined, 401)
  await op(admin, origin, 'disable', 409)
  const promoted = await login('person')
  assert.ok(promoted.user.hr && !promoted.user.admin)
  await op(promoted, await lookup('person'), 'disable', 403)
  await sync('person')
  await promoted.call('board')
  patches.person = { name: '调岗员工', dept_id_list: [22], manager_userid: 'newchief' }
  await sync('person')
  await promoted.call('board', undefined, 401)
  const employee = await login('person')
  assert.equal(employee.user.hr, false)
  assert.equal(employee.user.name, '调岗员工')
  assert.equal(employee.user.id, a.user.id)
  assert.equal((await lookup('person')).reviewer, 'newchief')
  const { id } = await apply(employee)
  assert.equal(receipts.get('oa0').deptId, 22)
  assert.equal(receipts.get('oa0').originatorUserId, 'person')
  patches.person.manager_userid = 'nextchief'
  await sync('person')
  assert.equal(
    (await row(db, 'SELECT reviewer FROM approval_identity WHERE trip=?', id)).reviewer,
    'newchief'
  )
  await syncApprovals(env, true)
  const oa = () => row(db, 'SELECT status,error FROM trip_oa WHERE trip=?', id)
  assert.equal((await oa()).error, 'manual_check')
  approver = 'newchief'
  await stmt(db, 'UPDATE trip_oa SET due=0 WHERE trip=?', id).run()
  await syncApprovals(env, true)
  assert.equal((await oa()).status, 'approved')
  for (const key of ['self', 'noChief']) {
    const staff = await login(key)
    assert.equal(staff.user.needsReviewer, true)
    await apply(staff, 409)
  }
  env.TEAM_ACCESS.departmentByUser.multi = 22
  env.TEAM_ACCESS.reviewerByUser.multi = 'someone'
  await login('multi')
  assert.equal((await lookup('multi')).department, 22)
  assert.equal((await lookup('multi')).reviewer, 'someone')
  console.log(
    'PASS role and department changes, session invalidation, manual OA reviewer, immutable approval snapshot, missing and self reviewers'
  )

  const user = await login('person')
  patches.person.error = 88
  await sync('person', 503)
  await login('person', '/#login-directory')
  await user.call('board')
  assert.equal((await lookup('person')).active, 1)
  delete patches.person.error
  await sync('person')
  await op(admin, await lookup('person'), 'disable')
  await user.call('board', undefined, 401)
  await login('person', '/#login-disabled')
  patches.person.active = false
  await op(admin, await lookup('person'), 'restore', 409)
  patches.person.active = true
  await op(admin, await lookup('person'), 'restore')
  const restored = await login('person')
  assert.equal(restored.user.hr, false)
  assert.equal(restored.user.id, a.user.id)
  assert.equal((await restored.call('board')).mine[0].id, id)
  const overdue = () => stmt(db, 'UPDATE member_sync SET next_check=1 WHERE uid=?', a.user.id).run()
  patches.person.error = 60011
  await overdue()
  await worker.scheduled({}, env)
  assert.equal((await lookup('person')).active, 1)
  assert.equal((await row(db, "SELECT result FROM jobs4 WHERE name='directory'")).result, 'error')
  patches.person.error = 60121
  await overdue()
  await worker.scheduled({}, env)
  assert.equal((await lookup('person')).active, 0)
  await restored.call('board', undefined, 401)
  assert.equal((await row(db, 'SELECT person FROM trips WHERE id=?', id)).person, '调岗员工')
  delete patches.person.error
  patches.person.unionid = 'union-replacement'
  await op(admin, await lookup('person'), 'restore', 409)
  patches.other.dept_id_list = [67]
  await sync('other')
  assert.equal((await lookup('other')).active, 0)
  assert.ok(
    (await row(db, "SELECT count(*) n FROM events WHERE action='member' AND uid=?", admin.user.id)).n >=
      4
  )
  const hrBoard = await admin.call('board?management=1')
  assert.ok(!hrBoard.recent.some((e) => e.action === 'member'))
  console.log(
    'PASS manual suspension, verified restoration, transient API failures, scheduled offboarding, rejected identity reuse and retained history'
  )
  const direct = await prepare({ ...input, approvalMode: 'hr', processCode: '' })
  const initialMulti = await lookup('multi')
  const race = await Promise.all([
    op(admin, initialMulti, 'grant').catch((e) => e.message),
    op(admin, initialMulti, 'disable').catch((e) => e.message),
  ])
  assert.equal(race.filter((s) => typeof s === 'string' && s.includes('409 expected 200')).length, 1)
  assert.equal((await lookup('multi')).rev, initialMulti.rev + 1)
  const activeAdmin = await login('second')
  env.TEAM_ACCESS.admins = ['root']
  await activeAdmin.call('hr/people', undefined, 401)
  assert.equal((await login('second')).user.hr, false)
  console.log(
    'PASS stale grants, concurrent management, missing access policy, and administrator removal'
  )
  await script(source('../pilot/hr-dispatch.sql'))
  Object.assign(env, direct.worker.vars)
  assert.equal((await ready()).ready, true)
  const applicant = await login('noChief')
  assert.equal(applicant.user.needsReviewer, false)
  const before = receipts.size
  const ticket = await apply(applicant)
  await admin.cmd('assign', { id: ticket.id, rev: 1, car: 1 })
  assert.equal((await row(db, 'SELECT car FROM trips WHERE id=?', ticket.id)).car, 1)
  assert.equal(receipts.size, before)
  console.log('PASS HR direct dispatch without an OA template or supervisor')
}
try {
  await run()
} finally {
  global.fetch = real
  await mf.dispose()
}
