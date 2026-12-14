package com.fleetdesk.identity;

import com.fleetdesk.common.*;
import com.fleetdesk.dingtalk.*;
import jakarta.servlet.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class IdentityApi {
    static final Map<String,String> DEMO = new LinkedHashMap<>();
    static {
        DEMO.put("lin","林悦"); DEMO.put("chen","陈川"); DEMO.put("li","李薇");
        DEMO.put("zhou","周宁"); DEMO.put("xu","徐婧"); DEMO.put("he","何远");
    }
    private final MemberMapper users;
    private final EnvironmentGuard env;
    private final DingSettings ding;
    private final DingClient client;
    public IdentityApi(MemberMapper users, EnvironmentGuard env, DingSettings ding, DingClient client) {
        this.users=users; this.env=env; this.ding=ding; this.client=client;
    }

    record Config(String service, String mode, Map<String,String> accounts, Actor user, String csrf, DingSettings.Client ding) {}
    @GetMapping("/config")
    Config config(@AuthenticationPrincipal Actor actor, CsrfToken csrf) {
        return new Config(env.scan()?"fleet-java-scan":"fleet-java-5.1",env.demo()?"demo":"production",env.demo()?DEMO:Map.of(),actor,csrf.getToken(),ding.publicClient());
    }

    record DingLogin(String corpId, String code) {}
    @PostMapping("/dingtalk/login")
    Map<String,Boolean> dingLogin(@RequestBody DingLogin login,HttpServletRequest request) {
        Fault.permit(ding.active() && !env.scan());
        var session=request.getSession(false);
        if (!env.demo() && session!=null) session.invalidate();
        String dingId=client.identify(login.corpId(),login.code());
        Actor actor=users.byDingId(dingId);
        if (actor==null) throw new Fault(403,"未绑定用车权限或账号已停用，请联系管理员。");
        if (env.demo()) {
            Fault.permit(DEMO.containsKey(actor.id()) && actor.id().equals(request.getHeader("X-Demo-User")));
            request.getSession(true).setAttribute("sim-"+actor.id(),actor.rev());
            return Map.of("ok",true);
        }
        return signIn(actor,request);
    }

    record Login(String code) {}
    @PostMapping("/login")
    Map<String,Boolean> login(@RequestBody Login login, HttpServletRequest request) {
        Fault.permit(!env.demo() && !ding.active());
        String code=login.code();
        Actor actor=code==null || code.length()>128 ? null : users.byCode(Digest.sha256(code.strip()));
        if (actor==null) throw new Fault(401,"访问码无效或已停用。");
        request.getSession().invalidate();
        return signIn(actor,request);
    }

    private Map<String,Boolean> signIn(Actor actor, HttpServletRequest request) {
        HttpSession session=request.getSession(true);
        session.setAttribute("uid",actor.id());
        session.setAttribute("rev",actor.rev());
        return Map.of("ok",true);
    }

    @PostMapping("/logout")
    Map<String,Boolean> logout(HttpServletRequest request) {
        request.getSession().invalidate();
        return Map.of("ok",true);
    }
}
