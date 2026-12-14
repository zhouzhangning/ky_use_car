-- Existing cloud-8.2 only. Apply once as a single batch. Fresh installs already include these columns.
ALTER TABLE policy ADD COLUMN maxAdvance INTEGER NOT NULL DEFAULT 3 CHECK(maxAdvance BETWEEN 0 AND 99);
ALTER TABLE cars ADD COLUMN retired TEXT;
ALTER TABLE trips ADD COLUMN method TEXT NOT NULL DEFAULT 'company' CHECK(method IN ('company','private','other'));
ALTER TABLE issues ADD COLUMN plannedEnd TEXT;
ALTER TABLE sessions ADD COLUMN nickname TEXT;
