package com.dockyard.garage.model;

import jakarta.persistence.*;

import java.util.ArrayList;
import java.util.List;

/** One floor of the garage: a rows x cols grid, plus the non-empty cells drawn on it. */
@Entity
@Table(name = "garage_level")
public class Level {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private int levelIndex;

    // "rows" is a reserved word in H2 2.x, so map to explicit column names.
    @Column(name = "grid_rows", nullable = false)
    private int gridRows;

    @Column(name = "grid_cols", nullable = false)
    private int gridCols;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    private Garage garage;

    @OneToMany(mappedBy = "level", cascade = CascadeType.ALL, orphanRemoval = true)
    private List<Cell> cells = new ArrayList<>();

    protected Level() { }

    public Level(String name, int levelIndex, int gridRows, int gridCols) {
        this.name = name;
        this.levelIndex = levelIndex;
        this.gridRows = gridRows;
        this.gridCols = gridCols;
    }

    public void addCell(Cell cell) {
        cell.setLevel(this);
        cells.add(cell);
    }

    public Long getId() { return id; }
    public String getName() { return name; }
    public int getLevelIndex() { return levelIndex; }
    public int getGridRows() { return gridRows; }
    public int getGridCols() { return gridCols; }
    public Garage getGarage() { return garage; }
    public void setGarage(Garage garage) { this.garage = garage; }
    public List<Cell> getCells() { return cells; }
}
