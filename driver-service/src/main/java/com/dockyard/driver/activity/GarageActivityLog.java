package com.dockyard.driver.activity;

import org.springframework.stereotype.Component;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Rolling in-memory journey-event log, per garage. security-service polls
 * this through the internal activity endpoint.
 *
 * NOTE (architecture): the clean long-term shape is driver-service PUBLISHING
 * these events to a message broker that security-service subscribes to.
 * Aggregation-by-polling is the pragmatic stand-in; this class is the single
 * seam to replace with an event publisher later.
 */
@Component
public class GarageActivityLog {

    private static final int MAX_EVENTS_PER_GARAGE = 120;

    private final Map<String, Deque<Map<String, Object>>> byGarage = new ConcurrentHashMap<>();

    public void record(String garageId, String type, String plate, String spotLabel, String text) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("t", System.currentTimeMillis());
        e.put("type", type);
        if (plate != null) e.put("plate", plate);
        if (spotLabel != null) e.put("spotLabel", spotLabel);
        e.put("text", text);
        Deque<Map<String, Object>> q = byGarage.computeIfAbsent(garageId, k -> new ArrayDeque<>());
        synchronized (q) {
            q.addFirst(e);                       // newest first
            while (q.size() > MAX_EVENTS_PER_GARAGE) q.removeLast();
        }
    }

    /** newest-first snapshot */
    public List<Map<String, Object>> recent(String garageId, int limit) {
        Deque<Map<String, Object>> q = byGarage.get(garageId);
        if (q == null) return List.of();
        synchronized (q) {
            return new ArrayList<>(q).subList(0, Math.min(limit, q.size()));
        }
    }
}
