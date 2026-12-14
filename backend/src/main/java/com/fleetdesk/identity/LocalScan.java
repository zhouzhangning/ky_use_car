package com.fleetdesk.identity;

import com.fleetdesk.dingtalk.ScanGateway;
import com.fleetdesk.dingtalk.ScanGateway.Account;
import jakarta.servlet.http.*;
import java.awt.EventQueue;
import java.security.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.swing.*;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import static java.nio.charset.StandardCharsets.UTF_8;

@RestController
@ConditionalOnProperty(name="fleet.mode",havingValue="scan")
public class LocalScan {
    private final ScanGateway gateway;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final MemberMapper members;
    private final SecureRandom random=new SecureRandom();
    private final AtomicBoolean pairing=new AtomicBoolean();
    private static final String OWNER="scan-owner";
    public LocalScan(ScanGateway gateway,JdbcTemplate db,TransactionTemplate tx,MemberMapper members) {
        this.gateway=gateway; this.db=db; this.tx=tx; this.members=members;
    }
    record Attempt(String key,Instant expires) {
        boolean valid(String value) {
            return value!=null && Instant.now().isBefore(expires)
                && MessageDigest.isEqual(key.getBytes(UTF_8),value.getBytes(UTF_8));
        }
    }
    @PostMapping("/api/v1/scan/start")
    public Map<String,String> start(HttpServletRequest req) {
        byte[] bytes=new byte[32];
        random.nextBytes(bytes);
        String state=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        req.getSession().setAttribute("attempt",new Attempt(state,Instant.now().plusSeconds(300)));
        return Map.of("url",gateway.authorize(state));
    }

    @GetMapping("/ding/callback")
    public void complete(HttpServletRequest req,HttpServletResponse res) {
        String target="/#login-state";
        try {
            var session=req.getSession(false);
            if (session==null) return;
            synchronized(session) {
                if (!(session.getAttribute("attempt") instanceof Attempt a) || !a.valid(req.getParameter("state"))) return;
                session.removeAttribute("attempt");
            }
            session.invalidate();
            String code=req.getParameter("authCode");
            if (code==null) code=req.getParameter("code");
            if (code==null || code.isBlank() || code.length()>1024) {target="/#login-cancelled";return;}
            var account=gateway.account(code);
            var actor=owner(account);
            if (actor==null) {target="/#login-owner";return;}
            var logged=req.getSession(true);
            logged.setAttribute("uid",actor.id());
            logged.setAttribute("rev",actor.rev());
            target="/";
        } catch (ScanGateway.Denied e) {
            target="/#login-"+e.getMessage();
        } catch (java.io.IOException e) {
            target="/#login-network";
        } catch (Exception e) {
            target="/#login-error";
        } finally {
            res.setStatus(303);
            res.setHeader("Location",target);
        }
    }

    private Actor owner(Account user) throws Exception {
        var known=members.byDingId(user.key());
        if (known!=null) return known.id().equals(OWNER) && known.hr()?known:null;
        if (db.queryForObject("SELECT COUNT(*) FROM member",Integer.class)!=0
                || !pairing.compareAndSet(false,true)) return null;
        try {
            if (!approve(user.name())) return null;
            return tx.execute(status -> {
                db.queryForObject("SELECT id FROM fleet_policy WHERE id=1 FOR UPDATE",Integer.class);
                if (db.queryForObject("SELECT COUNT(*) FROM member",Integer.class)!=0) return null;
                db.update("INSERT INTO member(uid,name,hr) VALUES(?,?,1)",OWNER,user.name());
                db.update("INSERT INTO ding_member(uid,ding_uid) VALUES(?,?)",OWNER,user.key());
                db.update("INSERT INTO vehicle(plate) VALUES('测试车01'),('测试车02'),('测试车03')");
                return members.find(OWNER);
            });
        } finally {pairing.set(false);}
    }

    boolean approve(String name) throws Exception {
        var answer=new AtomicBoolean();
        EventQueue.invokeAndWait(()->{
            var options=new Object[]{"确认是我本人","取消"};
            var pane=new JOptionPane("ZZ测试 · 钉钉昵称「"+name+"」\n仅当你刚刚扫码且这是本人账号时确认。\n将绑定为本机唯一测试账号，可申请用车和派车。",
                JOptionPane.QUESTION_MESSAGE,JOptionPane.YES_NO_OPTION,null,options,options[1]);
            var dialog=pane.createDialog("公务用车 · 首次绑定");
            dialog.setAlwaysOnTop(true);
            var timeout=new javax.swing.Timer(120000,e->dialog.dispose());
            timeout.setRepeats(false);
            timeout.start();
            dialog.setVisible(true);
            timeout.stop();
            answer.set(options[0].equals(pane.getValue()));
            dialog.dispose();
        });
        return answer.get();
    }
}
