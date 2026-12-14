package com.fleetdesk.booking;

import java.time.LocalDateTime;

public record Event(long seq, LocalDateTime happened, String actor, String action, Long trip, String detail) {}
