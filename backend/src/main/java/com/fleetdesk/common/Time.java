package com.fleetdesk.common;

import java.time.*;
import java.time.format.*;
import java.time.temporal.ChronoUnit;

public final class Time {
    private Time() {}
    public static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter MINUTE = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm")
        .withResolverStyle(ResolverStyle.STRICT);

    public static LocalDateTime now() {
        return LocalDateTime.now(ZONE).truncatedTo(ChronoUnit.MINUTES);
    }
    public static String fmt(LocalDateTime t) {
        return t == null ? null : t.format(MINUTE);
    }
    public static LocalDateTime parse(String s) {
        try {
            LocalDateTime t = LocalDateTime.parse(s, MINUTE);
            Fault.valid(t.getYear() >= 2000 && t.getYear() <= 9998, "日期超出范围。");
            return t;
        } catch (DateTimeException ex) {
            throw new Fault(400, "请选择有效的日期和时间。");
        }
    }
}
