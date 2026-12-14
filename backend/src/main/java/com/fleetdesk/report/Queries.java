package com.fleetdesk.report;

import com.fleetdesk.booking.*;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
public interface Queries {
    List<Trip> timeline(LocalDateTime now, LocalDateTime from, LocalDateTime until);
    List<Trip> mine(String uid, LocalDateTime now);
    List<Trip> filtered(Filter f);
    List<Incident> incidents(LocalDateTime from, LocalDateTime until);
    List<Trip> alerts(String uid, LocalDateTime threshold);
    @Select("SELECT b.*,v.plate FROM booking b LEFT JOIN vehicle v ON v.id=b.car WHERE b.id=#{id}")
    Trip trip(long id);
    @Select("SELECT seq,happened,actor,action,trip,detail FROM audit_event WHERE trip=#{id} ORDER BY seq")
    List<Event> history(long id);
    @Select("SELECT seq,happened,actor,action,trip,detail FROM audit_event ORDER BY seq DESC LIMIT 10")
    List<Event> recent();
    @Select("SELECT COALESCE(MAX(seq),0) FROM audit_event")
    long revision();
}
