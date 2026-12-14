package com.fleetdesk.booking;

import org.springframework.stereotype.Component;
import java.time.LocalDateTime;

@Component
public record Availability(BookingMapper mapper) {
    public String reason(long car, Trip request, LocalDateTime now, boolean pickup, boolean locking) {
        if (mapper.paused(car) > 0) return "异常停用";
        for (Trip other : mapper.overlaps(car, request.startAt, request.endAt, now, request.id, pickup, locking)) {
            if ("returning".equals(other.state)) return "还车待验收";
            if ("out".equals(other.state) && (pickup || !other.endAt.isAfter(now))) return "上一单尚未归还";
            return "时段已占用";
        }
        return "";
    }
}
