// Disposable transport. No system service. Only a loopback listener with a fresh port.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
const base = path.resolve(import.meta.dirname, '../../../.cache/java5/mobile')
const exe = path.join(base, 'cloudflared.exe')
const digest = createHash('sha256').update(fs.readFileSync(exe)).digest('hex')
if (digest !== 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba')
  throw new Error('Unverified connector')
const file = suffix => path.join(base, process.pid + '.' + suffix)
if (fs.existsSync(file('enable')) || fs.existsSync(file('stop'))) throw Error('Use a fresh process')
const until = Date.now() + 75 * 60_000
let origin = '', handle, loading = false, closing = false
let events = {}
function event(name) {
  events[name] = (events[name] || 0) + 1
}
function status(state) {
  fs.writeFileSync(file('json'),JSON.stringify({state, origin, until, events, port:server.address()?.port}))
}
const server = createServer({requestTimeout: 15000,headersTimeout:8000}, async (req,res)=>{
  res.setHeader('Cache-Control','no-store, private')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Content-Type-Options','nosniff')
  if (!origin || req.headers.host !== origin.slice(8) || req.headers['x-forwarded-proto']!=='https' || Date.now()>=until)
    return res.writeHead(403).end()
  if (req.method==='GET' && req.url==='/ready') return res.writeHead(200,{'Content-Type':'text/plain'}).end('ZZ phone ready')
  if(!handle) return res.writeHead(503).end()
  try { await handle(req,res) } catch {
    event('serviceError')
    if(!res.headersSent)res.writeHead(502, {'content-type':'application/json; charset=utf-8'})
    res.end(JSON.stringify({error:'连接测试程序失败，请稍后重试。'}))
  }
})
server.maxConnections=48
server.listen(0,'127.0.0.1')
await once(server,'listening')
const connector = spawn(exe,['tunnel','--no-autoupdate','--metrics','127.0.0.1:0',
  '--protocol','http2','--url','http://127.0.0.1:'+server.address().port],
  {cwd:base, windowsHide:true, stdio:['ignore','pipe','pipe']})
function close(reason) {
  if (closing) return
  closing=true
  status(reason)
  server.close()
  server.closeAllConnections()
  connector.kill()
  setTimeout(()=>process.exit(),1200)
}
connector.on('error',()=>close('connector-error'))
connector.on('exit',()=>close('disconnected'))
process.on('SIGINT',()=>close('stopped'))
process.on('SIGTERM',()=>close('stopped'))
process.on('uncaughtException',()=>close('error'))
status('waiting')
for (const stream of [connector.stdout, connector.stderr]) {
  stream.setEncoding('utf8')
  stream.on('data',chunk=>{
    for(const line of chunk.split('\n')){
      if (!origin) {
        const host = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)
        if(host) {origin=host[0];status('probe')}
      }
      if(line.includes('Registered tunnel connection')) event('connected')
    if(!origin && /ERR|failed/i.test(line)) console.error('Connector failed before startup')
      else if(/ERR /i.test(line)) event('linkError')
    }
  })
}
setInterval(async()=>{
  if (closing) return
  if (Date.now()>=until || fs.existsSync(file('stop'))) return close('stopped')
  if(!origin) return
  if(!handle && !loading && fs.existsSync(file('enable')) && fs.readFileSync(file('enable'),'utf8').trim()===origin){
    loading=true
    try {
      const { createPhone } = await import('./phone.mjs')
      handle=await createPhone(origin,event)
    }catch {event('initError');return close('init-error')}
  }
  status(handle?'online':'probe')
},1500)
