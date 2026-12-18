// Run after npm.cmd --prefix frontend run build:cloud. One temporary DB or browser at a time.
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const dispatch = 'handover holds notices combined retro audit cloud9 cloud91 cloud92 cloud93'.split(' ')
const suites = [
  ...dispatch.map((group) => ['dispatch8', group]),
  ['filing93'],
  ['filing93', '--handover'],
  ['worker'],
  ['pilot-config6'],
  ['team10'],
  ['team10', '--roles'],
  ['team10', '--release'],
  ['team10', '--refresh'],
  ['refresh103-ui'],
  ['availability1064'],
  ['team10', '--copies'],
  ['perf104-ui'],
  ['team10', '--login'],
  ['team10', '--workbench'],
  ['team10', '--loans'],
  ['budget5'],
  ['booking-time'],
  ['phone-session'],
  ['screen9', '--review'],
  ['screen9'],
  ['screen9', '--mobile'],
  ['cloud4-ui'],
  ['people10-ui'],
]
const failed = []
for (const [file, ...args] of suites) {
  const cmd = ['qa/' + file + '.mjs', ...args]
  console.log('\n> node ' + cmd.join(' '))
  const run = () =>
    spawnSync(process.execPath, cmd, {
      cwd: resolve(import.meta.dirname, '..'),
      encoding: 'utf8',
      timeout: 300000,
    })
  let result = run()
  // Retain both attempts. Only retry a Windows native process crash, never a test failure.
  if (process.platform === 'win32' && result.status >>> 0 === 0xc0000409) {
    console.log(result.stdout, result.stderr, 'Windows 0xc0000409, retrying in a new process')
    result = run()
  }
  process.stdout.write(result.stdout || '')
  if (result.stderr) process.stderr.write(result.stderr)
  const proof = file === 'budget5' ? /"idle5k"/ : /^PASS\b/m
  if (result.status !== 0 || !proof.test(result.stdout)) {
    console.error('Incomplete suite', result.error || result.signal || result.status)
    failed.push(cmd.join(' '))
  }
}
console.log('\nCompleted ' + (suites.length - failed.length) + '/' + suites.length + ' suites')
if (failed.length) {
  console.error('Failed or incomplete suites', failed)
  process.exitCode = 1
}
