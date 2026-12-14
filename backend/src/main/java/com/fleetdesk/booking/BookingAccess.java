package com.fleetdesk.booking;

import com.fleetdesk.identity.Actor;
import java.time.LocalDateTime;
import java.util.List;

/** Public query and audit surface. Reservation and custody mutations stay in booking. */
public interface BookingAccess {
    Policy policy();
    Policy sharePolicy();
    Trip find(long id);
    List<Car> cars();
    void audit(LocalDateTime now, Actor who, String action, Long trip, Long car, String detail);
}
