export class Fault extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
export function check(condition, message = '请检查输入内容。', status = 400) {
  if (!condition) throw new Fault(status, message)
}
export const text = (s, max = 300) => {
  check(
    typeof s === 'string' && s.trim() && s.trim().length <= max && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s)
  )
  return s.trim()
}
export function number(n) {
  check(/^\d{1,10}$/.test(String(n)) && Number(n) > 0)
  return Number(n)
}
export const bytes = (str) => new TextEncoder().encode(str)
export const hex = (buf) =>
  Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('')
export const random = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)))
export const hash = async (s) => hex(await crypto.subtle.digest('SHA-256', bytes(s)))
export const stmt = (db, sql, ...params) =>
  params.length ? db.prepare(sql).bind(...params) : db.prepare(sql)
export const row = (db, sql, ...params) => stmt(db, sql, ...params).first()
export const nowChina = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16)
export async function body(req) {
  check(req.headers.get('content-type')?.split(';')[0] === 'application/json', '请求格式错误。')
  check(Number(req.headers.get('content-length')) <= 8192, '请求过长。', 413)
  const reader = req.body?.getReader()
  check(reader)
  const data = new Uint8Array(8192)
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    check(size + value.length <= 8192, '请求过长。', 413)
    data.set(value, size)
    size += value.length
  }
  let v
  try {
    v = JSON.parse(new TextDecoder().decode(data.subarray(0, size)))
  } catch {
    check(false)
  }
  check(v && typeof v === 'object' && !Array.isArray(v))
  return v
}
