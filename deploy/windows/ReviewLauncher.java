import java.awt.Desktop;
import javax.swing.*;
import java.awt.event.*;
import java.io.*;
import java.net.*;
import java.net.http.*;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.TimeUnit;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.nio.file.StandardOpenOption.*;

/** Starts only its own loopback database and application. Does not install services. */
public final class ReviewLauncher {
    private final Path base=Path.of("").toAbsolutePath().normalize();
    private final Path home=Path.of(System.getenv("LOCALAPPDATA"),"FleetDeskScan","zz-owner").toAbsolutePath();
    private final Path mysql=base.resolve("mysql"), data=home.resolve("data");
    private final Path stop=home.resolve("stop.request");
    private final int webPort=18853, dbPort=33553;
    private final String url="http://127.0.0.1:"+webPort+"/";
    private final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2))
        .proxy(HttpClient.Builder.NO_PROXY).build();
    private Process db, app;
    private String admin, password;

    public static void main(String[] args) throws Exception {
        ReviewLauncher launcher=new ReviewLauncher();
        try {
            launcher.run(Arrays.asList(args));
        } catch (Exception e) {
            System.err.println("启动失败 · "+e.getMessage());
            System.err.println("请检查端口和日志目录 "+launcher.home);
            System.exit(1);
        }
    }

    private static String prompt() {
        JPasswordField field=new JPasswordField(36);
        var actions=new Object[]{"连接钉钉","取消"};
        var panel=new JOptionPane(new Object[]{"ZZ测试  /  公务用车调度", "请粘贴当前 Client Secret，仅用于本次运行。",field,
            "只在本机验证身份 · 不发送通知 · 不保存应用密钥"},
            JOptionPane.PLAIN_MESSAGE,JOptionPane.OK_CANCEL_OPTION,null,actions,actions[0]);
        var dialog=panel.createDialog("公务用车 · 连接钉钉");
        dialog.setAlwaysOnTop(true);
        dialog.addWindowListener(new WindowAdapter() {
            @Override public void windowOpened(WindowEvent e) { field.requestFocusInWindow(); }
        });
        dialog.setVisible(true);
        char[] buf=field.getPassword();
        field.setText("");
        dialog.dispose();
        try {
            if(!actions[0].equals(panel.getValue()))return null;
            String value=new String(buf).strip();
            if(value.length()<16 || value.length()>512 || value.contains("*") || value.contains("\n"))
                throw new IllegalArgumentException("应用密钥格式错误，请从钉钉后台复制。");
            return value;
        } finally {Arrays.fill(buf,'\0');}
    }

    private static void ensureFree(int port) throws IOException {
        try(ServerSocket s=new ServerSocket()) {
            s.setReuseAddress(false);
            s.bind(new InetSocketAddress("127.0.0.1",port));
        } catch (IOException e) {
            throw new IOException("端口 "+port+" 已被占用，未停止其他程序。");
        }
    }

    private ProcessBuilder command(String name,String... arguments) {
        List<String> cmd=new ArrayList<>();
        cmd.add(base.resolve(name).toString());
        cmd.addAll(List.of(arguments));
        var builder=new ProcessBuilder(cmd).directory(home.toFile()).redirectErrorStream(true)
            .redirectOutput(ProcessBuilder.Redirect.appendTo(home.resolve("review.log").toFile()));
        builder.environment().keySet().removeIf(k->k.startsWith("SPRING_")||k.startsWith("SERVER_")
            ||k.startsWith("FLEET_")||k.startsWith("MYSQL_")||k.startsWith("JAVA_")
            ||k.equals("_JAVA_OPTIONS")||k.equals("JDK_JAVA_OPTIONS"));
        return builder;
    }

    private void database() throws Exception {
        Path keys=home.resolve("local.keys");
        if(!Files.exists(keys)) {
            if(Files.exists(data)) throw new IOException("缺少扫码测试库凭据。请勿覆盖现有数据目录。");
            Files.writeString(keys,UUID.randomUUID()+"\n"+UUID.randomUUID()+"\n",UTF_8,CREATE_NEW);
        }
        List<String> secrets=Files.readAllLines(keys);
        admin=UUID.fromString(secrets.get(0)).toString();
        password=UUID.fromString(secrets.get(1)).toString();
        String dir="--basedir="+mysql;
        String files="--datadir="+data;
        if(!Files.exists(data)) {
            var init=command("mysql/bin/mysqld.exe","--no-defaults","--initialize-insecure",dir,files,
                "--console","--innodb-buffer-pool-size=96M").start();
            if(init.waitFor()!=0)throw new IOException("初始化扫码测试数据库失败。");
        }
        Path bootstrap=home.resolve("init.sql");
        Files.writeString(bootstrap,
            "ALTER USER 'root'@'localhost' IDENTIFIED BY '"+admin+"';\n"+
            "CREATE DATABASE IF NOT EXISTS fleet_scan CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs;\n"+
            "CREATE USER IF NOT EXISTS 'fleet_scan'@'localhost' IDENTIFIED BY '"+password+"';\n"+
            "GRANT ALL ON fleet_scan.* TO 'fleet_scan'@'localhost';\n",UTF_8);
        try {
            db=command("mysql/bin/mysqld.exe","--no-defaults","--no-monitor",dir,files,"--console","--bind-address=127.0.0.1",
                "--port="+dbPort,"--mysqlx=OFF","--local-infile=OFF","--innodb-buffer-pool-size=96M",
                "--init-file="+bootstrap).start();
            for(int i=0;i<200 && db.isAlive();i++){
                Thread.sleep(300);
                try(Socket socket=new Socket()){
                    socket.connect(new InetSocketAddress("127.0.0.1",dbPort),200);
                    if(admin("ping"))return;
                }catch(IOException ignored){}
            }
            throw new IOException("扫码测试数据库未能启动，请检查日志。");
        } finally {Files.deleteIfExists(bootstrap);}
    }

    private boolean admin(String action) throws Exception {
        var pb=command("mysql/bin/mysqladmin.exe","--no-defaults","--host=127.0.0.1","--port="+dbPort,
            "--user=root","--connect-timeout=2",action);
        pb.environment().put("MYSQL_PWD",admin);
        Process child=pb.start();
        if (!child.waitFor(22,TimeUnit.SECONDS)) {child.destroy();return false;}
        return child.exitValue()==0;
    }

    private boolean ready(){
        try{
            var r=client.send(HttpRequest.newBuilder(URI.create(url+"api/v1/config"))
                .timeout(Duration.ofSeconds(5)).GET().build(),HttpResponse.BodyHandlers.ofString());
            return r.statusCode()==200 && r.body().contains("\"service\":\"fleet-java-scan\"")
                && r.body().contains("\"scan\":true") && r.body().contains("\"test\":true");
        }catch(Exception ignored){return false;}
    }

    private void browse(boolean open) {
        System.out.println("公务用车 · ZZ测试本人扫码  "+url);
        if(open)try{ Desktop.getDesktop().browse(URI.create(url)); }catch(Exception ignored){}
    }

    private synchronized void shutdown(){
        if(app!=null && app.isAlive()) {
            app.destroy();
            try {app.waitFor(10,TimeUnit.SECONDS);}catch(InterruptedException ignored){}
        }
        if(db!=null && db.isAlive()){
            try {admin("shutdown");db.waitFor(20,TimeUnit.SECONDS);}
            catch(Exception ignored){}
            if(db.isAlive())System.err.println("数据库仍在运行，请检查日志。");
        }
    }

    private void run(List<String> args) throws Exception {
        Files.createDirectories(home);
        try(var channel=FileChannel.open(home.resolve("review.lock"),CREATE,WRITE);
            var lock=channel.tryLock()) {
            if (args.contains("--stop")){
                if(lock==null)Files.writeString(stop,"stop",UTF_8);
                return;
            }
            if(lock==null){
                if(ready())browse(!args.contains("--no-open"));
                else System.out.println("扫码程序正在启动，请稍候。");
                return;
            }
            Files.deleteIfExists(stop);
            ensureFree(webPort);
            ensureFree(dbPort);
            Thread hook=new Thread(this::shutdown);
            Runtime.getRuntime().addShutdownHook(hook);
            try{
                String appSecret=prompt();
                if(appSecret==null)return;
                System.out.println("正在验证钉钉应用并初始化本机独立测试库。");
                database();
                var pb=command("runtime/bin/java.exe","-XX:TieredStopAtLevel=1","-Xmx384m",
                    "-Djava.awt.headless=false","-jar",base.resolve("fleetdesk.jar").toString(),
                    "--server.servlet.session.cookie.name=FLEETZZSCAN","--server.servlet.session.cookie.same-site=lax",
                    "--server.servlet.session.timeout=1h","--server.address=127.0.0.1","--server.forward-headers-strategy=none",
                    "--spring.config.location=classpath:/application.properties",
                    "--fleet.mode=scan","--server.port="+webPort);
                pb.environment().put("FLEET_DB_URL","jdbc:mysql://127.0.0.1:"+dbPort+
                    "/fleet_scan?sslMode=REQUIRED&connectionTimeZone=Asia/Shanghai");
                pb.environment().put("FLEET_DB_USER","fleet_scan");
                pb.environment().put("FLEET_DB_PASSWORD",password);
                pb.environment().put("FLEET_DING_MODE","test");
                pb.environment().put("FLEET_DING_CORP_ID","ding00000000000000000000000000000000");
                pb.environment().put("FLEET_DING_CLIENT_ID","ding0000000000000000");
                pb.environment().put("FLEET_DING_CLIENT_SECRET",appSecret);
                pb.environment().put("FLEET_DING_AGENT_ID","1000000001");
                pb.environment().put("FLEET_DING_ORIGIN","http://127.0.0.1:18853");
                pb.environment().put("FLEET_DING_NOTIFY","false");
                app=pb.start();
                pb.environment().remove("FLEET_DING_CLIENT_SECRET");
                appSecret=null;
                int attempt=0;
                while(!ready()){
                    if(Files.exists(stop))return;
                    if(++attempt>180 || !app.isAlive() || !db.isAlive())throw new IOException("应用未能完成启动。");
                    Thread.sleep(500);
                }
                browse(!args.contains("--no-open"));
                System.out.println("双击“停止扫码测试”关闭程序，账号绑定和本机记录将保留。");
                while(!Files.exists(stop) && app.isAlive() && db.isAlive())Thread.sleep(750);
                if(!Files.exists(stop))throw new IOException("服务意外结束。");
            }finally{
                shutdown();
                Runtime.getRuntime().removeShutdownHook(hook);
            }
        }
    }
}
