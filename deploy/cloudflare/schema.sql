-- New owner-only test database. No imports from the local SQL database.
CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY CHECK(id=1), horizon TEXT, lead INTEGER, rev INTEGER, maxAdvance INTEGER NOT NULL DEFAULT 3 CHECK(maxAdvance BETWEEN 0 AND 99));
INSERT OR IGNORE INTO policy(id,horizon,lead,rev) VALUES(1,'15',30,1);
CREATE TABLE IF NOT EXISTS cars (id INTEGER PRIMARY KEY,plate TEXT NOT NULL UNIQUE, retired TEXT);
INSERT OR IGNORE INTO cars(id,plate) VALUES(1,'测试车01'),(2,'测试车02'),(3,'测试车03');
CREATE TABLE IF NOT EXISTS trips(
 id INTEGER PRIMARY KEY, uid TEXT NOT NULL, person TEXT NOT NULL, purpose TEXT NOT NULL,
 start TEXT NOT NULL, end TEXT NOT NULL CHECK(end>start), car INTEGER REFERENCES cars(id),
 state TEXT NOT NULL CHECK(state IN ('pending','booked','out','returning','done','cancelled','declined')),
 rev INTEGER NOT NULL, manager TEXT,validator TEXT,note TEXT NOT NULL,
 picked TEXT,finished TEXT,checked TEXT, method TEXT NOT NULL DEFAULT 'company' CHECK(method IN ('company','private','other'))
);
CREATE INDEX IF NOT EXISTS trips_window ON trips(car,state,start,end);
CREATE UNIQUE INDEX IF NOT EXISTS active_keys ON trips(car) WHERE state IN ('out','returning');
CREATE INDEX IF NOT EXISTS trips_person ON trips(uid,id DESC);
CREATE TABLE IF NOT EXISTS issues(
 id INTEGER PRIMARY KEY,car INTEGER NOT NULL REFERENCES cars(id),kind TEXT,detail TEXT,
 reporter TEXT,opened TEXT,closed TEXT,resolution TEXT,resolver TEXT, plannedEnd TEXT
);
CREATE INDEX IF NOT EXISTS issues_active ON issues(car,closed);
CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY, happened TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
 detail TEXT NOT NULL,trip INTEGER,uid TEXT NOT NULL,token TEXT NOT NULL, fingerprint TEXT NOT NULL,
 result INTEGER NOT NULL, UNIQUE(uid,token)
);
CREATE INDEX IF NOT EXISTS event_trip ON events(trip,seq);
CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,state TEXT NOT NULL,until INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pending_expiry ON pending(until);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,until INTEGER NOT NULL, nickname TEXT);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(until);
CREATE TABLE IF NOT EXISTS pages(id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, pub TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS session_views ON pages(session);
CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,page TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, route TEXT NOT NULL,until INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS challenge_expiry ON challenges(until);
