INSERT INTO member(uid,name,hr) VALUES
 ('lin','林悦',0),('chen','陈川',0),('li','李薇',0),('gu','顾远',0),('sun','孙晨',0),
 ('tang','唐欣',0),('zhou','周宁',1),('xu','徐婧',1),('he','何远',1);
INSERT INTO vehicle(plate) VALUES('浙A·31608'),('浙A·D20517'),('浙A·70239'),('浙A·D81026');
SET @d = (SELECT DATE(demo_time) FROM fleet_policy WHERE id=1);
SET @e = DATE_SUB(@d, INTERVAL 1 DAY);
SET @f = DATE_SUB(@d, INTERVAL 2 DAY);
SET @g = DATE_ADD(@d, INTERVAL 1 DAY);
INSERT INTO incident(car,kind,detail,reporter,opened) VALUES (4,'维修保养','更换轮胎，待门店交车','何远',TIMESTAMP(@d,'08:15:00'));
INSERT INTO booking(uid,person,start_at,end_at,purpose,created,car,state,manager,assigned,picked,finished,checked,validator) VALUES
 ('lin','林悦',TIMESTAMP(@f,'09:00:00'),TIMESTAMP(@f,'13:00:00'),'仓库盘点',@f,1,'done','徐婧',@f,TIMESTAMP(@f,'09:00:00'),TIMESTAMP(@f,'13:00:00'),TIMESTAMP(@f,'13:01:00'),'周宁'),
 ('chen','陈川',TIMESTAMP(@e,'08:30:00'),TIMESTAMP(@e,'11:30:00'),'样品送检',@e,3,'done','徐婧',@e,TIMESTAMP(@e,'08:30:00'),TIMESTAMP(@e,'11:30:00'),TIMESTAMP(@e,'11:31:00'),'周宁'),
 ('li','李薇',TIMESTAMP(@e,'14:00:00'),TIMESTAMP(@e,'16:00:00'),'展厅布置',@e,2,'done','徐婧',@e,TIMESTAMP(@e,'14:00:00'),TIMESTAMP(@e,'16:00:00'),TIMESTAMP(@e,'16:01:00'),'周宁'),
 ('li','李薇',TIMESTAMP(@d,'08:30:00'),TIMESTAMP(@d,'12:00:00'),'客户现场安装',@d,1,'out','徐婧',@d,TIMESTAMP(@d,'08:30:00'),NULL,NULL,NULL),
 ('gu','顾远',TIMESTAMP(@d,'07:00:00'),TIMESTAMP(@d,'10:00:00'),'送样至检测中心',@d,3,'returning','徐婧',@d,TIMESTAMP(@d,'07:00:00'),TIMESTAMP(@d,'10:00:00'),NULL,NULL),
 ('lin','林悦',TIMESTAMP(@d,'14:00:00'),TIMESTAMP(@d,'16:30:00'),'接客户到工厂参观',@d,2,'booked','徐婧',@d,NULL,NULL,NULL,NULL);
INSERT INTO booking(uid,person,start_at,end_at,purpose,created) VALUES
 ('chen','陈川',TIMESTAMP(@d,'11:00:00'),TIMESTAMP(@d,'13:30:00'),'科技园取样件',@d),
 ('sun','孙晨',TIMESTAMP(@d,'13:30:00'),TIMESTAMP(@d,'17:30:00'),'萧山机场接站，同行 4 人',@d),
 ('tang','唐欣',TIMESTAMP(@g,'09:00:00'),TIMESTAMP(@g,'11:30:00'),'供应商现场审核',@d);
INSERT INTO vehicle_custody(car,booking_id) VALUES (1,4),(3,5);
INSERT INTO reminder(booking_id,rev,phase,due_at) VALUES
 (4,1,'soon',TIMESTAMP(@d,'11:30:00')),(4,1,'due',TIMESTAMP(@d,'12:00:00')),(4,1,'overdue',TIMESTAMP(@d,'12:01:00'));
