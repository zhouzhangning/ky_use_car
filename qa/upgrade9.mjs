// Provide the unmodified 8.2 source bundle as a command-line argument. No DB on disk.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { unzipSync, strFromU8 } = createRequire(
  new URL('../deploy/cloudflare/package.json', import.meta.url)
)('fflate')
const before = unzipSync(readFileSync(process.argv[2]))
const db = new DatabaseSync(':memory:')
const sql = (f) => readFileSync(new URL('../deploy/cloudflare/' + f, import.meta.url), 'utf8')
const setup = ['schema.sql', 'approval.sql', 'upgrade4.sql', 'upgrade7.sql']
for (const file of setup) db.exec(strFromU8(before[file]))
db.exec(`INSERT INTO trips(id,uid,person,purpose,start,end,state,rev,note,car)
VALUES (1,'scan-owner','本人','自用车','2026-01-01T09:00','2026-01-01T10:00','booked',3,'',1);
INSERT INTO trip_oa(trip,status,instance,due) VALUES (1,'approved','sample',0);
INSERT INTO sessions VALUES ('old',1);
INSERT INTO issues (id,car,kind,opened) VALUES (1,2,'交通事故','2026-01-02T10:00');`)
db.exec('BEGIN;' + sql('upgrade9.sql') + '; COMMIT;')
const trip = db.prepare('SELECT * FROM schedule7 WHERE id=1').get()
assert.equal(trip.method, 'company')
assert.equal(trip.state, 'booked')
assert.equal(trip.purpose, '自用车')
assert.equal(trip.car, 1)
assert.equal(db.prepare('SELECT maxAdvance FROM policy').get().maxAdvance, 3)
assert.equal(db.prepare('SELECT plannedEnd FROM issues').get().plannedEnd, null)
assert.equal(db.prepare('SELECT nickname FROM sessions').get().nickname, null)
assert.equal(db.prepare('SELECT instance FROM trip_oa').get().instance, 'sample')
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
const fresh = new DatabaseSync(':memory:')
for (const file of setup) fresh.exec(sql(file))
for (const table of ['trips', 'policy', 'cars', 'issues', 'sessions', 'schedule7']) {
  const query = 'PRAGMA table_info(' + table + ')'
  assert.deepEqual(db.prepare(query).all(), fresh.prepare(query).all())
}
db.close()
fresh.close()
console.log('PASS cloud-8.2 → cloud-9.0, legacy bookings, approval, migration and new schema match')
