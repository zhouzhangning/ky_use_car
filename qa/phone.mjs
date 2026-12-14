import {createPhone} from '../deploy/phone/phone.mjs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
const origin='https://qa-only.trycloudflare.com'
const handle=await createPhone(origin)
const server=createServer(async(req,res)=>{
  req.headers.host=origin.slice(8)
  req.headers['x-forwarded-proto']='https'
  try {await handle(req,res)} catch(e){console.error(e.name);res.writeHead(502).end()}
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let cookie='',csrf=''
async function request(path,expected,body,originHeader=origin){
  const headers={Cookie:cookie,Origin:originHeader,'Content-Type':'application/json','X-CSRF-TOKEN':csrf}
  const r=await fetch('http://127.0.0.1:'+server.address().port+path,{redirect:'manual',
    method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined})
  assert.equal(r.status,expected,'Unexpected status '+r.status+' for '+path.split('?')[0])
  if(r.headers.has('set-cookie')){
    const h=r.headers.get('set-cookie')
    assert.match(h,/^__Host-FleetAttempt=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Lax/)
    assert(!h.includes('FLEETZZSCAN'))
    cookie=h.split(';')[0]
  }
  return r
}
try{
  const html=await (await request('/',200)).text()
  for(const [,url] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g))await request(url,200)
  const cfg=await (await request('/api/v1/config',200)).json()
  csrf=cfg.csrf
  assert(cfg.user===null && cfg.ding.scan && cfg.ding.test)
  await request('/api/v1/board',401)
  await request('/api/v1/hr/export',401)
  await request('/api/v1/commands',401,{action:'assign'})
  await request('/actuator/health',404)
  await request('/api/v1/scan/start',403,{},'https://other.example')
  const auth=new URL((await (await request('/api/v1/scan/start',200,{})).json()).url)
  assert.equal(auth.origin,'https://login.dingtalk.com')
  assert.equal(auth.searchParams.get('redirect_uri'),origin+'/ding/callback')
  const cb='/ding/callback?error=access_denied&state='+auth.searchParams.get('state')
  assert.equal((await request(cb+'x',303)).headers.get('location'),'/#login-state')
  assert.equal((await request(cb,303)).headers.get('location'),'/#login-cancelled')
  assert.equal((await request(cb,303)).headers.get('location'),'/#login-state')
  console.log('OK: static assets, anonymous denial, export & mutation denial, origin, session isolation, phone redirect, state, cancellation and replay')
}finally{server.close()}
