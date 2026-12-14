// Runs only against a disposable local D1 database. All remote requests are replaced.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import worker from '../deploy/cloudflare/worker.mjs'
import { hash, random, stmt, row, nowChina } from '../deploy/cloudflare/common.mjs'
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
  WORK_NOTICES: 'on',
  AGENT_ID: 123,
}
const site = 'https://' + env.APP_HOST
const receipts = new Map(),
  messages = []
let stats = {},
  running = false
let reviewer = 'chief'
global.fetch = async (url, init) => {
  const req = init.body ? JSON.parse(init.body) : {}
  const name = new URL(url)
  stats.api = (stats.api || 0) + 1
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
        assert.equal(req.processCode, env.PROCESS_CODE)
        assert.equal(req.originatorUserId, 'staff0')
        assert.equal(req.deptId, 24)
        const instanceId = 'sample' + receipts.size
        receipts.set(instanceId, req)
        return Response.json({ instanceId })
      }
      const id = name.searchParams.get('processInstanceId')
      if (running) return Response.json({ result: { originatorUserId: 'staff0', status: 'RUNNING' } })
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

  const audit = {}
  const record = (r) => {
    stats.read += r.meta.rows_read
    stats.write += r.meta.rows_written
    return r
  }
  const wrap = (q) => ({
    raw: q,
    bind: (...x) => wrap(q.bind(...x)),
    run: async () => {
      stats.queries++
      return record(await q.run())
    },
    all: async () => {
      stats.queries++
      return record(await q.all())
    },
    first: async () => {
      stats.queries++
      return record(await q.all()).results[0] ?? null
    },
  })
  const meter = {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (list) => {
      stats.queries++
      return (await db.batch(list.map((q) => q.raw))).map(record)
    },
  }
  env.DB = meter
  async function measure(name, fn) {
    stats = { read: 0, write: 0, queries: 0, api: 0 }
    const r = await fn()
    audit[name] = stats
    return r
  }
  const employee = await measure('login', () => login(0)),
    hr = await measure('hrlogin', () => login(100))
  const cron = () => worker.scheduled({}, env)
  await measure('idle_first', cron)
  await measure('idle', cron)
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000)
     INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,picked,finished,car)
      SELECT 10000+i,'local'||(i%100),'sample','simulation','2025-01-01T08:00','2025-01-01T09:00','done',1,'','2025-01-01T08:00','2025-01-01T09:00',1 FROM n`
    )
    .run()
  await db
    .prepare(`INSERT INTO trip_oa(trip,instance,status,due) SELECT id,'i'||id,'approved',0 FROM trips`)
    .run()
  await db
    .prepare(
      `INSERT INTO approval_identity SELECT t.id,d.ding,d.department,d.reviewer,'PROC-TEAM' FROM trips t JOIN directory d ON d.uid=t.uid`
    )
    .run()
  await db
    .prepare(
      `INSERT INTO notices(key,trip,uid,phase,rev,status,due,created) SELECT 'hist'||id,id,uid,'soon',1,'delivered',0,finished FROM trips`
    )
    .run()
  await measure('idle5k', cron)
  await measure('employee50', () => employee.call('board'))
  await measure('hr0', () => hr.call('board'))
  await measure('review5k', () => hr.call('hr/review'))
  const { id } = await measure('apply', () =>
    employee.cmd('apply', { start: 'now', durationMinutes: 60, purpose: 'simulation' })
  )
  running = true
  await measure('cronOA', cron)
  running = false
  await db.prepare("UPDATE trip_oa SET due=0 WHERE status='review'").run()
  await measure('cronApprove', cron)
  await measure('assign', () => hr.cmd('assign', { id, rev: 2, car: 1 }))
  await measure('cronNotice', cron)
  await db.prepare("UPDATE notices SET due=0 WHERE status='accepted'").run()
  await measure('cronReceipt', cron)
  await measure('cronOut', cron)
  await measure('receive', () => hr.cmd('receive', { id, rev: 3, keys: 1 }))
  await measure('boardFull', () => employee.call('board'))
  for (let i = 1; i <= 60; i++) {
    await db.batch([
      stmt(
        db,
        `INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note) VALUES(?,'local0','sample','simulation','2099-01-01T08:00','2099-01-01T09:00','pending',1,'')`,
        20000 + i
      ),
      stmt(
        db,
        'INSERT INTO trip_oa(trip,instance,status,due) VALUES(?,?,?,0)',
        20000 + i,
        'sample' + i,
        i <= 12 ? 'review' : 'approved'
      ),
      stmt(db, "INSERT INTO approval_identity VALUES(?,'staff0',24,'chief','PROC-TEAM')", 20000 + i),
    ])
    if ([5, 12, 20, 40, 60].includes(i)) {
      await measure('hr' + i, () => hr.call('board'))
      await measure('user' + i, () => employee.call('board'))
      await measure('review' + i, () => hr.call('hr/review'))
    }
  }
  running = true
  await measure('cron12', cron)
  await db.prepare("UPDATE trip_oa SET due=0 WHERE status='review'").run()
  await db
    .prepare(
      `INSERT INTO notices(key,trip,uid,phase,rev,status,task,due,created) SELECT 'bulk'||id,id,uid,'soon',1,'accepted','123',0,finished FROM trips WHERE id BETWEEN 10001 AND 10008`
    )
    .run()
  await measure('cron12And8', cron)
  assert.equal(audit.cron12And8.api, 10)
  await db.prepare("UPDATE trip_oa SET due=0 WHERE status='review'").run()
  // Count fresh deliveries too. They need extra reads and a send lease.
  for (let i = 0; i < 8; i++) {
    const id = 31000 + i
    const day = '2099-01-0' + (i + 1)
    await db.batch([
      stmt(
        db,
        `INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,car)
        VALUES(?,'local0','sample','test',?,?,'booked',1,'',1)`,
        id,
        day + 'T10:00',
        day + 'T11:00'
      ),
      stmt(db, "INSERT INTO approval_identity VALUES(?,'staff0',24,'chief','PROC-TEAM')", id),
      stmt(
        db,
        `INSERT INTO notices(key,trip,uid,phase,rev,status,due,created) VALUES(?,?,'local0','assign',1,'pending',0,'2025-01-01T00:00')`,
        'fresh' + i,
        id
      ),
    ])
  }
  const successful = messages.length
  await measure('cron12And8New', cron)
  await measure('drainNew', cron)
  assert.equal(messages.length - successful, 8)
  assert.equal((await row(db, "SELECT count(*) n FROM notices WHERE status='pending'")).n, 0)
  assert.equal((await row(db, "SELECT count(*) n FROM trip_oa WHERE status='review' AND due=0")).n, 0)
  for (const e of Object.values(audit)) assert.ok(e.queries <= 45)
  assert.equal((await row(db, "SELECT count(*) n FROM jobs4 WHERE result='error'")).n, 0)
  console.log(JSON.stringify(audit))
} finally {
  global.fetch = real
  await mf.dispose()
}
