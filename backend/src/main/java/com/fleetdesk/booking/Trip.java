package com.fleetdesk.booking;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.Map;

/** Internal persistence model. API output is always explicitly projected. */
public final class Trip {
    public long id;
    public int rev;
    public Long car;
    public String uid, person, purpose, state, plate, manager, validator, note;
    public LocalDateTime startAt, endAt, created, assigned, picked, finished, checked;

    public static final Map<String,String> LABELS = Map.of(
        "pending","待派车", "booked","待取车", "out","用车中", "returning","待验收",
        "done","已归还", "declined","已驳回", "cancelled","已取消", "expired","已过期", "late","逾期未还");

    public String stage(LocalDateTime now) {
        if (("pending".equals(state) || "booked".equals(state)) && !endAt.isAfter(now)) return "expired";
        if ("out".equals(state) && endAt.isBefore(now)) return "late";
        return state;
    }

    public Long delay(LocalDateTime now) {
        return picked == null ? null : Math.max(0L, ChronoUnit.MINUTES.between(endAt, finished == null ? now : finished));
    }
}
