package com.fleetdesk.booking;

import java.time.LocalDateTime;
import java.util.List;

public final class Incident {
    public static final List<String> KINDS = List.of("交通事故","车辆故障","维修保养","其他异常");
    public long id, car;
    public String plate, kind, detail, reporter, resolver, resolution;
    public LocalDateTime opened, closed;
}
