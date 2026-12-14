package com.fleetdesk.identity;

import com.fleetdesk.common.Digest;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.SecureRandom;
import java.sql.*;
import java.util.*;

/** Local operations tool. No network endpoint ever returns the enrollment list. */
public final class MemberTool {
    private static final SecureRandom RANDOM = new SecureRandom();

    private MemberTool() {}
    public static void run(String[] args) throws Exception {
        if (args.length < 3) throw new IllegalArgumentException("members enroll members.tsv codes.tsv | members disable uid");
        try (Connection db = DriverManager.getConnection(System.getenv("FLEET_DB_URL"),
                System.getenv("FLEET_DB_USER"), System.getenv("FLEET_DB_PASSWORD"))) {
            db.setAutoCommit(false);
            try (Statement s = db.createStatement();
                 ResultSet rows = s.executeQuery("SELECT mode FROM fleet_policy WHERE id=1 FOR UPDATE")) {
                if (!rows.next() || !"production".equals(rows.getString(1)))
                    throw new IllegalStateException("请先初始化正式数据库。");
            }
            String corp=null;
            try (Statement query=db.createStatement();
                 ResultSet result=query.executeQuery("SELECT corp_id,tier,client_id FROM ding_installation WHERE id=1")) {
                if (result.next()) {
                    corp=result.getString(1);
                    if (!corp.equals(System.getenv("FLEET_DING_CORP_ID")) ||
                        !result.getString(2).equals(System.getenv("FLEET_DING_MODE")) ||
                        !result.getString(3).equals(System.getenv("FLEET_DING_CLIENT_ID")))
                        throw new IllegalArgumentException("请核对所属组织和应用。");
                }
            }
            if ("bind".equals(args[1]) && corp!=null && args.length==3) {
                bind(db, Path.of(args[2]), corp);
            } else if ("disable".equals(args[1])) {
                try (PreparedStatement st = db.prepareStatement("UPDATE member SET enabled=0,code_hash=NULL,rev=rev+1 "
                    + "WHERE uid=? AND NOT EXISTS(SELECT 1 FROM booking WHERE uid=? AND state IN ('out','returning'))")) {
                    st.setString(1,args[2]);
                    st.setString(2,args[2]);
                    if (st.executeUpdate()!=1) throw new IllegalArgumentException("人员不存在或有未交接车辆。");
                }
            } else if (corp==null && "enroll".equals(args[1]) && args.length == 4) {
                enroll(db, Path.of(args[2]), Path.of(args[3]));
            } else throw new IllegalArgumentException("操作或参数不正确。");
            db.commit();
            System.out.println("人员变更完成，原会话已撤销。");
        }
    }

    private static void bind(Connection db, Path file, String corp) throws Exception {
        List<String> rows=Files.readAllLines(file,StandardCharsets.UTF_8);
        if (rows.size()<2 || !rows.getFirst().replace("\uFEFF","").equals("corp_id\tuid\tname\trole\tding_uid"))
            throw new IllegalArgumentException("请使用指定的钉钉人员清单。");
        Set<String> seen=new HashSet<>();
        String sql="INSERT INTO member(uid,name,hr) VALUES(?,?,?) AS incoming ON DUPLICATE KEY UPDATE "
            + "name=incoming.name,hr=incoming.hr,enabled=1,rev=member.rev+1,code_hash=NULL";
        try (PreparedStatement existing=db.prepareStatement("SELECT uid,ding_uid FROM ding_member WHERE uid=? OR ding_uid=?");
             PreparedStatement person=db.prepareStatement(sql);
             PreparedStatement link=db.prepareStatement("INSERT INTO ding_member(uid,ding_uid) VALUES(?,?)")) {
            for(int i=1;i<rows.size();i++) {
                String[] c=rows.get(i).split("\t",-1);
                if(c.length!=5 || !corp.equals(c[0]) || !c[1].matches("[A-Za-z0-9_][A-Za-z0-9._-]{0,79}")
                    || !seen.add(c[1]) || c[2].isBlank() || c[2].length()>80 || !Set.of("staff","hr").contains(c[3])
                    || !c[4].matches("[A-Za-z0-9._@+-]{1,128}"))
                    throw new IllegalArgumentException("组织、人员编号或角色有误，第 "+(i+1)+" 行");
                existing.setString(1,c[1]); existing.setString(2,c[4]);
                boolean add;
                try (ResultSet old=existing.executeQuery()) {
                    add=!old.next();
                    if (!add && (!c[1].equals(old.getString(1)) || !c[4].equals(old.getString(2))))
                        throw new IllegalArgumentException("禁止覆盖已绑定身份，第 "+(i+1)+" 行");
                }
                person.setString(1,c[1]); person.setString(2,c[2].strip()); person.setBoolean(3,c[3].equals("hr"));
                person.executeUpdate();
                if (add) {
                    link.setString(1,c[1]); link.setString(2,c[4]); link.executeUpdate();
                }
            }
        }
    }

    private static void enroll(Connection db, Path source, Path target) throws Exception {
        List<String> rows = Files.readAllLines(source, StandardCharsets.UTF_8);
        if (rows.size() < 2 || !rows.getFirst().replace("\uFEFF","").equals("uid\tname\trole"))
            throw new IllegalArgumentException("使用 UTF-8 制表符文件，首行 uid、name、role。");
        Set<String> seen = new HashSet<>();
        List<String> result = new ArrayList<>(List.of("uid\taccess_code"));
        String sql = """
            INSERT INTO member(uid,name,hr,code_hash) VALUES(?,?,?,?) AS incoming
            ON DUPLICATE KEY UPDATE name=incoming.name,hr=incoming.hr,code_hash=incoming.code_hash,
            enabled=1, rev=member.rev+1
            """;
        try (PreparedStatement st = db.prepareStatement(sql)) {
            for (int i=1;i<rows.size();i++) {
                String[] line = rows.get(i).split("\t",-1);
                if (line.length!=3 || !line[0].matches("[a-zA-Z0-9_][a-zA-Z0-9._-]{0,79}") || !seen.add(line[0])
                    || line[1].isBlank() || line[1].length()>80 || !Set.of("staff","hr").contains(line[2]))
                    throw new IllegalArgumentException("请核对第 "+(i+1)+" 行");
                byte[] secret = new byte[32];
                RANDOM.nextBytes(secret);
                String code = "FD5_"+Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
                st.setString(1,line[0]); st.setString(2,line[1].strip());
                st.setBoolean(3,line[2].equals("hr")); st.setString(4,Digest.sha256(code));
                st.addBatch();
                result.add(line[0]+"\t"+code);
            }
            st.executeBatch();
        }
        Files.write(target,result,StandardCharsets.UTF_8,StandardOpenOption.CREATE_NEW);
    }
}
