-- Optional on the independent team database only, with APPROVAL_MODE=hr.
-- Install the narrower exception before retiring the OA-only dispatch guard.
CREATE TRIGGER IF NOT EXISTS dispatch_guard7 BEFORE UPDATE ON trips
WHEN NEW.state IN ('booked','out') AND OLD.state IN ('pending','booked')
 AND NOT EXISTS(SELECT 1 FROM trip_oa WHERE trip=OLD.id AND status='approved')
 AND NOT EXISTS(
  SELECT 1 FROM approval_identity s JOIN events v ON v.trip=s.trip
  JOIN directory m ON m.uid=v.uid AND m.hr=1 AND m.active=1
  WHERE s.trip=OLD.id AND s.template='hr-dispatch' AND v.seq=(SELECT max(seq) FROM events)
  AND v.action IN ('assign','swap')
  AND NOT EXISTS(SELECT 1 FROM trip_oa WHERE trip=OLD.id)
 )
 AND NOT (OLD.state='booked' AND NEW.state=OLD.state AND NEW.car=OLD.car
          AND NEW.uid=OLD.uid AND NEW.start=OLD.start AND NEW.end=OLD.end)
BEGIN
 SELECT RAISE(ABORT,'OA_APPROVAL_REQUIRED');
END;
DROP TRIGGER IF EXISTS dispatch_requires_oa4;
