import { displayNames } from './identity.mjs'
import { zipSync, strToU8 } from 'fflate'
import { tripsSQL, view, labels } from './fleet.mjs'
import { check, hash, number, stmt } from './common.mjs'
const no = (id) => 'YC' + String(id).padStart(5, '0')
const column = [
  '单号',
  '申请人',
  '车牌',
  '出发',
  '预计返回',
  '用车方式及申请备注',
  '状态',
  '派车人',
  '原定返回',
  '实际出发或历史取车',
  '确认收车',
  '收车人',
  '超时待收车分钟',
  '备注',
  '钉钉审批单号',
  '审批结果',
  '实际交还',
  '员工还车确认',
]
const values = (t) =>
  [
    no(t.id),
    t.person,
    t.plate,
    t.start,
    t.end,
    t.purpose,
    t.label,
    t.manager,
    t.originalEnd,
    t.picked,
    t.checked,
    t.validator,
    t.delay,
    t.note,
    t.oaNumber,
    t.direct
      ? t.car
        ? 'HR 已通过'
        : t.label
      : t.oa
        ? { approved: '钉钉已通过', refused: '钉钉已拒绝', revoked: '钉钉已撤销' }[t.oa] || t.label
        : '',
    t.finished,
    t.feedback,
  ].map((x) => String(x ?? ''))
const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const csv = (s) => '"' + (/^[\s]*[=+\-@]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'
const file = (data, type) => new Response(data, { headers: { 'Content-Type': type } })
function cell(v, k, i) {
  if (i > 0 && v !== '' && k === 12 && Number.isFinite(Number(v)))
    return '<c t="n"><v>' + Number(v) + '</v></c>'
  if (i > 0 && v && [3, 4, 8, 9, 10, 16].includes(k)) {
    const d = Date.parse(v + 'Z') / 86400000 + 25569
    if (Number.isFinite(d)) return '<c s="1" t="n"><v>' + d + '</v></c>'
  }
  return '<c t="inlineStr"><is><t xml:space="preserve">' + xml(v) + '</t></is></c>'
}
function excel(table) {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const link = (kind, to) =>
    strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' +
        rel +
        '/' +
        kind +
        '" Target="' +
        to +
        '"/>' +
        (kind === 'worksheet'
          ? '<Relationship Id="rId2" Type="' + rel + '/styles" Target="styles.xml"/>'
          : '') +
        '</Relationships>'
    )
  const rows = table
    .map((r, i) => '<row r="' + (i + 1) + '">' + r.map((v, k) => cell(v, k, i)).join('') + '</row>')
    .join('')
  const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  return file(
    zipSync(
      {
        '[Content_Types].xml': strToU8(
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
            contentType +
            'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
            contentType +
            'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="' +
            contentType +
            'styles+xml"/></Types>'
        ),
        '_rels/.rels': link('officeDocument', 'xl/workbook.xml'),
        'xl/styles.xml': strToU8(
          `<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
        ),
        'xl/workbook.xml': strToU8(
          '<workbook xmlns="' +
            main +
            '" xmlns:r="' +
            rel +
            '"><sheets><sheet name="用车明细" sheetId="1" r:id="rId1"/></sheets></workbook>'
        ),
        'xl/_rels/workbook.xml.rels': link('worksheet', 'worksheets/sheet1.xml'),
        'xl/worksheets/sheet1.xml': strToU8(
          '<worksheet xmlns="' +
            main +
            '"><cols><col min="1" max="17" width="21" customWidth="1"/><col min="18" max="18" width="40" customWidth="1"/></cols><sheetData>' +
            rows +
            '</sheetData></worksheet>'
        ),
      },
      { level: 0 }
    ),
    contentType + 'sheet'
  )
}
export async function reportData(db, q, now, download, user) {
  const get = (k) => (q.get(k) || '').trim()
  const filters = [],
    args = []
  for (const [key, op, time] of [
    ['from', '>=', 'T00:00'],
    ['to', '<=', 'T23:59'],
  ]) {
    const day = get(key)
    if (!day) continue
    check(
      /^\d{4}-\d\d-\d\d$/.test(day) &&
        Number.isFinite(Date.parse(day)) &&
        new Date(day).toISOString().slice(0, 10) === day,
      '日期格式错误。'
    )
    filters.push('t.start' + op + '?')
    args.push(day + time)
  }
  if (get('car')) {
    filters.push('t.car=?')
    args.push(number(get('car')))
  }
  if (get('search')) {
    filters.push(
      (user?.id === 'scan-owner' && user.name.toLowerCase().includes(get('search').toLowerCase())
        ? "(t.person='本人' OR "
        : '(') +
        "instr(lower(t.person||char(10)||t.purpose||char(10)||printf('YC%05d',t.id)||char(10)||coalesce(c.plate,'')),lower(?))>0)"
    )
    args.push(get('search'))
  }
  const state = get('state')
  if (state) {
    check(Object.hasOwn(labels, state), '状态无效。')
    filters.push('lifecycle=?')
    args.push(state)
  }
  const where = filters.length ? 'WHERE ' + filters.join(' AND ') : ''
  const [cars, trips] = await db.batch([
    stmt(db, 'SELECT * FROM cars ORDER BY id'),
    stmt(
      db,
      tripsSQL +
        where +
        (get('from') || get('to')
          ? ' ORDER BY t.start DESC,t.id DESC LIMIT 1001'
          : ' ORDER BY t.id DESC LIMIT 1001'),
      now,
      ...args
    ),
  ])
  check(trips.results.length <= 1000, '查询超过 1000 笔，请分月或按车辆缩小范围。', 422)
  return report(
    { now, cars: cars.results, trips: displayNames(user, trips.results).map((t) => view(t, now)) },
    q,
    download
  )
}
export async function report(d, q, download) {
  const get = (k) => (q.get(k) || '').trim()
  const from = get('from'),
    to = get('to'),
    car = get('car'),
    state = get('state'),
    search = get('search').toLowerCase()
  check(!from || !to || from <= to, '截止日期不能早于开始日期。')
  const matched = d.trips.filter(
    (t) =>
      (!from || t.start.slice(0, 10) >= from) &&
      (!to || t.start.slice(0, 10) <= to) &&
      (!car || Number(car) === t.car) &&
      (!state || t.state === state) &&
      [t.person, t.purpose, no(t.id), t.plate || ''].some((s) => s.toLowerCase().includes(search))
  )
  const signature = await hash(
    JSON.stringify([
      from,
      to,
      car,
      state,
      search,
      matched.map((t) => [t.id, t.rev, t.state, t.delay, t.feedback, t.oa, t.oaNumber, t.oaIssue]),
    ])
  )
  if (download) {
    check(get('signature') === signature, '记录有变化，请重新筛选。', 409)
    const data = [column, ...matched.map(values)]
    if (get('format') === 'xlsx') return excel(data)
    check(get('format') === 'csv')
    return file('\uFEFF' + data.map((r) => r.map(csv).join(',')).join('\r\n'), 'text/csv; charset=utf-8')
  }
  const total = matched.length,
    pages = Math.max(1, Math.ceil(total / 20)),
    page = Math.min(number(get('page') || 1), pages)
  const stats = (list) => ({
    count: list.length,
    reservations: list.filter((t) => t.car && t.state !== 'cancelled').length,
    unused: list.filter((t) => t.car && t.state === 'cancelled').length,
    completed: list.filter((t) => t.state === 'done').length,
    late: list.filter((t) => t.delay > 0).length,
  })
  const summary = d.cars.map((c) => ({
    vehicle: c.plate,
    ...stats(matched.filter((t) => t.car === c.id)),
  }))
  const counts = {}
  for (const t of matched) counts[t.state] = (counts[t.state] || 0) + 1
  const totals = stats(matched)
  return Response.json({
    counts,
    archived: matched.filter((t) => t.method && t.method !== 'company' && t.state === 'done').length,
    approvalOnly: matched.filter((t) => t.method && t.method !== 'company' && t.state === 'pending')
      .length,
    asOf: d.now,
    reservations: totals.reservations,
    unused: totals.unused,
    late: totals.late,
    total,
    page,
    pages,
    signature,
    summary,
    rows: matched.slice(20 * (page - 1), 20 * page),
  })
}
export function calendar(d, user, id) {
  const t = d.trips.find(
    (x) =>
      !x.identityBlocked &&
      !x.held &&
      x.uid === user.id &&
      x.id === id &&
      ['out', 'late', 'booked'].includes(x.state)
  )
  check(t, '未找到本人的有效行程。', 404)
  const z = (n) => new Date(n).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
  const time = Date.parse(t.end + ':00+08:00')
  return file(
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//ZZ//Fleet//CN',
      'BEGIN:VEVENT',
      'UID:zzfleet-' + id + '@fleet.example.invalid',
      'DTSTAMP:' + z(Date.now()),
      'DTSTART:' + z(time),
      'DTEND:' + z(time + 600000),
      'SUMMARY:用车申请Plus · 还车提醒',
      'BEGIN:VALARM',
      'TRIGGER:-PT' + d.policy.lead + 'M',
      'ACTION:DISPLAY',
      'DESCRIPTION:请按时还车',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n'),
    'text/calendar; charset=utf-8'
  )
}
