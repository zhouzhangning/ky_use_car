package com.fleetdesk.common;

import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import java.nio.charset.StandardCharsets;
import org.springframework.core.io.support.EncodedResource;
import java.sql.Connection;
import org.springframework.jdbc.core.ConnectionCallback;

@Component
@DependsOnDatabaseInitialization
public class EnvironmentGuard implements InitializingBean {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final String mode;

    public EnvironmentGuard(JdbcTemplate db, TransactionTemplate tx, @Value("${fleet.mode}") String mode,
        @Value("${server.address}") String address, @Value("${server.ssl.enabled:false}") boolean tls) {
        this.db = db;
        this.tx = tx;
        this.mode = mode;
        if (scan() && (tls || !"127.0.0.1".equals(address))) throw new IllegalStateException("扫码仅限本机。");
        if (!scan() && !"demo".equals(mode) && !"production".equals(mode)) throw new IllegalStateException("不支持的运行模式。");
        if ("demo".equals(mode) && !"127.0.0.1".equals(address))
            throw new IllegalStateException("审核模式只允许本机访问。");
        if ("production".equals(mode) && !tls) throw new IllegalStateException("正式服务须配置 HTTPS。");
    }

    public boolean demo() { return mode.equals("demo"); }
    public boolean scan() { return mode.equals("scan"); }

    @Override public void afterPropertiesSet() {
        tx.executeWithoutResult(status -> {
            int inserted = db.update("INSERT IGNORE INTO fleet_policy(id,mode,demo_time) VALUES(1,?,?)",
                scan()?"production":mode, demo() ? Time.now().toLocalDate().atTime(10,20) : null);
            String existing = db.queryForObject("SELECT mode FROM fleet_policy WHERE id=1 FOR UPDATE",String.class);
            if (!(scan()?"production":mode).equals(existing)) throw new IllegalStateException("审核与正式服务须使用独立数据库。");
            if (inserted>0 && demo()) db.execute((ConnectionCallback<Void>) c -> {
                ScriptUtils.executeSqlScript(c, new EncodedResource(new ClassPathResource("demo.sql"),StandardCharsets.UTF_8));
                return null;
            });
        });
    }
}
