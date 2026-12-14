package com.fleetdesk.notification;

import com.fleetdesk.common.*;
import com.fleetdesk.identity.Actor;
import com.fleetdesk.dingtalk.SimulatedDing;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
@Profile("local-contract")
public class SimulationInbox {
    private final EnvironmentGuard env;
    private final JdbcTemplate db;
    private final SimulatedDing service;

    public SimulationInbox(EnvironmentGuard env, JdbcTemplate db, SimulatedDing service) {
        this.env=env; this.db=db; this.service=service;
    }

    @GetMapping("/api/v1/simulation/inbox")
    List<Map<String,Object>> inbox(@AuthenticationPrincipal Actor actor) {
        Fault.permit(env.demo());
        List<Map<String,Object>> messages=new ArrayList<>();
        db.query("""
            SELECT q.id,q.task_id,q.kind,m.ding_uid FROM ding_delivery q
            JOIN ding_member m ON q.uid=m.uid
            WHERE q.uid=? AND q.state IN ('accepted','unread','read')
            ORDER BY q.id DESC LIMIT 30
            """,row -> {
                var body=service.sentText(row.getLong("task_id"),row.getString("ding_uid"));
                if (body!=null) messages.add(Map.of("id",row.getLong("id"),"kind",row.getString("kind"),"body",body));
            },actor.id());
        return messages;
    }
}
