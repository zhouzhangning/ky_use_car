package com.fleetdesk.notification;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
interface DingQueue {
    record Item(long id, long bookingId, String kind, String receiver, LocalDateTime endAt,
                int attempts, Long taskId, boolean relevant) {}

    @Insert("""
        INSERT INTO ding_delivery(booking_id,rev,kind,uid)
        SELECT b.id,b.rev,#{kind},m.uid FROM booking b
          JOIN member m ON m.enabled=1 AND
             (CASE WHEN #{hr} THEN m.hr=1 ELSE m.uid=b.uid END)
          JOIN ding_member d ON m.uid=d.uid
         WHERE b.id=#{id}
        ON DUPLICATE KEY UPDATE id=ding_delivery.id
        """)
    void enqueue(long id,String kind,boolean hr);

    @Insert("""
        INSERT INTO ding_delivery(booking_id,rev,kind,uid)
        SELECT r.booking_id,r.rev,r.phase,m.uid FROM booking b
          JOIN reminder r ON r.booking_id=b.id AND r.rev=b.rev
          JOIN member m ON m.enabled=1 AND (m.uid=b.uid OR (r.phase='overdue' AND m.hr=1))
          JOIN ding_member d ON d.uid=m.uid
         WHERE b.state='out' AND r.status='published' AND r.published>=#{since}
           AND ((r.phase='soon' AND b.end_at>#{now}) OR (r.phase='due' AND b.end_at=#{now})
             OR (r.phase='overdue' AND b.end_at<#{now}))
        ON DUPLICATE KEY UPDATE id=ding_delivery.id
        """)
    void enqueueReminders(LocalDateTime now,LocalDateTime since);

    @Select("""
        SELECT id FROM ding_delivery WHERE state IN ('ready','accepted','retry')
          AND next_at<=NOW() ORDER BY next_at,id LIMIT 12
        """)
    List<Long> due();

    @Update("""
        UPDATE ding_delivery SET state='sending',next_at=DATE_ADD(NOW(),INTERVAL 3 MINUTE)
        WHERE id=#{id} AND state IN ('ready','accepted','retry') AND next_at<=NOW()
        """)
    int claim(long id);

    @Select("""
        SELECT q.id,q.booking_id,q.kind,d.ding_uid AS receiver,b.end_at,q.attempts,q.task_id,
            (m.enabled=1 AND q.rev=b.rev AND q.created>=DATE_SUB(NOW(),INTERVAL 24 HOUR)
            AND CASE WHEN q.kind IN ('apply','return') THEN m.hr=1
                     WHEN q.kind='overdue' THEN m.hr=1 OR m.uid=b.uid
                     ELSE m.uid=b.uid END
            AND CASE WHEN q.kind IN ('apply','assign','swap','move') THEN b.end_at>#{now}
                     WHEN q.kind='soon' THEN b.state='out' AND b.end_at>#{now}
                       AND EXISTS (SELECT 1 FROM reminder r WHERE r.booking_id=b.id AND r.rev=b.rev
                                    AND r.phase='soon' AND r.status='published' AND r.due_at<=#{now})
                     WHEN q.kind='due' THEN b.state='out' AND b.end_at=#{now}
                     WHEN q.kind='overdue' THEN b.state='out' AND b.end_at<#{now}
                     ELSE TRUE END) AS relevant
        FROM ding_delivery q JOIN booking b ON b.id=q.booking_id
            JOIN member m ON m.uid=q.uid JOIN ding_member d ON q.uid=d.uid
        WHERE q.id=#{id}
        """)
    Item inspect(long id,LocalDateTime now);

    @Update("""
        UPDATE ding_delivery SET state=#{state},task_id=#{task},attempts=attempts+1,
           next_at=TIMESTAMPADD(SECOND,#{delay},NOW()) WHERE id=#{id} AND state='sending'
        """)
    void finish(long id,String state,Long task,int delay);

    @Update("""
        UPDATE ding_delivery SET state='unknown' WHERE state='sending' AND next_at<NOW()
        """)
    void expireStalled();
}
