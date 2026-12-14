package com.fleetdesk.report;

import com.fleetdesk.booking.Trip;
import com.fleetdesk.common.Fault;
import java.time.*;
import java.util.Map;

public record Filter(LocalDateTime from, LocalDateTime until, Long car, String state,
                     String search, int page, LocalDateTime now) {
    static Filter parse(Map<String,String> params, LocalDateTime now) {
        String start=params.getOrDefault("from",""), end=params.getOrDefault("to","");
        LocalDateTime from=start.isBlank()?null:LocalDate.parse(start).atStartOfDay();
        LocalDateTime until=end.isBlank()?null:LocalDate.parse(end).plusDays(1).atStartOfDay();
        Fault.valid(from==null || until==null || from.isBefore(until),"结束日期不能早于开始日期。");
        String state=params.getOrDefault("state","");
        Fault.valid(state.isBlank() || Trip.LABELS.containsKey(state),"状态无效。");
        String search=params.getOrDefault("search","").strip();
        Fault.valid(search.length()<=300,"搜索内容过长。");
        String car=params.getOrDefault("car","");
        int page=Math.max(1,Integer.parseInt(params.getOrDefault("page","1")));
        return new Filter(from,until,car.isEmpty()?null:Long.valueOf(car),state,search,page,now);
    }
}
