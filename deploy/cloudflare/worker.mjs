import { enabled, notify } from './notices.mjs'
import { monitor } from './availability.mjs'
export { Availability } from './availability.mjs'
import { dutyEnabled } from './dispatch-notices.mjs'
import { pickerConfig } from './picker.mjs'
import { automatic, displayNames, directApproval, identity, team, validTenant } from './identity.mjs'
import {
  available,
  copies,
  departments,
  manage,
  members,
  saveCopies,
  requireDuty,
  syncMembers,
  verifyApplicant,
  verifyRetry,
} from './people.mjs'
import { authorize, workbenchHome } from './auth.mjs'
import {
  configured,
  launch,
  verifyApproval,
  syncApprovals,
  listExceptions,
  reconcile,
} from './approval.mjs'
import { body, nowChina, check, number, Fault, stmt, row } from './common.mjs'
import { command, history, myHistory, choices, board, reminders, monthData, snapshot } from './fleet.mjs'
import { statistics } from './statistics.mjs'
import { calendar, reportData } from './reports.mjs'
async function readBoard(env, ctx, user, now, day, currentOnly, management) {
  const data = await snapshot(env.DB, now, false, {
    user,
    day,
    offline: automatic(env),
    multi: team(env),
    currentOnly,
    management,
  })
  if (
    ctx?.waitUntil &&
    data.trips.some(
      (t) =>
        t.oa === 'review' &&
        (t.method !== 'company' || t.retro || t.end > now) &&
        (user.hr || t.uid === user.id)
    )
  )
    ctx.waitUntil(syncApprovals(env, false, user.hr ? null : user.id).catch(() => {}))
  return {
    ...board(data, user, day),
    directApproval: directApproval(env),
    workNotices: enabled(env),
  }
}
async function business(req, url, user, env, ctx) {
  const db = env.DB
  const route = url.pathname.slice('/api/v1/'.length),
    q = url.searchParams,
    now = nowChina()
  if (req.method === 'POST') {
    if (route === 'hr/people/copies' && !url.search)
      return Response.json(await saveCopies(env, user, await body(req)))
    if (route === 'hr/people/picker' && !url.search)
      return Response.json(await pickerConfig(env, user, await body(req)))
    if (route === 'hr/people/lookup' && !url.search)
      return Response.json(await members(env, user, q, await body(req)))
    if (route === 'hr/people' && !url.search)
      return Response.json(await manage(env, user, await body(req)))
    if (route === 'hr/reconcile' && !url.search) {
      check(user.hr, '仅限 HR 操作。', 403)
      const c = await body(req)
      check(c.scope !== 'personal', '仅限 HR 操作。', 403)
      const trip = number(c.id)
      if (c.operation === 'retry' && automatic(env)) await verifyRetry(env, trip)
      return Response.json(await reconcile(env, user, trip, c.operation, c))
    }
    check(route === 'commands' && !url.search, '操作不存在。', 404)
    const c = await body(req)
    if (c.action === 'apply') check(configured(env), '钉钉审批尚未就绪，暂不能申请。', 503)
    if (c.action === 'apply' && automatic(env)) {
      await requireDuty(env)
      if (
        !directApproval(env) &&
        !(await row(
          db,
          'SELECT 1 ok FROM events WHERE uid=? AND token=?',
          user.id,
          typeof c.token === 'string' ? c.token : ''
        ))
      )
        await verifyApplicant(env, user)
    }
    const result = await command(
      db,
      user,
      c,
      now,
      c.action === 'apply' ? await identity(env, user) : null,
      env
    )
    return Response.json(
      c.action === 'apply' && !directApproval(env) ? await launch(env, user, result.id) : result
    )
  }
  if (q.get('scope') === 'personal') user = { ...user, hr: false, admin: false }
  if (route === 'mine/history') {
    check(!url.search, '仅可查看本人记录。')
    return Response.json({ owner: user.id, trips: await myHistory(db, now, user, team(env)) })
  }
  if (route.startsWith('hr/')) check(user.hr, '无权操作。', 403)
  if (route === 'hr/people') return Response.json(await members(env, user, q))
  if (route === 'hr/people/departments') return Response.json(await departments(env, user))
  if (route === 'hr/people/copies') return Response.json(await copies(env, user, q.get('history') === '1'))
  const id = () => number(q.get('id'))
  if (route === 'hr/vehicle') {
    const before = q.get('before')
    const { results } = await stmt(
      db,
      `SELECT e.seq,e.happened,e.actor,e.action,e.detail
      FROM events e WHERE ((e.action IN ('add','retire','restore') AND e.result=?1)
        ${automatic(env) ? "OR (e.action IN ('loan','reloan','release') AND e.result IN (SELECT id FROM offline_loans WHERE car=?1))" : ''}
        OR (e.action IN ('issue','hold','resolve','maintenance') AND e.result IN (SELECT id FROM issues WHERE car=?1)))
      ${before ? ' AND e.seq<?2' : ''} ORDER BY e.seq DESC LIMIT 21`,
      id(),
      ...(before ? [number(before)] : [])
    ).all()
    return Response.json({ events: displayNames(user, results.slice(0, 20)), more: results.length > 20 })
  }
  if (route === 'hr/statistics' || route === 'hr/records')
    return Response.json(await statistics(db, q, now, route === 'hr/records'))
  if (route === 'hr/history') return Response.json(await history(db, id(), now, user))
  if (route === 'hr/month')
    return Response.json(await monthData(db, q.get('month'), now, automatic(env)))
  if (route === 'hr/report' || route === 'hr/export')
    return reportData(db, q, now, route === 'hr/export', user)
  if (route === 'reminders') return Response.json(await reminders(db, user, now, team(env)))
  if (route === 'hr/review') {
    const [exceptions, jobs, warnings] = await Promise.all([
      listExceptions(db),
      stmt(
        db,
        automatic(env)
          ? "SELECT name,checked,result FROM jobs4 WHERE name IN ('notice','oa','directory','availability')"
          : "SELECT name,checked,result FROM jobs4 WHERE name IN ('notice','oa')"
      ).all(),
      stmt(
        db,
        "SELECT trip,phase,status,created,code FROM notices WHERE status IN ('failed','unconfirmed') ORDER BY created DESC LIMIT 10"
      ).all(),
    ])
    return Response.json({
      exceptions: displayNames(user, exceptions),
      ...(automatic(env) ? { checkedAt: now } : {}),
      jobs: jobs.results,
      warnings: warnings.results,
      notifications: enabled(env),
      duty: enabled(env) && dutyEnabled(env),
    })
  }
  const day = q.get('day')
  if (day) check(/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)), '日期错误。')
  const management = user.hr && q.get('management') === '1'
  if (route === 'board')
    return Response.json(await readBoard(env, ctx, user, now, day, q.get('current') === '1', management))
  const data = await snapshot(db, now, false, {
    user,
    day,
    offline: automatic(env),
    multi: team(env),
    currentOnly: route === 'hr/choices',
    assignment: route === 'hr/choices' ? id() : null,
    overdue: route === 'hr/choices' && q.get('handover') === 'overdue',
    management,
  })
  switch (route) {
    case 'return.ics':
      return calendar(data, user, id())
    case 'hr/choices':
      return Response.json(choices(data, id()))
    default:
      throw new Fault(404, '接口不存在。')
  }
}
// ZZ test organization only. All business requests execute in Workers and D1.
function protect(response, asset = '') {
  const h = new Headers()
  for (const key of [
    'content-type',
    'content-disposition',
    'location',
    'x-fleet-challenge',
    'x-fleet-view',
  ]) {
    if (response.headers.has(key)) h.set(key, response.headers.get(key))
  }
  for (const item of response.headers.getSetCookie()) {
    if (/^__Host-Fleet(?:Phone|Attempt)=/.test(item)) h.append('Set-Cookie', item)
  }
  h.set(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  )
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('X-Frame-Options', 'DENY')
  h.set('Referrer-Policy', 'no-referrer')
  h.set('X-Robots-Tag', 'noindex, nofollow')
  const versioned =
    response.status === 200 &&
    !response.headers.has('set-cookie') &&
    /^\/assets\/[\w-]+-[\w-]{8}\.(?:js|css)$/.test(asset) &&
    /^(?:application\/javascript|text\/(?:css|javascript))(?:;|$)/i.test(h.get('content-type') || '')
  h.set('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'private, no-store')
  return new Response(response.body, { status: response.status, headers: h })
}
const error = (status, message) => protect(Response.json({ error: message }, { status }))

export default {
  async scheduled(event, env) {
    if (!validTenant(env)) return
    const checking =
      automatic(env) && env.AVAILABILITY && Math.floor(event.scheduledTime / 60000) % 2 === 0
        ? monitor(env).catch(() => {})
        : undefined
    const run = async (name, task) => {
      let result = 'ok'
      try {
        await task()
      } catch {
        result = 'error'
      }
      await stmt(env.DB, 'INSERT OR REPLACE INTO jobs4 VALUES(?,?,?)', name, nowChina(), result).run()
    }
    try {
      // Invalidate departed recipients before the notification job checks its queue.
      if (automatic(env)) await run('directory', () => syncMembers(env))
      const approvals = run('oa', async () => {
        await syncApprovals(env, true)
        await verifyApproval(env)
      })
      // Pick up newly approved copies on this same tick, including immediate filings.
      if (automatic(env) && !directApproval(env)) await approvals
      await Promise.all([approvals, run('notice', () => notify(env))])
    } finally {
      // Finish the independent check even when the first business DB write throws.
      await checking
    }
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      !(
        team(env) ? [env.APP_HOST] : ['fleet-worker.example.invalid', 'fleet-entry.example.invalid']
      ).includes(url.hostname)
    )
      return error(403, '无效的入口。')
    const ready = () =>
      !!(env.DB && env.DING_SECRET && validTenant(env) && /^[a-f0-9]{64}$/.test(env.SESSION_KEY))
    if (
      req.method === 'GET' &&
      (url.pathname === '/' ||
        url.pathname === '/icons.svg' ||
        /^\/assets\/[\w-]+\.(js|css)$/.test(url.pathname))
    ) {
      const file = url.pathname === '/' ? '/index.html' : url.pathname
      const asset = await env.ASSETS.fetch(new Request(new URL(file, url.origin)))
      if (
        file === '/index.html' &&
        /DingTalk/i.test(req.headers.get('user-agent') || '') &&
        automatic(env) &&
        ready()
      )
        return protect(await workbenchHome(req, env, asset))
      return protect(asset, file)
    }
    if (url.pathname === '/ready') {
      const dbReady =
        ready() &&
        !!(await row(
          env.DB,
          `SELECT id,maxAdvance,(SELECT method FROM schedule7 LIMIT 1),(SELECT retired FROM cars LIMIT 1),(SELECT plannedEnd FROM issues LIMIT 1),(SELECT nickname FROM sessions LIMIT 1) FROM policy WHERE id=1 AND (SELECT count(*) FROM sqlite_master WHERE name IN ('${directApproval(env) ? 'dispatch_guard7' : 'dispatch_requires_oa4'}','notices','directory','trip_oa_guard','driving_person4','jobs4','schedule7','extensions'))=8`
        ).catch(() => null))
      const auto = automatic(env)
      const intake =
        auto &&
        dbReady &&
        (await row(
          env.DB,
          `SELECT 1 ok
          WHERE NOT EXISTS(SELECT s.delegated FROM directory d LEFT JOIN member_sync s ON s.uid=d.uid WHERE s.uid IS NULL)
          AND (SELECT count(*) FROM sqlite_master WHERE name IN
            ('member_identity10','workbench_web105','workbench_link105','workbench_lock105','workbench_unique105','offline_loans','loan_end106',
             'approval_cc','cc_revoke107','cc_approved107'))=10`
        ).catch(() => null))
      const directoryReady = auto
        ? !!intake && !!(await available(env).catch(() => null))
        : !team(env) ||
          (dbReady &&
            !!(await row(
              env.DB,
              "SELECT 1 ok WHERE NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='member_sync') AND EXISTS(SELECT 1 FROM directory WHERE active=1 AND hr=1) AND EXISTS(SELECT 1 FROM directory WHERE active=1 AND hr=0)"
            ).catch(() => null)))
      const serviceReady = dbReady && (auto ? !!intake : directoryReady) && configured(env)
      return protect(
        Response.json(
          {
            version: auto ? 'cloud-10.8.1' : 'cloud-10.1',
            ...(auto ? { enrollment: 'auto', bootstrap: !!intake && !directoryReady } : {}),
            directApproval: directApproval(env),
            ready: serviceReady,
            oa: configured(env),
            workNotices: enabled(env),
            mode: team(env) ? 'team' : 'owner',
            ...(team(env) ? { directoryReady, hrNotices: enabled(env) && dutyEnabled(env) } : {}),
          },
          { status: serviceReady ? 200 : 503 }
        )
      )
    }
    if (!ready()) return error(503, '云端测试正在配置。')
    if (
      !['GET', 'POST'].includes(req.method) ||
      url.search.length > 4096 ||
      !(url.pathname.startsWith('/api/v1/') || url.pathname === '/ding/callback')
    )
      return error(404, '接口不存在。')
    try {
      const openBoard =
        ['/api/v1/config', '/api/v1/dingtalk/login'].includes(url.pathname) &&
        automatic(env) &&
        req.headers.get('x-fleet-initial') === 'current'
          ? (user) => readBoard(env, ctx, user, nowChina(), '', true, false)
          : undefined
      return protect(
        await authorize(req, env, url, (user) => business(req, url, user, env, ctx), openBoard)
      )
    } catch (e) {
      if (e instanceof Fault) return error(e.status, e.message)
      return error(503, '云端服务暂不可用，请稍后核对记录。')
    }
  },
}
