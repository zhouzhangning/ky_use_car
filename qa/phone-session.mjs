import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createPhone} from '../deploy/phone/phone.mjs'
import {phoneTransport} from '../frontend/src/phoneSession.ts'
import {keepDraft,takeDraft} from '../frontend/src/phoneDraft.ts'

// Use the actual phone client and gateway. Java and OAuth are simulated in-process.
// No test request can reach an actual user, DingTalk or the production database.
const origin='https://qa-only.trycloudflare.com'
const local='http://127.0.0.1:18853'
const realFetch=global.fetch
const realNow=Date.now
let offset=0, calls=0, denyJava=false, offline=false, sessions=0
Date.now=()=>realNow()+offset
const user={id:'scan-owner',hr:true}
const ding={test:true,scan:true,corpId:'ding00000000000000000000000000000000',clientId:'ding0000000000000000'}
const state='a'.repeat(43)
function java(url,options){
  const path=new URL(url).pathname
  const signed=options.headers.Cookie?.startsWith('FLEETZZSCAN=qa-owner')
  if(path==='/api/v1/config')return Response.json({service:'fleet-java-scan',mode:'production',ding,accounts:{},csrf:'example',user:signed?user:null})
  if(path==='/api/v1/scan/start'){
    const q=new URLSearchParams({client_id:ding.clientId,corpId:ding.corpId,redirect_uri:local+'/ding/callback',scope:'openid corpid',state})
    return Response.json({url:'https://login.dingtalk.com/oauth2/auth?'+q})
  }
  if(path==='/ding/callback')return new Response(null,{status:303,headers:{location:'/','set-cookie':'FLEETZZSCAN=qa-owner'+(++sessions)+'; Path=/'}})
  assert.ok(signed)
  if(path==='/api/v1/commands')calls++
  if(denyJava)return Response.json({error:'expired'},{status:401})
  if(path==='/api/v1/board')return Response.json({user,mine:[],cars:[],reminders:[]})
  if(path==='/api/v1/reminders')return Response.json([])
  assert.equal(options.headers['X-CSRF-TOKEN'],'example')
  return Response.json({id:5})
}
let owner='',attempt='',proofHeaders,omit=false
const events={}
global.fetch=async(url,opt={})=>{
  if(url.startsWith(local+'/'))return java(url,opt)
  assert.ok(url.startsWith('/'))
  const headers=new Headers(opt.headers)
  headers.set('Origin',origin)
  if(!omit)headers.set('Cookie',[owner,attempt].filter(Boolean).join('; '))
  if(headers.has('X-Fleet-Proof'))proofHeaders=new Headers(headers)
  if(offline)throw new Error('offline')
  const res=await realFetch('http://127.0.0.1:'+server.address().port+url,{...opt,redirect:'manual',headers})
  for(const h of res.headers.getSetCookie()){
    assert(!h.includes('FLEETZZSCAN'))
    assert(h.includes('Secure; HttpOnly; SameSite=Lax'))
    const value=h.includes('Max-Age=0')?'':h.split(';')[0]
    if(h.startsWith('__Host-FleetAttempt='))attempt=value
    else if(h.startsWith('__Host-FleetPhone='))owner=value
    else assert.fail()
  }
  return res
}
const handle=await createPhone(origin,e=>events[e]=(events[e]||0)+1)
const server=createServer(async(req,res)=>{
  req.headers.host=origin.slice(8)
  req.headers['x-forwarded-proto']='https'
  try {await handle(req,res)}catch(e){console.error(e.name);res.writeHead(500).end()}
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const post=body=>({method:'POST',headers:{'Content-Type':'application/json','X-CSRF-TOKEN':'example'},body:JSON.stringify(body)})
const cmd=post({action:'apply',token:'sample',purpose:'test'})
const config='/api/v1/config', board='/api/v1/board?day=', commands='/api/v1/commands'
async function login(){
  const transport=phoneTransport()
  omit=false
  owner=attempt=''
  const guest=await transport(config,{})
  assert(!guest.headers.has('X-Fleet-View'))
  assert(attempt && !owner)
  assert.equal((await transport('/api/v1/scan/start',post({}))).status,200)
  const cb=await fetch('/ding/callback?state='+state+'&code=fake')
  assert.equal(cb.headers.get('location'),'/')
  assert(owner && !attempt)
  const cfg=await transport(config,{})
  assert.ok(cfg.headers.get('X-Fleet-View'))
  assert.equal((await cfg.json()).user.hr,false)
  assert.equal((await transport(board,{})).status,200)
  return transport
}
try {
  let page=await login()
  const previous=owner
  omit=true
  await fetch(config) // a second anonymous response cannot overwrite the owner cookie
  assert.equal(owner,previous)
  assert.equal((await page(board,{})).status,200)
  assert.equal((await page('/api/v1/reminders',{})).status,200)
  assert.equal((await page(commands,cmd)).status,200)
  assert.equal(calls,1)
  const replay=new Headers(proofHeaders)
  assert.equal((await fetch(commands,{...cmd,headers:replay})).status,401)
  assert.equal(calls,1)
  assert.equal(events.cookieRestored,3)
  assert.equal((await phoneTransport()(board,{})).status,401)
  assert.equal((await page(commands,post({action:'assign'}))).status,403)
  assert.equal((await page('/api/v1/hr/export',{})).status,403)
  assert.equal(calls,1)
  offline=true
  await assert.rejects(page(commands,cmd),/offline/)
  offline=false
  assert.equal(calls,1)
  const [a,b]=await Promise.all([page(board,{}),page('/api/v1/reminders',{})])
  assert(a.ok && b.ok)
  assert.equal((await page('/api/v1/logout',post({}))).status,200)
  assert.equal((await page(board,{})).status,401)
  assert.equal((await fetch(commands,{...cmd,headers:replay})).status,401)
  page=await login()
  offset+=1800001
  assert.equal((await page(board,{})).status,401)
  assert.equal(events.expired,1)
  page=await login()
  denyJava=true
  assert.equal((await page(commands,cmd)).status,401)
  assert.equal(calls,2)
  assert.equal(events.backend401,1)
  omit=true
  assert.equal((await page(commands,cmd)).status,401)
  assert.equal(calls,2)
  const kv=new Map()
  global.sessionStorage={setItem:(k,v)=>kv.set(k,v),getItem:k=>kv.get(k),removeItem:k=>kv.delete(k)}
  const draft={purpose:'示例',start:'2030-12-13T10:00',end:'2030-12-13T11:00',minutes:60,immediate:false,token:'e'.repeat(32)}
  keepDraft(draft)
  assert.deepEqual(takeDraft(),draft)
  assert.equal(takeDraft(),undefined)
  keepDraft({...draft,other:true},'employee')
  assert.deepEqual(takeDraft('employee'),{...draft,other:true})
  keepDraft({...draft,other:false},'employee')
  assert.equal(takeDraft('other'),undefined)
  keepDraft(draft)
  offset+=600001
  assert.equal(takeDraft(),undefined)
  console.log('PASS: cookie isolation, page recovery, concurrent reads, single dispatch, replay denial, HR isolation, offline, logout, expiry, Java 401, draft restore/expiry')
}finally{
  Date.now=realNow
  global.fetch=realFetch
  server.close()
}
