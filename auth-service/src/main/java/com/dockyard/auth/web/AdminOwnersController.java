package com.dockyard.auth.web;

import com.dockyard.auth.model.Role;
import com.dockyard.auth.model.User;
import com.dockyard.auth.repo.UserRepository;
import org.mindrot.jbcrypt.BCrypt;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

/**
 * INTERNAL owner-account management, called service-to-service by
 * master-admin-service via Eureka (lb://auth-service). auth-service stays the
 * single identity store; the MASTER role is enforced at the edge in
 * master-admin-service, so these endpoints trust their caller (same "system
 * operation" pattern as garage-service's spot assign/release).
 */
@RestController
@RequestMapping("/api/auth/internal/owners")
public class AdminOwnersController {

    private final UserRepository users;

    public AdminOwnersController(UserRepository users) {
        this.users = users;
    }

    public record CreateOwnerRequest(String username, String password) { }
    public record EnabledRequest(boolean enabled) { }
    public record OwnerDto(String username, boolean enabled, String createdAt) {
        static OwnerDto of(User u) {
            return new OwnerDto(u.getUsername(), u.isEnabled(),
                    u.getCreatedAt() != null ? u.getCreatedAt().toString() : null);
        }
    }

    @GetMapping
    public List<OwnerDto> list() {
        return users.findByRoleOrderByUsernameAsc(Role.OWNER).stream().map(OwnerDto::of).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public OwnerDto create(@RequestBody CreateOwnerRequest req) {
        String username = req.username() == null ? "" : req.username().trim();
        if (username.isEmpty() || req.password() == null || req.password().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "username and password are both required");
        }
        if (users.existsByUsername(username)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "that username is already taken");
        }
        User u = users.save(new User(username, BCrypt.hashpw(req.password(), BCrypt.gensalt()), Role.OWNER));
        return OwnerDto.of(u);
    }

    @PostMapping("/{username}/enabled")
    public OwnerDto setEnabled(@PathVariable String username, @RequestBody EnabledRequest req) {
        User u = owner(username);
        u.setEnabled(req.enabled());
        return OwnerDto.of(users.save(u));
    }

    @DeleteMapping("/{username}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable String username) {
        users.delete(owner(username));
    }

    private User owner(String username) {
        User u = users.findByUsername(username)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "no such owner"));
        if (u.getRole() != Role.OWNER) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "not an owner account");
        }
        return u;
    }
}
