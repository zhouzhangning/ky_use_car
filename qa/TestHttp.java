import java.net.*;
import java.net.http.*;
import java.time.Duration;
public class TestHttp {
    public static void main(String[] args) throws Exception {
        var http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(6)).build();
        for(String endpoint:new String[]{"https://api.dingtalk.com/v1.0/oauth2/accessToken","https://login.dingtalk.com/oauth2/auth"}){
            try{
                var builder=HttpRequest.newBuilder(URI.create(endpoint)).timeout(Duration.ofSeconds(10));
                if(endpoint.endsWith("Token"))builder.header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString("{}"));
                var response=http.send(builder.build(),HttpResponse.BodyHandlers.ofString());
                System.out.println("HTTP "+response.statusCode()+" "+response.version());
                if(endpoint.endsWith("Token"))System.out.println(response.body().substring(0,Math.min(125,response.body().length())));
            }catch(Exception e){Throwable cause=e;while(cause!=null){System.out.println(cause.getClass().getSimpleName()+" "+cause.getMessage());cause=cause.getCause();}}
        }
    }
}
