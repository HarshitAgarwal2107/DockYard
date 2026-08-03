package com.dockyard.security.client;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * The ONE place security-service learns what drivers are doing.
 *
 * NOTE (architecture): today this POLLS driver-service's internal activity
 * endpoint. The clean long-term shape is driver-service publishing journey
 * events to a message broker and this client becoming a subscriber - swap the
 * implementation here without touching the controller or the dashboard.
 */
@Component
public class DriverActivityClient {

    private final RestClient rest;

    public DriverActivityClient(RestClient.Builder lbBuilder) {
        this.rest = lbBuilder.build();
    }

    /** { activeDrivers: [...], recentEvents: [...] } or null when unreachable */
    public JsonNode fetchActivity(String garageId) {
        try {
            return rest.get()
                    .uri("lb://driver-service/api/driver/internal/garage/{id}/activity", garageId)
                    .retrieve().body(JsonNode.class);
        } catch (RestClientException e) {
            return null;   // driver-service down -> dashboard still shows spots
        }
    }
}
