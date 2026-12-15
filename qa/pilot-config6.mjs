import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { hash } from '../deploy/cloudflare/common.mjs'
import { prepare } from '../deploy/pilot/prepare.mjs'
import pages from '../deploy/pages/site/_worker.js'
const sample = {
  worker: 'sample-team',
  pages: 'fleet-preview-team',
  host: 'fleet-preview-team.pages.dev',
  database: 'data-sample',
  databaseId: '00000000-0000-4000-8000-000000000000',
  corpId: 'org-demo',
  clientId: 'demo-app',
  processCode: 'PROC-DEMO',
  hrSelfProcessCode: 'PROC-HR-DEMO',
  agentId: 21,
  workNotices: true,
  hrNotices: true,
  members: Array.from({ length: 5 }, (_, i) => ({
    uid: 'u' + i,
    displayName: "Sample '" + i,
    openId: 'example-open-' + i,
    ding: 'ding' + i,
    department: 22,
    reviewer: 'reviewer',
    hr: i >= 3,
  })),
}
const { worker, pages: configuration, sql } = await prepare(sample)
await prepare({
  ...sample,
  approvalMode: 'hr',
  processCode: '',
  hrSelfProcessCode: '',
  members: sample.members.map((m) => ({ ...m, reviewer: '' })),
})
await assert.rejects(
  prepare({ ...sample, members: sample.members.map((m) => ({ ...m, reviewer: '' })) })
)
assert.equal(worker.vars.FLEET_MODE, 'team')
assert.equal(worker.workers_dev, false)
assert.equal(worker.vars.HR_NOTICES, 'on')
assert.equal(configuration.services[0].service, worker.name)
assert.ok(!sql.includes('example-open') && sql.includes("Sample ''"))
const db = new DatabaseSync(':memory:')
try {
  for (const file of ['schema', 'approval', 'upgrade4', 'upgrade7']) {
    db.exec(readFileSync(new URL('../deploy/cloudflare/' + file + '.sql', import.meta.url), 'utf8'))
  }
  db.exec(sql)
  assert.equal(db.prepare('SELECT count(*) c FROM directory WHERE active=1 AND hr=0').get().c, 3)
  assert.equal(db.prepare('SELECT count(*) c FROM directory WHERE active=1 AND hr=1').get().c, 2)
  const login = await hash([sample.corpId, sample.clientId, sample.members[0].openId].join('\n'))
  assert.equal(
    db.prepare('SELECT display_name FROM directory WHERE login_hash=?').get(login).display_name,
    sample.members[0].displayName
  )
  assert.throws(() => db.exec(sql), /UNIQUE/)
  assert.throws(
    () => db.exec("UPDATE directory SET login_hash='changed' WHERE uid='u1'"),
    /cannot be reassigned/
  )
  assert.throws(() => db.exec("UPDATE directory SET uid='other' WHERE uid='u1'"), /cannot be reassigned/)
  db.exec("UPDATE directory SET active=0,rev=rev+1 WHERE uid='u1'")
  assert.equal(db.prepare("SELECT active FROM directory WHERE uid='u1'").get().active, 0)
  assert.equal(db.prepare('SELECT count(*) c FROM directory').get().c, 5)
} finally {
  db.close()
}
for (const change of [
  { worker: 'example-fleet-worker' },
  { pages: 'example-fleet-entry' },
  { database: 'example-fleet-data' },
  { host: 'fleet-entry.example.invalid' },
  { host: 'preview.' + sample.host },
  { members: [sample.members[0]] },
  { members: [...sample.members, sample.members[0]] },
  { hrSelfProcessCode: sample.processCode },
  { workNotices: false },
  { DING_SECRET: 'never' },
]) {
  await assert.rejects(prepare({ ...sample, ...change }))
}
const env = {
  ...configuration.vars,
  FLEET: { fetch: (request) => new Response(new URL(request.url).host) },
}
const call = (host) => pages.fetch(new Request('https://' + host + '/'), env)
assert.equal(await (await call(sample.host)).text(), sample.host)
assert.equal((await call('fleet-entry.example.invalid')).status, 404)
assert.equal((await call('preview.' + sample.host)).status, 404)
console.log(
  'PASS 5-person offline SQLite setup and identity hash, isolated bindings, only exact team host, duplicate and owner config rejected'
)
