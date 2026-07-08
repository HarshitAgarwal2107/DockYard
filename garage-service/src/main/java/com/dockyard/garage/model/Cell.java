package com.dockyard.garage.model;

import jakarta.persistence.*;

/** A single occupied tile of a level's grid. */
@Entity
@Table(name = "garage_cell")
public class Cell {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    // "row" is a reserved word in H2 2.x, so map to explicit column names.
    @Column(name = "row_idx", nullable = false)
    private int rowIdx;

    @Column(name = "col_idx", nullable = false)
    private int colIdx;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private CellKind kind;

    /** Only set for SPOT cells, e.g. "1-07" (level 1, spot 7). Assigned by the editor. */
    private String spotLabel;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    private Level level;

    protected Cell() { }

    public Cell(int rowIdx, int colIdx, CellKind kind, String spotLabel) {
        this.rowIdx = rowIdx;
        this.colIdx = colIdx;
        this.kind = kind;
        this.spotLabel = spotLabel;
    }

    public Long getId() { return id; }
    public int getRowIdx() { return rowIdx; }
    public int getColIdx() { return colIdx; }
    public CellKind getKind() { return kind; }
    public String getSpotLabel() { return spotLabel; }
    public Level getLevel() { return level; }
    public void setLevel(Level level) { this.level = level; }
}
