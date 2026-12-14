CREATE TABLE fleet_policy (
 id TINYINT NOT NULL PRIMARY KEY CHECK(id=1),
 mode VARCHAR(12) NOT NULL, demo_time DATETIME,
 horizon VARCHAR(10) NOT NULL DEFAULT '15', lead_minutes INT NOT NULL DEFAULT 30,
 rev INT NOT NULL DEFAULT 1,
 CHECK (horizon IN ('7','15','month','30','60','90')),
 CHECK (lead_minutes IN (10,15,30,60,120)),
 CHECK ((mode='demo' AND demo_time IS NOT NULL) OR (mode='production' AND demo_time IS NULL))
) ENGINE=InnoDB;

CREATE TABLE member (
 uid VARCHAR(80) COLLATE utf8mb4_bin PRIMARY KEY, name VARCHAR(80) NOT NULL,
 hr BOOLEAN NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE, rev INT NOT NULL DEFAULT 1,
 code_hash CHAR(64) CHARACTER SET ascii UNIQUE
) ENGINE=InnoDB;

CREATE TABLE vehicle (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, plate VARCHAR(24) NOT NULL UNIQUE
) ENGINE=InnoDB;

CREATE TABLE booking (
 id BIGINT AUTO_INCREMENT PRIMARY KEY,
 uid VARCHAR(80) COLLATE utf8mb4_bin NOT NULL, person VARCHAR(80) NOT NULL,
 start_at DATETIME NOT NULL, end_at DATETIME NOT NULL, purpose VARCHAR(300) NOT NULL,
 created DATETIME NOT NULL, car BIGINT, state VARCHAR(12) NOT NULL DEFAULT 'pending',
 rev INT NOT NULL DEFAULT 1, manager VARCHAR(80), assigned DATETIME,
 picked DATETIME, finished DATETIME, checked DATETIME, validator VARCHAR(80),
 note VARCHAR(300) NOT NULL DEFAULT '',
 CONSTRAINT fk_owner FOREIGN KEY(uid) REFERENCES member(uid),
 CONSTRAINT fk_vehicle FOREIGN KEY(car) REFERENCES vehicle(id),
 CHECK(end_at>start_at),
 CHECK(state IN ('pending','booked','out','returning','done','declined','cancelled')),
 CHECK(state NOT IN ('booked','out','returning','done') OR car IS NOT NULL),
 CHECK(state NOT IN ('out','returning','done') OR picked IS NOT NULL),
 CHECK(state NOT IN ('returning','done') OR finished IS NOT NULL),
 UNIQUE KEY car_booking (car,id),
 KEY own_trips(uid,id), KEY worklist(state,end_at), KEY by_day(start_at,end_at),
 KEY plan(car,state,start_at,end_at)
) ENGINE=InnoDB;

-- A reservation is a booking in booked/out/returning. No duplicate calendar table.
-- Only a physical checkout creates a custody row. HR acceptance releases it.
CREATE TABLE vehicle_custody (
 car BIGINT PRIMARY KEY, booking_id BIGINT NOT NULL UNIQUE,
 FOREIGN KEY(car,booking_id) REFERENCES booking(car,id)
) ENGINE=InnoDB;

CREATE TABLE incident (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, car BIGINT NOT NULL, kind VARCHAR(24) NOT NULL,
 detail VARCHAR(500) NOT NULL, reporter VARCHAR(80) NOT NULL, opened DATETIME NOT NULL,
 closed DATETIME, resolver VARCHAR(80), resolution VARCHAR(500),
 FOREIGN KEY(car) REFERENCES vehicle(id), KEY unresolved(car,closed)
) ENGINE=InnoDB;

CREATE TABLE request_key (
 uid VARCHAR(80) COLLATE utf8mb4_bin NOT NULL, token VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 fingerprint CHAR(64) CHARACTER SET ascii NOT NULL, result_id BIGINT, PRIMARY KEY(uid,token)
) ENGINE=InnoDB;

CREATE TABLE audit_event (
 seq BIGINT AUTO_INCREMENT PRIMARY KEY, happened DATETIME NOT NULL,
 uid VARCHAR(80) NOT NULL, actor VARCHAR(80) NOT NULL, action VARCHAR(32) NOT NULL,
 trip BIGINT, car BIGINT, detail VARCHAR(800) NOT NULL,
 KEY trip_events(trip,seq)
) ENGINE=InnoDB;

CREATE TABLE reminder (
 booking_id BIGINT NOT NULL, rev INT NOT NULL, phase VARCHAR(12) NOT NULL,
 due_at DATETIME NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'pending', published DATETIME,
 PRIMARY KEY(booking_id,rev,phase), KEY ready(status,due_at),
 FOREIGN KEY(booking_id) REFERENCES booking(id),
 CHECK (phase IN ('soon','due','overdue')), CHECK (status IN ('pending','published','cancelled'))
) ENGINE=InnoDB;
