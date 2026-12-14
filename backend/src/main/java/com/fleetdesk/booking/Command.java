package com.fleetdesk.booking;

import com.fleetdesk.common.Digest;
import java.util.*;
import static com.fleetdesk.common.Fault.valid;

/** A strict command boundary: user identity, status, and event times never come from JSON. */
public final class Command {
    private final Map<String,Object> data;
    public final String token, action;
    public final String fingerprint;

    public Command(Map<String,Object> data) {
        this.data = data;
        token = text("token",100);
        valid(token.matches("[a-zA-Z0-9._-]+"), "提交标识无效。");
        action = text("action",24);
        Set<String> fields = switch (action) {
            case "apply" -> "now".equals(data.get("start")) && data.containsKey("durationMinutes")
                ? Set.of("start","durationMinutes","purpose") : Set.of("start","end","purpose");
            case "policy" -> Set.of("rev","lead","horizon");
            case "advance" -> Set.of("minutes");
            case "add" -> Set.of("plate");
            case "issue" -> Set.of("car","kind","detail");
            case "resolve" -> Set.of("id","note");
            case "move" -> Set.of("id","rev","start","end");
            case "assign","swap" -> Set.of("id","rev","car");
            case "cancel","decline","reject" -> Set.of("id","rev","note");
            case "pickup","return","accept" -> Set.of("id","rev");
            default -> throw new com.fleetdesk.common.Fault(400,"未知业务操作。");
        };
        valid(data.size() == fields.size()+2 && data.keySet().containsAll(fields), "字段缺失或含无关字段。");
        StringBuilder normalized = new StringBuilder();
        new TreeMap<>(data).forEach((key, value) -> {
            valid(value instanceof String || value instanceof Integer || value instanceof Long, "参数类型无效。");
            normalized.append(key).append(value.getClass().getSimpleName()).append(value.toString().length())
                .append(':').append(value);
        });
        fingerprint = Digest.sha256(normalized.toString());
    }

    public String text(String key, int max) {
        Object v = data.get(key);
        valid(v instanceof String s && !s.isBlank() && s.length()<=max && !s.contains("\0"),"请检查填写内容及长度。");
        return v.toString().strip();
    }

    public boolean hasDuration() { return data.containsKey("durationMinutes"); }

    public int number(String key) {
        Object v = data.get(key);
        valid((v instanceof Integer || v instanceof Long) && ((Number)v).longValue()>0
            && ((Number)v).longValue()<=Integer.MAX_VALUE, "编号或数值无效。");
        return ((Number)v).intValue();
    }
}
