package com.fleetdesk.notification;

import com.fleetdesk.booking.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.*;

@Component
public class ReminderJob {
    private final BookingAccess bookings;
    private final ReminderMapper reminders;
    public ReminderJob(BookingAccess bookings, ReminderMapper reminders) {
        this.bookings = bookings;
        this.reminders = reminders;
    }

    @Scheduled(initialDelay=1500, fixedDelay=15000)
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public void publish() {
        Policy policy = bookings.sharePolicy();
        if (policy != null) reminders.publish(policy.now());
    }
}
