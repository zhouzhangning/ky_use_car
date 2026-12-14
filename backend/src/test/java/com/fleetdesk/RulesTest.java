package com.fleetdesk;

import com.fleetdesk.booking.*;
import com.fleetdesk.common.*;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class RulesTest {
    final LocalDate day=LocalDate.of(2030,3,10);
    final Policy p=new Policy("production",null,"15",30,1);

    @Test void includesTodayAndEnforcesEnd() {
        assertEquals(day.plusDays(14),p.last(day));
        LocalDateTime now=day.atTime(10,0);
        p.validate(now,p.last(day).atTime(23,59),now);
        assertThrows(Fault.class,()->p.validate(now,p.last(day).plusDays(1).atStartOfDay(),now));
        assertThrows(Fault.class,()->p.validate(now.minusMinutes(1),now.plusMinutes(1),now));
    }
    @Test void calendarMonthAtBoundary() {
        Policy month=new Policy("production",null,"month",30,1);
        for (String pair:List.of("2032-01-31/2032-02-29","2031-01-31/2031-02-28",
            "2031-12-15/2032-01-14","2030-03-01/2030-03-31","2030-01-28/2030-02-27")) {
            assertEquals(LocalDate.parse(pair.substring(11)),month.last(LocalDate.parse(pair.substring(0,10))));
        }
    }
    @Test void dueAndLateAreDistinct() {
        Trip t=new Trip();t.endAt=day.atTime(12,0);t.state="booked";
        assertEquals("expired",t.stage(t.endAt));
        t.state="out";t.picked=t.endAt.minusHours(1);
        assertEquals("out",t.stage(t.endAt));assertEquals("late",t.stage(t.endAt.plusMinutes(1)));
        t.finished=t.endAt.plusMinutes(5);
        assertEquals(5L,t.delay(t.endAt.plusDays(1)).longValue());
    }
    @Test void noClientSuppliedIdentityOrExtraFields() {
        assertThrows(Fault.class,()->new Command(Map.of("action","pickup","token","x","id",1,"rev",2,"uid","a")));
        assertThrows(Fault.class,()->new Command(Map.of("action","return","token","x","id",1,"rev",2,"km",12)));
        assertThrows(Fault.class,()->Time.parse("2031-02-29T09:00"));
    }
}
