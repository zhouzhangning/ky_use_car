package com.fleetdesk.dingtalk;

import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.io.IOException;
import org.springframework.context.annotation.*;
import org.springframework.stereotype.Component;
import tools.jackson.databind.*;

@Component
@Primary
@Profile("local-contract")
public final class SimulatedDing implements DingTransport {
    @Override public boolean simulated() { return true; }
    private final ObjectMapper mapper=new ObjectMapper();
    private final Path spool=Path.of("test-messages.jsonl");
    private final Map<Long,JsonNode> jobs=new ConcurrentHashMap<>();
    private final Set<String> consumed=ConcurrentHashMap.newKeySet();
    private long lastId;

    // Keep the exact sent text and its simulated receipt across launcher restarts.
    public SimulatedDing() throws IOException {
        if (!Files.exists(spool)) return;
        try (var rows=Files.lines(spool)) {
            for (var it=rows.iterator();it.hasNext();) {
                jobs.put(++lastId,mapper.readTree(it.next()));
            }
        }
    }

    private synchronized long append(Map<String,Object> body) throws IOException {
        String json=mapper.writeValueAsString(body);
        Files.writeString(spool,json+"\n",StandardOpenOption.CREATE,StandardOpenOption.APPEND);
        jobs.put(++lastId,mapper.readTree(json));
        return lastId;
    }

    public String sentText(long task,String receiver) {
        var record=jobs.get(task);
        if (record==null || !receiver.equals(record.path("userid_list").asString(""))) return null;
        return record.path("msg").path("text").path("content").asString("");
    }

    public JsonNode post(String path,String token,Map<String,Object> body) throws Exception {
        if (path.equals("/v1.0/oauth2/accessToken")) {
            if (!"unit-test-client".equals(body.get("appKey")) || !"local-placeholder-for-testing".equals(body.get("appSecret")))
                throw new IllegalStateException();
            return mapper.valueToTree(Map.of("accessToken","synthetic-token","expireIn",7200));
        }
        if (!"synthetic-token".equals(token)) throw new IllegalStateException();
        if (path.equals("/topapi/v2/user/getuserinfo")) {
            String code=body.get("code").toString();
            if (!code.matches("fake-[a-zA-Z0-9]+-[a-zA-Z0-9]+") || !consumed.add(code)) return mapper.valueToTree(Map.of("errcode",40029));
            return mapper.valueToTree(Map.of("errcode",0,"result",Map.of("userid",code.split("-")[1])));
        }
        if (!Long.valueOf(87311).equals(body.get("agent_id"))) throw new IllegalStateException();
        if (path.endsWith("/asyncsend_v2")) {
            String to=body.get("userid_list").toString();
            if (!Boolean.FALSE.equals(body.get("to_all_user")) || to.contains(",")) throw new IllegalArgumentException();
            return mapper.valueToTree(Map.of("errcode",0,"task_id",append(body)));
        }
        if (!path.endsWith("/getsendresult")) throw new IllegalArgumentException();
        var record=jobs.get(body.get("task_id"));
        if (record==null) return mapper.valueToTree(Map.of("errcode",1));
        return mapper.valueToTree(Map.of("errcode",0,"send_result",
            Map.of("unread_user_id_list",List.of(record.path("userid_list").asString("")))));
    }
}
