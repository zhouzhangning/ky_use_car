// Cloudflare Pages is only an alternate hostname. Each request keeps its original
// URL and Origin so the Worker checks CSRF and signs in on the public Pages site.
const ownerOrigin = 'https://fleet-entry.example.invalid'
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const origin = env.APP_HOST ? 'https://' + env.APP_HOST : ownerOrigin
    if (url.origin !== origin) return new Response(null, { status: 404 })
    if (!env.FLEET) return Response.json({ error: '云端用车服务尚未连接。' }, { status: 503 })
    return env.FLEET.fetch(request)
  },
}
