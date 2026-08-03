package com.dockyard.garage.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;

import java.time.Instant;

@Entity
public class Garage {

    /** Human-friendly slug, e.g. "riverside-mall-3f2a". Used in URLs and QR codes. */
    @Id
    private String id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private Instant createdAt;

    /**
     * Lifecycle: DRAFT (being set up) or LIVE (drivers may connect).
     * Nullable on purpose so schema migration over existing rows succeeds;
     * null reads as DRAFT.
     */
    @Column
    private String status;

    @Column
    private Instant activatedAt;

    /**
     * Username of the owner who created this garage (from the gateway's X-User
     * header). Nullable for migration: legacy garages with null owner stay
     * visible to any owner until re-saved.
     */
    @Column
    private String ownerUsername;

    protected Garage() { }

    public Garage(String id, String name) {
        this.id = id;
        this.name = name;
        this.createdAt = Instant.now();
        this.status = "DRAFT";
    }

    public Garage(String id, String name, String ownerUsername) {
        this(id, name);
        this.ownerUsername = ownerUsername;
    }

    public String getOwnerUsername() { return ownerUsername; }
    public void setOwnerUsername(String ownerUsername) { this.ownerUsername = ownerUsername; }

    public String getId() { return id; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public Instant getCreatedAt() { return createdAt; }
    public String getStatus() { return status == null ? "DRAFT" : status; }
    public void setStatus(String status) { this.status = status; }
    public Instant getActivatedAt() { return activatedAt; }
    public void setActivatedAt(Instant activatedAt) { this.activatedAt = activatedAt; }
}
