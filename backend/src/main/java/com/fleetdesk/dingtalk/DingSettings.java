package com.fleetdesk.dingtalk;

import com.fleetdesk.common.EnvironmentGuard;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import java.util.Set;

@Component
public final class DingSettings {
    public record Client(String corpId, String clientId, boolean test, boolean scan) {}
    private final boolean scan;
    private final String tier = env("MODE", "off");
    private final String corp = env("CORP_ID", "");
    private final String client = env("CLIENT_ID", "");
    private final String secret = env("CLIENT_SECRET", "");
    private final String origin = env("ORIGIN", "");
    private final String agent = env("AGENT_ID", "");
    private final String notices = env("NOTIFY", "false");

    private static String env(String key, String fallback) {
        return System.getenv().getOrDefault("FLEET_DING_" + key, fallback).strip();
    }

    public DingSettings(EnvironmentGuard guard, JdbcTemplate db, TransactionTemplate tx, DingTransport transport) {
        scan=guard.scan();
        if (scan && (!tier.equals("test") || notifyEnabled() || transport.simulated()
            || !origin.equals("http://127.0.0.1:18853")))
            throw new IllegalStateException("扫码测试须使用独立本机入口，并关闭通知。");
        if (!Set.of("test","live","off").contains(tier) || !Set.of("false","true").contains(notices))
            throw new IllegalStateException("钉钉模式或通知开关无效。");
        if (!active()) {
            if (notifyEnabled() || db.queryForObject("SELECT COUNT(*) FROM ding_installation", Integer.class)>0)
                throw new IllegalStateException("钉钉专用库不能退回访问码登录。");
            return;
        }
        if ((guard.demo() && !transport.simulated()) || (transport.simulated() && !tier.equals("test")) || !corp.matches("[a-zA-Z0-9_-]{3,128}") || !client.matches("[a-zA-Z0-9_-]{3,128}")
            || secret.length()<16 || secret.startsWith("CHANGE_ME") || !agent.matches("[1-9][0-9]{0,17}")
            || (!scan && !origin.matches("https://[a-z0-9.-]{3,240}(:[1-9][0-9]{0,4})?")))
            throw new IllegalStateException("检查钉钉组织、应用、密钥、AgentId、HTTPS 入口及运行模式。");
        tx.executeWithoutResult(status -> {
            db.queryForObject("SELECT id FROM fleet_policy WHERE id=1 FOR UPDATE", Integer.class);
            if (db.queryForObject("SELECT COUNT(*) FROM ding_installation", Integer.class)==0) {
                if (!guard.demo() && db.queryForObject("SELECT COUNT(*) FROM member", Integer.class)>0)
                    throw new IllegalStateException("首次接入请使用独立空库，禁止自动接管既有用户。");
                if (guard.demo()) db.update("INSERT INTO ding_member(uid,ding_uid) SELECT uid,uid FROM member");
                db.update("INSERT INTO ding_installation VALUES(1,?,?,?,?,?)",tier,corp,client,agentId(),origin);
            }
            if (db.queryForObject("SELECT COUNT(*) FROM ding_installation WHERE id=1 AND tier=? AND corp_id=? "
                + "AND client_id=? AND agent_id=? AND origin=?", Integer.class,tier,corp,client,agentId(),origin)!=1)
                throw new IllegalStateException("组织、应用或入口与该库不符，请使用各自独立的数据库。");
        });
    }

    public boolean active() { return !tier.equals("off"); }
    public boolean notifyEnabled() { return notices.equals("true"); }
    public Client publicClient() { return active() ? new Client(corp,client,tier.equals("test"),scan) : null; }
    long agentId() { return Long.parseLong(agent); }
    String clientId() { return client; }
    String secret() { return secret; }
    String corpId() { return corp; }
}
