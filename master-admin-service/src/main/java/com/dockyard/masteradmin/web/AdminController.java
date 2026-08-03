package com.dockyard.masteradmin.web;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

/**
 * Master-admin API. /api/admin/login is gateway-open (the master holds no token
 * yet); every other endpoint requires a valid token and MASTER role, enforced
 * from the gateway-forwarded X-Role header. Owner accounts live in auth-service,
 * reached here over Eureka (lb://auth-service).
 */
@RestController
@RequestMapping("/api/admin")
public class AdminController {

    private final RestClient rest;

    public AdminController(RestClient.Builder lbBuilder) {
        this.rest = lbBuilder.build();
    }

    public record LoginRequest(String username, String password) { }
    public record OwnerRequest(String username, String password) { }
    public record EnabledRequest(boolean enabled) { }

    /* ---------- master login ---------- */

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody LoginRequest req) {
        JsonNode auth;
        try {
            auth = rest.post().uri("lb://auth-service/api/auth/login")
                    .body(Map.of("username", req.username() == null ? "" : req.username(),
                                 "password", req.password() == null ? "" : req.password()))
                    .retrieve().body(JsonNode.class);
        } catch (HttpClientErrorException.Unauthorized e) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "wrong username or password");
        } catch (HttpClientErrorException.Forbidden e) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "this account has been disabled");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "sign-in service is unavailable right now - try again shortly");
        }
        if (auth == null || !"MASTER".equals(auth.path("role").asText())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "this console is for master admins only");
        }
        return Map.of(
                "token", auth.path("token").asText(),
                "username", req.username(),
                "role", "MASTER");
    }

    /* ---------- owner accounts (MASTER only) ---------- */

    @GetMapping("/owners")
    public List<Map<String, Object>> listOwners(@RequestHeader(value = "X-Role", required = false) String role) {
        requireMaster(role);
        try {
            return rest.get().uri("lb://auth-service/api/auth/internal/owners")
                    .retrieve().body(new ParameterizedTypeReference<List<Map<String, Object>>>() { });
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "account service is unavailable right now - try again shortly");
        }
    }

    @PostMapping("/owners")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> createOwner(@RequestHeader(value = "X-Role", required = false) String role,
                                           @RequestBody OwnerRequest req) {
        requireMaster(role);
        try {
            return rest.post().uri("lb://auth-service/api/auth/internal/owners")
                    .body(Map.of("username", req.username() == null ? "" : req.username(),
                                 "password", req.password() == null ? "" : req.password()))
                    .retrieve().body(new ParameterizedTypeReference<Map<String, Object>>() { });
        } catch (HttpClientErrorException.Conflict e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "that username is already taken");
        } catch (HttpClientErrorException.BadRequest e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "username and password are both required");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "account service is unavailable right now - try again shortly");
        }
    }

    @PostMapping("/owners/{username}/enabled")
    public Map<String, Object> setEnabled(@RequestHeader(value = "X-Role", required = false) String role,
                                          @PathVariable String username,
                                          @RequestBody EnabledRequest req) {
        requireMaster(role);
        try {
            return rest.post().uri("lb://auth-service/api/auth/internal/owners/{u}/enabled", username)
                    .body(Map.of("enabled", req.enabled()))
                    .retrieve().body(new ParameterizedTypeReference<Map<String, Object>>() { });
        } catch (HttpClientErrorException.NotFound e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "no such owner");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "account service is unavailable right now - try again shortly");
        }
    }

    @DeleteMapping("/owners/{username}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteOwner(@RequestHeader(value = "X-Role", required = false) String role,
                            @PathVariable String username) {
        requireMaster(role);
        try {
            rest.delete().uri("lb://auth-service/api/auth/internal/owners/{u}", username)
                    .retrieve().toBodilessEntity();
        } catch (HttpClientErrorException.NotFound e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "no such owner");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "account service is unavailable right now - try again shortly");
        }
    }

    private void requireMaster(String role) {
        if (!"MASTER".equals(role)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "master admin role required");
        }
    }
}
