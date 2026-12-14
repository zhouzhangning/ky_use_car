"""Readiness and denial checks for the isolated scan edition. No real user codes are sent."""
import requests
from urllib.parse import urlsplit, parse_qs
s=requests.Session()
s.trust_env=False
origin='http://127.0.0.1:18853'
def get(path,**kw):return s.get(origin+path,timeout=3,**kw)
def post(path,obj,**kw):return s.post(origin+'/api/v1/'+path,json=obj,timeout=3,**kw)
cfg=get('/api/v1/config')
assert 'samesite=lax' in cfg.headers['set-cookie'].lower()
data=cfg.json()
assert not data['accounts'] and not data['user'] and data['service']=='fleet-java-scan'
assert data['ding']['scan'] and data['ding']['test']
assert 'secret' not in cfg.text.lower()
assert get('/actuator/health').json()['status']=='UP'
assert get('/api/v1/board',headers={'X-Demo-User':'zhou'}).status_code==401
assert get('/api/v1/config',headers={'Host':'bad.example'}).status_code==403
s.headers.update({'Origin':origin,'X-CSRF-TOKEN':data['csrf']})
assert post('login',{'code':'bad'}).status_code==403
assert post('dingtalk/login',{'code':'bad','corpId':'wrong'}).status_code==403
assert post('scan/start',{},headers={'Origin':'https://other.example'}).status_code==403
res=post('scan/start',{})
assert res.ok,res.status_code
auth=urlsplit(res.json()['url'])
assert auth.scheme=='https' and auth.netloc=='login.dingtalk.com'
q=parse_qs(auth.query)
assert q['scope']==['openid corpid'] and q['corpId']==[data['ding']['corpId']]
assert q['client_id']==[data['ding']['clientId']] and q['redirect_uri']==[origin+'/ding/callback']
assert len(q['state'][0])>36
assert get('/ding/callback?state=wrong',allow_redirects=False).headers.get('Location')=='/#login-state'
cancel=get('/ding/callback',params={'state':q['state'][0],'error':'access_denied'},allow_redirects=False)
assert cancel.headers.get('Location')=='/#login-cancelled'
assert get('/ding/callback',params={'state':q['state'][0]},allow_redirects=False).headers.get('Location')=='/#login-state'
print('Official application verification, local-only health, Auth URL, tenant, callback, CSRF, cancellation, replay, denied fallback and demo checks OK')
