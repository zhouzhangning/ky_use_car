package com.fleetdesk.dingtalk;

import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;

interface DingTransport {
    default boolean simulated() { return false; }
    JsonNode post(String path, String accessToken, Map<String,Object> payload) throws Exception;
}

@Component
final class OfficialTransport implements DingTransport {
    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4))
        .followRedirects(HttpClient.Redirect.NEVER).build();

    @Override public JsonNode post(String path, String token, Map<String,Object> payload) throws Exception {
        String url = token == null ? "https://api.dingtalk.com" + path :
            "https://oapi.dingtalk.com" + path + "?access_token=" + URLEncoder.encode(token, StandardCharsets.UTF_8);
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(7))
            .header("Content-Type","application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload))).build();
        var response = http.send(request, HttpResponse.BodyHandlers.ofByteArray());
        if (response.statusCode()!=200) {
            String reason="other";
            if (token==null) {
                var code=json.readTree(response.body()).path("code").asString("");
                if (code.matches("[A-Za-z][A-Za-z._]{1,46}")) reason=code;
            }
            throw new Upstream("HTTP "+response.statusCode()+" / "+reason);
        }
        return json.readTree(response.body());
    }

    static final class Upstream extends java.io.IOException {
        Upstream(String safeCode) { super(safeCode); }
    }
}
