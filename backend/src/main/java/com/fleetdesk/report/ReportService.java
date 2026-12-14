package com.fleetdesk.report;

import com.fleetdesk.booking.BookingAccess;
import com.fleetdesk.common.*;
import com.fleetdesk.identity.Actor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.*;

@Service
public class ReportService {
    public record Summary(String vehicle,int count,int completed,int late) {}
    public record Report(int total,int page,int pages,int late,List<TripView> rows,
                         Map<String,Integer> counts,List<Summary> summary,String signature) {}
    private final Queries queries;
    private final BookingAccess db;

    public ReportService(Queries queries, BookingAccess db) { this.queries=queries; this.db=db; }

    @Transactional(readOnly=true)
    public Report run(Actor actor, Map<String,String> params, boolean full) {
        Fault.permit(actor.hr());
        var now=db.policy().now();
        Filter f=Filter.parse(params,now);
        List<TripView> rows=queries.filtered(f).stream().map(r->TripView.of(r,now)).toList();
        Map<String,Integer> counts=new LinkedHashMap<>();
        Map<String,int[]> stats=new LinkedHashMap<>();
        StringBuilder key=new StringBuilder();
        int late=0;
        for (TripView row:rows) {
            counts.merge(row.state(),1,Integer::sum);
            String car=Objects.requireNonNullElse(row.plate(),"未派车");
            int[] entry=stats.computeIfAbsent(car,k->new int[3]);
            entry[0]++;
            if (row.state().equals("done")) entry[1]++;
            if (row.delay()!=null && row.delay()>0) { entry[2]++; late++; }
            key.append(row.id()).append('/').append(row.rev()).append('/')
                .append(row.state()).append('/').append(row.delay()).append(';');
        }
        String signature=Digest.sha256(key.toString());
        if (full) Fault.require(signature.equals(params.get("signature")),"结果已变化，请重新筛选后导出。");
        List<Summary> summary=new ArrayList<>();
        stats.forEach((k,v)->summary.add(new Summary(k,v[0],v[1],v[2])));
        int pages=Math.max(1,(rows.size()+24)/25),page=Math.min(f.page(),pages);
        return new Report(rows.size(),page,pages,late,
            full?rows:rows.subList((page-1)*25,Math.min(page*25,rows.size())),counts,summary,signature);
    }

    @Transactional
    public void recordExport(Actor actor, Report report, String format) {
        db.audit(db.policy().now(),actor,"export",null,null,
            format+" · "+report.total()+" 单 · "+report.signature().substring(0,12));
    }
}
