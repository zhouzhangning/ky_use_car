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
