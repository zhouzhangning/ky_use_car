-- Additive migration. Pre-existing trips retain their original dispatch and return rules.
CREATE TABLE IF NOT EXISTS trip_oa (
  trip INTEGER PRIMARY KEY REFERENCES trips(id),
  status TEXT NOT NULL CHECK(status IN ('queued','sending','review','approved','refused','revoked','failed','uncertain')),
  instance TEXT UNIQUE,
  ticket TEXT,
  due INTEGER NOT NULL,
  error TEXT,
  CHECK(status NOT IN ('review','approved','refused','revoked') OR instance IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS trip_oa_due ON trip_oa(status,due);
-- Guard even a stale client or an earlier Worker reading the legacy pending state.
CREATE TRIGGER IF NOT EXISTS trip_oa_guard BEFORE UPDATE ON trips
WHEN EXISTS (SELECT 1 FROM trip_oa a WHERE a.trip=OLD.id AND (
  NEW.start<>OLD.start OR NEW.end<>OLD.end OR NEW.purpose<>OLD.purpose OR NEW.uid<>OLD.uid
  OR (a.status<>'approved' AND (NEW.car IS NOT NULL OR NEW.state NOT IN ('declined','cancelled')))
))
BEGIN
  SELECT RAISE(ABORT, 'OA_APPROVAL_REQUIRED');
END;
