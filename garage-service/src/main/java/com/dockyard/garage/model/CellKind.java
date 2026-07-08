package com.dockyard.garage.model;

/** What a single blueprint grid cell represents. Empty cells are simply not stored. */
public enum CellKind {
    SPOT,      // a parking spot - gets a label, later bound to a camera region
    LANE,      // drivable lane
    WALL,
    PILLAR,
    ENTRANCE,
    EXIT
}
