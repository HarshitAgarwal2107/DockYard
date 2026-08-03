package com.dockyard.driver.store;

import com.dockyard.driver.model.DriverSession;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** In-memory driver sessions; idle ones age out after a few hours. */
@Component
public class SessionStore {

    private static final Duration IDLE_TTL = Duration.ofHours(6);

    private final Map<String, DriverSession> sessions = new ConcurrentHashMap<>();

    public DriverSession create(String garageId, String garageName, String guestToken) {
        prune();
        DriverSession s = new DriverSession(UUID.randomUUID().toString(), garageId, garageName, guestToken);
        sessions.put(s.getSessionId(), s);
        return s;
    }

    public Optional<DriverSession> get(String sessionId) {
        prune();
        DriverSession s = sessions.get(sessionId);
        if (s != null && DriverSession.EXPIRED.equals(s.getState())) return Optional.empty();
        return Optional.ofNullable(s);
    }

    /** snapshot of every live session (for the reaper) */
    public java.util.List<DriverSession> all() {
        return new java.util.ArrayList<>(sessions.values());
    }

    public void remove(String sessionId) {
        sessions.remove(sessionId);
    }

    /** all live sessions currently connected to one garage */
    public java.util.List<DriverSession> byGarage(String garageId) {
        prune();
        return sessions.values().stream()
                .filter(s -> s.getGarageId().equals(garageId))
                .sorted(java.util.Comparator.comparing(DriverSession::getCreatedAt))
                .toList();
    }

    private void prune() {
        Instant cutoff = Instant.now().minus(IDLE_TTL);
        sessions.values().removeIf(s -> s.getLastSeenAt().isBefore(cutoff));
    }
}
