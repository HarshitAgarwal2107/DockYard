// Dockyard blueprint editor - 2D floor-plan schematic for one garage.
// State lives in `garage.levels[n].cells`, a Map of "row,col" -> {kind, label}.
// Empty cells are simply absent. Saving PUTs the whole layout in one shot.

const session = requireRole("OWNER", "owner-login.html");

const MAX_DIM = 60;
const DEFAULT_ROWS = 14, DEFAULT_COLS = 24;

const gridEl   = document.getElementById("grid");
const tabsEl   = document.getElementById("tabs");
const nameEl   = document.getElementById("garage-name");
const statEl   = document.getElementById("stat");
const saveMsg  = document.getElementById("save-msg");
const rowsEl   = document.getElementById("dim-rows");
const colsEl   = document.getElementById("dim-cols");

let garage = null;      // {id, name, levels: [{name, rows, cols, cells: Map}]}
let active = 0;         // index into garage.levels
let tool = "SPOT";
let dirty = false;
let painting = false;
let cellEls = [];       // flat [row * cols + col] -> div, rebuilt per renderGrid()

const key = (r, c) => `${r},${c}`;

// ---------- load ----------

// Some static servers (npx serve with cleanUrls) 301 blueprint.html?id=N to
// /blueprint and drop the query string, so the dashboard also stashes the id
// in sessionStorage as a fallback.
const garageId = new URLSearchParams(window.location.search).get("id")
  || sessionStorage.getItem("dockyard.garageId");
if (!garageId) window.location.href = "owner-dashboard.html";
sessionStorage.setItem("dockyard.garageId", garageId);

const loadErrorEl = document.getElementById("load-error");
const loadErrorText = document.getElementById("load-error-text");

function showLoadError(text) {
  loadErrorText.textContent = text;
  loadErrorEl.hidden = false;
  document.querySelector(".grid-scroll").hidden = true;
}

async function loadGarage() {
  loadErrorEl.hidden = true;
  document.querySelector(".grid-scroll").hidden = false;

  let res;
  try {
    res = await apiGet(`/api/garage/garages/${garageId}`);
  } catch (e) {
    showLoadError("Can't reach the server. Is the gateway running on :8080?");
    return;
  }
  if (res.status === 401) {
    // token expired or no longer valid - a fresh login is the only fix
    clearSession();
    window.location.href = "owner-login.html";
    return;
  }
  if (res.status === 404) {
    showLoadError("This garage doesn't exist anymore. It may have been deleted, or the service restarted and its in-memory data was lost.");
    return;
  }
  if (!res.ok) {
    showLoadError(`Couldn't load the garage (HTTP ${res.status}). If a service just restarted, wait a few seconds and retry.`);
    return;
  }

  const detail = await res.json();
  garage = {
    id: detail.id,
    name: detail.name,
    levels: detail.levels.map(l => ({
      name: l.name, rows: l.rows, cols: l.cols,
      cells: new Map(l.cells.map(c => [key(c.row, c.col), { kind: c.kind, label: c.label }]))
    }))
  };
  if (garage.levels.length === 0) garage.levels.push(newLevel(0));
  nameEl.value = garage.name;
  renderAll();
}

document.getElementById("load-retry").addEventListener("click", loadGarage);
if (garageId) loadGarage();

function newLevel(i) {
  const ref = garage && garage.levels[active];
  return {
    name: `Level ${i + 1}`,
    rows: ref ? ref.rows : DEFAULT_ROWS,
    cols: ref ? ref.cols : DEFAULT_COLS,
    cells: new Map()
  };
}

// ---------- rendering ----------

function renderAll() { renderTabs(); renderGrid(); renderStats(); }

function renderTabs() {
  tabsEl.innerHTML = "";
  garage.levels.forEach((l, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === active ? " active" : "");
    b.textContent = l.name;
    b.addEventListener("click", () => { active = i; renderAll(); });
    tabsEl.appendChild(b);
  });
  const lvl = garage.levels[active];
  rowsEl.value = lvl.rows;
  colsEl.value = lvl.cols;
}

function renderGrid() {
  const lvl = garage.levels[active];
  gridEl.style.gridTemplateColumns = `repeat(${lvl.cols}, var(--cell))`;
  gridEl.innerHTML = "";
  cellEls = new Array(lvl.rows * lvl.cols);
  for (let r = 0; r < lvl.rows; r++) {
    for (let c = 0; c < lvl.cols; c++) {
      const d = document.createElement("div");
      d.className = "cellb";
      d.dataset.r = r;
      d.dataset.c = c;
      cellEls[r * lvl.cols + c] = d;
      paintDom(d, lvl.cells.get(key(r, c)));
      gridEl.appendChild(d);
    }
  }
}

function paintDom(div, cell) {
  div.className = "cellb" + (cell ? " k-" + cell.kind : "");
  if (!cell) { div.textContent = ""; div.title = ""; return; }
  switch (cell.kind) {
    case "SPOT":     div.textContent = cell.label ? cell.label.split("-")[1] : ""; div.title = cell.label || ""; break;
    case "ENTRANCE": div.textContent = "IN"; div.title = "Entrance"; break;
    case "EXIT":     div.textContent = "EX"; div.title = "Exit"; break;
    case "PILLAR":   div.textContent = "▪"; div.title = "Pillar"; break;
    default:         div.textContent = ""; div.title = cell.kind.toLowerCase();
  }
}

function renderStats() {
  const count = lvl => [...lvl.cells.values()].filter(c => c.kind === "SPOT").length;
  const here = count(garage.levels[active]);
  const total = garage.levels.reduce((n, l) => n + count(l), 0);
  statEl.textContent = `${here} SPOTS ON THIS LEVEL · ${total} TOTAL`;
}

// Reassign spot labels row-major per level ("<level>-<n>"), refresh visible ones.
function renumberSpots() {
  garage.levels.forEach((lvl, li) => {
    let n = 0;
    for (let r = 0; r < lvl.rows; r++) {
      for (let c = 0; c < lvl.cols; c++) {
        const cell = lvl.cells.get(key(r, c));
        if (cell && cell.kind === "SPOT") {
          cell.label = `${li + 1}-${String(++n).padStart(2, "0")}`;
          if (li === active) paintDom(cellEls[r * lvl.cols + c], cell);
        }
      }
    }
  });
  renderStats();
}

// ---------- painting ----------

function applyTool(r, c) {
  const lvl = garage.levels[active];
  const k = key(r, c);
  const existing = lvl.cells.get(k);
  if (tool === "ERASE") {
    if (!existing) return;
    lvl.cells.delete(k);
  } else {
    if (existing && existing.kind === tool) return;
    lvl.cells.set(k, { kind: tool, label: null });
  }
  paintDom(cellEls[r * lvl.cols + c], lvl.cells.get(k));
  markDirty();
}

gridEl.addEventListener("mousedown", e => {
  const t = e.target.closest(".cellb");
  if (!t || e.button === 2) return;
  painting = true;
  applyTool(+t.dataset.r, +t.dataset.c);
  e.preventDefault();
});
gridEl.addEventListener("mouseover", e => {
  if (!painting) return;
  const t = e.target.closest(".cellb");
  if (t) applyTool(+t.dataset.r, +t.dataset.c);
});
window.addEventListener("mouseup", () => {
  if (painting) { painting = false; renumberSpots(); }
});

// right-click always erases, whatever the active tool
gridEl.addEventListener("contextmenu", e => {
  const t = e.target.closest(".cellb");
  if (!t) return;
  e.preventDefault();
  const saved = tool;
  tool = "ERASE";
  applyTool(+t.dataset.r, +t.dataset.c);
  tool = saved;
  renumberSpots();
});

// ---------- toolbar ----------

const toolButtons = [...document.querySelectorAll(".toolbtn")];
function selectTool(name) {
  tool = name;
  toolButtons.forEach(b => b.classList.toggle("active", b.dataset.tool === name));
}
toolButtons.forEach(b => b.addEventListener("click", () => selectTool(b.dataset.tool)));
selectTool("SPOT");

document.addEventListener("keydown", e => {
  if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if (e.target.tagName === "INPUT") return;
  const i = "1234567".indexOf(e.key);
  if (i >= 0) selectTool(toolButtons[i].dataset.tool);
});

// ---------- level management ----------

document.getElementById("add-level").addEventListener("click", () => {
  garage.levels.push(newLevel(garage.levels.length));
  active = garage.levels.length - 1;
  markDirty();
  renderAll();
  renumberSpots();
});

document.getElementById("delete-level").addEventListener("click", () => {
  if (garage.levels.length === 1) { flash("a garage needs at least one level", true); return; }
  const lvl = garage.levels[active];
  if (lvl.cells.size > 0 && !confirm(`Delete "${lvl.name}" and everything drawn on it?`)) return;
  garage.levels.splice(active, 1);
  active = Math.max(0, active - 1);
  markDirty();
  renderAll();
  renumberSpots();
});

document.getElementById("rename-level").addEventListener("click", () => {
  const lvl = garage.levels[active];
  const name = prompt("Level name", lvl.name);
  if (name && name.trim()) { lvl.name = name.trim(); markDirty(); renderTabs(); }
});

function resizeLevel() {
  const lvl = garage.levels[active];
  const rows = Math.min(MAX_DIM, Math.max(1, +rowsEl.value || lvl.rows));
  const cols = Math.min(MAX_DIM, Math.max(1, +colsEl.value || lvl.cols));
  rowsEl.value = rows; colsEl.value = cols;
  if (rows === lvl.rows && cols === lvl.cols) return;
  const dropped = [...lvl.cells.keys()].filter(k => {
    const [r, c] = k.split(",").map(Number);
    return r >= rows || c >= cols;
  });
  if (dropped.length > 0 && !confirm(`Shrinking drops ${dropped.length} drawn cell(s) outside the new grid. Continue?`)) {
    rowsEl.value = lvl.rows; colsEl.value = lvl.cols;
    return;
  }
  dropped.forEach(k => lvl.cells.delete(k));
  lvl.rows = rows; lvl.cols = cols;
  markDirty();
  renderGrid();
  renumberSpots();
}
rowsEl.addEventListener("change", resizeLevel);
colsEl.addEventListener("change", resizeLevel);

// ---------- save ----------

function markDirty() {
  dirty = true;
  saveMsg.textContent = "unsaved changes";
  saveMsg.className = "msg";
}

function flash(text, isError) {
  saveMsg.textContent = text;
  saveMsg.className = "msg " + (isError ? "error" : "ok");
}

nameEl.addEventListener("input", markDirty);

async function save() {
  renumberSpots();
  const payload = {
    name: nameEl.value.trim() || garage.name,
    levels: garage.levels.map(l => ({
      name: l.name, rows: l.rows, cols: l.cols,
      cells: [...l.cells.entries()].map(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        return { row: r, col: c, kind: v.kind, label: v.label };
      })
    }))
  };
  let res;
  try { res = await apiSend("PUT", `/api/garage/garages/${garage.id}/layout`, payload); }
  catch { flash("can't reach the server", true); return; }
  if (res.status === 401) { flash("session expired - sign in again in another tab, then retry saving", true); return; }
  if (!res.ok) { flash(`save failed (${res.status})`, true); return; }
  dirty = false;
  flash("saved " + new Date().toLocaleTimeString());
}
document.getElementById("save").addEventListener("click", save);

window.addEventListener("beforeunload", e => {
  if (dirty) { e.preventDefault(); e.returnValue = ""; }
});
