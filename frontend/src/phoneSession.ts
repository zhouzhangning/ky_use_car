// The key belongs to this document only. Closing the page destroys the fallback.
function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}
export function phoneTransport() {
  let page: { name: string; key: CryptoKey } | undefined
  async function begin(headers: Headers) {
    try {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'sign',
        'verify',
      ])
      headers.set('X-Fleet-Public', encode(await crypto.subtle.exportKey('spki', pair.publicKey)))
      return pair.privateKey
    } catch {
      // Older webviews still support the standard HttpOnly cookie.
      return undefined
    }
  }
  return async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers)
    const current = page
    const opening = url === '/api/v1/config' || url === '/api/v1/dingtalk/login'
    if (opening) {
      const entry = performance.getEntriesByType?.('navigation')[0] as
        PerformanceNavigationTiming | undefined
      if (entry) headers.set('X-Fleet-Navigation', entry.type)
    }
    const key = opening ? await begin(headers) : undefined
    if (current && !opening) headers.set('X-Fleet-View', current.name)
    const send = () => fetch(url, { ...options, headers, credentials: 'same-origin', redirect: 'error' })
    const res = await send()
    if (opening && res.ok) {
      const name = res.headers.get('X-Fleet-View')
      page = name && key ? { name, key } : undefined
    }
    if (url === '/api/v1/logout' && res.ok) page = undefined
    const nonce = res.headers.get('X-Fleet-Challenge')
    // Only this specific gateway rejection happens BEFORE a request reaches Java.
    // Do not replay a command on timeout, ordinary 401, or an ambiguous result.
    if (res.status !== 401 || !current || current !== page || !nonce || !/^[a-f0-9]{48}$/.test(nonce))
      return res
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      current.key,
      new TextEncoder().encode(nonce)
    )
    if (current !== page) return res
    headers.set('X-Fleet-Proof', nonce + '.' + encode(sig))
    return send()
  }
}
