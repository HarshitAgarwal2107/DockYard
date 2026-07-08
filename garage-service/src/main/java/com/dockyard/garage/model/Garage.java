package com.dockyard.garage.model;

import jakarta.persistence.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

@Entity
public class Garage {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String name;

    /** Username from the gateway's X-User header. Every query is scoped to it. */
    @Column(nullable = false)
    private String ownerUsername;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private Instant updatedAt;

    @OneToMany(mappedBy = "garage", cascade = CascadeType.ALL, orphanRemoval = true)
    @OrderBy("levelIndex")
    private List<Level> levels = new ArrayList<>();

    protected Garage() { }

    public Garage(String name, String ownerUsername) {
        this.name = name;
        this.ownerUsername = ownerUsername;
        this.createdAt = Instant.now();
        this.updatedAt = this.createdAt;
    }

    public void addLevel(Level level) {
        level.setGarage(this);
        levels.add(level);
    }

    public void touch() { this.updatedAt = Instant.now(); }

    public Long getId() { return id; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getOwnerUsername() { return ownerUsername; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public List<Level> getLevels() { return levels; }
}
