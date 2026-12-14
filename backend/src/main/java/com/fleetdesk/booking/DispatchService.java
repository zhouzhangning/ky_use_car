package com.fleetdesk.booking;

import com.fleetdesk.common.*;
import com.fleetdesk.identity.*;
import org.springframework.stereotype.Service;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.annotation.*;
import java.time.LocalDateTime;
import java.util.*;
import static com.fleetdesk.common.Fault.*;

@Service
public class DispatchService {
    private static final Set<String> SELF = Set.of("apply","issue","pickup","return","move","cancel");
    private static final Map<String,Set<String>> ALLOWED = Map.of(
        "assign", Set.of("pending"), "swap", Set.of("booked"), "decline", Set.of("pending"),
        "move", Set.of("pending","booked"), "cancel", Set.of("pending","booked"),
        "pickup", Set.of("booked"), "return", Set.of("out","late"),
        "accept", Set.of("returning"), "reject", Set.of("returning"));
    private final BookingMapper db;
    private final MemberLock members;
    private final Availability availability;
    private final ReminderSchedule reminders;
    private final ApplicationEventPublisher events;

    public DispatchService(BookingMapper db, MemberLock members, Availability availability, ReminderSchedule reminders,
        ApplicationEventPublisher events) {
        this.events=events;
        this.db=db;
        this.members=members;
        this.availability=availability;
        this.reminders=reminders;
    }

    private record Change(long id, Long trip, Long car, String note) {
        static Change trip(Trip t, String note) { return new Change(t.id,t.id,t.car,note); }
        static Change other(long id, Long car, String note) { return new Change(id,null,car,note); }
    }

    /** Lock order: shared policy (exclusive for rule changes), actor, cars in ascending order, booking. */
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public long execute(Actor who, Command cmd) {
        permit(who.hr() || SELF.contains(cmd.action));
        Policy policy = switch (cmd.action) {
            case "advance","policy" -> db.lockPolicy();
            default -> db.sharePolicy();
        };
        // Same user's requests serialize, including duplicate clicks with an identical token.
        permit(who.equals(members.lock(who.id())));
        var saved = db.receipt(who.id(),cmd.token);
        if (saved != null) {
            require(saved.fingerprint().equals(cmd.fingerprint),"提交标识已被不同内容使用。");
            return saved.resultId();
        }
        LocalDateTime now = policy.now();
        Change change = switch (cmd.action) {
            case "apply" -> apply(who,cmd,policy,now);
            case "policy" -> rules(cmd,policy);
            case "advance" -> advance(cmd,policy,now);
            case "add" -> add(cmd);
            case "issue" -> issue(who,cmd,now);
            case "resolve" -> resolve(who,cmd,now);
            default -> transition(who,cmd,policy);
        };
        db.audit(now,who,cmd.action,change.trip,change.car,change.note);
        db.remember(who.id(),cmd.token,cmd.fingerprint,change.id);
        if (change.trip!=null) events.publishEvent(new BookingChanged(change.trip,cmd.action));
        return change.id;
    }

    private Change apply(Actor who, Command c, Policy policy, LocalDateTime now) {
        Trip t = new Trip();
        t.uid=who.id(); t.person=who.name(); t.created=now;
        var window=BookingWindow.forApplication(c,policy,now);
        t.startAt=window.start();
        t.endAt=window.end();
        t.purpose=c.text("purpose",300);
        require(db.identical(t)==0,"已有完全相同的进行中申请。");
        db.insert(t);
        return Change.trip(t, t.startAt+" → "+t.endAt);
    }

    private Change rules(Command c, Policy policy) {
        String horizon=c.text("horizon",10);
        int lead=c.number("lead");
        valid(Policy.WINDOWS.contains(horizon) && Policy.LEADS.contains(lead),"申请周期或提醒时间无效。");
        require(db.setPolicy(horizon,lead,c.number("rev"))==1,"其他 HR 已修改规则，请刷新。");
        if (lead!=policy.leadMinutes()) reminders.scheduleLead(0,lead);
        return Change.other(1,null,policy.label()+" → "+db.policy().label()+"，提前 "+lead+" 分钟");
    }

    private Change advance(Command c, Policy policy, LocalDateTime now) {
        permit("demo".equals(policy.mode()));
        int minutes=c.number("minutes");
        valid(minutes<=1440,"每次最多推进一天。");
        LocalDateTime next=now.plusMinutes(minutes);
        db.advance(next);
        reminders.publish(next);
        return Change.other(1,null,Time.fmt(next));
    }

    private Change add(Command c) {
        String plate=c.text("plate",24).toUpperCase(Locale.ROOT);
        valid(plate.length()<=24 && plate.matches("[\\p{L}\\p{N}·.-]+"),"请填写有效车牌。");
        db.addCar(plate);
        long car=db.carId(plate);
        return Change.other(car,car,plate);
    }

    private Change issue(Actor who, Command c, LocalDateTime now) {
        Incident i=new Incident();
        i.car=c.number("car");
        require(db.lockCar(i.car)!=null,"未找到该车。");
        i.kind=c.text("kind",24);
        valid(Incident.KINDS.contains(i.kind),"异常类别无效。");
        i.detail=c.text("detail",500);
        i.opened=now; i.reporter=who.name();
        db.open(i);
        return Change.other(i.id,i.car,i.kind+" · "+i.detail);
    }

    private Change resolve(Actor who, Command c, LocalDateTime now) {
        Incident i=db.issue(c.number("id"));
        require(i!=null && db.lockCar(i.car)!=null,"异常记录不存在。");
        String note=c.text("note",500);
        require(db.resolve(i.id,now,who.name(),note)==1,"该异常已被处理。");
        return Change.other(i.id,i.car,note);
    }

    private Change transition(Actor who, Command c, Policy p) {
        Trip snapshot=db.find(c.number("id"));
        permit(snapshot!=null && (who.hr() || who.id().equals(snapshot.uid)));
        boolean assigning=c.action.equals("assign") || c.action.equals("swap");
        Long target=assigning ? Long.valueOf(c.number("car")) : snapshot.car;
        SortedMap<Long,Car> cars=new TreeMap<>();
        if (target!=null) cars.put(target,null);
        if (snapshot.car!=null) cars.put(snapshot.car,null);
        for (long car : cars.keySet()) {
            Car locked=db.lockCar(car);
            require(locked!=null,"车辆不存在。");
            cars.put(car,locked);
        }
        Trip t=db.lockTrip(snapshot.id);
        require(t!=null && t.rev==c.number("rev") && Objects.equals(t.car,snapshot.car),
            "单据已由其他人变更，请刷新核对。");
        LocalDateTime now=p.now();
        require(ALLOWED.get(c.action).contains(t.stage(now)),"状态已变更或预约已过期。");
        String detail="";
        switch (c.action) {
            case "assign","swap" -> {
                require(!target.equals(t.car),"请选择另一辆车。");
                detail=(t.car==null ? "" : cars.get(t.car).plate()+" → ")+cars.get(target).plate();
                t.car=target;
                checkAvailable(t,now,false);
                t.manager=who.name(); t.assigned=now; t.state="booked";
            }
            case "move" -> {
                permit(who.hr() || "pending".equals(t.state));
                detail=t.startAt+" → "+t.endAt;
                t.startAt=Time.parse(c.text("start",16));
                t.endAt=Time.parse(c.text("end",16));
                p.validate(t.startAt,t.endAt,now);
                if (t.car!=null) checkAvailable(t,now,false);
                detail+=" 改为 "+t.startAt+" → "+t.endAt;
            }
            case "decline","cancel" -> {
                t.note=detail=c.text("note",300);
                t.state=c.action.equals("cancel") ? "cancelled" : "declined";
                if (t.state.equals("declined")) { t.manager=who.name(); t.assigned=now; }
            }
            case "pickup" -> {
                permit(who.id().equals(t.uid));
                require(!now.isBefore(t.startAt) && now.isBefore(t.endAt),"请在预约时段内领到钥匙后再确认。");
                checkAvailable(t,now,true);
                db.take(t);
                t.picked=now; t.state="out";
            }
            case "return" -> {
                permit(who.id().equals(t.uid));
                require(!now.isBefore(t.picked),"时间异常，请核实取车时间。");
                t.finished=now; t.state="returning"; t.note="";
                reminders.stop(t.id);
            }
            case "reject" -> {
                t.note=detail=c.text("note",300);
                t.finished=null; t.state="out";
            }
            case "accept" -> {
                require(!now.isBefore(t.finished) && db.release(t)==1,"钥匙交接记录异常。");
                t.checked=now; t.validator=who.name(); t.state="done";
            }
            default -> throw new Fault(400,"不支持的操作。");
        }
        require(db.update(t)==1,"单据已更新，请刷新。");
        if (t.state.equals("out")) {
            reminders.scheduleLead(t.id,p.leadMinutes());
            reminders.scheduleDeadline(t.id,t.rev+1,t.endAt);
        }
        return Change.trip(t,detail);
    }

    private void checkAvailable(Trip trip, LocalDateTime now, boolean pickup) {
        String reason=availability.reason(trip.car,trip,now,pickup,true);
        require(reason.isEmpty(), reason+"，原单保持不变。");
    }
}
