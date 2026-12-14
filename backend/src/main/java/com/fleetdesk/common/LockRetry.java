package com.fleetdesk.common;

import java.util.function.Supplier;
import org.springframework.dao.PessimisticLockingFailureException;

/** Call outside the transactional proxy. Only a rolled-back lock conflict gets one fresh attempt. */
public final class LockRetry {
    private LockRetry() {}

    public static <T> T once(Supplier<T> transaction) {
        try {
            return transaction.get();
        } catch (PessimisticLockingFailureException conflict) {
            return transaction.get();
        }
    }
}
