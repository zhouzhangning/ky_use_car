"""Check the real web API using an isolated database and controlled demonstration clock."""
from datetime import datetime, timedelta
import system as test

def verify():
    test.fresh()
    with test.run(demo=True):
        staff = test.client(user='lin')
        hr = test.client(user='zhou')
        op, get = test.act, test.call
        stamp = lambda: get(staff, 'board')['now']
        row = lambda key: next(t for t in get(staff, 'board')['mine'] if t['id']==key)
        plus = lambda t, m: (datetime.fromisoformat(t)+timedelta(minutes=m)).isoformat(timespec='minutes')
        first=stamp()
        op(hr,'advance', minutes=7)
        now=stamp()
        assert now==plus(first,7)
        args=dict(start='now',durationMinutes=60,purpose='当前时刻出发',token='immediate-retry')
        key=op(staff,'apply',**args)['id']
        trip=row(key)
        assert trip['start']==now and trip['end']==plus(now,60)
        op(hr,'advance',minutes=3)
        assert op(staff,'apply',**args)['id']==key
        assert row(key)['start']==now
        op(staff,'apply',409,**{**args,'durationMinutes':120})
        op(staff,'apply',400,start=first,end=plus(now,60),purpose='过去时间')
        op(staff,'apply',400,start='now',end=first,purpose='过期返回')
        op(staff,'apply',400,start='now',end=plus(now,60),durationMinutes=30,purpose='冲突字段')
        op(staff,'apply',400,start='now',durationMinutes=60*24*95,purpose='超过申请周期')
        op(hr,'add',plate='QA-NOW')
        car=next(c['id'] for c in get(hr,'board')['cars'] if c['plate']=='QA-NOW')
        op(hr,'assign',id=key,rev=1,car=car)
        assert row(key)['state']=='booked'
        op(staff,'pickup',id=key,rev=2)
        op(hr,'advance',minutes=54)
        assert any(x['id']==key and x['phase']=='soon' for x in get(staff,'reminders'))
        op(hr,'advance',minutes=3)
        assert any(x['id']==key and x['minutes']==0 for x in get(staff,'reminders'))
        op(hr,'advance',minutes=1)
        assert row(key)['state']=='late'
        op(staff,'return',id=key,rev=3)
        assert row(key)['state']=='returning' and not any(x['id']==key for x in get(staff,'reminders'))
        op(hr,'accept',id=key,rev=4)
        assert row(key)['state']=='done' and row(key)['delay']==1
        fixed=plus(stamp(),67)
        second=op(staff,'apply',start='now',end=fixed,purpose='指定返回')['id']
        assert row(second)['start']==stamp() and row(second)['end']==fixed
        later=plus(stamp(),10)
        third=op(staff,'apply',start=later,end=fixed,purpose='预约出发')['id']
        op(hr,'assign',id=third,rev=1,car=car)
        op(staff,'pickup',409,id=third,rev=2)
        op(hr,'advance',minutes=10)
        op(staff,'pickup',id=third,rev=2)
        assert row(third)['state']=='out'
        print('PASS: submit-time, fixed end, retry across minutes, rejects, dispatch, pickup, soon/due/late, return, acceptance, future pickup',flush=True)

if __name__=='__main__':
    verify()
