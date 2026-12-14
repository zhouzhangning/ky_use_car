package com.fleetdesk.notification;

import com.fleetdesk.booking.*;
import com.fleetdesk.common.*;
import com.fleetdesk.identity.Actor;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.nio.charset.StandardCharsets;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class CalendarFile {
    private final BookingAccess db;
    public CalendarFile(BookingAccess db) { this.db=db; }

    private static String utc(LocalDateTime t) {
        return t.atZone(Time.ZONE).withZoneSameInstant(ZoneOffset.UTC)
            .format(DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'"));
    }

    @Transactional(readOnly=true)
    public byte[] download(Actor actor, long id) {
        Policy p=db.policy();
        LocalDateTime now=p.now();
        Trip t=db.find(id);
        Fault.permit(t!=null && actor.id().equals(t.uid) && t.state.equals("out") && t.endAt.isAfter(now));
        String key=Digest.sha256(t.id+"/"+t.created).substring(0,32);
        StringBuilder s=new StringBuilder("BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//FleetDesk//Car//ZH\nBEGIN:VEVENT\n");
        s.append("UID:").append(key).append("@fleetdesk.local\nDTSTAMP:").append(utc(now))
            .append("\nDTSTART:").append(utc(t.endAt)).append("\nDTEND:").append(utc(t.endAt.plusMinutes(5)))
            .append("\nSUMMARY:公务用车 · 还车时间\nTRANSP:TRANSPARENT\n");
        if (t.endAt.minusMinutes(p.leadMinutes()).isAfter(now)) {
            s.append("BEGIN:VALARM\nTRIGGER:-PT").append(p.leadMinutes())
                .append("M\nACTION:DISPLAY\nDESCRIPTION:即将到还车时间\nEND:VALARM\n");
        }
        s.append("BEGIN:VALARM\nTRIGGER:PT0S\nACTION:DISPLAY\nDESCRIPTION:已到还车时间\nEND:VALARM\nEND:VEVENT\nEND:VCALENDAR\n");
        return s.toString().replace("\n","\r\n").getBytes(StandardCharsets.UTF_8);
    }
}
