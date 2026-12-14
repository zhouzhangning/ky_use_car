package com.fleetdesk.dingtalk;

import com.fleetdesk.common.Fault;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import java.time.Instant;
import java.util.Map;
import java.util.Set;

@Component
public final class DingClient {
    private final DingSettings settings;
    private final DingTransport transport;
    private String cached;
    private Instant expires = Instant.MIN;

    public DingClient(DingSettings settings, DingTransport transport) {
        this.settings=settings;
        this.transport=transport;
    }

    private synchronized String token() throws Exception {
        if (!settings.active()) throw new IllegalStateException();
        if (Instant.now().isBefore(expires)) return cached;
        JsonNode result=transport.post("/v1.0/oauth2/accessToken",null,
            Map.of("appKey",settings.clientId(),"appSecret",settings.secret()));
        String value=result.path("accessToken").asString("");
        if (value.isBlank()) throw new IllegalStateException();
        cached=value;
        expires=Instant.now().plusSeconds(Math.max(0,result.path("expireIn").asLong(0)-180));
        return cached;
    }

    private JsonNode call(String path, Map<String,Object> body) throws Exception {
        String access=token();
        JsonNode result=transport.post("/topapi/"+path,access,body);
        if (Set.of(40014,42001).contains(result.path("errcode").asInt(-1))) {
            synchronized (this) {
                if (access.equals(cached)) expires=Instant.MIN;
            }
            result=transport.post("/topapi/"+path,token(),body);
        }
        return result;
    }

    public String identify(String corpId, String code) {
        Fault.permit(settings.active() && settings.corpId().equals(corpId));
        Fault.valid(code!=null && !code.isBlank() && code.length()<=512,"请重新打开钉钉工作台。");
        try {
            JsonNode reply=call("v2/user/getuserinfo",Map.of("code",code));
            JsonNode user=reply.path("result");
            String uid=user.path("userid").asString("");
            if (reply.path("errcode").asInt(-1)!=0 || uid.isBlank() ||
                !settings.corpId().equals(user.path("corpId").asString(settings.corpId())) ||
                !settings.corpId().equals(user.path("corp_id").asString(settings.corpId())))
                throw new Fault(401,"钉钉授权已失效，请重新登录。");
            return uid;
        } catch (Fault ex) {
            throw ex;
        } catch (Exception ex) {
            throw new Fault(503,"暂时无法验证钉钉身份，请稍后重试。");
        }
    }

    public record Outcome(String state, Long task) {}

    public void verifyApp() {
        try { token(); }
        catch(Exception ex) {
            String why=ex instanceof OfficialTransport.Upstream ? ex.getMessage() : ex.getClass().getSimpleName();
            throw new IllegalStateException("钉钉应用校验失败 / "+why);
        }
    }

    public Outcome send(String receiver, String text) {
        if (!settings.notifyEnabled()) return new Outcome("skipped",null);
        try {
            JsonNode reply=call("message/corpconversation/asyncsend_v2",Map.of(
                "agent_id",settings.agentId(),"userid_list",receiver,"to_all_user",false,
                "msg",Map.of("msgtype","text","text",Map.of("content",text))));
            int code=reply.path("errcode").asInt(-1);
            if (code==88 || code==90002) return new Outcome("retry",null);
            if (code>0) return new Outcome("failed",null);
            long task=reply.path("task_id").asLong(0);
            if (code==0 && task>0) return new Outcome("accepted",task);
        } catch (Exception ignored) {
            // Network timeout after transmission is ambiguous. Do not resend blindly.
        }
        return new Outcome("unknown",null);
    }

    public Outcome receipt(String receiver, long task) {
        try {
            JsonNode reply=call("message/corpconversation/getsendresult",
                Map.of("agent_id",settings.agentId(),"task_id",task));
            if (reply.path("errcode").asInt(-1)==0) {
                JsonNode result=reply.path("send_result");
                for (String field : new String[]{"failed","invalid","read","unread"}) {
                    for (JsonNode id : result.path(field+"_user_id_list"))
                        if (receiver.equals(id.asString("")))
                            return new Outcome(field.equals("invalid") ? "failed" : field,task);
                }
                if (result.path("forbidden_list").size()>0) return new Outcome("failed",task);
            }
        } catch (Exception ignored) {
            // Only the read-only receipt check may be repeated.
        }
        return new Outcome("accepted",task);
    }
}
