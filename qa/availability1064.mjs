// No credentials, traffic or real messages. Each tick creates a new object over the same state.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import worker, { Availability } from '../deploy/cloudflare/worker.mjs'
import { scope } from '../deploy/cloudflare/availability.mjs'

const env = {
  APP_HOST: 'fleet.example.invalid',
  FLEET_MODE: 'team',
  CORP_ID: 'mock',
  CLIENT_ID: 'mock-app',
  AGENT_ID: 98,
  DING_SECRET: 'only-for-mocks',
  APPROVAL_MODE: 'oa',
  PROCESS_CODE: 'PROC-FAKE',
  TEAM_ACCESS: {
    admins: ['first', 'second'],
    hr: ['extra'],
    users: [],
    departments: [],
    allStaff: true,
    departmentByUser: {},
    reviewerByUser: {},
    fixedReviewer: '',
  },
  WORK_NOTICES: 'off',
  HR_NOTICES: 'off',
}
env.ALERT_SCOPE = await scope(env)
let value,
  issue = '',
  send = '',
  now = Date.UTC(2026, 11, 17, 23, 58)
const storage = {
  get: async () => structuredClone(value),
  put: async (key, item) => {
    assert.equal(key, env.ALERT_SCOPE)
    value = structuredClone(item)
  },
}
const sent = [],
  requests = []
const real = global.fetch,
  clock = Date.now
const html = '<meta name="fleet-entry"><div id="app"><script src="/assets/index-client.js"></script>'
const ready = { mode: 'team', enrollment: 'auto', ready: true, oa: true, directoryReady: true }
const response = (url) => {
  if (url.pathname === '/') {
    if (issue === 'html') return new Response('private info ajax')
    if (issue === 'redirect') return Response.redirect('https://other.invalid/')
    return new Response(html)
  }
  if (url.pathname === '/assets/index-client.js')
    return new Response('const x=1', {
      status: issue === 'asset' ? 404 : 200,
      headers: { 'content-type': 'text/javascript' },
    })
  if (url.pathname === '/ready') {
    if (issue === 'database') return new Response('private SQL', { status: 503 })
    if (issue === 'invalid') return new Response('<html>no</html>')
    return Response.json(ready)
  }
  throw Error('Unexpected URL')
}
const tick = async (mode = '', delta = 2) => {
  now += delta * 60000
  issue = mode
  return (await new Availability({ storage }, env).fetch()).text()
}
try {
  Date.now = () => now
  global.fetch = async (s, opts) => {
    const url = new URL(s)
    requests.push([url.hostname, url.pathname, opts.redirect])
    if (url.hostname === env.APP_HOST) {
      if (issue === 'offline') throw Error('private token')
      return response(url)
    }
    if (url.pathname.endsWith('accessToken'))
      return Response.json({ accessToken: 'fake', expireIn: 7000 })
    if (url.pathname.endsWith('getsendresult'))
      return Response.json({
        errcode: 0,
        send_result: { read_user_id_list: ['first'], unread_user_id_list: ['second'] },
      })
    if (!url.pathname.endsWith('asyncsend_v2')) throw Error('unknown call')
    sent.push(JSON.parse(opts.body))
    if (send === 'reject') return Response.json({ errcode: 123 })
    if (send === 'timeout') throw Error('unknown result')
    return Response.json({ errcode: 0, task_id: 1234 })
  }
  assert.match(await tick('html'), /^baseline .*未返回用车首页/)
  assert.match(await tick('html'), /^baseline .*未返回用车首页/)
  assert.equal(await tick(), 'ok')
  assert.equal(await tick('asset'), 'checking')
  assert.equal(await tick(), 'ok')
  assert.equal(await tick('invalid'), 'checking')
  assert.equal(await tick('redirect', 6), 'checking')
  assert.equal(await tick(), 'ok')
  assert.equal(sent.length, 0)
  assert.equal(await tick('database'), 'checking')
  assert.equal(await tick('database', 0), 'busy')
  assert.equal(await tick('database'), 'error')
  for (let i = 0; i < 5; i++) await tick('database')
  assert.equal(sent.length, 1)
  assert.equal(value.pending, undefined)
  assert.match(sent[0].msg.text.content, /HTTP 503.*数据库基础读取未通过/)
  assert.match(sent[0].msg.text.content, /首次异常 2026-12-18.*连续失败 2 次/)
  assert.match(sent[0].msg.text.content, /最后正常.*\n.*约 2 分钟/)
  await tick()
  await tick('database')
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(await tick(), 'ok')
  await tick()
  assert.equal(sent.length, 2)
  assert.match(sent[1].msg.text.content, /已恢复.*线下借车/s)
  env.TEAM_ACCESS.admins[1] = 'replacement'
  assert.equal(await tick('database'), 'disabled')
  env.TEAM_ACCESS.admins[1] = 'second'
  send = 'timeout'
  await tick('offline')
  assert.equal(await tick('offline'), 'delivery')
  await tick('offline')
  assert.equal(sent.length, 3)
  send = ''
  await tick()
  await tick()
  assert.equal(sent.length, 4)
  send = 'reject'
  await tick('asset')
  await tick('asset')
  await tick('asset')
  await tick('asset')
  assert.equal(sent.length, 6)
  assert.match(sent[4].msg.text.content, /主程序 HTTP 404/)
  for (const body of sent) {
    assert.equal(body.agent_id, 98)
    assert.equal(body.to_all_user, false)
    assert.equal(body.userid_list, 'first,second')
    assert.doesNotMatch(body.msg.text.content, /private|mock|fake|first|second|only-for|测试/)
  }
  assert.ok(
    requests.every(
      ([host, , redirect]) =>
        [env.APP_HOST, 'api.dingtalk.com', 'oapi.dingtalk.com'].includes(host) && redirect === 'manual'
    )
  )
  console.log(
    'PASS baseline, retries, outage, bounce, recovery, recipient pinning, private data and receipts'
  )
  const broken = {
    ...env,
    DB: {
      prepare() {
        throw Error('offline')
      },
    },
  }
  let triggered = 0
  broken.AVAILABILITY = {
    idFromName: (s) => s,
    get: () => ({
      fetch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        triggered++
        return new Response('ok')
      },
    }),
  }
  const run = async (t) => assert.rejects(worker.scheduled({ scheduledTime: t }, broken), /offline/)
  await run(60000)
  await run(120000)
  assert.equal(triggered, 1)
  assert.equal(
    (await worker.fetch(new Request('https://fleet.example.invalid/check'), env, {})).status,
    503
  )
  console.log('PASS scheduled check starts even when business writes fail, no public check route')
} finally {
  global.fetch = real
  Date.now = clock
}

// Exercise the actual SQLite-backed object with no outbound network.
const dir = resolve(import.meta.dirname, '../deploy/cloudflare')
const require = createRequire(resolve(dir, 'package.json'))
const { Miniflare } = require('miniflare')
const { build } = require('esbuild')
const code = await build({
  stdin: {
    contents: `
  export {Availability} from './worker.mjs'
  export default {fetch(req,env) {
    return env.AVAILABILITY.get(env.AVAILABILITY.idFromName(env.APP_HOST)).fetch('https://internal/check')
  }}`,
    resolveDir: dir,
  },
  bundle: true,
  write: false,
  format: 'esm',
})
issue = ''
const local = new Miniflare({
  host: '127.0.0.1',
  compatibilityDate: '2026-07-01',
  modules: true,
  script: code.outputFiles[0].text,
  durableObjects: { AVAILABILITY: { className: 'Availability', useSQLite: true } },
  bindings: env,
  outboundService: (req) => response(new URL(req.url)),
})
try {
  assert.equal(await (await local.dispatchFetch('https://local.invalid')).text(), 'ok')
  assert.equal(await (await local.dispatchFetch('https://local.invalid')).text(), 'busy')
  console.log('PASS Miniflare SQLite state, duplicate trigger suppressed')
} finally {
  await local.dispose()
}
