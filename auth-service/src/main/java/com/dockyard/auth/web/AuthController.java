package com.dockyard.auth.web;

import com.dockyard.auth.model.User;
import com.dockyard.auth.repo.UserRepository;
import com.dockyard.auth.security.JwtService;
import org.mindrot.jbcrypt.BCrypt;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.util.Optional;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final UserRepository users;
    private final JwtService jwt;

    public AuthController(UserRepository users, JwtService jwt) {
        this.users = users;
        this.jwt = jwt;
    }

    public record LoginRequest(String username, String password) { }

    /** MASTER / OWNER / SECURITY login. Returns a signed JWT carrying the user's role. */
    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody LoginRequest req) {
        Optional<User> found = users.findByUsername(req.username());
        if (found.isEmpty() || !BCrypt.checkpw(req.password(), found.get().getPasswordHash())) {
            return ResponseEntity.status(401).body(Map.of("error", "invalid credentials"));
        }
        User user = found.get();
        if (!user.isEnabled()) {
            return ResponseEntity.status(403).body(Map.of("error", "this account has been disabled"));
        }
        String token = jwt.issueForUser(user.getUsername(), user.getRole());
        return ResponseEntity.ok(Map.of(
                "token", token,
                "type", "Bearer",
                "role", user.getRole().name(),
                "expiresIn", jwt.loginTtlSeconds()));
    }

    /** Driver guest token - no credentials, no account. */
    @PostMapping("/guest")
    public Map<String, Object> guest() {
        String token = jwt.issueGuest();
        return Map.of(
                "token", token,
                "type", "Bearer",
                "role", "DRIVER",
                "expiresIn", jwt.guestTtlSeconds());
    }
}
