package com.fleetdesk.identity;

import org.apache.ibatis.annotations.*;

@Mapper
interface MemberMapper extends MemberLock {
    String BASE = "SELECT uid AS id,name,hr,rev FROM member WHERE enabled=1 AND ";
    @Select(BASE + "uid=#{uid}") Actor find(String uid);
    @Select(BASE + "code_hash=#{digest}") Actor byCode(String digest);
    @Select(BASE + "uid=(SELECT uid FROM ding_member WHERE ding_uid=#{dingId})") Actor byDingId(String dingId);
    @Select(BASE + "uid=#{uid} FOR UPDATE") Actor lock(String uid);
}
