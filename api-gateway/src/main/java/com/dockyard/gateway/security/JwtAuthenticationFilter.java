package com.dockyard.gateway.security;

import io.jsonwebtoken.Claims;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

import java.util.List;
import java.util.regex.Pattern;

/**
 * Validates the JWT on protected API routes. Leaves the auth endpoints open,
 * ignores non-API paths, and lets CORS preflight (OPTIONS) through.
 * On success it forwards X-User / X-Role headers (overwriting any the client sent).
 */
@Component
public class JwtAuthenticationFilter implements GlobalFilter, Ordered {

    private static final List<String> OPEN_PATHS = List.of(
            "/api/auth/login",
            "/api/auth/guest",
            "/api/driver/",         // driver connect/view flow starts with no token at all
            "/api/security/login",  // security guards log in with per-garage credentials
            "/api/admin/login"      // master admin logs in before holding a token
    );

    // Driver scan flow: garage metadata, blueprint and spots are readable with
    // NO token at all (the QR points a phone straight here). GET only - every
    // write still needs a token, and OWNER is enforced in garage-service.
    private static final Pattern PUBLIC_GET = Pattern.compile(
            "^/api/garage/[^/]+(/blueprint|/spots)?$");

    private final GatewayJwtValidator validator;

    public JwtAuthenticationFilter(GatewayJwtValidator validator) {
        this.validator = validator;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        // CORS preflight - never carries a token
        if (exchange.getRequest().getMethod() == HttpMethod.OPTIONS) {
            return chain.filter(exchange);
        }

        String path = exchange.getRequest().getPath().value();

        // Only API routes are guarded; anything else passes through
        if (!path.startsWith("/api/") || isOpen(path)) {
            return chain.filter(exchange);
        }

        // Public driver reads pass without a token; strip any spoofed role headers
        if (exchange.getRequest().getMethod() == HttpMethod.GET && PUBLIC_GET.matcher(path).matches()) {
            ServerWebExchange cleaned = exchange.mutate()
                    .request(r -> r.headers(h -> { h.remove("X-User"); h.remove("X-Role"); }))
                    .build();
            return chain.filter(cleaned);
        }

        String authHeader = exchange.getRequest().getHeaders().getFirst(HttpHeaders.AUTHORIZATION);
        if (authHeader == null || !authHeader.startsWith("Bearer ")) {
            return deny(exchange);
        }

        try {
            Claims claims = validator.parse(authHeader.substring(7));
            ServerWebExchange mutated = exchange.mutate()
                    .request(r -> r.headers(h -> {
                        h.set("X-User", claims.getSubject());
                        h.set("X-Role", String.valueOf(claims.get("role")));
                    }))
                    .build();
            return chain.filter(mutated);
        } catch (Exception e) {
            return deny(exchange);
        }
    }

    private boolean isOpen(String path) {
        return OPEN_PATHS.stream().anyMatch(path::startsWith);
    }

    private Mono<Void> deny(ServerWebExchange exchange) {
        exchange.getResponse().setStatusCode(HttpStatus.UNAUTHORIZED);
        return exchange.getResponse().setComplete();
    }

    @Override
    public int getOrder() {
        return -1;
    }
}
