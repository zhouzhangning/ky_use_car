package com.fleetdesk.booking;

import com.fleetdesk.common.Fault;
import java.time.LocalDateTime;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class BookingWindowTest {
    private final Policy policy = new Policy("production",null,"15",30,1);
    private final LocalDateTime now = LocalDateTime.of(2032,2,29,23,57);

    private Command request(String start, String field, Object value) {
        return new Command(Map.of("action","apply","token","same-request","purpose","现场调试",
            "start",start,field,value));
    }

    @Test void immediateUsesServerMinuteAndCrossesMidnight() {
        var cmd=request("now","durationMinutes",60);
        var actual=BookingWindow.forApplication(cmd,policy,now);
        assertEquals(now,actual.start());
        assertEquals(LocalDateTime.of(2032,3,1,0,57),actual.end());
        assertEquals(cmd.fingerprint,request("now","durationMinutes",60).fingerprint);
        assertNotEquals(cmd.fingerprint,request("now","durationMinutes",120).fingerprint);
    }

    @Test void fixedReturnAndExplicitAppointmentsNeverDrift() {
        var fixed=request("now","end","2032-03-01T00:10");
        assertEquals(now.plusMinutes(13),BookingWindow.forApplication(fixed,policy,now.plusMinutes(4)).end());
        assertThrows(Fault.class,()->BookingWindow.forApplication(fixed,policy,now.plusMinutes(13)));
        var scheduled=request("2032-03-01T00:00","end","2032-03-01T00:10");
        assertEquals(now.plusMinutes(3),BookingWindow.forApplication(scheduled,policy,now).start());
        assertThrows(Fault.class,()->BookingWindow.forApplication(scheduled,policy,now.plusMinutes(4)));
    }

    @Test void ambiguousAndOutOfPeriodInputsAreRejected() {
        for (int bad : new int[]{-1,0,15*1440,Integer.MAX_VALUE})
            assertThrows(Fault.class,()->BookingWindow.forApplication(request("now","durationMinutes",bad),policy,now));
        assertThrows(Fault.class,()->request("2032-03-01T00:00","durationMinutes",60));
        assertThrows(Fault.class,()->new Command(Map.of("action","apply","token","bad","purpose","测试",
            "start","now","durationMinutes",60,"end","2032-03-01T00:10")));
    }
}
