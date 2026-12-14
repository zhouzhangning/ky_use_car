// Temporary, owner-only employee view. No HTTP forwarding based on user-supplied URLs.
import { randomBytes } from 'node:crypto'
import { pageRegistry } from './pages.mjs'
import fs from 'node:fs'
import path from 'node:path'

const local = 'http://127.0.0.1:18853'
const corp = 'ding00000000000000000000000000000000'
const app = 'ding0000000000000000'
const prefix = '/api/v1/'
const cookie = '__Host-FleetPhone'
const attemptCookie = '__Host-FleetAttempt'
const cookieValue = (name, id, seconds) =>
  name+'='+id+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+seconds
const token = () => randomBytes(32).toString('hex')
const actions = new Set(['apply','move','cancel','pickup','return','issue'])
const dist = path.resolve(import.meta.dirname, '../../frontend/dist-phone')

function staticFiles(){
  const files = new Map()
  for(const file of ['index.html','icons.svg', ...fs.readdirSync(path.join(dist,'assets'))
    .filter(x=>/^[\w-]+\.(js|css)$/.test(x)).map(x=>'assets/'+x)]) {
    const type = {html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'}[file.split('.').pop()]
    files.set(file==='index.html'?'/':'/'+file,[type+'; charset=utf-8', fs.readFileSync(path.join(dist,file))])
  }
  return files
}

function checkConfig(config) {
  if(config.service!=='fleet-java-scan' || config.mode!=='production' || !config.ding?.test ||
     !config.ding.scan || config.ding.corpId!==corp || config.ding.clientId!==app ||
     Object.keys(config.accounts).length || (config.user && config.user.id!=='scan-owner')) throw Error('Wrong backend')
}

async function call(session, endpoint, body, csrf) {
  const headers = {}
  if(session.sid) headers.Cookie='FLEETZZSCAN='+session.sid
  if(body) Object.assign(headers,{'Content-Type':'application/json','X-CSRF-TOKEN':csrf, Origin:local})
  const res = await fetch(local+endpoint, {redirect:'manual',headers,method:body?'POST':'GET',
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(24000)})
  for (const item of res.headers.getSetCookie()) {
    const match = /^FLEETZZSCAN=([a-zA-Z0-9._-]*);/.exec(item)
    if(match) session.sid=match[1]
  }
  return res
}

function employee(board){
  if(board.user?.id!=='scan-owner') throw Error('Not owner')
  const {user,now,day,revision,kinds,labels,policy,reminders,cars,mine}=board
  const owned=new Set(mine.map(t=>t.id))
  for(const car of cars) for(const slot of car.slots) {
    slot.person=owned.has(slot.id)?'我':null
    if(!slot.person) slot.id=null
  }
  return {user:{...user,hr:false},now,day,revision,kinds,labels,policy,
    reminders:reminders.filter(t=>t.mine),cars,mine}
}

export async function createPhone(origin,event=()=>{}) {
  if(!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(origin))
    throw Error('Unexpected host')
  checkConfig(await (await call({},prefix+'config')).json())
  const files=staticFiles()
  const sessions=new Map()
  const pages=pageRegistry(sessions)
  let minute=0, attempts=0
  return async function handle(req,res) {
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const send=(code,data)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data))
    const deny=(code=403)=>send(code,{error:code===401?'请重新登录。':'此入口仅供本人用车测试。'})
    const redirect=(next)=>res.writeHead(303,{'Location':next}).end()
    if(req.headers.host!==origin.slice(8) || req.headers['x-forwarded-proto']!=='https' ||
      !req.url.startsWith('/') || req.url.length>4096 || req.url.includes('\\'))return deny()
    const target=new URL(req.url,origin)
    if(target.origin!==origin)return deny()
    const url=target.pathname
    const post=req.method==='POST'
    if(!post && req.method!=='GET')return deny(405)
    if(!post && files.has(url)){
      const [type,bytes]=files.get(url)
      if(url==='/')event('home')
      return res.writeHead(200,{'Content-Type':type}).end(bytes)
    }
    const callback=!post && url==='/ding/callback'
    if(!callback && req.headers['sec-fetch-site']==='cross-site')return deny()
    if(!callback && req.headers.origin && req.headers.origin!==origin) return deny()
    if(!callback && !url.startsWith(prefix))return deny(404)
    const route=url.slice(prefix.length)
    const now=Date.now()
    const cookies=(req.headers.cookie||'').split(/;\s*/)
    const read=name=>cookies.find(k=>k.startsWith(name+'='))?.slice(name.length+1)
    const ownerKey=read(cookie), attempt=read(attemptCookie)
    const expired=sessions.get(ownerKey)?.expires<=now
    for (const [id,session] of sessions) if(now>=session.expires) sessions.delete(id)
    pages.prune()
    // A delayed, anonymous config response must never overwrite an authenticated cookie.
    const guest=callback || route==='scan/start'
    let key=!guest && sessions.get(ownerKey)?.owner ? ownerKey : attempt
    let s=sessions.get(key)
    if(key===attempt && s?.owner) s=undefined
    if(!post && route==='config'){
      const navigation=req.headers['x-fleet-navigation']
      if(navigation==='reload')event('reloadConfig')
      if(navigation==='back_forward')event('backConfig')
      if(!s){
        if(sessions.size>=100)return deny(429)
        s={}
        key=token()
        sessions.set(key,s)
        s.expires=now+600000
        res.setHeader('Set-Cookie',cookieValue(attemptCookie,key,600))
      }
      const config=await (await call(s,prefix+'config')).json()
      checkConfig(config)
      if(sessions.get(key)!==s || s.expires<=Date.now())return deny(401)
      if(!s.owner || !config.user) {
        if(s.owner) {
          event('backendExpired')
          sessions.delete(key)
          return deny(401)
        }
        event('guestConfig')
        config.user=null
      } else {
        config.user.hr=false
        event('ownerConfig')
        const view=await pages.register(key, req.headers['x-fleet-public'])
        if(view){
          res.setHeader('X-Fleet-View',view)
          event('pageBound')
        }
      }
      return send(200,config)
    }
    if(callback) {
      if(!s?.pending || target.searchParams.get('state')!==s.pending || s.owner) {
        event('invalidCallback')
        return redirect('/#login-state')
      }
      const params=new URLSearchParams({state:s.pending})
      delete s.pending
      const code=target.searchParams.get('authCode')||target.searchParams.get('code')
      if(code && code.length<=1024 && !target.searchParams.has('error'))params.set('authCode',code)
      sessions.delete(key)
      const result=await call(s,'/ding/callback?'+params)
      const next=result.headers.get('location')
      if(result.status!==303 || next!=='/'){
        const err=/^\/#login-(state|cancelled|org|owner|token|info|network|error)$/.test(next)?next:'/#login-error'
        event(err.substring(8))
        return redirect(err)
      }
      const config=await (await call(s,prefix+'config')).json()
      checkConfig(config)
      if(config.user?.id!=='scan-owner') return redirect('/#login-owner')
      s.owner=true
      const id=token()
      sessions.set(id,s)
      s.expires=Date.now()+1800000
      res.setHeader('Set-Cookie',[cookieValue(cookie,id,1800),cookieValue(attemptCookie,'',0)])
      event('ownerLogin')
      return redirect('/')
    }
    if(!guest && !s?.owner) {
      const restored=await pages.recover(req,res)
      if(!restored) {
        event(expired?'expired':ownerKey?'unknownCookie':'missingCookie')
        if(res.hasHeader('X-Fleet-Challenge'))event('challenge')
        if(req.headers['x-fleet-proof'])event('proofDenied')
        return deny(401)
      }
      key=restored
      s=sessions.get(key)
      if(!s?.owner || s.expires<=Date.now())return deny(401)
      const remaining=Math.ceil((s.expires-Date.now())/1000)
      res.setHeader('Set-Cookie',cookieValue(cookie,key,remaining))
      event('cookieRestored')
    }
    if(!s)return deny(401)
    let body,csrf
    if(post){
      csrf=req.headers['x-csrf-token']
      if(req.headers.origin!==origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type']||'') ||
        !csrf || csrf.length>512 || target.search)return deny()
      const bytes=[]
      let size=0
      for await(const chunk of req){
        if((size+=chunk.length)>8192)return deny(413)
        bytes.push(chunk)
      }
      try {body=JSON.parse(Buffer.concat(bytes).toString('utf8'))} catch {return deny(400)}
      if(!body || typeof body!=='object' || Array.isArray(body))return deny(400)
      if(route==='scan/start' && !s.owner){
        if(Math.floor(now/60000)!==minute) {minute=Math.floor(now/60000);attempts=0}
        if(++attempts>20) return deny(429)
        const reply=await call(s,prefix+route,{},csrf)
        if(!reply.ok)return deny()
        const auth=new URL((await reply.json()).url)
        const q=auth.searchParams
        if(auth.origin!=='https://login.dingtalk.com' || auth.pathname!=='/oauth2/auth' ||
          q.get('client_id')!==app || q.get('corpId')!==corp || q.get('redirect_uri')!==local+'/ding/callback' ||
          q.get('scope')!=='openid corpid' || !/^[\w-]{43}$/.test(q.get('state')))return deny()
        s.pending=q.get('state')
        q.set('redirect_uri',origin+'/ding/callback')
        event('start')
        return send(200,{url:auth.toString().replaceAll('+','%20')})
      }
    }
    if(!s.owner)return deny(401)
    let endpoint=prefix+route
    if(post) {
      if(route==='commands') {if(!actions.has(body.action))return deny()}
      else if(route!=='logout')return deny()
    } else if(route==='board' && /^(\?day=(\d{4}-\d\d-\d\d)?)?$/.test(target.search)) endpoint+=target.search
    else if(route==='return.ics' && /^\?id=\d{1,15}$/.test(target.search))endpoint+=target.search
    else if(route!=='reminders'||target.search)return deny()
    const reply=await call(s,endpoint,body,csrf)
    if(reply.status===401){
      event('backend401')
      sessions.delete(key)
    }
    if(!reply.ok) {
      if(![400,401,403,404,409,422,429].includes(reply.status))return deny(502)
      const error=(await reply.json().catch(()=>({}))).error
      return send(reply.status,{error:typeof error==='string'?error.slice(0,160):'操作未完成，请刷新后重试。'})
    }
    if(route==='logout'){
      sessions.delete(key)
      pages.prune()
      event('logout')
      res.setHeader('Set-Cookie',cookieValue(cookie,'',0))
      return send(200,{ok:true})
    }
    if(sessions.get(key)!==s)return deny(401)
    if(route==='return.ics')return res.writeHead(200,{'Content-Type':'text/calendar; charset=utf-8','Content-Disposition':'attachment; filename="return.ics"'}).end(Buffer.from(await reply.arrayBuffer()))
    const data=await reply.json()
    if(route==='board'){
      const board=employee(data)
      event('boardOK')
      return send(200,board)
    }
    if(route==='reminders')return send(200,data.filter(t=>t.mine))
    return send(200,{id:data.id})
  }
}
