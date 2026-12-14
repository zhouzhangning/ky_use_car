package com.fleetdesk.dingtalk;

import com.fleetdesk.common.Digest;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.time.Duration;
import java.util.Map;
import static java.nio.charset.StandardCharsets.UTF_8;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import tools.jackson.databind.*;

@Component
@ConditionalOnProperty(name="fleet.mode",havingValue="scan")
public class ScanGateway {
    public static final String CALLBACK="http://127.0.0.1:18853/ding/callback";
    private final DingSettings settings;
    private final HttpClient http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(6))
        .followRedirects(HttpClient.Redirect.NEVER).build();
    private final ObjectMapper json=new ObjectMapper();

    public ScanGateway(DingSettings settings,DingClient client) {
        this.settings=settings;
        client.verifyApp();
    }

    public String authorize(String state) {
        return "https://login.dingtalk.com/oauth2/auth?redirect_uri="+URLEncoder.encode(CALLBACK,UTF_8)
            +"&response_type=code&client_id="+settings.clientId()
            +"&scope=openid%20corpid&prompt=consent&corpId="+settings.corpId()+"&state="+state;
    }

    public record Account(String key,String name) {}
    public static final class Denied extends Exception {
        public Denied(String error) { super(error); }
    }

    private JsonNode exchange(HttpRequest request,String failure) throws Exception {
        var response=http.send(request,HttpResponse.BodyHandlers.ofByteArray());
        if (response.statusCode()!=200) throw new Denied(failure);
        return json.readTree(response.body());
    }

    public Account account(String code) throws Exception {
        var payload=Map.of("clientId",settings.clientId(),"clientSecret",settings.secret(),
            "code",code,"grantType","authorization_code");
        var request=HttpRequest.newBuilder(URI.create("https://api.dingtalk.com/v1.0/oauth2/userAccessToken"))
            .timeout(Duration.ofSeconds(10)).header("Content-Type","application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload))).build();
        var reply=exchange(request,"token");
        String token=reply.path("accessToken").asString("");
        if (token.isBlank()) throw new Denied("token");
        if (!settings.corpId().equals(reply.path("corpId").asString(""))) throw new Denied("org");
        var personal=HttpRequest.newBuilder(URI.create("https://api.dingtalk.com/v1.0/contact/users/me"))
            .timeout(Duration.ofSeconds(10)).header("x-acs-dingtalk-access-token",token).GET().build();
        return accountOf(settings.corpId(),settings.clientId(),exchange(personal,"info"));
    }

    static Account accountOf(String corp,String client,JsonNode profile) throws Denied {
        String open=profile.path("openId").asString("");
        if (open.isBlank() || open.length()>256) throw new Denied("info");
        String nick=profile.path("nick").asString("").replaceAll("[\\p{C}<>]","").strip();
        if (nick.length()>40) nick=nick.substring(0,40);
        return new Account(Digest.sha256(corp+"\n"+client+"\n"+open),nick.isBlank()?"钉钉用户":nick);
    }
}
