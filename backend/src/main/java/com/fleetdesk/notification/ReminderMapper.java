package com.fleetdesk.notification;

import com.fleetdesk.booking.ReminderSchedule;
import org.apache.ibatis.annotations.*;
import java.time.LocalDateTime;

@Mapper
interface ReminderMapper extends ReminderSchedule {
    @Insert("""
        INSERT INTO reminder(booking_id,rev,phase,due_at)
        SELECT id, rev, 'soon', TIMESTAMPADD(MINUTE, -#{lead},end_at)
          FROM booking WHERE state='out' AND (#{id}=0 OR id=#{id})
        ON DUPLICATE KEY UPDATE due_at=TIMESTAMPADD(MINUTE,-#{lead},end_at),
                                status='pending',published=NULL
        """)
    void scheduleLead(long id, int lead);

    @Insert("""
        INSERT INTO reminder(booking_id,rev,phase,due_at)
        VALUES(#{id},#{rev},'due',#{end}), (#{id},#{rev},'overdue',TIMESTAMPADD(MINUTE,1,#{end}))
        """)
    void scheduleDeadline(long id, int rev, LocalDateTime end);
    @Update("UPDATE reminder SET status='cancelled' WHERE booking_id=#{id} AND status='pending'")
    void stop(long id);
    int publish(LocalDateTime now);
}
