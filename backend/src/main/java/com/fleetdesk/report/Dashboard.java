package com.fleetdesk.report;

import com.fleetdesk.booking.*;
import com.fleetdesk.identity.Actor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import static com.fleetdesk.common.Fault.*;
import static com.fleetdesk.common.Time.fmt;

@Service
@Transactional(readOnly=true)
public class Dashboard {
    private final Queries queries;
    private final BookingAccess db;
    private final Availability availability;
    public Dashboard(Queries queries, BookingAccess db, Availability availability) {
        this.queries=queries; this.db=db; this.availability=availability;
    }

    public record Slot(String start, String end, String state, Long id, String person) {}
    public static final class Vehicle {
        public final long id;
        public final String plate;
        public String status="在库";
        public final List<String> alerts=new ArrayList<>();
        public final List<Slot> slots=new ArrayList<>();

        Vehicle(Car car) { id=car.id(); plate=car.plate(); }

        private void add(Trip trip, Actor who, LocalDateTime now, LocalDateTime from, LocalDateTime until) {
            String state=trip.stage(now);
            if (Set.of("out","late","returning").contains(state)) status=Trip.LABELS.get(state);
            if ("booked".equals(state) && !trip.startAt.isAfter(now) && status.equals("在库")) status="待取车";
            LocalDateTime start=trip.picked==null?trip.startAt:trip.picked;
            LocalDateTime end=effectiveEnd(trip,now);
            if (!start.isBefore(until) || !end.isAfter(from)) return;
            boolean visible=who.hr() || trip.uid.equals(who.id());
            String person=who.hr()?trip.person:visible?"我":null;
            slots.add(new Slot(fmt(start.isBefore(from)?from:start), fmt(end.isAfter(until)?until:end),
                state,visible?trip.id:null,person));
        }
    }

    private static LocalDateTime effectiveEnd(Trip t, LocalDateTime now) {
        if (t.finished!=null) return t.finished;
        return t.state.equals("out") && now.isAfter(t.endAt) ? now : t.endAt;
    }

    public record Alert(long id, int rev, String phase, String end, long minutes, String plate,
                        boolean mine, String person) {}

    public List<Alert> alerts(Actor actor) {
        Policy p=db.policy();
        return alerts(actor,p,p.now());
    }

    private List<Alert> alerts(Actor actor, Policy p, LocalDateTime now) {
        return queries.alerts(actor.hr()?null:actor.id(),now.plusMinutes(p.leadMinutes())).stream().map(t -> {
            long left=ChronoUnit.MINUTES.between(now,t.endAt);
            return new Alert(t.id,t.rev,left>0?"soon":left==0?"due":"overdue",fmt(t.endAt),left,t.plate,
                t.uid.equals(actor.id()),actor.hr()?t.person:null);
        }).toList();
    }

    public Map<String,Object> board(Actor user, String day) {
        Policy p=db.policy();
        LocalDateTime now=p.now();
        LocalDate today=now.toLocalDate();
        LocalDate date=day.isBlank()?today:LocalDate.parse(day);
        LocalDateTime from=date.atStartOfDay(),until=from.plusDays(1);
        Map<String,Object> result=new LinkedHashMap<>();
        result.put("user",user);
        result.put("now",fmt(now)); result.put("day",date.toString());
        result.put("revision",queries.revision());
        result.put("kinds",Incident.KINDS); result.put("labels",Trip.LABELS);
        result.put("policy",Map.of("horizon",p.horizon(),"lead",p.leadMinutes(),"rev",p.rev(),
            "label",p.label(),"first",today.toString(),"last",p.last(today).toString()));
        result.put("reminders",alerts(user,p,now));
        Map<Long,Vehicle> vehicles=new LinkedHashMap<>();
        for (Car car : db.cars()) vehicles.put(car.id(),new Vehicle(car));
        List<Incident> incidents=queries.incidents(null,null);
        for (Incident incident : incidents) {
            if (incident.closed==null) {
                Vehicle v=vehicles.get(incident.car);
                v.alerts.add(incident.kind);
                v.status="停用";
            }
        }
        List<TripView> active=new ArrayList<>();
        for (Trip row : queries.timeline(now,from,until)) {
            if (user.hr() && !row.state.equals("done")) active.add(TripView.of(row,now));
            if (row.car!=null) vehicles.get(row.car).add(row,user,now,from,until);
        }
        result.put("cars",vehicles.values());
        result.put("mine",queries.mine(user.id(),now).stream().map(row->TripView.of(row,now)).toList());
        if (user.hr()) {
            result.put("active",active);
            result.put("issues",incidents); result.put("recent",queries.recent());
            result.put("windows",Policy.WINDOWS); result.put("leads",Policy.LEADS);
        }
        return result;
    }

    public record Choice(long id,String plate,String reason) {}
    public Map<String,Object> choices(long id) {
        LocalDateTime now=db.policy().now();
        Trip t=db.find(id);
        require(t!=null && Set.of("booked","pending").contains(t.stage(now)),"该申请已过期或变更。");
        var choices=db.cars().stream().map(car -> new Choice(car.id(),car.plate(),
            Objects.equals(t.car,car.id())?"当前车辆":availability.reason(car.id(),t,now,false,false))).toList();
        return Map.of("cars",choices,"trip",TripView.of(t,now));
    }

    public Map<String,Object> history(long id) {
        Trip t=queries.trip(id);
        require(t!=null,"未找到该申请。");
        return Map.of("trip",TripView.of(t,db.policy().now()),"events",queries.history(id));
    }

    public record Day(String day,int trips,int pending,int paused) {}
    public Map<String,Object> month(String month) {
        LocalDateTime now=db.policy().now();
        LocalDate first=YearMonth.parse(month).atDay(1);
        LocalDateTime from=first.atStartOfDay(),until=from.plusMonths(1);
        List<Trip> trips=queries.timeline(now,from,until);
        List<Incident> issues=queries.incidents(from,until);
        List<Day> days=new ArrayList<>();
        for (LocalDate day=first;day.isBefore(first.plusMonths(1));day=day.plusDays(1)) {
            LocalDateTime a=day.atStartOfDay(),b=a.plusDays(1);
            int assigned=0,pending=0;
            for (Trip t:trips) {
                LocalDateTime start=t.picked==null?t.startAt:t.picked;
                if (start.isBefore(b) && effectiveEnd(t,now).isAfter(a)) {
                    if ("pending".equals(t.state)) pending++; else assigned++;
                }
            }
            long paused=issues.stream().filter(i->i.opened.isBefore(b) && (i.closed==null || i.closed.isAfter(a)))
                .map(i->i.car).distinct().count();
            days.add(new Day(day.toString(),assigned,pending,(int)paused));
        }
        return Map.of("days",days,"offset",first.getDayOfWeek().getValue()-1);
    }
}
