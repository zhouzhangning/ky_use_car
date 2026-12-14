-- One installation per schema, no shared test/production tenant or implicit user matching.
CREATE TABLE ding_installation (
    id TINYINT PRIMARY KEY CHECK (id=1),
    tier VARCHAR(8) NOT NULL CHECK (tier IN ('test','live')),
    corp_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    client_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    agent_id BIGINT NOT NULL,
    origin VARCHAR(260) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE ding_member (
    uid VARCHAR(80) COLLATE utf8mb4_bin PRIMARY KEY,
    ding_uid VARCHAR(128) COLLATE utf8mb4_bin NOT NULL UNIQUE,
    CONSTRAINT fk_ding_member FOREIGN KEY(uid) REFERENCES member(uid)
) ENGINE=InnoDB;

CREATE TABLE ding_delivery (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    booking_id BIGINT NOT NULL, rev INT NOT NULL,
    kind VARCHAR(16) NOT NULL,
    uid VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
    state VARCHAR(16) NOT NULL DEFAULT 'ready',
    task_id BIGINT, attempts INT NOT NULL DEFAULT 0,
    next_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY one_delivery(booking_id,rev,kind,uid),
    KEY dispatchable(state,next_at),
    FOREIGN KEY(booking_id) REFERENCES booking(id),
    FOREIGN KEY(uid) REFERENCES ding_member(uid)
) ENGINE=InnoDB;
