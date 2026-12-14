package com.fleetdesk.api;

import com.fleetdesk.booking.*;
import com.fleetdesk.common.Fault;
import com.fleetdesk.common.LockRetry;
import com.fleetdesk.identity.Actor;
import com.fleetdesk.notification.CalendarFile;
import com.fleetdesk.report.*;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import java.io.IOException;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class FleetApi {
    private final DispatchService dispatch;
    private final Dashboard dashboard;
    private final ReportService reports;
    private final CalendarFile calendar;

    public FleetApi(DispatchService dispatch, Dashboard dashboard, ReportService reports, CalendarFile calendar) {
        this.dispatch=dispatch; this.dashboard=dashboard; this.reports=reports; this.calendar=calendar;
    }

    @PostMapping(value="/commands",consumes=MediaType.APPLICATION_JSON_VALUE)
    Map<String,Long> command(@AuthenticationPrincipal Actor actor, @RequestBody Map<String,Object> body) {
        Command command = new Command(body);
        return Map.of("id", LockRetry.once(() -> dispatch.execute(actor, command)));
    }

    @GetMapping("/board")
    Map<String,Object> board(@AuthenticationPrincipal Actor actor,@RequestParam(defaultValue="") String day) {
        return dashboard.board(actor,day);
    }

    @GetMapping("/reminders")
    List<Dashboard.Alert> reminders(@AuthenticationPrincipal Actor actor) { return dashboard.alerts(actor); }

    @GetMapping("/return.ics")
    ResponseEntity<byte[]> ics(@AuthenticationPrincipal Actor actor,@RequestParam long id) {
        return file("fleet-return.ics","text/calendar;charset=UTF-8",calendar.download(actor,id));
    }

    @GetMapping("/hr/choices")
    Map<String,Object> choices(@RequestParam long id) { return dashboard.choices(id); }

    @GetMapping("/hr/month")
    Map<String,Object> month(@RequestParam String month) { return dashboard.month(month); }

    @GetMapping("/hr/history")
    Map<String,Object> history(@RequestParam long id) { return dashboard.history(id); }

    @GetMapping("/hr/report")
    ReportService.Report report(@AuthenticationPrincipal Actor actor,@RequestParam Map<String,String> params) {
        return reports.run(actor,params,false);
    }

    @GetMapping("/hr/export")
    ResponseEntity<byte[]> export(@AuthenticationPrincipal Actor actor,@RequestParam Map<String,String> params)
        throws IOException {
        String format=params.getOrDefault("format","xlsx");
        Fault.valid(Set.of("xlsx","csv").contains(format),"不支持的格式。");
        var report=reports.run(actor,params,true);
        boolean csv=format.equals("csv");
        byte[] data=csv?Workbook.csv(report):Workbook.excel(report);
        reports.recordExport(actor,report,format);
        return file("fleet."+format,csv?"text/csv;charset=UTF-8":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",data);
    }

    private ResponseEntity<byte[]> file(String filename,String mime,byte[] contents) {
        return ResponseEntity.ok().header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename="+filename)
            .contentType(MediaType.parseMediaType(mime)).body(contents);
    }
}
