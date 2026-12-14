package com.fleetdesk.booking;

import com.fleetdesk.common.Time;
import java.time.LocalDateTime;
import static com.fleetdesk.common.Fault.valid;

/** Resolve "now" only after the transaction has checked the original idempotency key. */
public record BookingWindow(LocalDateTime start, LocalDateTime end) {
    public static BookingWindow forApplication(Command cmd, Policy policy, LocalDateTime now) {
        String value = cmd.text("start", 16);
        LocalDateTime start = value.equals("now") ? now : Time.parse(value);
        LocalDateTime end;
        if (cmd.hasDuration()) {
            int minutes = cmd.number("durationMinutes");
            valid(minutes <= 90 * 24 * 60, "用车时长超出申请周期。");
            end = start.plusMinutes(minutes);
        } else {
            end = Time.parse(cmd.text("end", 16));
        }
        policy.validate(start, end, now);
        return new BookingWindow(start, end);
    }
}
