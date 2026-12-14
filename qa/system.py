"""Isolated black-box release checks. Requires a disposable local MySQL 8.4 instance."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
import csv, hashlib, io, ipaddress, json, os, secrets, shutil, socket, subprocess, sys, threading, time
import openpyxl,requests,warnings
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.x509.oid import NameOID

project=Path(__file__).resolve().parents[1]
root=project.parent
cache=root/'.cache/java5'
java=Path(os.environ.get("FLEET_TEST_JDK") or next((cache/'tools').glob("jdk-21*")))/'bin/java.exe'
mysql=Path(os.environ.get("FLEET_TEST_MYSQL_BIN") or next((cache/'tools').glob('mysql-8.4*/bin')))/'mysql.exe'
db_port=int(os.environ.get('FLEET_TEST_DB_PORT','33550'))
jar=Path(os.environ.get('FLEET_TEST_JAR',project/'backend/target/fleetdesk.jar'))
work=cache/('run-'+secrets.token_hex(5))
work.mkdir(parents=True)
sqlenv=dict(os.environ,MYSQL_PWD=os.environ.get('FLEET_TEST_DB_PASSWORD') or (cache/'dbtest/pw.txt').read_text().strip())
args=['--no-defaults','--host=127.0.0.1',f'--port={db_port}','--user=root','--default-character-set=utf8mb4']
evidence={'jar':hashlib.sha256(jar.read_bytes()).hexdigest()}
env={k:v for k,v in os.environ.items() if k.upper() in ('WINDIR','SYSTEMROOT','TEMP','TMP','COMSPEC','USERPROFILE','SYSTEMDRIVE')}
env.update(PATH=str(Path(env['SYSTEMROOT'])/'System32'),FLEET_DB_USER='root',FLEET_DB_PASSWORD=sqlenv['MYSQL_PWD'])

def sql(stmt):
    return subprocess.check_output([mysql,*args,'-BN','-e',stmt],env=sqlenv).decode('utf8').strip()

def fresh():
    global name
    name='fleet_test_'+secrets.token_hex(6)
    sql('CREATE DATABASE '+name+' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs')
    env['FLEET_DB_URL']=f'jdbc:mysql://127.0.0.1:{db_port}/{name}?sslMode=REQUIRED&connectionTimeZone=Asia/Shanghai'
    print(work.name,name,flush=True)

def cert():
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    subject=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'127.0.0.1')])
    now=datetime.now(timezone.utc)
    cert=x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key()).serial_number(
        x509.random_serial_number()).not_valid_before(now-timedelta(hours=1)).not_valid_after(now+timedelta(days=1)).add_extension(
        x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),False).sign(key,hashes.SHA256())
    (work/"qa.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (work/"qa.key").write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))

@contextmanager
def run(demo=False,simulation=False):
    global url,port
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=str(s.getsockname()[1])
    url=('http' if demo else 'https')+'://127.0.0.1:'+port+'/api/v1/'
    opts=['--fleet.mode=demo'] if demo else ['--server.ssl.enabled=true','--server.ssl.certificate=file:qa.pem','--server.ssl.certificate-private-key=file:qa.key']
    command=['-jar',jar]
    if simulation:
        # External test classpath. An absent provider cannot make a real API call from demo mode.
        layer=Path(os.environ.get('FLEET_SIM_JAR',cache/'rc51/simulation.jar')).resolve()
        assert layer.is_file() and env['FLEET_DING_CLIENT_ID']=='unit-test-client'
        command=['-Dloader.path='+str(layer),'-cp',jar,'org.springframework.boot.loader.launch.PropertiesLauncher','--spring.profiles.active=local-contract']
    with (work/'server.log').open('ab') as log:
        p=subprocess.Popen([java,'-XX:TieredStopAtLevel=1',*command,'--server.port='+port,*opts],cwd=work,env=env,stdout=log,stderr=log)
        try:
            for _ in range(240):
                if p.poll()!=None:raise RuntimeError(work/'server.log')
                try:
                    c=client()
                    assert c.config["service"]=='fleet-java-5.1'
                    assert (c.config["mode"]=='demo')==demo
                    break
                except requests.ConnectionError:time.sleep(.25)
            else:raise RuntimeError("Startup timeout")
            yield
        finally:
            if p.poll()==None:p.terminate()
            p.wait(timeout=15)

def call(c,route,data=None,expect=200):
    r=c.request('POST' if data is not None else 'GET',url+route,json=data,timeout=40)
    assert r.status_code in ([expect] if isinstance(expect,int) else expect),(route, r.status_code, r.text[:230],work)
    if route.startswith(('hr/export','return.ics')):return r.content
    return r.json()

def client(code=None,user=None):
    c=requests.Session()
    c.trust_env=False
    c.verify=str(work/'qa.pem')
    if user:c.headers['X-Demo-User']=user
    def identify():
        c.config=call(c,'config')
        c.headers['X-CSRF-TOKEN']=c.config['csrf']
    identify()
    if code:
        call(c,'login',{'code':code})
        identify()
    return c

def act(c,op,expect=200,**d):
    return call(c,'commands',dict(action=op,token=d.pop("token",secrets.token_hex(15)),**d),expect)

def race(size,fn):
    gate=threading.Barrier(size)
    def worker(i):
        gate.wait(timeout=30)
        return fn(i)
    with ThreadPoolExecutor(max_workers=size) as pool:return list(pool.map(worker,range(size)))

def admin(*args):
    subprocess.run([java,'-jar',jar,'members',*args],env=env,cwd=work,check=True)

def restore_copy():
    with open(work/'backup.sql','wb') as f:
        subprocess.run([mysql.with_name('mysqldump.exe'),*args,'--single-transaction','--set-gtid-purged=OFF',name],env=sqlenv,stdout=f,check=True)
    fresh()
    with open(work/'backup.sql','rb') as f:subprocess.run([mysql,*args,name],env=sqlenv,stdin=f,check=True)

def competition():
    fresh()
    with run():
        c=client()
        assert not c.config['user'] and not c.config['accounts']
        call(c,'board',expect=401)
        call(c,'login',{'code':'bad'},401)
        staff=['uid\tname\trole']+[f'qa{i}\t模拟{i}\t'+('hr' if i>=100 else 'staff') for i in range(103)]
        (work/'staff.tsv').write_text('\n'.join(staff),encoding='utf8')
        admin('enroll','staff.tsv','codes.tsv')
        codes=[s.split('\t')[-1] for s in (work/'codes.tsv').read_text().splitlines()[1:]]
        with ThreadPoolExecutor(max_workers=12) as pool:accounts=list(pool.map(client,codes))
        emp,hr=accounts[:100],accounts[100:]
        emp[0].headers['X-Demo-User']='zhou'
        assert not call(emp[0],'board')['user']['hr']
        for route in ['hr/report','hr/export','hr/month?month=2026-12','hr/history?id=1','hr/choices?id=1']:
            call(emp[0],route,expect=403)
        act(hr[0],'advance',403,minutes=1)
        act(emp[0],'policy',403,horizon='30',rev=1,lead=60)
        assert emp[0].post(url+'commands',headers={'X-CSRF-TOKEN':'bad'},json={}).status_code==403
        for i in range(3):act(hr[0],'add',plate='TEST'+str(i))
        start=datetime.now(timezone(timedelta(hours=8)))+timedelta(days=1)
        def when(offset=0):
            return (start+timedelta(days=offset)).strftime('%Y-%m-%dT')
        def apply(i):
            return act(emp[i],'apply',start=when()+'10:00',end=when()+'12:00',purpose='现场'+str(i))['id']
        t=time.monotonic()
        ids=race(100,apply)
        assert len(set(ids))==100
        evidence.update(accounts=103,accepted=100,elapsed=round(time.monotonic()-t,3),access=True,csrf=True)
        print("100 applications accepted",flush=True)
        act(emp[1],'cancel',403,id=ids[0],rev=1,note="测试")
        act(emp[0],'assign',403,id=ids[0],car=1,rev=1)
        act(emp[0],'apply',400,start=when()+'10:00',end=when()+'12:00',purpose='a',car=2)
        def assign(i,idx,car):
            return act(hr[i],'assign',(200,409),id=ids[idx],rev=1,car=car)
        assert sum('id' in r for r in race(3,lambda i:assign(i,i,1)))==1
        assert sum('id' in r for r in race(3,lambda i:assign(i,3,2+i%2)))==1
        assigned=call(hr[1],'hr/report?state=booked')['rows']
        left=({1,2,3}-{r['car'] for r in assigned}).pop()
        act(hr[0],'assign',id=ids[4],rev=1,car=left)
        assert call(hr[2],'hr/report?state=booked')['total']==3
        for i in [3,4]:act(hr[1],'add',plate='TEST'+str(i))
        assert all('id' in r for r in race(2,lambda i:assign(i,5+i,4+i)))
        act(hr[1],'swap',409,id=ids[5],rev=2,car=5)
        act(hr[1],'move',409,id=ids[5],rev=1,start=when()+'08:00',end=when()+'09:00')
        assert call(hr[0],'hr/history?id='+str(ids[5]))['trip']['car']==4
        report=call(hr[2],'hr/report')
        assert report['counts']=={'pending':95,'booked':5} and report['pages']==4
        board=call(emp[98],'board?day='+when()[:10])
        assert len(board['mine'])==1 and 'active' not in board and 'issues' not in board
        assert all(not (x.get('person') or x.get('id')) for v in board['cars'] for x in v['slots'])
        raw=call(hr[0],'hr/export?format=xlsx&signature='+report['signature'])
        with warnings.catch_warnings():
            warnings.filterwarnings('error',message='Workbook contains no default style.*')
            book=openpyxl.load_workbook(io.BytesIO(raw))
        assert 'Normal' in book.named_styles
        assert len(book.worksheets)==2 and book.worksheets[0].max_row==101
        assert all(term not in str([c.value for c in book.worksheets[0][1]]) for term in ['里程','公里','车型'])
        subset=call(hr[0],'hr/report?state=booked')
        raw=call(hr[0],'hr/export?state=booked&format=csv&signature='+subset['signature'])
        assert len(list(csv.reader(io.StringIO(raw.decode('utf-8-sig')))))==6
        assert sum('id' in r for r in race(3,lambda i:act(hr[i],'policy',(200,409),horizon='month',lead=15,rev=1)))==1
        act(emp[1],'apply',400,start=when(40)+'08:00',end=when(40)+'09:00',purpose='越界')
        admin('disable','qa98')
        call(emp[98],'board',expect=401)
        evidence.update(same_car=1,same_order=1,three_cars=3,five_cars=5,swap_rollback=True,
            excel_rows=100,csv_rows=5,employee_privacy=True,policy_race=1,revoked=True)
        restore_before=call(hr[1],'hr/report')['signature']
    restore_copy()
    with run():
        c=client(codes[-1])
        assert call(c,'hr/report')['signature']==restore_before
        assert call(c,'board')['policy']['lead']==15
        evidence['restore']=True

def browser(test):
    fresh()
    with run(True):
        node_env=os.environ.copy()
        node_env["NODE_PATH"]=os.pathsep.join([str(project/'qa/node_modules'),str(root/'.qa/node_modules')])
        subprocess.run(['node',str(project/'qa'/test),port,'roundtrip'],cwd=root,check=True,env=node_env,timeout=115)
        evidence[test]=True

if __name__=='__main__':
    cert()
    for mode in sys.argv[1:]:
        if mode=='race':competition()
        elif mode.endswith('.cjs'):browser(mode)
        else:
            import scenarios
            scenarios.check(sys.modules[__name__])
    print(json.dumps(evidence,ensure_ascii=False),flush=True)
    (work/'evidence.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding='utf8')
