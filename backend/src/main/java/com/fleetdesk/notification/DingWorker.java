package com.fleetdesk.notification;

import com.fleetdesk.booking.BookingChanged;
import com.fleetdesk.booking.BookingAccess;
import com.fleetdesk.common.Time;
import com.fleetdesk.dingtalk.*;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import java.util.*;

@Component
public class DingWorker {
    private static final Map<String,String> LABEL = Map.ofEntries(
        Map.entry("apply","新申请待派车"), Map.entry("assign","已安排车辆"),
        Map.entry("swap","已改派车辆"), Map.entry("decline","申请已驳回"),
        Map.entry("move","预约时间有变更"), Map.entry("cancel","申请已取消"),
        Map.entry("return","已提交还车，待验收"), Map.entry("accept","还车验收通过"),
        Map.entry("reject","还车已退回，请核对钥匙交接"), Map.entry("soon","即将到还车时间"),
        Map.entry("due","已到还车时间"), Map.entry("overdue","超时未还"));
    private final DingSettings settings;
    private final DingClient client;
    private final DingQueue queue;
    private final BookingAccess bookings;

    public DingWorker(DingSettings settings,DingClient client,DingQueue queue, BookingAccess bookings) {
        this.bookings=bookings;
        this.settings=settings; this.client=client; this.queue=queue;
    }

    /** Only enqueue locally in the same transaction. HTTP is handled after commit. */
    @EventListener
    public void changed(BookingChanged event) {
        if (settings.notifyEnabled() && LABEL.containsKey(event.action()))
            queue.enqueue(event.id(),event.action(),Set.of("apply","return").contains(event.action()));
    }

    @Scheduled(initialDelay=2500,fixedDelay=5000)
    public void drain() {
        if (!settings.notifyEnabled()) return;
        var now=bookings.policy().now();
        queue.expireStalled();
        queue.enqueueReminders(now,now.minusHours(24));
        for (long id:queue.due()) {
            if (queue.claim(id)!=1) continue;
            DingQueue.Item item=queue.inspect(id,bookings.policy().now());
            if (item==null || (item.taskId()==null && !item.relevant())) {
                queue.finish(id,"skipped",null,0);
                continue;
            }
            var outcome=item.taskId()==null ? client.send(item.receiver(),message(item))
                : client.receipt(item.receiver(),item.taskId());
            String state=outcome.state();
            if (state.equals("retry") && item.attempts()>=2) state="failed";
            if (state.equals("accepted") && item.attempts()>=3) state="unknown";
            queue.finish(id,state,outcome.task(),item.attempts()==0 ? 20 : 90);
        }
    }

    String message(DingQueue.Item i) {
        String deadline=Set.of("assign","swap","soon","due","overdue").contains(i.kind())
            ? "，应还时间 "+Time.fmt(i.endAt()).replace('T',' ') : "";
        return (settings.publicClient().test() ? "【测试】" : "") + "公务用车 YC%05d ".formatted(i.bookingId())
            + LABEL.get(i.kind()) + deadline + "。请在钉钉工作台打开公务用车查看。";
    }
}
