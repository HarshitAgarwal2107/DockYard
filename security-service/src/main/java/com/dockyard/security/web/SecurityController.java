package com.dockyard.security.web;

import com.dockyard.security.client.DriverActivityClient;
import com.dockyard.security.security.JwtService;
import com.fasterxml.jackson.databind.JsonNode;
import io.jsonwebtoken.Claims;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Security-guard API: login (credentials verified by garage-service) and the
 * aggregated live overview of ONE garage. The gateway validates token
 * signatures; per-garage scoping is enforced HERE via the token's garageId
 * claim.
 */
@RestController
@RequestMapping("/api/security")
public class SecurityController {

    private final RestClient rest;
    private final JwtService jwt;
    private final DriverActivityClient driverActivity;

    public SecurityController(RestClient.Builder lbBuilder, JwtService jwt,
                              DriverActivityClient driverActivity) {
        this.rest = lbBuilder.build();
        this.jwt = jwt;
        this.driverActivity = driverActivity;
    }

    public record LoginRequest(String garageId, String username, String password) { }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody LoginRequest req) {
        if (req.garageId() == null || req.garageId().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "garageId is required");
        }
        JsonNode verified;
        try {
            verified = rest.post()
                    .uri("lb://garage-service/api/garage/{id}/security/verify", req.garageId().trim())
                    .body(Map.of("username", req.username() == null ? "" : req.username(),
                                 "password", req.password() == null ? "" : req.password()))
                    .retrieve().body(JsonNode.class);
        } catch (HttpClientErrorException.Unauthorized e) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "wrong username or password");
        } catch (HttpClientErrorException.NotFound e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "no such garage");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage service is unavailable right now - try again shortly");
        }

        String garageId = verified.path("garageId").asText();
        String username = verified.path("username").asText();
        String garageName = fetchGarageName(garageId);

        Map<String, Object> out = new HashMap<>();
        out.put("token", jwt.issue(username, garageId));
        out.put("garageId", garageId);
        out.put("garageName", garageName);
        out.put("username", username);
        out.put("expiresIn", jwt.ttlSeconds());
        return out;
    }

    /** Live aggregated view: spots/occupancy + active drivers + event feed. */
    @GetMapping("/{garageId}/overview")
    public Map<String, Object> overview(@PathVariable String garageId,
                                        @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String auth) {
        requireGarageToken(auth, garageId);

        JsonNode garage;
        List<Map<String, Object>> spots;
        try {
            garage = rest.get().uri("lb://garage-service/api/garage/{id}", garageId)
                    .retrieve().body(JsonNode.class);
            spots = rest.get().uri("lb://garage-service/api/garage/{id}/spots", garageId)
                    .retrieve().body(new ParameterizedTypeReference<List<Map<String, Object>>>() { });
        } catch (HttpClientErrorException.NotFound e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "no such garage");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage data is unavailable right now - try again shortly");
        }

        JsonNode blueprint = null;
        try {
            String raw = rest.get().uri("lb://garage-service/api/garage/{id}/blueprint", garageId)
                    .retrieve().body(String.class);
            blueprint = new com.fasterxml.jackson.databind.ObjectMapper().readTree(raw);
        } catch (Exception e) { /* no blueprint yet - map just stays empty */ }

        long free = spots.stream().filter(m -> !Boolean.TRUE.equals(m.get("occupied"))).count();

        JsonNode activity = driverActivity.fetchActivity(garageId);

        Map<String, Object> out = new HashMap<>();
        out.put("garageId", garageId);
        out.put("garageName", garage.path("name").asText());
        out.put("status", garage.path("status").asText("DRAFT"));
        out.put("freeCount", free);
        out.put("totalCount", spots.size());
        out.put("spots", spots);
        out.put("blueprint", blueprint);
        out.put("activeDrivers", activity != null ? activity.path("activeDrivers") : List.of());
        out.put("recentEvents", activity != null ? activity.path("recentEvents") : List.of());
        return out;
    }

    /* ---------- helpers ---------- */

    /** token must be a valid SECURITY token whose garageId claim matches */
    private void requireGarageToken(String auth, String garageId) {
        if (auth == null || !auth.startsWith("Bearer ")) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "missing token");
        }
        Claims claims;
        try {
            claims = jwt.parse(auth.substring(7));
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "invalid token");
        }
        if (!"SECURITY".equals(String.valueOf(claims.get("role")))
                || !garageId.equals(String.valueOf(claims.get("garageId")))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,
                    "this token is not authorized for garage '" + garageId + "'");
        }
    }

    private String fetchGarageName(String garageId) {
        try {
            JsonNode g = rest.get().uri("lb://garage-service/api/garage/{id}", garageId)
                    .retrieve().body(JsonNode.class);
            return g.path("name").asText(garageId);
        } catch (RestClientException e) {
            return garageId;
        }
    }
}
