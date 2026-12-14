import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
const root=resolve(import.meta.dirname,'../frontend')
const out=mkdtempSync(resolve(tmpdir(),'fleet-booking-'))
execFileSync(process.execPath,[resolve(root,'node_modules/typescript/bin/tsc'),'src/bookingTime.ts',
  '--target','es2022','--module','commonjs','--skipLibCheck','--outDir',out],{cwd:root})
const {initialTime,chooseStart,chooseDuration,application,syncTime,timeProblem,timeCaption} =
  createRequire(import.meta.url)(resolve(out,'bookingTime.js'))
for(const m of ['00','07','14','15','30','59']){
  const now='2032-02-29T10:'+m
  const d=initialTime(now)
  assert.equal(d.start,now)
  assert.equal(d.end,'2032-02-29T11:'+m)
  const body=application(d,' 审核 ')
  assert.deepEqual(body,{start:'now',durationMinutes:60,purpose:'审核'})
  syncTime(d,'2032-02-29T11:03')
  assert.deepEqual(application(d,' 审核 '),body)
  assert.equal(d.end,'2032-02-29T12:03')
}
const t=initialTime('2032-02-29T23:51')
assert.equal(t.end,'2032-03-01T00:51')
assert.match(timeCaption(t),/次日返回/)
assert.match(timeProblem(t,t.start,'2032-02-29'),/最晚/)
chooseDuration(t,120)
assert.equal(t.end,'2032-03-01T01:51')
chooseStart(t,'2032-03-06T14:45')
syncTime(t,'2032-03-01T00:00')
assert.equal(t.start,'2032-03-06T14:45')
assert.equal(t.end,'2032-03-06T16:45')
assert.match(timeProblem(t,'2032-03-06T14:46','2032-03-15'),/已过/)
assert.equal(timeProblem(t,'2032-03-06T14:46','2032-03-15',true),'')
assert.equal(timeProblem(t,'2032-05-06T14:46','2032-05-15',true),'')
t.minutes=null
t.end='2032-03-06T15:15'
chooseStart(t,'2032-03-07T14:45')
assert.equal(t.end,'2032-03-07T15:15')
chooseStart(t,'2032-03-06T14:57',true)
syncTime(t,'2032-03-06T15:02')
assert.equal(t.end,'2032-03-06T15:15')
assert.deepEqual(application(t,'测试'),{start:'now',end:t.end,purpose:'测试'})
syncTime(t,t.end)
assert.match(timeProblem(t,t.start,'2032-03-15'),/晚于/)
console.log('PASS: minute defaults, stable payload, rollover, duration, manual time, deadline, expiry and fixed return')
