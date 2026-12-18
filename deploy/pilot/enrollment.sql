-- Automatic enrollment only. A delegated administrator also needs an active HR account.
CREATE TABLE IF NOT EXISTS member_sync(
  uid TEXT PRIMARY KEY REFERENCES directory(uid),
  union_hash TEXT NOT NULL UNIQUE,
  managed INTEGER NOT NULL CHECK(managed IN(0,1)),
  delegated INTEGER NOT NULL DEFAULT 0 CHECK(delegated IN(0,1)),
  checked INTEGER NOT NULL,
  next_check INTEGER NOT NULL,
  issue TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS member_due10 ON member_sync(next_check);
CREATE TRIGGER IF NOT EXISTS member_identity10 BEFORE UPDATE OF ding ON directory
WHEN OLD.ding IS NOT NEW.ding AND EXISTS(SELECT 1 FROM member_sync WHERE uid=OLD.uid)
BEGIN
  SELECT RAISE(ABORT,'bound member cannot be reassigned');
END;
-- Workbench-first employees may later use the OAuth entry. Neither identity can be reassigned.
CREATE TABLE IF NOT EXISTS workbench_web105(
  uid TEXT PRIMARY KEY REFERENCES directory(uid),
  login_hash TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS workbench_link105 BEFORE INSERT ON workbench_web105
WHEN EXISTS(SELECT 1 FROM directory WHERE login_hash=NEW.login_hash)
  OR NOT EXISTS(SELECT 1 FROM directory WHERE uid=NEW.uid AND login_hash LIKE 'workbench:%')
BEGIN
  SELECT RAISE(ABORT,'invalid web login binding');
END;
CREATE TRIGGER IF NOT EXISTS workbench_lock105 BEFORE UPDATE ON workbench_web105
BEGIN
  SELECT RAISE(ABORT,'web login cannot be reassigned');
END;
CREATE TRIGGER IF NOT EXISTS workbench_unique105 BEFORE INSERT ON directory
WHEN EXISTS(SELECT 1 FROM workbench_web105 WHERE login_hash=NEW.login_hash)
BEGIN
  SELECT RAISE(ABORT,'web login already bound');
END;
-- Temporary vehicle occupancy outside OA. Expiry is calculated from the clock.
CREATE TABLE IF NOT EXISTS offline_loans(
  id INTEGER PRIMARY KEY,
  car INTEGER NOT NULL REFERENCES cars(id),
  start TEXT NOT NULL,
  end TEXT NOT NULL CHECK(end>start),
  note TEXT NOT NULL,
  manager TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  released TEXT
);
CREATE INDEX IF NOT EXISTS loan_end106 ON offline_loans(end,car);

-- Approval copies never change directory roles or sessions. Each opt-in has a fresh grant.
CREATE TABLE IF NOT EXISTS approval_cc(
  uid TEXT PRIMARY KEY REFERENCES directory(uid),
  grant_id TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS cc_revoke107 AFTER UPDATE OF active,department ON directory
WHEN NEW.active=0 OR OLD.department IS NOT NEW.department
BEGIN
  DELETE FROM approval_cc WHERE uid=OLD.uid;
END;
-- The unique OA receipt is written once in the approval transaction, even for immediate filings.
CREATE TRIGGER IF NOT EXISTS cc_approved107 AFTER INSERT ON oa_receipts
WHEN NEW.reviewer IS NOT NULL AND EXISTS(
  SELECT 1 FROM trip_oa WHERE trip=NEW.trip AND status='approved'
)
BEGIN
  INSERT OR IGNORE INTO notices(key,trip,uid,phase,rev,status,due,created)
  SELECT 'cc:'||NEW.trip||':'||a.uid||':'||a.grant_id,NEW.trip,a.uid,'approvalcc',d.rev,'pending',0,NEW.checked
    FROM approval_cc a JOIN directory d ON d.uid=a.uid WHERE d.active=1;
END;
