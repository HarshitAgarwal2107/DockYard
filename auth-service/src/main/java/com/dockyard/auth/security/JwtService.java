package com.dockyard.auth.security;

import com.dockyard.auth.model.Role;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.UUID;

@Service
public class JwtService {

    private final SecretKey key;
    private final long loginTtlMinutes;
    private final long guestTtlMinutes;

    public JwtService(
            @Value("${jwt.secret}") String secret,
            @Value("${jwt.login-ttl-minutes}") long loginTtlMinutes,
            @Value("${jwt.guest-ttl-minutes}") long guestTtlMinutes) {
        // HS256 needs a key of at least 32 bytes (256 bits)
        this.key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        this.loginTtlMinutes = loginTtlMinutes;
        this.guestTtlMinutes = guestTtlMinutes;
    }

    /** Token for a logged-in OWNER or SECURITY user. */
    public String issueForUser(String username, Role role) {
        return build(username, role.name(), loginTtlMinutes);
    }

    /** Short-lived anonymous DRIVER token - the zero-signup path. */
    public String issueGuest() {
        return build("guest-" + UUID.randomUUID(), Role.DRIVER.name(), guestTtlMinutes);
    }

    private String build(String subject, String role, long ttlMinutes) {
        Instant now = Instant.now();
        return Jwts.builder()
                .subject(subject)
                .claim("role", role)
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(ttlMinutes, ChronoUnit.MINUTES)))
                .signWith(key)
                .compact();
    }

    public long loginTtlSeconds() { return loginTtlMinutes * 60; }
    public long guestTtlSeconds() { return guestTtlMinutes * 60; }
}
