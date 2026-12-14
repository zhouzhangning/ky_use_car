package com.fleetdesk.common;

public final class Fault extends RuntimeException {
    public final int status;

    public Fault(int status, String message) {
        super(message);
        this.status = status;
    }

    public static void require(boolean condition, String message) {
        if (!condition) throw new Fault(409, message);
    }

    public static void valid(boolean condition, String message) {
        if (!condition) throw new Fault(400, message);
    }

    public static void permit(boolean allowed) {
        if (!allowed) throw new Fault(403, "没有该操作权限。");
    }
}
