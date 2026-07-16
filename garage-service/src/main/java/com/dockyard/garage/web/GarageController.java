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
 * validating the JWT; writes require OWNER. The driver scan flow reads garage
 * metadata, blueprint and spots WITHOUT any token (those GETs are on the
 * gateway's open list), so read endpoints never look at the role headers.
 */
@RestController
@RequestMapping("/api/garage")
public class GarageController {

    private final GarageService service;

    public GarageController(GarageService service) {
        this.service = service;
    }

    public record GarageDto(String id, String name, Instant createdAt) {
        static GarageDto of(Garage g) { return new GarageDto(g.getId(), g.getName(), g.getCreatedAt()); }
    }
    public record SpotDto(String level, String label, boolean occupied) {
        static SpotDto of(Spot s) { return new SpotDto(s.getLevel(), s.getLabel(), s.isOccupied()); }
    }
    public record CreateRequest(String name) { }

    @GetMapping
    public List<GarageDto> list() {
        return service.list().stream().map(GarageDto::of).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public GarageDto create(@RequestHeader(value = "X-Role", required = false) String role,
                            @RequestBody CreateRequest req) {
        requireOwner(role);
        return GarageDto.of(service.create(req.name()));
    }

    @GetMapping("/{id}")
    public GarageDto get(@PathVariable String id) {
        return GarageDto.of(service.get(id));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@RequestHeader(value = "X-Role", required = false) String role,
                       @PathVariable String id) {
        requireOwner(role);
        service.delete(id);
    }

    @PutMapping(value = "/{id}/blueprint", consumes = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> saveBlueprint(@RequestHeader(value = "X-Role", required = false) String role,
                                             @PathVariable String id,
                                             @RequestBody String json) {
        requireOwner(role);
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

    private void requireOwner(String role) {
        if (!"OWNER".equals(role)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "owner role required");
        }
    }
}
