package com.dockyard.driver.store;

import com.dockyard.driver.activity.GarageActivityLog;
import com.dockyard.driver.model.DriverSession;
import com.dockyard.driver.sim.CameraFeedSimulator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.cloud.client.loadbalancer.LoadBalanced;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.time.Duration;
import java.time.Instant;

/**
 * THE LEAK FIX: a session whose page stopped polling (closed tab, dead phone,
 * lost connection) is expired after SESSION_TTL of silence, and any spot it
 * still holds is released back to the pool. The /view poll refreshes
 * lastSeenAt, so open pages are never reaped.
 */
@Component
public class SessionReaper {

    private static final Logger log = LoggerFactory.getLogger(SessionReaper.class);

    private final SessionStore sessions;
    private final CameraFeedSimulator cameraSim;
    private final GarageActivityLog activity;
    private final RestClient rest;
    private final long ttlSeconds;

    public SessionReaper(SessionStore sessions, CameraFeedSimulator cameraSim,
                         GarageActivityLog activity, @LoadBalanced RestClient.Builder lbBuilder,
                         @Value("${dockyard.session-ttl-seconds:180}") long ttlSeconds) {
        this.sessions = sessions;
        this.cameraSim = cameraSim;
        this.activity = activity;
        this.rest = lbBuilder.build();
        this.ttlSeconds = ttlSeconds;
    }

    @Scheduled(fixedDelay = 30_000)
    public void reap() {
        Instant cutoff = Instant.now().minus(Duration.ofSeconds(ttlSeconds));
        for (DriverSession s : sessions.all()) {
            if (!s.getLastSeenAt().isBefore(cutoff)) continue;

            cameraSim.stopDrive(s.getSessionId());
            String label = s.getAssignedSpot() != null
                    ? String.valueOf(s.getAssignedSpot().get("label")) : null;
            if (label != null && !DriverSession.DEPARTED.equals(s.getState())) {
                try {
                    rest.post().uri("lb://garage-service/api/garage/{id}/spots/{label}/release",
                                    s.getGarageId(), label)
                            .retrieve().toBodilessEntity();
                    activity.record(s.getGarageId(), "session_expired", s.getPlate(), label,
                            "session abandoned - spot " + label + " freed automatically");
                } catch (RestClientException e) {
                    log.warn("reaper could not release spot {} of garage {}: {}",
                            label, s.getGarageId(), e.getMessage());
                    continue;   // keep the session; retry next sweep
                }
            }
            s.setState(DriverSession.EXPIRED);
            sessions.remove(s.getSessionId());
            log.info("reaped abandoned session {} (garage {}, spot {})",
                    s.getSessionId(), s.getGarageId(), label);
        }
    }
}
