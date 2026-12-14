package com.fleetdesk.identity;

import com.fleetdesk.common.EnvironmentGuard;
import com.fleetdesk.dingtalk.DingSettings;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.context.annotation.*;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AnonymousAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;
import java.io.IOException;
import java.util.*;

@Configuration
public class IdentitySecurity {
    @Bean UserDetailsService noPasswordLogin() {
        return id -> { throw new UsernameNotFoundException("请使用个人访问码。"); };
    }

    @Bean SecurityFilterChain chain(HttpSecurity http, MemberMapper members, EnvironmentGuard env, DingSettings ding) throws Exception {
        return http.authorizeHttpRequests(a -> a
                .requestMatchers("/api/v1/config","/api/v1/login","/api/v1/dingtalk/login",
                    "/api/v1/scan/start","/ding/callback").permitAll()
                .requestMatchers("/api/v1/hr/**").hasRole("HR")
                .requestMatchers("/api/**").authenticated()
                .requestMatchers("/","/index.html","/assets/**","/icons.svg","/error","/actuator/health").permitAll()
                .anyRequest().denyAll())
            .requestCache(c -> c.disable()).logout(c -> c.disable())
            .headers(h -> h.contentSecurityPolicy(c -> c.policyDirectives(
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")))
            .exceptionHandling(e -> e
                .authenticationEntryPoint((req,res,ex) -> reject(res,401))
                .accessDeniedHandler((req,res,ex) -> reject(res,403)))
            .addFilterBefore(new CurrentUser(members,env.demo(),ding.active(),env.scan()),AnonymousAuthenticationFilter.class)
            .build();
    }

    private static void reject(HttpServletResponse res, int code) throws IOException {
        res.setStatus(code);
        res.setContentType("application/json;charset=UTF-8");
        res.getWriter().write(code==401 ? "{\"error\":\"请重新登录。\"}" : "{\"error\":\"无权限或页面过期，请刷新。\"}");
    }

    private static final class CurrentUser extends OncePerRequestFilter {
        private final MemberMapper users;
        private final boolean demo;
        private final boolean ding;
        private final boolean scan;
        CurrentUser(MemberMapper users, boolean demo, boolean ding, boolean scan) {
            this.users=users; this.demo=demo; this.ding=ding; this.scan=scan;
        }

        @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res,
                                                  FilterChain chain) throws IOException, ServletException {
            if (scan) {
                res.setHeader("Referrer-Policy","no-referrer");
                res.setHeader("Cache-Control","no-store");
                if (!"127.0.0.1".equals(req.getRemoteAddr()) || !"127.0.0.1:18853".equals(req.getHeader("Host"))
                    || ("POST".equals(req.getMethod()) && !"http://127.0.0.1:18853".equals(req.getHeader("Origin")))) {
                    reject(res,403);
                    return;
                }
            }
            if (demo && (!req.getRemoteAddr().equals("127.0.0.1") ||
                !Set.of("127.0.0.1","localhost").contains(req.getServerName()))) {
                reject(res,403);
                return;
            }
            if (req.getRequestURI().startsWith("/api/")) {
                HttpSession session=req.getSession(false);
                Actor actor=null;
                if (demo) {
                    String id=Objects.requireNonNullElse(req.getHeader("X-Demo-User"),"lin");
                    if (IdentityApi.DEMO.containsKey(id)) actor=users.find(id);
                    if (ding && actor!=null && (session==null || !Objects.equals(session.getAttribute("sim-"+id),actor.rev())))
                        actor=null;
                } else if (session!=null && session.getAttribute("uid") instanceof String id) {
                    actor=users.find(id);
                    if (actor==null || !Objects.equals(session.getAttribute("rev"),actor.rev())) {
                        session.invalidate();
                        actor=null;
                    }
                }
                if (actor!=null) {
                    var role=new SimpleGrantedAuthority(actor.hr()?"ROLE_HR":"ROLE_STAFF");
                    SecurityContextHolder.getContext().setAuthentication(
                        UsernamePasswordAuthenticationToken.authenticated(actor,null,List.of(role)));
                }
            }
            chain.doFilter(req,res);
        }
    }
}
