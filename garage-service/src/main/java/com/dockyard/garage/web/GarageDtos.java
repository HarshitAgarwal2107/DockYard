package com.dockyard.garage.web;

import java.time.Instant;
import java.util.List;

/** Request/response shapes for the garage CRUD + blueprint endpoints. */
public final class GarageDtos {

    private GarageDtos() { }

    public record CellDto(int row, int col, String kind, String label) { }

    public record LevelDto(String name, int rows, int cols, List<CellDto> cells) { }

    /** Card shown on the owner dashboard list. */
    public record GarageSummary(Long id, String name, int levelCount, int spotCount, Instant updatedAt) { }

    /** Full blueprint, as the editor loads and saves it. */
    public record GarageDetail(Long id, String name, List<LevelDto> levels) { }

    public record CreateGarageRequest(String name) { }

    /** Whole-blueprint save: replaces every level of the garage. */
    public record LayoutRequest(String name, List<LevelDto> levels) { }
}
