package com.dockyard.driver.model;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * One anonymous driver connected to one garage. Ephemeral, in-memory only.
 *
 * Journey state machine:
 *   CONNECTED -> CAPTURING_PLATE -> VERIFY_PLATE -> ASSIGNING -> ROUTE_READY
 *             -> NAVIGATING -> ARRIVED           (GARAGE_FULL if no free spot)
 */
public class DriverSession {

    public static final String CONNECTED = "CONNECTED";
    public static final String CAPTURING_PLATE = "CAPTURING_PLATE";
    public static final String VERIFY_PLATE = "VERIFY_PLATE";
    public static final String ASSIGNING = "ASSIGNING";
    public static final String ROUTE_READY = "ROUTE_READY";
    public static final String NAVIGATING = "NAVIGATING";
    public static final String ARRIVED = "ARRIVED";
    public static final String EXIT_ROUTING = "EXIT_ROUTING";
    public static final String EXITING = "EXITING";
    public static final String DEPARTED = "DEPARTED";
    public static final String GARAGE_FULL = "GARAGE_FULL";
    public static final String EXPIRED = "EXPIRED";   // reaped; GETs return 404

    private final String sessionId;
    private final String garageId;
    private final String garageName;
    private final String guestToken;
    private final Instant createdAt;
    private volatile Instant lastSeenAt;

    // ---- journey ----
    private volatile String state = CONNECTED;
    private volatile String plate;
    private volatile Map<String, Object> assignedSpot;          // {label, level, x, y}
    private volatile List<Map<String, Double>> route;           // [{x,y}, ...] meters (arrival OR exit route)
    private volatile Map<String, Object> car;                   // {x, y, heading}
    private volatile Instant parkedAt;                          // set when the car parks
    private volatile Long finalParkedSeconds;                   // frozen when the driver leaves
    /** Simulated camera detections {plate,x,y,t} - shaped like real CV output. */
    private final List<Map<String, Object>> detections =
            Collections.synchronizedList(new ArrayList<>());

    public DriverSession(String sessionId, String garageId, String garageName, String guestToken) {
        this.sessionId = sessionId;
        this.garageId = garageId;
        this.garageName = garageName;
        this.guestToken = guestToken;
        this.createdAt = Instant.now();
        this.lastSeenAt = this.createdAt;
    }

    public void touch() { this.lastSeenAt = Instant.now(); }

    public void addDetection(Map<String, Object> d) {
        detections.add(d);
        // keep the log bounded - it's a demo feed, not a datastore
        while (detections.size() > 600) detections.remove(0);
    }

    /** back to CONNECTED with a clean journey (used by /leave) */
    public void resetJourney() {
        state = CONNECTED;
        plate = null;
        assignedSpot = null;
        route = null;
        car = null;
        parkedAt = null;
        finalParkedSeconds = null;
        detections.clear();
    }

    /** live elapsed while parked; the frozen total after leaving; null before */
    public Long getParkedSeconds() {
        if (finalParkedSeconds != null) return finalParkedSeconds;
        if (parkedAt == null) return null;
        return java.time.Duration.between(parkedAt, Instant.now()).getSeconds();
    }

    public void freezeParkedTimer() {
        if (parkedAt != null && finalParkedSeconds == null) {
            finalParkedSeconds = java.time.Duration.between(parkedAt, Instant.now()).getSeconds();
        }
    }

    public String getSessionId() { return sessionId; }
    public String getGarageId() { return garageId; }
    public String getGarageName() { return garageName; }
    public String getGuestToken() { return guestToken; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getLastSeenAt() { return lastSeenAt; }

    public String getState() { return state; }
    public void setState(String state) { this.state = state; }
    public String getPlate() { return plate; }
    public void setPlate(String plate) { this.plate = plate; }
    public Map<String, Object> getAssignedSpot() { return assignedSpot; }
    public void setAssignedSpot(Map<String, Object> assignedSpot) { this.assignedSpot = assignedSpot; }
    public List<Map<String, Double>> getRoute() { return route; }
    public void setRoute(List<Map<String, Double>> route) { this.route = route; }
    public Map<String, Object> getCar() { return car; }
    public void setCar(Map<String, Object> car) { this.car = car; }
    public List<Map<String, Object>> getDetections() { return detections; }
    public Instant getParkedAt() { return parkedAt; }
    public void setParkedAt(Instant parkedAt) { this.parkedAt = parkedAt; }
}
