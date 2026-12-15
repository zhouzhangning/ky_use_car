-- Existing automatic enrollment databases only. Apply once, before rolling out the new Worker.
ALTER TABLE member_sync ADD COLUMN delegated INTEGER NOT NULL DEFAULT 0 CHECK(delegated IN(0,1));
