package com.fleetdesk;

import com.fleetdesk.identity.MemberTool;
import org.flywaydb.core.Flyway;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class FleetApplication {
    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("members")) {
            MemberTool.run(args);
            return;
        }
        if (args.length == 1 && args[0].equals("migrate")) {
            Flyway.configure().dataSource(System.getenv("FLEET_DB_URL"),
                    System.getenv("FLEET_MIGRATION_USER"), System.getenv("FLEET_MIGRATION_PASSWORD"))
                .cleanDisabled(true).validateOnMigrate(true).load().migrate();
            return;
        }
        SpringApplication.run(FleetApplication.class, args);
    }
}
