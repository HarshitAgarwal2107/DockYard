package com.dockyard.garage.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Lob;

import java.time.Instant;

/** The editor's blueprint JSON, stored verbatim (one per garage). */
@Entity
public class Blueprint {

    @Id
    private String garageId;

    @Lob
    @Column(nullable = false)
    private String json;

    @Column(nullable = false)
    private Instant updatedAt;

    protected Blueprint() { }

    public Blueprint(String garageId, String json) {
        this.garageId = garageId;
        this.json = json;
        this.updatedAt = Instant.now();
    }

    public String getGarageId() { return garageId; }
    public String getJson() { return json; }
    public void setJson(String json) { this.json = json; this.updatedAt = Instant.now(); }
    public Instant getUpdatedAt() { return updatedAt; }
}
