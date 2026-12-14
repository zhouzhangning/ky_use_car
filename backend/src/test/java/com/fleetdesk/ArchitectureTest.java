package com.fleetdesk;

import com.fleetdesk.common.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import static org.junit.jupiter.api.Assertions.*;

class ArchitectureTest {
    @Test void moduleImportsAreAcyclic() throws Exception {
        Map<String, Set<String>> dependencies = Map.of(
            "common", Set.of(),
            "dingtalk", Set.of("common"),
            "identity", Set.of("common", "dingtalk"),
            "booking", Set.of("common", "identity"),
            "notification", Set.of("common", "identity", "booking", "dingtalk"),
            "report", Set.of("common", "identity", "booking"),
            "api", Set.of("common", "identity", "booking", "notification", "report")
        );
        Path root = Path.of("src/main/java/com/fleetdesk");
        try (var files = Files.walk(root)) {
            for (Path file : files.filter(p -> p.toString().endsWith(".java")).toList()) {
                if (file.getParent().equals(root)) continue;
                String module = file.getParent().getFileName().toString();
                for (String line : Files.readAllLines(file)) {
                    String name = line.strip().replace("import static ", "import ");
                    if (!name.startsWith("import com.fleetdesk.")) continue;
                    String target = name.split("\\.")[2];
                    assertTrue(target.equals(module) || dependencies.get(module).contains(target),
                        file + " depends on " + line);
                }
            }
        }
    }

    @Test void onlyLockFailuresRetryOnce() {
        AtomicInteger count = new AtomicInteger();
        assertEquals("saved", LockRetry.once(() -> {
            if (count.incrementAndGet() == 1) throw new CannotAcquireLockException("retry");
            return "saved";
        }));
        assertEquals(2, count.get());
        assertThrows(CannotAcquireLockException.class, () -> LockRetry.once(() -> {
            count.incrementAndGet();
            throw new CannotAcquireLockException("busy");
        }));
        assertEquals(4, count.get());
        assertThrows(Fault.class, () -> LockRetry.once(() -> {
            count.incrementAndGet();
            throw new Fault(409, "conflict");
        }));
        assertEquals(5, count.get());
    }
}
