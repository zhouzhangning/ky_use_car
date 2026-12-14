package com.fleetdesk.booking;

import java.time.*;
import java.util.List;
import com.fleetdesk.common.Time;
import static com.fleetdesk.common.Fault.valid;

public record Policy(String mode, LocalDateTime demoTime, String horizon, int leadMinutes, int rev) {
    public static final List<String> WINDOWS = List.of("7","15","month","30","60","90");
    public static final List<Integer> LEADS = List.of(10,15,30,60,120);
    public LocalDateTime now() { return demoTime == null ? Time.now() : demoTime; }
    public String label() { return horizon.equals("month") ? "1 个月" : horizon + " 天"; }

    public LocalDate last(LocalDate today) {
        if (!horizon.equals("month")) return today.plusDays(Integer.parseInt(horizon) - 1);
        LocalDate next = today.plusMonths(1);
        return next.getDayOfMonth() == today.getDayOfMonth() ? next.minusDays(1) : next;
    }

    public void validate(LocalDateTime start, LocalDateTime end, LocalDateTime now) {
        valid(!start.isBefore(now), "出发时间已过，请选择现在出发或重新选择时间。");
        valid(start.isBefore(end), "预计返回须晚于出发。跨天用车请选择返回日期。");
        LocalDate limit = last(now.toLocalDate());
        valid(!end.toLocalDate().isAfter(limit), "当前可预约至 " + limit + "，出发和返回均须在周期内。");
    }
}
