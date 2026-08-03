package com.dockyard.garage.web;

import com.dockyard.garage.model.Garage;
import com.dockyard.garage.model.Spot;
import com.dockyard.garage.service.GarageService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * Garage + blueprint + spots API. The gateway forwards X-User / X-Role after
 * validating the JWT; writes require OWNER and are scoped to the owning user
 * (an owner sees and mutates only their own garages; legacy null-owner garages
 * are claimed on first mutation). The driver/security read flow reaches garage
 * metadata, blueprint and spots WITHOUT any token (gateway-open GETs), so those
 * read endpoints never look at the headers.
 */
@RestController
@RequestMapping("/api/garage")
public class GarageController {

    private final GarageService service;

    public GarageController(GarageService service) {
        this.service = service;
    }

    public record GarageDto(String id, String name, String status, String owner, Instant createdAt, Instant activatedAt) {
        static GarageDto of(Garage g) {
            return new GarageDto(g.getId(), g.getName(), g.getStatus(), g.getOwnerUsername(), g.getCreatedAt(), g.getActivatedAt());
        }
    }
    public record SpotDto(String level, String label, boolean occupied, double x, double y) {
        static SpotDto of(Spot s) { return new SpotDto(s.getLevel(), s.getLabel(), s.isOccupied(), s.getX(), s.getY()); }
    }
    public record CreateRequest(String name) { }
    public record NearTo(double x, double y) { }
    public record AssignRequest(NearTo nearTo) { }
    public record CredentialsRequest(String username, String password) { }

    @GetMapping
    public List<GarageDto> list(@RequestHeader(value = "X-Role", required = false) String role,
                                @RequestHeader(value = "X-User", required = false) String user) {
        requireOwner(role);
        return service.listFor(user).stream().map(GarageDto::of).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public GarageDto create(@RequestHeader(value = "X-Role", required = false) String role,
                            @RequestHeader(value = "X-User", required = false) String user,
                            @RequestBody CreateRequest req) {
        requireOwner(role);
        return GarageDto.of(service.create(req.name(), user));
    }

    @GetMapping("/{id}")
    public GarageDto get(@PathVariable String id) {
        return GarageDto.of(service.get(id));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@RequestHeader(value = "X-Role", required = false) String role,
                       @RequestHeader(value = "X-User", required = false) String user,
                       @PathVariable String id) {
        requireOwnerOf(role, user, id);
        service.delete(id);
    }

    @PutMapping(value = "/{id}/blueprint", consumes = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> saveBlueprint(@RequestHeader(value = "X-Role", required = false) String role,
                                             @RequestHeader(value = "X-User", required = false) String user,
                                             @PathVariable String id,
                                             @RequestBody String json) {
        requireOwnerOf(role, user, id);
        int spotCount = service.saveBlueprint(id, json);
        return Map.of("garageId", id, "spots", spotCount);
    }

    @GetMapping(value = "/{id}/blueprint", produces = MediaType.APPLICATION_JSON_VALUE)
    public String getBlueprint(@PathVariable String id) {
        return service.getBlueprint(id);
    }

    @GetMapping("/{id}/spots")
    public List<SpotDto> spots(@PathVariable String id) {
        return service.spots(id).stream().map(SpotDto::of).toList();
    }

    /*
     * Spot assign/release are SYSTEM operations: driver-service calls them
     * directly via Eureka (lb://garage-service), not through the gateway, so
     * there is no X-Role header and no owner check.
     */

    @PostMapping("/{id}/spots/assign")
    public SpotDto assign(@PathVariable String id, @RequestBody(required = false) AssignRequest req) {
        Double nx = (req != null && req.nearTo() != null) ? req.nearTo().x() : null;
        Double ny = (req != null && req.nearTo() != null) ? req.nearTo().y() : null;
        return SpotDto.of(service.assign(id, nx, ny));
    }

    @PostMapping("/{id}/spots/{label}/release")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void release(@PathVariable String id, @PathVariable String label) {
        service.release(id, label);
    }

    /* ---------- lifecycle + security account ---------- */

    @PostMapping("/{id}/security")
    public Map<String, String> setSecurity(@RequestHeader(value = "X-Role", required = false) String role,
                                           @RequestHeader(value = "X-User", required = false) String user,
                                           @PathVariable String id,
                                           @RequestBody CredentialsRequest req) {
        requireOwnerOf(role, user, id);
        var acct = service.setSecurity(id, req.username(), req.password());
        return Map.of("garageId", id, "username", acct.getUsername());
    }

    /** INTERNAL: called by security-service via Eureka (no gateway, no role header). */
    @PostMapping("/{id}/security/verify")
    public Map<String, String> verifySecurity(@PathVariable String id,
                                              @RequestBody CredentialsRequest req) {
        var acct = service.verifySecurity(id, req.username(), req.password());
        return Map.of("garageId", id, "username", acct.getUsername());
    }

    @PostMapping("/{id}/activate")
    public GarageDto activate(@RequestHeader(value = "X-Role", required = false) String role,
                              @RequestHeader(value = "X-User", required = false) String user,
                              @PathVariable String id) {
        requireOwnerOf(role, user, id);
        return GarageDto.of(service.activate(id));
    }

    @PostMapping("/{id}/deactivate")
    public GarageDto deactivate(@RequestHeader(value = "X-Role", required = false) String role,
                                @RequestHeader(value = "X-User", required = false) String user,
                                @PathVariable String id) {
        requireOwnerOf(role, user, id);
        return GarageDto.of(service.deactivate(id));
    }

    /** Owner-side helper: does this garage have security credentials yet? */
    @GetMapping("/{id}/security")
    public Map<String, Object> securityStatus(@PathVariable String id) {
        return Map.of("garageId", id, "configured", service.hasSecurityAccount(id));
    }

    private void requireOwner(String role) {
        if (!"OWNER".equals(role)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "owner role required");
        }
    }

    /** OWNER role AND ownership of this specific garage (claims legacy garages). */
    private void requireOwnerOf(String role, String user, String id) {
        requireOwner(role);
        service.getOwned(id, user);
    }
}
