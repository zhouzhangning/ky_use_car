import { randomBytes, subtle } from 'node:crypto'

// An open page may reattach only to the same, still-live, owner session.
// No session cookie, private key or authorization code is exposed to script.
const algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
const opaque = () => randomBytes(24).toString('hex')
const limit = (map, max) => {
  if (map.size >= max) map.delete(map.keys().next().value)
}

export function pageRegistry(sessions) {
  const pages = new Map()
  function active(id) {
    const s = sessions.get(id)
    return s?.owner && s.expires > Date.now()
  }
  function prune() {
    for (const [name, p] of pages) if (!active(p.id)) pages.delete(name)
  }
  async function register(id, encoded) {
    if (!active(id) || !encoded || encoded.length > 160) return
    let publicKey
    try {
      publicKey = await subtle.importKey('spki', Buffer.from(encoded, 'base64'), algorithm, false, ['verify'])
    } catch { return }
    if (!active(id)) return
    limit(pages, 64)
    const name = opaque()
    pages.set(name, { id, publicKey, challenges: new Map() })
    return name
  }
  async function recover(req, res) {
    const name = req.headers['x-fleet-view']
    const page = pages.get(name)
    if (!page || !active(page.id)) return
    const route = req.method + ' ' + req.url
    const proof = req.headers['x-fleet-proof']
    if (!proof) {
      const nonce = opaque()
      limit(page.challenges, 6)
      page.challenges.set(nonce, { route, until: Date.now() + 15000 })
      res.setHeader('X-Fleet-Challenge', nonce)
      return
    }
    if (proof.length > 160) return
    const [nonce, signature] = proof.split('.')
    const challenge = page.challenges.get(nonce)
    page.challenges.delete(nonce)
    if (!challenge || challenge.route !== route || challenge.until <= Date.now() || !signature) return
    const valid = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, page.publicKey,
      Buffer.from(signature, 'base64'), Buffer.from(nonce))
    if (valid && page === pages.get(name) && active(page.id)) return page.id
  }
  return { register, recover, prune }
}
