package com.fleetdesk.booking;

import com.fleetdesk.identity.Actor;
import org.apache.ibatis.annotations.*;
import java.time.LocalDateTime;
import java.util.List;

@Mapper
interface BookingMapper extends BookingAccess {
    String POLICY = "SELECT mode,demo_time,horizon,lead_minutes,rev FROM fleet_policy WHERE id=1";
    @Select(POLICY) Policy policy();
    @Select(POLICY + " FOR SHARE") Policy sharePolicy();
    @Select(POLICY + " FOR UPDATE") Policy lockPolicy();
    @Update("UPDATE fleet_policy SET horizon=#{horizon},lead_minutes=#{lead},rev=rev+1 WHERE id=1 AND rev=#{rev}")
    int setPolicy(String horizon, int lead, int rev);
    @Update("UPDATE fleet_policy SET demo_time=#{time} WHERE mode='demo'") int advance(LocalDateTime time);

    record Receipt(String fingerprint, long resultId) {}
    @Select("SELECT fingerprint,result_id FROM request_key WHERE uid=#{uid} AND token=#{token}")
    Receipt receipt(String uid, String token);
    @Insert("INSERT INTO request_key(uid,token,fingerprint,result_id) VALUES(#{uid},#{token},#{fingerprint},#{result})")
    void remember(String uid, String token, String fingerprint, long result);
    @Insert("""
        INSERT INTO audit_event(happened,uid,actor,action,trip,car,detail)
        VALUES(#{now},#{who.id},#{who.name},#{action},#{trip},#{car},#{detail})
        """)
    void audit(LocalDateTime now, Actor who, String action, Long trip, Long car, String detail);

    @Select("SELECT id,plate FROM vehicle WHERE id=#{car} FOR UPDATE") Car lockCar(long car);
    @Select("SELECT id,plate FROM vehicle ORDER BY id") List<Car> cars();
    @Insert("INSERT INTO vehicle(plate) VALUES(#{plate})") void addCar(String plate);
    @Select("SELECT id FROM vehicle WHERE plate=#{plate}") long carId(String plate);
    @Select("SELECT COUNT(*) FROM incident WHERE car=#{car} AND closed IS NULL") int paused(long car);
    @Select("SELECT * FROM incident WHERE id=#{id}") Incident issue(long id);
    @Insert("""
        INSERT INTO incident(car,kind,detail,reporter,opened)
        VALUES(#{car},#{kind},#{detail},#{reporter},#{opened})
        """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    void open(Incident incident);
    @Update("""
        UPDATE incident SET closed=#{now},resolver=#{name},resolution=#{resolution}
        WHERE id=#{id} AND closed IS NULL
        """)
    int resolve(long id, LocalDateTime now, String name, String resolution);

    @Select("SELECT * FROM booking WHERE id=#{id}") Trip find(long id);
    @Select("SELECT * FROM booking WHERE id=#{id} FOR UPDATE") Trip lockTrip(long id);
    @Select("""
        SELECT COUNT(*) FROM booking WHERE uid=#{uid} AND state IN ('pending','booked','out','returning')
        AND start_at=#{startAt} AND end_at=#{endAt} AND purpose=#{purpose}
        """)
    int identical(Trip trip);
    @Insert("""
        INSERT INTO booking(uid,person,start_at,end_at,purpose,created)
        VALUES(#{uid},#{person},#{startAt},#{endAt},#{purpose},#{created})
        """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    void insert(Trip trip);
    int update(Trip trip);
    List<Trip> overlaps(long car, LocalDateTime start, LocalDateTime end, LocalDateTime now,
                        long skip, boolean pickup, boolean locking);

    @Insert("INSERT INTO vehicle_custody(car,booking_id) VALUES(#{car},#{id})") void take(Trip trip);
    @Delete("DELETE FROM vehicle_custody WHERE car=#{car} AND booking_id=#{id}") int release(Trip trip);
}
