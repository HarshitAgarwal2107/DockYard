package com.dockyard.garage.web;

import com.dockyard.garage.service.GarageService;
import com.dockyard.garage.web.GarageDtos.*;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

/**
 * Owner-facing garage CRUD. Identity comes from the X-User / X-Role headers the
 * gateway sets after validating the JWT - a valid DRIVER or SECURITY token gets
 * through the gateway, so the role must be enforced here.
 */
@RestController
@RequestMapping("/api/garage/garages")
public class GarageController {

    private final GarageService service;

    public GarageController(GarageService service) {
        this.service = service;
    }

    @GetMapping
    public List<GarageSummary> list(@RequestHeader("X-User") String user,
                                    @RequestHeader("X-Role") String role) {
        requireOwner(role);
        return service.listFor(user);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public GarageDetail create(@RequestHeader("X-User") String user,
                               @RequestHeader("X-Role") String role,
                               @RequestBody CreateGarageRequest req) {
        requireOwner(role);
        return service.create(user, req.name());
    }

    @GetMapping("/{id}")
    public GarageDetail get(@RequestHeader("X-User") String user,
                            @RequestHeader("X-Role") String role,
                            @PathVariable Long id) {
        requireOwner(role);
        return service.get(user, id);
    }

    @PutMapping("/{id}/layout")
    public GarageDetail saveLayout(@RequestHeader("X-User") String user,
                                   @RequestHeader("X-Role") String role,
                                   @PathVariable Long id,
                                   @RequestBody LayoutRequest layout) {
        requireOwner(role);
        return service.saveLayout(user, id, layout);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@RequestHeader("X-User") String user,
                       @RequestHeader("X-Role") String role,
                       @PathVariable Long id) {
        requireOwner(role);
        service.delete(user, id);
    }

    private void requireOwner(String role) {
        if (!"OWNER".equals(role)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "owner role required");
        }
    }
}
