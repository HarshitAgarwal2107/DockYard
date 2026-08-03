package com.dockyard.garage.model;

import jakarta.persistence.*;

/**
 * One parking spot, flattened out of the blueprint JSON on every save so the
 * occupancy pipeline (CV service, driver view) can work against plain rows.
 * Identified within a garage by (level, label); occupancy survives blueprint
 * re-saves as long as the spot keeps its label.
 */
@Entity
@Table(name = "spot", uniqueConstraints = @UniqueConstraint(columnNames = {"garageId", "level", "label"}))
public class Spot {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String garageId;

    @Column(nullable = false)
    private String level;

    @Column(nullable = false)
    private String label;

    @Column(nullable = false)
    private boolean occupied = false;

    /** Centre of the spot in world meters (from the blueprint), for routing
        and nearest-spot assignment. */
    @Column(nullable = false)
    private double x = 0;

    @Column(nullable = false)
    private double y = 0;

    protected Spot() { }

    public Spot(String garageId, String level, String label) {
        this.garageId = garageId;
        this.level = level;
        this.label = label;
    }

    public Long getId() { return id; }
    public String getGarageId() { return garageId; }
    public String getLevel() { return level; }
    public String getLabel() { return label; }
    public boolean isOccupied() { return occupied; }
    public void setOccupied(boolean occupied) { this.occupied = occupied; }
    public double getX() { return x; }
    public double getY() { return y; }
    public void setCenter(double x, double y) { this.x = x; this.y = y; }
}
