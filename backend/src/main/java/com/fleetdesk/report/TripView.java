package com.fleetdesk.report;

import java.time.LocalDateTime;
import com.fleetdesk.booking.Trip;
import static com.fleetdesk.common.Time.fmt;

public record TripView(long id, String person, String start, String end, String purpose, Long car, String plate,
                       String state, String label, int rev, String manager, String validator, String note,
                       String created, String assigned, String picked, String finished, String checked, Long delay) {
    static TripView of(Trip row, LocalDateTime now) {
        String stage=row.stage(now);
        return new TripView(row.id,row.person,fmt(row.startAt),fmt(row.endAt),row.purpose,row.car,row.plate,
            stage,Trip.LABELS.get(stage),row.rev,row.manager,row.validator,row.note,fmt(row.created),
            fmt(row.assigned),fmt(row.picked),fmt(row.finished),fmt(row.checked),row.delay(now));
    }
}
