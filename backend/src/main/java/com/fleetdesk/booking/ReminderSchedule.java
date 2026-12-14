package com.fleetdesk.booking;

import java.time.LocalDateTime;

/** Implemented by notification, using the same transaction as the booking change. */
public interface ReminderSchedule {
    void scheduleLead(long id, int lead);
    void scheduleDeadline(long id, int rev, LocalDateTime end);
    void stop(long id);
    int publish(LocalDateTime now);
}
