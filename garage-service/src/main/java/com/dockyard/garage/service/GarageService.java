package com.dockyard.garage.service;

import com.dockyard.garage.model.Cell;
import com.dockyard.garage.model.CellKind;
import com.dockyard.garage.model.Garage;
import com.dockyard.garage.model.Level;
import com.dockyard.garage.repo.GarageRepository;
import com.dockyard.garage.web.GarageDtos.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

@Service
public class GarageService {

    /** Grid dimensions of the starter level, and the hard cap either axis may grow to. */
    public static final int DEFAULT_ROWS = 14;
    public static final int DEFAULT_COLS = 24;
    public static final int MAX_DIM = 60;

    private final GarageRepository garages;

    public GarageService(GarageRepository garages) {
        this.garages = garages;
    }

    @Transactional(readOnly = true)
    public List<GarageSummary> listFor(String owner) {
        return garages.findByOwnerUsernameOrderByUpdatedAtDesc(owner).stream()
                .map(this::toSummary)
                .toList();
    }

    @Transactional
    public GarageDetail create(String owner, String name) {
        String trimmed = name == null ? "" : name.trim();
        if (trimmed.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "garage name is required");
        }
        Garage garage = new Garage(trimmed, owner);
        garage.addLevel(new Level("Level 1", 0, DEFAULT_ROWS, DEFAULT_COLS));
        return toDetail(garages.save(garage));
    }

    @Transactional(readOnly = true)
    public GarageDetail get(String owner, Long id) {
        return toDetail(find(owner, id));
    }

    @Transactional
    public GarageDetail saveLayout(String owner, Long id, LayoutRequest layout) {
        Garage garage = find(owner, id);
        if (layout.name() != null && !layout.name().trim().isEmpty()) {
            garage.setName(layout.name().trim());
        }
        if (layout.levels() == null || layout.levels().isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "a garage needs at least one level");
        }
        garage.getLevels().clear();
        int index = 0;
        for (LevelDto dto : layout.levels()) {
            garage.addLevel(toLevel(dto, index++));
        }
        garage.touch();
        return toDetail(garage);
    }

    @Transactional
    public void delete(String owner, Long id) {
        garages.delete(find(owner, id));
    }

    private Garage find(String owner, Long id) {
        return garages.findByIdAndOwnerUsername(id, owner)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "garage not found"));
    }

    private Level toLevel(LevelDto dto, int index) {
        int rows = dto.rows();
        int cols = dto.cols();
        if (rows < 1 || cols < 1 || rows > MAX_DIM || cols > MAX_DIM) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "level grid must be between 1x1 and " + MAX_DIM + "x" + MAX_DIM);
        }
        String name = (dto.name() == null || dto.name().trim().isEmpty())
                ? "Level " + (index + 1) : dto.name().trim();
        Level level = new Level(name, index, rows, cols);
        if (dto.cells() != null) {
            for (CellDto cell : dto.cells()) {
                if (cell.row() < 0 || cell.row() >= rows || cell.col() < 0 || cell.col() >= cols) {
                    continue; // silently drop cells outside the grid (e.g. after a shrink)
                }
                CellKind kind;
                try {
                    kind = CellKind.valueOf(cell.kind());
                } catch (IllegalArgumentException | NullPointerException e) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "unknown cell kind: " + cell.kind());
                }
                level.addCell(new Cell(cell.row(), cell.col(), kind,
                        kind == CellKind.SPOT ? cell.label() : null));
            }
        }
        return level;
    }

    private GarageSummary toSummary(Garage garage) {
        int spots = (int) garage.getLevels().stream()
                .flatMap(l -> l.getCells().stream())
                .filter(c -> c.getKind() == CellKind.SPOT)
                .count();
        return new GarageSummary(garage.getId(), garage.getName(),
                garage.getLevels().size(), spots, garage.getUpdatedAt());
    }

    private GarageDetail toDetail(Garage garage) {
        List<LevelDto> levels = garage.getLevels().stream()
                .map(l -> new LevelDto(l.getName(), l.getGridRows(), l.getGridCols(),
                        l.getCells().stream()
                                .map(c -> new CellDto(c.getRowIdx(), c.getColIdx(),
                                        c.getKind().name(), c.getSpotLabel()))
                                .toList()))
                .toList();
        return new GarageDetail(garage.getId(), garage.getName(), levels);
    }
}
