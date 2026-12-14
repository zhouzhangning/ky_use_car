-- Additive. Run after schema.sql and approval.sql. No changes to existing receipts.
CREATE INDEX IF NOT EXISTS trip_end4 ON trips(state,end);
CREATE INDEX IF NOT EXISTS trip_closed4 ON trips(state,finished);
CREATE INDEX IF NOT EXISTS trip_departure4 ON trips(start);
CREATE INDEX IF NOT EXISTS issue_open4 ON issues(closed,id DESC);
CREATE INDEX IF NOT EXISTS issue_date4 ON issues(opened);
CREATE INDEX IF NOT EXISTS booking_actor4 ON trips(uid,state,end);
CREATE UNIQUE INDEX IF NOT EXISTS driving_person4 ON trips(uid) WHERE state IN ('out','returning');
CREATE TRIGGER IF NOT EXISTS dispatch_requires_oa4 BEFORE UPDATE ON trips
WHEN NEW.state IN ('booked','out') AND OLD.state IN ('pending','booked')
 AND NOT EXISTS(SELECT 1 FROM trip_oa WHERE trip=OLD.id AND status='approved')
BEGIN
 SELECT RAISE(ABORT,'OA_APPROVAL_REQUIRED');
END;
CREATE TABLE IF NOT EXISTS directory(
 uid TEXT PRIMARY KEY, login_hash TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
 ding TEXT UNIQUE NOT NULL, department INTEGER NOT NULL CHECK(department>0),
 reviewer TEXT NOT NULL CHECK(reviewer<>ding), hr INTEGER NOT NULL CHECK(hr IN(0,1)),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)), rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS user_sessions(
 session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
 uid TEXT NOT NULL REFERENCES directory(uid), rev INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS invalidate_member4 AFTER UPDATE ON directory
BEGIN
 DELETE FROM sessions WHERE id IN (SELECT session FROM user_sessions WHERE uid=OLD.uid);
END;
CREATE INDEX IF NOT EXISTS user_session_member4 ON user_sessions(uid);
CREATE TABLE IF NOT EXISTS approval_identity(
 trip INTEGER PRIMARY KEY REFERENCES trips(id), origin TEXT NOT NULL, department INTEGER NOT NULL,
 reviewer TEXT NOT NULL, template TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oa_receipts(
 trip INTEGER PRIMARY KEY REFERENCES trips(id), reviewer TEXT, occurred TEXT, checked TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notices(
 key TEXT PRIMARY KEY, trip INTEGER, uid TEXT NOT NULL, phase TEXT NOT NULL, rev INTEGER NOT NULL,
 status TEXT NOT NULL, task TEXT, code TEXT, due INTEGER NOT NULL, created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notice_status4 ON notices(status,due);
CREATE TABLE IF NOT EXISTS review_flags(
 id INTEGER PRIMARY KEY REFERENCES issues(id), confirmed TEXT, manager TEXT
);
CREATE TABLE IF NOT EXISTS approval_ops(
 trip INTEGER PRIMARY KEY REFERENCES trips(id), checked TEXT, operator TEXT, action TEXT, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS jobs4(name TEXT PRIMARY KEY, checked TEXT, result TEXT);
CREATE TRIGGER IF NOT EXISTS queue_notice4 AFTER UPDATE ON trips
WHEN (NEW.state='booked' AND (OLD.state='pending' OR OLD.car<>NEW.car))
 OR (NEW.state='out' AND OLD.state='returning')
BEGIN
 INSERT OR IGNORE INTO notices(key,trip,uid,phase,rev,status,due,created)
 VALUES('trip:'||NEW.id||':'||NEW.rev,NEW.id,NEW.uid,
 CASE WHEN NEW.state='out' THEN 'reject' WHEN OLD.state='pending' THEN 'assign' ELSE 'swap' END,
 NEW.rev,'pending',0,strftime('%Y-%m-%dT%H:%M','now','+8 hours'));
END;
