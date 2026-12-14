-- One row only for trips with an extension. The signed OA form keeps trips.end.
CREATE TABLE IF NOT EXISTS extensions(
  trip INTEGER PRIMARY KEY REFERENCES trips(id),
  granted TEXT,
  requested TEXT,
  CHECK(granted IS NOT NULL OR requested IS NOT NULL),
  CHECK(requested IS NULL OR granted IS NULL OR requested>granted)
);
-- No clock writes. An earlier reservation owns the vehicle and the person's slot until HR closes it.
CREATE VIEW IF NOT EXISTS schedule7 AS
SELECT t.*,coalesce(e.granted,t.end) AS deadline,e.requested,
 CASE WHEN t.state='booked' THEN
   EXISTS(SELECT 1 FROM trips p WHERE p.car=t.car AND p.state IN ('booked','out','returning')
     AND (p.start<t.start OR (p.start=t.start AND p.id<t.id)))
   OR EXISTS(SELECT 1 FROM trips p WHERE p.uid=t.uid AND p.state IN ('booked','out','returning')
     AND (p.start<t.start OR (p.start=t.start AND p.id<t.id)))
 ELSE 0 END AS waiting
FROM trips t LEFT JOIN extensions e ON e.trip=t.id;
