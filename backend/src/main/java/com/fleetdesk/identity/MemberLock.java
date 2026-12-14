package com.fleetdesk.identity;

public interface MemberLock {
    Actor lock(String uid);
}
