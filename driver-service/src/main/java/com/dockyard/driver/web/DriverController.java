package com.dockyard.driver.web;

import com.dockyard.driver.activity.GarageActivityLog;
import com.dockyard.driver.model.DriverSession;
import com.dockyard.driver.route.RoutePlanner;
import com.dockyard.driver.sim.CameraFeedSimulator;
import com.dockyard.driver.store.SessionStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.core.ParameterizedTypeReference;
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
 * The driver BFF. All endpoints are PUBLIC (a driver holds no credentials when
 * they scan the entrance QR): the gateway lets /api/driver/** through without
 * a token. Downstream calls resolve via Eureka (lb://), never host:port.
 *
 * The journey flow (plate capture -> verify -> assign -> route -> navigate)
 * is driven by CameraFeedSimulator, the temporary stand-in for the CV layer.
 */
@RestController
@RequestMapping("/api/driver")
public class DriverController {

    private final RestClient rest;
    private final SessionStore sessions;
    private final CameraFeedSimulator cameraSim;
    private final RoutePlanner routePlanner;
    private final GarageActivityLog activity;
    private final ObjectMapper mapper = new ObjectMapper();

    public DriverController(RestClient.Builder lbBuilder, SessionStore sessions,
                            CameraFeedSimulator cameraSim, RoutePlanner routePlanner,
                            GarageActivityLog activity) {
        this.rest = lbBuilder.build();
        this.sessions = sessions;
        this.cameraSim = cameraSim;
        this.routePlanner = routePlanner;
        this.activity = activity;
    }

    public record ConnectRequest(String garageId) { }
    public record PlateConfirmRequest(String plate) { }

    /* ---------- connect / session ---------- */

    /** Scan entry point: validate garage, mint a guest token, open a session. */
    @PostMapping("/connect")
    public Map<String, Object> connect(@RequestBody ConnectRequest req) {
        if (req.garageId() == null || req.garageId().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "garageId is required");
        }
        JsonNode garage = fetchGarage(req.garageId().trim());

        // drivers may only join LIVE garages
        if (!"LIVE".equals(garage.path("status").asText("DRAFT"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "this garage isn't active yet - ask the owner to activate it");
        }

        JsonNode guest;
        try {
            guest = rest.post().uri("lb://auth-service/api/auth/guest").retrieve().body(JsonNode.class);
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "sign-in service is unavailable right now - try again shortly");
        }

        DriverSession s = sessions.create(
                garage.path("id").asText(),
                garage.path("name").asText(),
                guest.path("token").asText());
        activity.record(s.getGarageId(), "driver_connected", null, null, "a driver connected at the entrance");

        Map<String, Object> out = new HashMap<>();
        out.put("sessionId", s.getSessionId());
        out.put("garageId", s.getGarageId());
        out.put("garageName", s.getGarageName());
        out.put("token", s.getGuestToken());
        out.put("state", s.getState());
        return out;
    }

    /** Full journey state - the driver page uses this to RESUME after a refresh. */
    @GetMapping("/session/{sessionId}")
    public Map<String, Object> session(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();
        Map<String, Object> out = new HashMap<>();
        out.put("sessionId", s.getSessionId());
        out.put("garageId", s.getGarageId());
        out.put("garageName", s.getGarageName());
        out.put("state", s.getState());
        out.put("plate", s.getPlate());
        out.put("assignedSpot", s.getAssignedSpot());
        out.put("route", s.getRoute());
        out.put("car", s.getCar());
        out.put("parkedAt", s.getParkedAt() != null ? s.getParkedAt().toString() : null);
        out.put("parkedSeconds", s.getParkedSeconds());
        out.put("createdAt", s.getCreatedAt().toString());
        out.put("lastSeenAt", s.getLastSeenAt().toString());
        return out;
    }

    /* ---------- journey ---------- */

    /** Simulated entrance camera reading the plate (short delay = "reading..."). */
    @PostMapping("/session/{sessionId}/plate/capture")
    public Map<String, Object> capturePlate(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();
        s.setState(DriverSession.CAPTURING_PLATE);
        try { Thread.sleep(1600); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        String plate = cameraSim.readPlate();
        s.setPlate(plate);
        s.setState(DriverSession.VERIFY_PLATE);
        activity.record(s.getGarageId(), "plate_read", plate, null,
                "entrance camera read plate " + plate);
        return Map.of("plate", plate, "state", s.getState());
    }

    /** Driver confirmed (or corrected) the plate: assign a spot + build a route. */
    @PostMapping("/session/{sessionId}/plate/confirm")
    public Map<String, Object> confirmPlate(@PathVariable String sessionId,
                                            @RequestBody PlateConfirmRequest req) {
        DriverSession s = require(sessionId);
        s.touch();
        if (req.plate() == null || req.plate().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "plate is required");
        }
        s.setPlate(req.plate().trim().toUpperCase().replaceAll("\\s+", ""));
        s.setState(DriverSession.ASSIGNING);
        activity.record(s.getGarageId(), "plate_verified", s.getPlate(), null,
                s.getPlate() + " verified by driver");

        JsonNode blueprint = fetchBlueprint(s.getGarageId());
        double[] entry = RoutePlanner.entryPoint(blueprint);

        // 1. claim the nearest free spot (system call, via Eureka)
        JsonNode spot;
        try {
            Map<String, Object> body = new HashMap<>();
            if (entry != null) body.put("nearTo", Map.of("x", entry[0], "y", entry[1]));
            spot = rest.post()
                    .uri("lb://garage-service/api/garage/{id}/spots/assign", s.getGarageId())
                    .body(body)
                    .retrieve().body(JsonNode.class);
        } catch (HttpClientErrorException.Conflict e) {
            s.setState(DriverSession.GARAGE_FULL);
            activity.record(s.getGarageId(), "garage_full", s.getPlate(), null,
                    "no free spot for " + s.getPlate() + " - garage full");
            Map<String, Object> out = new HashMap<>();
            out.put("state", s.getState());
            out.put("message", "no free spots right now - the garage is full");
            return out;
        } catch (RestClientException e) {
            s.setState(DriverSession.CONNECTED);
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage service is unavailable right now - try again shortly");
        }

        Map<String, Object> assigned = new HashMap<>();
        assigned.put("label", spot.path("label").asText());
        assigned.put("level", spot.path("level").asText());
        assigned.put("x", spot.path("x").asDouble());
        assigned.put("y", spot.path("y").asDouble());
        s.setAssignedSpot(assigned);

        // 2. placeholder route entrance -> lane -> spot
        List<Map<String, Double>> route = routePlanner.route(
                blueprint, spot.path("level").asText(),
                spot.path("x").asDouble(), spot.path("y").asDouble());
        s.setRoute(route);

        // 3. car waits at the route start
        Map<String, Double> start = route.get(0), next = route.get(Math.min(1, route.size() - 1));
        Map<String, Object> car = new HashMap<>();
        car.put("x", start.get("x"));
        car.put("y", start.get("y"));
        car.put("heading", Math.round(Math.toDegrees(Math.atan2(
                next.get("y") - start.get("y"), next.get("x") - start.get("x"))) + 90));
        s.setCar(car);

        s.setState(DriverSession.ROUTE_READY);
        activity.record(s.getGarageId(), "spot_assigned", s.getPlate(),
                String.valueOf(assigned.get("label")),
                s.getPlate() + " assigned spot " + assigned.get("label"));
        Map<String, Object> out = new HashMap<>();
        out.put("state", s.getState());
        out.put("assignedSpot", assigned);
        out.put("route", route);
        return out;
    }

    /** Kick off the simulated drive (detections move the car until ARRIVED). */
    @PostMapping("/session/{sessionId}/navigation/start")
    public Map<String, Object> startNavigation(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();
        if (!DriverSession.ROUTE_READY.equals(s.getState()) && !DriverSession.NAVIGATING.equals(s.getState())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "no route ready to navigate");
        }
        s.setState(DriverSession.NAVIGATING);
        String spotLabel = s.getAssignedSpot() != null ? String.valueOf(s.getAssignedSpot().get("label")) : null;
        activity.record(s.getGarageId(), "navigating", s.getPlate(), spotLabel,
                s.getPlate() + " heading to " + spotLabel);
        cameraSim.startDrive(s, DriverSession.ARRIVED, () -> {
            s.setParkedAt(java.time.Instant.now());   // the parking timer starts here
            activity.record(s.getGarageId(), "arrived", s.getPlate(), spotLabel,
                    s.getPlate() + " arrived at " + spotLabel);
        });
        return Map.of("state", s.getState());
    }

    /**
     * Leave. When PARKED this starts the exit journey: the spot stays occupied
     * while the (simulated) car drives spot -> exit, and is released only when
     * the car actually departs. In any earlier state it's an instant cancel:
     * release + reset.
     */
    @PostMapping("/session/{sessionId}/leave")
    public Map<String, Object> leave(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();

        if (DriverSession.ARRIVED.equals(s.getState()) && s.getAssignedSpot() != null) {
            Map<String, Object> spot = s.getAssignedSpot();
            String label = String.valueOf(spot.get("label"));
            s.freezeParkedTimer();
            s.setState(DriverSession.EXIT_ROUTING);

            JsonNode blueprint = fetchBlueprint(s.getGarageId());
            List<Map<String, Double>> exit = routePlanner.exitRoute(
                    blueprint, String.valueOf(spot.get("level")),
                    ((Number) spot.get("x")).doubleValue(), ((Number) spot.get("y")).doubleValue());
            s.setRoute(exit);

            s.setState(DriverSession.EXITING);
            activity.record(s.getGarageId(), "exiting", s.getPlate(), label,
                    s.getPlate() + " leaving " + label + " - heading to the exit");
            cameraSim.startDrive(s, DriverSession.DEPARTED, () -> {
                try {
                    rest.post().uri("lb://garage-service/api/garage/{id}/spots/{label}/release",
                                    s.getGarageId(), label)
                            .retrieve().toBodilessEntity();
                } catch (RestClientException e) { /* reaper will retry via expiry if needed */ }
                activity.record(s.getGarageId(), "departed", s.getPlate(), label,
                        s.getPlate() + " departed - spot " + label + " is free again");
                s.setAssignedSpot(null);   // the assignment is over; timer stays frozen
            });
            Map<String, Object> out = new HashMap<>();
            out.put("state", s.getState());
            out.put("route", exit);
            out.put("parkedSeconds", s.getParkedSeconds());
            return out;
        }

        // not parked: instant cancel (also used by "connect to a different garage")
        cameraSim.stopDrive(sessionId);
        if (s.getAssignedSpot() != null) {
            String label = String.valueOf(s.getAssignedSpot().get("label"));
            try {
                rest.post().uri("lb://garage-service/api/garage/{id}/spots/{label}/release",
                                s.getGarageId(), label)
                        .retrieve().toBodilessEntity();
            } catch (RestClientException e) { /* spot may already be gone - not fatal */ }
            activity.record(s.getGarageId(), "left", s.getPlate(), label,
                    (s.getPlate() != null ? s.getPlate() : "driver") + " left - spot " + label + " is free again");
        }
        s.resetJourney();
        return Map.of("state", s.getState());
    }

    /** After DEPARTED: reset the journey so the same session can go again. */
    @PostMapping("/session/{sessionId}/reset")
    public Map<String, Object> reset(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();
        cameraSim.stopDrive(sessionId);
        s.resetJourney();
        return Map.of("state", s.getState());
    }

    /* ---------- the aggregated view the page polls ---------- */

    @GetMapping("/session/{sessionId}/view")
    public Map<String, Object> view(@PathVariable String sessionId) {
        DriverSession s = require(sessionId);
        s.touch();

        JsonNode blueprint = fetchBlueprint(s.getGarageId());

        List<Map<String, Object>> spots;
        try {
            spots = rest.get()
                    .uri("lb://garage-service/api/garage/{id}/spots", s.getGarageId())
                    .retrieve().body(new ParameterizedTypeReference<List<Map<String, Object>>>() { });
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage data is unavailable right now - try again shortly");
        }

        long free = spots.stream().filter(m -> !Boolean.TRUE.equals(m.get("occupied"))).count();

        Map<String, Object> out = new HashMap<>();
        out.put("garageId", s.getGarageId());
        out.put("garageName", s.getGarageName());
        out.put("blueprint", blueprint);
        out.put("spots", spots);
        out.put("freeCount", free);
        out.put("totalCount", spots.size());
        // journey
        out.put("state", s.getState());
        out.put("plate", s.getPlate());
        out.put("assignedSpot", s.getAssignedSpot());
        out.put("route", s.getRoute());
        out.put("car", s.getCar());
        out.put("parkedAt", s.getParkedAt() != null ? s.getParkedAt().toString() : null);
        out.put("parkedSeconds", s.getParkedSeconds());
        return out;
    }

    /* ---------- internal: security-service activity feed ---------- */

    /**
     * INTERNAL, called by security-service via Eureka: everything happening in
     * one garage right now. (Later this becomes an event stream on a broker;
     * see GarageActivityLog.)
     */
    @GetMapping("/internal/garage/{garageId}/activity")
    public Map<String, Object> garageActivity(@PathVariable String garageId) {
        List<Map<String, Object>> drivers = sessions.byGarage(garageId).stream()
                .filter(s -> !DriverSession.CONNECTED.equals(s.getState())
                        && !DriverSession.DEPARTED.equals(s.getState()))   // idle/finished aren't interesting
                .map(s -> {
                    Map<String, Object> d = new HashMap<>();
                    d.put("sessionId", s.getSessionId());
                    d.put("plate", s.getPlate());
                    d.put("state", s.getState());
                    d.put("assignedSpot", s.getAssignedSpot());
                    d.put("car", s.getCar());
                    d.put("parkedSeconds", s.getParkedSeconds());   // dwell time for the dashboard
                    return d;
                })
                .toList();
        Map<String, Object> out = new HashMap<>();
        out.put("garageId", garageId);
        out.put("activeDrivers", drivers);
        out.put("recentEvents", activity.recent(garageId, 40));
        return out;
    }

    /* ---------- downstream helpers ---------- */

    private DriverSession require(String sessionId) {
        return sessions.get(sessionId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "unknown or expired session - scan the QR again"));
    }

    private JsonNode fetchGarage(String id) {
        try {
            return rest.get().uri("lb://garage-service/api/garage/{id}", id).retrieve().body(JsonNode.class);
        } catch (HttpClientErrorException.NotFound e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,
                    "no garage found for code '" + id + "' - double-check the QR / id");
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage service is unavailable right now - try again shortly");
        }
    }

    private JsonNode fetchBlueprint(String garageId) {
        try {
            String raw = rest.get()
                    .uri("lb://garage-service/api/garage/{id}/blueprint", garageId)
                    .retrieve().body(String.class);
            return mapper.readTree(raw);
        } catch (HttpClientErrorException.NotFound e) {
            return null;   // garage exists but no blueprint saved yet
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "garage data is unavailable right now - try again shortly");
        }
    }
}
