// Dockyard blueprint editor - free-form infinite canvas (Konva).
//
// World units are METERS. The camera view is {k, x, y}: k = zoom in px per
// meter, (x, y) = screen-px offset of the world origin. Everything drawable
// lives in a single "world" group scaled by that transform; the grid is drawn
// procedurally for whatever world region is visible, so the canvas is
// unbounded in every direction (negative coordinates included).
//
// INPUT MODEL:
//   left-drag with a tool  -> create (plain clicks never create)
//   double-click           -> select an element / clear on empty canvas
//   left-drag on selection -> move it (transformer handles resize/rotate)
//   right-click            -> properties menu (element if selected, else floor)
//   middle-mouse drag      -> pan (Space+left-drag as fallback), wheel zooms
//   Esc                    -> cancel pick/draw/boundary path, else deselect + close menu
//
// IDS & LABELS: every element gets a stable id ("e_xxxx", cameras "cam_xxxx")
// that persists in the save JSON. Spots/entrances/exits/cameras auto-label by
// PLACEMENT ORDER per type per level (p1... / en1... / ex1... / cam1...).
// Deleting an element does NOT renumber survivors; new elements continue from
// the highest surviving auto number + 1. A custom label (editable in the
// properties menu) overrides the auto label; clearing it falls back.
//
// LINKS: entrances/exits carry "connects" (same-level element ids they route
// to); cameras carry "covers" (same-level SPOT ids they watch). Both are
// edited via a click-to-toggle pick mode and drawn as lines between centres.
//
// CAMERAS are point elements (x,y = mount point, centre origin) with a
// rotatable translucent FOV cone (fov°, range m). Drag-to-create: the drag
// START is the mount point and the drag direction aims the cone.
//
// FLOOR GATING: each level must first get a closed floor boundary (pen-tool
// path of corner/bezier nodes: click = corner, click-drag = curve). Until
// then only the Floor tool works; once closed, elements may only live fully
// inside the boundary polygon (rotated outlines are what get tested).
//
// PERSISTENCE: blueprints load from / save to garage-service through the
// gateway (PUT /api/garage/{id}/blueprint); localStorage is only a fallback
// when the backend can't be reached.

const session = requireRole("OWNER", "owner-login.html");

/* ---------- constants ---------- */

const GRID = 0.5;              // minor gridline step, meters (also the default snap)
const MAJOR = 5;               // bold gridline step, meters
const K_MIN = 8, K_MAX = 120;  // zoom clamp, px per meter
const MINOR_LOD_K = 16;        // hide 0.5 m lines below this zoom
const MIN_SIZE = 0.05;         // smallest element dimension (5 cm) - just an anti-zero guard
const CURVE_SAMPLES = 14;      // flattening resolution per bezier segment
const CLOSE_PX = 12;           // screen-px radius for clicking the start node to close

const DRAW_TOOLS = new Set(["spot", "lane", "wall", "pillar", "entrance", "exit", "camera"]);

// Cameras are POINT elements (x,y = the mount point, centre-origin) with a
// rotatable field-of-view cone. fov/range are edited in properties.
const CAM = { w: 0.6, h: 0.6, fov: 90, range: 12 };

// Area-like types: drawing one over another of the same type merges them into
// a single union shape. Spots (numbered) and entrance/exit (directional) stay
// discrete on purpose.
const MERGE_TYPES = new Set(["lane", "wall", "pillar"]);

// Fixed stacking order, bottom -> top. Independent of the order things are
// drawn: lanes are the ground layer, spots sit on the lanes, structure
// (walls/pillars) over that, direction markers above, and cameras + their FOV
// cones always ride on top. Enforced on-canvas by applyZOrder().
const Z_ORDER = ["lane", "spot", "wall", "pillar", "entrance", "exit", "camera"];
const zRank = type => {
  const i = Z_ORDER.indexOf(type);
  return i < 0 ? Z_ORDER.length : i;
};

const AUTO_PREFIX = { spot: "p", entrance: "en", exit: "ex", camera: "cam" };
const SPOT_TYPES = ["standard", "compact", "accessible", "ev"];
const FACING = { N: 0, E: 90, S: 180, W: 270 };
const ROTATION_SNAPS = Array.from({ length: 24 }, (_, i) => i * 15);
const ALL_ANCHORS = ["top-left", "top-center", "top-right", "middle-right",
  "middle-left", "bottom-left", "bottom-center", "bottom-right"];

const THEME = {
  amber: "#ffbe0b", green: "#3ddc84", red: "#ff5d5d",
  ink: "#e9ebee", muted: "#868d98"
};
const STYLES = {
  spot:     { fill: "rgba(255,190,11,.16)", stroke: THEME.amber },
  lane:     { fill: "#2b313d",              stroke: "#39404e" },
  wall:     { fill: "#4a5160",              stroke: "#5a6272" },
  pillar:   { fill: "#6a7180",              stroke: "#7a8292" },
  entrance: { fill: "rgba(61,220,132,.18)", stroke: THEME.green },
  exit:     { fill: "rgba(255,93,93,.18)",  stroke: THEME.red },
  camera:   { fill: "#1c2028",              stroke: THEME.ink }
};

/* ---------- dom ---------- */

const wrap    = document.getElementById("canvas-wrap");
const nameEl  = document.getElementById("garage-name");
const statEl  = document.getElementById("stat");
const saveMsg = document.getElementById("save-msg");
const tabsEl  = document.getElementById("tabs");
const snapEl  = document.getElementById("snap");
const roDims  = document.getElementById("ro-dims");
const roPos   = document.getElementById("ro-pos");
const roZoom  = document.getElementById("ro-zoom");
const propsEl = document.getElementById("props");

const floorStatusEl  = document.getElementById("floor-status");
const editFloorBtn   = document.getElementById("edit-floor");
const confirmFloorBtn = document.getElementById("confirm-floor");
const cancelFloorBtn = document.getElementById("cancel-floor");
const floorMsgEl     = document.getElementById("floor-msg");
const oobWarnEl      = document.getElementById("oob-warn");
const oobJumpBtn     = document.getElementById("oob-jump");

/* ---------- state ---------- */

let state = { name: "", levels: [freshLevel(0)], active: 0 };
let garageId = null;
let tool = "floor";
let dirty = false;
let altDown = false, spaceDown = false;
let snapStep = GRID;           // adjustable from the floor-plan properties menu
let connectPick = null;        // { sourceId } while picking link targets

/* stable short uid, unique across all levels; cameras get a cam_ prefix */
function newId(type) {
  const prefix = type === "camera" ? "cam_" : "e_";
  let id;
  do { id = prefix + Math.random().toString(16).slice(2, 6).padEnd(4, "0"); }
  while (state.levels.some(lv => lv.elements.some(e => e.id === id)));
  return id;
}

// Per-level state machine: boundary === null -> NO_BOUNDARY, else BOUNDARY_SET.
// floorState.mode: "idle" | "draw" (pen tool, no boundary yet) | "edit" (adjust nodes)
const floorState = { mode: "idle", nodes: [], pending: null, cursor: null, guides: null };
let floorPoly = null;              // flattened polygon of the ACTIVE level's boundary
let boundaryFlashUntil = 0;        // red-flash timer for rejected placements
const oobIds = new Set();          // ids of elements outside the floor (active level)

function freshLevel(i) { return { name: `Level ${i + 1}`, boundary: null, elements: [] }; }
const level = () => state.levels[state.active];
const snapActive = () => snapEl.checked && !altDown;
const snapV = v => snapActive() ? Math.round(v / snapStep) * snapStep : v;
const round3 = v => Math.round(v * 1000) / 1000;
const toolsEnabled = () => !!level().boundary && floorState.mode === "idle";

const displayLabel = el => el.label || el.autoLabel || "";
const isConnector = el => el.type === "entrance" || el.type === "exit";
/* which id-list property an element carries: entrance/exit link out via
   "connects", cameras watch spots via "covers" */
const linkKey = el => el.type === "camera" ? "covers" : isConnector(el) ? "connects" : null;

/* next auto label for a type on a level (see numbering policy at top of file) */
function nextAutoLabel(type, lv = level()) {
  const pre = AUTO_PREFIX[type];
  if (!pre) return "";
  let max = 0;
  lv.elements.forEach(e => {
    if (e.type !== type || !e.autoLabel) return;
    const n = parseInt(e.autoLabel.slice(pre.length), 10);
    if (n > max) max = n;
  });
  return pre + (max + 1);
}

/* ---------- stage & camera view ---------- */

const cam = { k: 40, x: 0, y: 0 };

const stage = new Konva.Stage({
  container: "canvas",
  width: wrap.clientWidth,
  height: wrap.clientHeight
});
cam.x = stage.width() / 2;   // world origin starts at canvas centre
cam.y = stage.height() / 2;

const gridLayer  = new Konva.Layer({ listening: false });
const floorLayer = new Konva.Layer({ listening: false });  // boundary fill/dim/stroke, screen coords
const mainLayer  = new Konva.Layer();
const linksLayer = new Konva.Layer({ listening: false });  // connects/covers lines, screen coords
const floorUiLayer = new Konva.Layer();                    // node/handle widgets, screen coords
const uiLayer    = new Konva.Layer();
stage.add(gridLayer, floorLayer, mainLayer, linksLayer, floorUiLayer, uiLayer);

const world = new Konva.Group();   // camera-transformed container for elements
mainLayer.add(world);

const tr = new Konva.Transformer({
  rotateEnabled: true,
  rotationSnaps: ROTATION_SNAPS,
  rotationSnapTolerance: 7,
  keepRatio: false,
  flipEnabled: false,
  anchorSize: 9,
  anchorFill: "#15171c",
  anchorStroke: THEME.amber,
  borderStroke: THEME.amber,
  borderStrokeWidth: 1.2
});
uiLayer.add(tr);

/* rotation snaps to 15° while snap is on; Alt (or snap off) rotates freely */
function updateRotationSnaps() {
  tr.rotationSnaps(snapActive() ? ROTATION_SNAPS : []);
}
snapEl.addEventListener("change", updateRotationSnaps);
function setAlt(v) {
  if (altDown === v) return;
  altDown = v;
  updateRotationSnaps();
}

const toScreen = p => ({ x: p.x * cam.k + cam.x, y: p.y * cam.k + cam.y });
const toWorld  = p => ({ x: (p.x - cam.x) / cam.k, y: (p.y - cam.y) / cam.k });

function applyCamera() {
  world.setAttrs({ x: cam.x, y: cam.y, scaleX: cam.k, scaleY: cam.k });
  gridLayer.batchDraw();
  floorLayer.batchDraw();
  linksLayer.batchDraw();
  refreshFloorHandles();
  tr.forceUpdate();
  updateScaleBar();
  roZoom.textContent = Math.round(cam.k) + " px/m";
}

function worldPointer() {
  const p = stage.getPointerPosition();
  return { x: (p.x - cam.x) / cam.k, y: (p.y - cam.y) / cam.k };
}

/* procedural grid: drawn in screen coordinates for the visible world rect */
gridLayer.add(new Konva.Shape({
  listening: false,
  sceneFunc(ctx) {
    const c = ctx._context;
    const k = cam.k;
    const x0 = -cam.x / k, y0 = -cam.y / k;
    const x1 = x0 + stage.width() / k, y1 = y0 + stage.height() / k;
    const toX = wx => wx * k + cam.x, toY = wy => wy * k + cam.y;

    if (k >= MINOR_LOD_K) {
      c.beginPath();
      for (let i = Math.floor(x0 / GRID); i <= Math.ceil(x1 / GRID); i++) {
        if (i % (MAJOR / GRID) === 0) continue;
        const sx = toX(i * GRID); c.moveTo(sx, 0); c.lineTo(sx, stage.height());
      }
      for (let i = Math.floor(y0 / GRID); i <= Math.ceil(y1 / GRID); i++) {
        if (i % (MAJOR / GRID) === 0) continue;
        const sy = toY(i * GRID); c.moveTo(0, sy); c.lineTo(stage.width(), sy);
      }
      c.strokeStyle = "rgba(233,235,238,.05)"; c.lineWidth = 1; c.stroke();
    }

    c.beginPath();
    for (let j = Math.floor(x0 / MAJOR); j <= Math.ceil(x1 / MAJOR); j++) {
      const sx = toX(j * MAJOR); c.moveTo(sx, 0); c.lineTo(sx, stage.height());
    }
    for (let j = Math.floor(y0 / MAJOR); j <= Math.ceil(y1 / MAJOR); j++) {
      const sy = toY(j * MAJOR); c.moveTo(0, sy); c.lineTo(stage.width(), sy);
    }
    c.strokeStyle = "rgba(233,235,238,.13)"; c.lineWidth = 1.5; c.stroke();

    // faint origin marker
    const ox = toX(0), oy = toY(0);
    if (ox > -20 && ox < stage.width() + 20 && oy > -20 && oy < stage.height() + 20) {
      c.beginPath();
      c.moveTo(ox - 14, oy); c.lineTo(ox + 14, oy);
      c.moveTo(ox, oy - 14); c.lineTo(ox, oy + 14);
      c.strokeStyle = "rgba(255,190,11,.4)"; c.lineWidth = 1.5; c.stroke();
      c.beginPath(); c.arc(ox, oy, 5, 0, Math.PI * 2);
      c.strokeStyle = "rgba(255,190,11,.4)"; c.lineWidth = 1.5; c.stroke();
    }
  }
}));

/* link lines: entrance/exit "connects" (amber) + camera "covers" (faint) */
function elCenter(el) {
  if (el.type === "camera") return { x: el.x, y: el.y };   // centre-origin
  const rad = (el.rotation || 0) * Math.PI / 180;
  const cx = el.w / 2, cy = el.h / 2;
  return {
    x: el.x + cx * Math.cos(rad) - cy * Math.sin(rad),
    y: el.y + cx * Math.sin(rad) + cy * Math.cos(rad)
  };
}

linksLayer.add(new Konva.Shape({
  listening: false,
  sceneFunc(ctx) {
    const c = ctx._context;
    const els = level().elements;
    const draw = (kind, color, dotColor) => {
      c.beginPath();
      for (const el of els) {
        const ids = el[kind];
        if (!ids || !ids.length) continue;
        const a = toScreen(elCenter(el));
        for (const id of ids) {
          const t = els.find(x => x.id === id);
          if (!t) continue;
          const b = toScreen(elCenter(t));
          c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
        }
      }
      c.strokeStyle = color; c.lineWidth = 1.5;
      c.setLineDash([6, 4]); c.stroke(); c.setLineDash([]);
      for (const el of els) {
        const ids = el[kind];
        if (!ids) continue;
        for (const id of ids) {
          const t = els.find(x => x.id === id);
          if (!t) continue;
          const b = toScreen(elCenter(t));
          c.beginPath(); c.arc(b.x, b.y, 3, 0, Math.PI * 2);
          c.fillStyle = dotColor; c.fill();
        }
      }
    };
    draw("connects", "rgba(255,190,11,.55)", "rgba(255,190,11,.7)");
    draw("covers", "rgba(233,235,238,.28)", "rgba(233,235,238,.4)");
  }
}));

function updateScaleBar() {
  const candidates = [0.5, 1, 2, 5, 10, 20, 50];
  let best = candidates[0];
  for (const L of candidates) {
    if (Math.abs(L * cam.k - 110) < Math.abs(best * cam.k - 110)) best = L;
  }
  document.getElementById("scalebar-line").style.width = (best * cam.k) + "px";
  document.getElementById("scalebar-label").textContent = best + " m";
}

/* zoom toward the cursor */
stage.on("wheel", e => {
  e.evt.preventDefault();
  const p = stage.getPointerPosition();
  const oldK = cam.k;
  cam.k = Math.min(K_MAX, Math.max(K_MIN, oldK * Math.exp(-e.evt.deltaY * 0.0015)));
  cam.x = p.x - ((p.x - cam.x) / oldK) * cam.k;
  cam.y = p.y - ((p.y - cam.y) / oldK) * cam.k;
  applyCamera();
});

window.addEventListener("resize", () => {
  stage.size({ width: wrap.clientWidth, height: wrap.clientHeight });
  gridLayer.batchDraw();
  floorLayer.batchDraw();
  linksLayer.batchDraw();
});

/* ---------- floor geometry ---------- */

function cubicAt(p0, c1, c2, p1, t) {
  const u = 1 - t;
  return {
    x: u*u*u*p0.x + 3*u*u*t*c1.x + 3*u*t*t*c2.x + t*t*t*p1.x,
    y: u*u*u*p0.y + 3*u*u*t*c1.y + 3*u*t*t*c2.y + t*t*t*p1.y
  };
}

/* flatten a node path into sampled points; segOf[i] = index of the source
   node segment that produced the edge pts[i] -> pts[i+1] */
function flattenNodes(nodes, closed) {
  const pts = [], segOf = [];
  const n = nodes.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = nodes[i], b = nodes[(i + 1) % n];
    const c1 = a.h2 || a, c2 = b.h1 || b;
    pts.push([a.x, a.y]); segOf.push(i);
    if (a.h2 || b.h1) {
      for (let s = 1; s < CURVE_SAMPLES; s++) {
        const p = cubicAt(a, c1, c2, b, s / CURVE_SAMPLES);
        pts.push([p.x, p.y]); segOf.push(i);
      }
    }
  }
  if (!closed && n > 0) pts.push([nodes[n - 1].x, nodes[n - 1].y]);
  return { pts, segOf };
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

function pathLength(pts, closed) {
  let L = 0;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    L += Math.hypot(x2 - x1, y2 - y1);
  }
  return L;
}

function segsIntersect(p1, p2, p3, p4) {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
         ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function polygonSelfIntersects(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;  // adjacent via wrap
      if (segsIntersect(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return true;
    }
  }
  return false;
}

function pointInPoly(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > p.y) !== (yj > p.y) &&
        p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function refreshFloorPoly() {
  floorPoly = level().boundary ? flattenNodes(level().boundary.nodes, true).pts : null;
}

/* per-axis alignment snap to already-placed floor nodes: within ~10 screen px
   a candidate point locks onto an existing node's x and/or y (this beats the
   grid snap, so you can line up with off-grid nodes too). Sets
   floorState.guides for the alignment guide rendering. */
function snapFloorPoint(p, nodes, excludeIdx = -1) {
  const tol = 10 / cam.k;
  let bx = null, dx = tol, by = null, dy = tol;
  nodes.forEach((n, i) => {
    if (i === excludeIdx) return;
    if (Math.abs(p.x - n.x) < dx) { bx = n.x; dx = Math.abs(p.x - n.x); }
    if (Math.abs(p.y - n.y) < dy) { by = n.y; dy = Math.abs(p.y - n.y); }
  });
  floorState.guides = (bx !== null || by !== null) ? { x: bx, y: by } : null;
  return { x: bx !== null ? bx : snapV(p.x), y: by !== null ? by : snapV(p.y) };
}

/* every outline point of the element's ROTATED footprint (nudged a hair toward
   its centre so points exactly ON the boundary line still count as inside)
   must be inside the floor polygon */
function insideFloorEl(el) {
  if (!floorPoly) return false;
  const outline = worldPolyOf(el)[0][0];
  let cx = 0, cy = 0;
  outline.forEach(([x, y]) => { cx += x; cy += y; });
  cx /= outline.length; cy /= outline.length;
  return outline.every(([x, y]) =>
    pointInPoly({ x: x + (cx - x) * 1e-3, y: y + (cy - y) * 1e-3 }, floorPoly));
}

function validateBoundary(nodes) {
  if (nodes.length < 3) return "a floor needs at least 3 points";
  const { pts } = flattenNodes(nodes, true);
  if (polygonSelfIntersects(pts)) return "the boundary can't cross itself";
  if (polygonArea(pts) < 0.25) return "that boundary encloses no usable area";
  return null;
}

/* ---------- floor rendering (screen coords) ---------- */

function traceBoundaryPath(c, nodes, closed) {
  const s = toScreen(nodes[0]);
  c.moveTo(s.x, s.y);
  const n = nodes.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = nodes[i], b = nodes[(i + 1) % n];
    if (!a.h2 && !b.h1) {
      const q = toScreen(b); c.lineTo(q.x, q.y);
    } else {
      const c1 = toScreen(a.h2 || a), c2 = toScreen(b.h1 || b), q = toScreen(b);
      c.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, q.x, q.y);
    }
  }
  if (closed) c.closePath();
}

/* Diagonal "\\\" hatch tile, reused as the outer-wall fill. Built once. */
let wallHatch = null;
function wallHatchPattern(c) {
  if (wallHatch) return wallHatch;
  const t = document.createElement("canvas");
  t.width = t.height = 7;
  const tc = t.getContext("2d");
  tc.strokeStyle = "rgba(180,187,198,.85)";
  tc.lineWidth = 1.3;
  tc.beginPath(); tc.moveTo(0, 0); tc.lineTo(7, 7);   // backslash, tiles seamlessly
  tc.stroke();
  wallHatch = c.createPattern(t, "repeat");
  return wallHatch;
}

floorLayer.add(new Konva.Shape({
  listening: false,
  sceneFunc(ctx) {
    const c = ctx._context;
    const lv = level();
    const editing = floorState.mode !== "idle";
    const flash = Date.now() < boundaryFlashUntil;

    if (!editing && lv.boundary) {
      const nodes = lv.boundary.nodes;
      const wallPx = Math.max(6, 0.35 * cam.k);   // wall thickness on screen

      // subtle concrete fill inside the usable floor
      c.beginPath(); traceBoundaryPath(c, nodes, true);
      c.fillStyle = "rgba(233,235,238,.045)"; c.fill();

      // everything OUTSIDE the boundary: dim it, then draw the outer wall.
      c.save();
      c.beginPath();
      c.rect(0, 0, stage.width(), stage.height());
      traceBoundaryPath(c, nodes, true);
      c.clip("evenodd");
      c.fillStyle = "rgba(8,9,12,.55)";
      c.fillRect(0, 0, stage.width(), stage.height());
      // Outer wall band: a wide stroke centred on the boundary is clipped to
      // the outside, leaving an outer ring ~wallPx wide. Fill it solid, then
      // overlay the "\\\" hatch pattern so it reads as a physical wall.
      c.lineJoin = "miter";
      c.beginPath(); traceBoundaryPath(c, nodes, true);
      c.lineWidth = wallPx * 2; c.strokeStyle = "#3a4150"; c.stroke();
      c.beginPath(); traceBoundaryPath(c, nodes, true);
      c.lineWidth = wallPx * 2; c.strokeStyle = wallHatchPattern(c); c.stroke();
      c.restore();

      // crisp boundary line on top
      c.beginPath(); traceBoundaryPath(c, nodes, true);
      c.strokeStyle = flash ? THEME.red : "#9aa1ac";
      c.lineWidth = flash ? 3 : 2;
      c.stroke();
      return;
    }

    // in-progress pen path (draw) or working copy (edit)
    if (floorState.nodes.length > 0) {
      c.beginPath();
      traceBoundaryPath(c, floorState.nodes, floorState.mode === "edit");
      c.strokeStyle = flash ? THEME.red : THEME.amber;
      c.lineWidth = 2;
      c.setLineDash([7, 5]);
      c.stroke();
      c.setLineDash([]);
      // live preview segment from the last node to the cursor while drawing
      if (floorState.mode === "draw" && floorState.cursor && !floorState.pending) {
        const last = floorState.nodes[floorState.nodes.length - 1];
        const a = toScreen(last), b = toScreen(floorState.cursor);
        c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
        c.strokeStyle = "rgba(255,190,11,.45)"; c.lineWidth = 1.5;
        c.setLineDash([4, 4]); c.stroke(); c.setLineDash([]);
      }
      // pending smooth node: show its handle line
      if (floorState.pending && floorState.pending.node.h2) {
        const n = floorState.pending.node;
        const h2 = toScreen(n.h2), h1 = toScreen(n.h1);
        c.beginPath(); c.moveTo(h1.x, h1.y); c.lineTo(h2.x, h2.y);
        c.strokeStyle = "rgba(255,190,11,.6)"; c.lineWidth = 1; c.stroke();
      }
      // alignment guides when the cursor locks onto an existing node's axis
      if (floorState.guides) {
        c.beginPath();
        if (floorState.guides.x !== null) {
          const gx = floorState.guides.x * cam.k + cam.x;
          c.moveTo(gx, 0); c.lineTo(gx, stage.height());
        }
        if (floorState.guides.y !== null) {
          const gy = floorState.guides.y * cam.k + cam.y;
          c.moveTo(0, gy); c.lineTo(stage.width(), gy);
        }
        c.strokeStyle = "rgba(61,220,132,.55)"; c.lineWidth = 1;
        c.setLineDash([3, 4]); c.stroke(); c.setLineDash([]);
      }
    }
  }
}));

function flashBoundary(msg) {
  boundaryFlashUntil = Date.now() + 350;
  floorLayer.batchDraw();
  setTimeout(() => floorLayer.batchDraw(), 380);
  if (msg) {
    floorMsgEl.textContent = msg;
    setTimeout(() => { if (floorMsgEl.textContent === msg) floorMsgEl.textContent = ""; }, 2200);
  }
}

/* node + handle widgets while drawing/editing the floor */
function refreshFloorHandles() {
  floorUiLayer.destroyChildren();
  if (floorState.mode === "idle") { floorUiLayer.batchDraw(); return; }

  floorState.nodes.forEach((n, i) => {
    const g = new Konva.Group({ ...toScreen(n), draggable: floorState.mode === "edit" });

    // bezier handle widgets (edit mode only)
    if (floorState.mode === "edit") {
      [["h1", n.h1], ["h2", n.h2]].forEach(([key, h]) => {
        if (!h) return;
        const rel = { x: (h.x - n.x) * cam.k, y: (h.y - n.y) * cam.k };
        g.add(new Konva.Line({ name: key + "-line", points: [0, 0, rel.x, rel.y],
          stroke: "rgba(255,190,11,.5)", strokeWidth: 1 }));
        const hc = new Konva.Circle({ name: key, ...rel, radius: 4,
          fill: "#15171c", stroke: THEME.amber, strokeWidth: 1.2, draggable: true });
        hc.on("dragmove", () => {
          const w = toWorld({ x: g.x() + hc.x(), y: g.y() + hc.y() });
          n[key] = { x: snapV(w.x), y: snapV(w.y) };
          const nr = { x: (n[key].x - n.x) * cam.k, y: (n[key].y - n.y) * cam.k };
          hc.position(nr);
          g.findOne("." + key + "-line").points([0, 0, nr.x, nr.y]);
          floorLayer.batchDraw();
        });
        g.add(hc);
      });
    }

    const isFirst = i === 0 && floorState.mode === "draw";
    const c = new Konva.Circle({
      radius: isFirst ? 7 : 5.5,
      fill: isFirst ? THEME.amber : "#1c2028",
      stroke: THEME.amber, strokeWidth: 1.5
    });
    g.add(c);

    if (floorState.mode === "edit") {
      g.on("dragmove", () => {
        const w = toWorld(g.position());
        const sp = snapFloorPoint(w, floorState.nodes, i);
        const dx = sp.x - n.x, dy = sp.y - n.y;
        n.x = sp.x; n.y = sp.y;
        if (n.h1) { n.h1.x += dx; n.h1.y += dy; }
        if (n.h2) { n.h2.x += dx; n.h2.y += dy; }
        g.position(toScreen(n));
        floorLayer.batchDraw();
      });
      g.on("dragend", () => {
        floorState.guides = null;
        floorLayer.batchDraw();
      });
      g.on("contextmenu", e => {
        e.evt.preventDefault();
        e.cancelBubble = true;
        if (floorState.nodes.length <= 3) { flashBoundary("a floor needs at least 3 points"); return; }
        floorState.nodes.splice(i, 1);
        refreshFloorHandles(); floorLayer.batchDraw();
      });
      g.on("dblclick", e => {
        e.cancelBubble = true;
        if (n.h1 || n.h2) { n.h1 = null; n.h2 = null; }   // smooth -> corner
        else {                                             // corner -> smooth
          const prev = floorState.nodes[(i - 1 + floorState.nodes.length) % floorState.nodes.length];
          const next = floorState.nodes[(i + 1) % floorState.nodes.length];
          let dx = next.x - prev.x, dy = next.y - prev.y;
          const L = Math.hypot(dx, dy) || 1;
          dx = dx / L * 1.5; dy = dy / L * 1.5;
          n.h2 = { x: n.x + dx, y: n.y + dy };
          n.h1 = { x: n.x - dx, y: n.y - dy };
        }
        refreshFloorHandles(); floorLayer.batchDraw();
      });
    }
    floorUiLayer.add(g);
  });
  floorUiLayer.batchDraw();
}

/* ---------- floor drawing / editing flow ---------- */

function beginFloorDraw() {
  floorState.mode = "draw";
  floorState.nodes = [];
  floorState.pending = null;
  floorState.cursor = null;
  floorState.guides = null;
  floorMsgEl.textContent = "";
  setSelection(null);
  syncInteractivity();
  refreshFloorHandles();
  floorLayer.batchDraw();
}

function beginFloorEdit() {
  floorState.mode = "edit";
  floorState.nodes = level().boundary.nodes.map(n => ({
    x: n.x, y: n.y,
    h1: n.h1 ? { ...n.h1 } : null,
    h2: n.h2 ? { ...n.h2 } : null
  }));
  floorState.pending = null;
  floorState.guides = null;
  floorMsgEl.textContent = "";
  setSelection(null);
  syncInteractivity();
  refreshFloorHandles();
  floorLayer.batchDraw();
}

function tryCloseFloor() {
  // drop a duplicate node left behind by the dblclick's own clicks
  const ns = floorState.nodes;
  if (ns.length >= 2) {
    const a = ns[ns.length - 1], b = ns[ns.length - 2];
    if (Math.hypot(a.x - b.x, a.y - b.y) * cam.k < 4) ns.pop();
  }
  const err = validateBoundary(ns);
  if (err) { flashBoundary(err); return; }
  commitBoundary(ns);
}

function confirmFloorEdit() {
  const err = validateBoundary(floorState.nodes);
  if (err) { flashBoundary(err); return; }
  commitBoundary(floorState.nodes);
}

function commitBoundary(nodes) {
  level().boundary = {
    closed: true,
    nodes: nodes.map(n => ({
      x: n.x, y: n.y,
      h1: n.h1 ? { ...n.h1 } : null,
      h2: n.h2 ? { ...n.h2 } : null
    }))
  };
  floorState.mode = "idle";
  floorState.nodes = [];
  floorState.pending = null;
  floorState.guides = null;
  refreshFloorPoly();
  updateOOB();
  markDirty();
  snapshot();
  setToolRaw("select");
  refreshFloorHandles();
  floorLayer.batchDraw();
}

function cancelFloorMode() {
  const hadBoundary = !!level().boundary;
  floorState.mode = "idle";
  floorState.nodes = [];
  floorState.pending = null;
  floorState.guides = null;
  floorMsgEl.textContent = "";
  if (hadBoundary) setToolRaw("select"); else updateGating();
  refreshFloorHandles();
  floorLayer.batchDraw();
}

editFloorBtn.addEventListener("click", () => { setToolRaw("floor"); beginFloorEdit(); });
confirmFloorBtn.addEventListener("click", confirmFloorEdit);
cancelFloorBtn.addEventListener("click", cancelFloorMode);

/* live perimeter/area readout while drawing or editing */
function updateFloorReadout() {
  const ns = floorState.nodes;
  if (floorState.mode === "idle" || ns.length === 0) return;
  const withCursor = (floorState.mode === "draw" && floorState.cursor)
    ? ns.concat([{ x: floorState.cursor.x, y: floorState.cursor.y, h1: null, h2: null }])
    : ns;
  const closed = floorState.mode === "edit" || withCursor.length >= 3;
  const { pts } = flattenNodes(withCursor, closed);
  const P = pathLength(pts, closed);
  const A = withCursor.length >= 3 ? polygonArea(pts) : 0;
  roDims.textContent = `P ${P.toFixed(1)} m` + (A > 0 ? ` · A ${A.toFixed(1)} m²` : "") + " · ";
}

/* ---------- element nodes ---------- */

const elFor = g => level().elements.find(e => e.id === g.id());

/* world-space outline of an element, in polygon-clipping's MultiPolygon
   format: [polygon [ring [ [x,y], ... ] ]]. Rect elements become their four
   rotated corners; polygon elements get rotation + translation applied;
   cameras use their small centre-origin marker box. */
function worldPolyOf(el) {
  const rad = (el.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const tx = ([px, py]) => [el.x + px * cos - py * sin, el.y + px * sin + py * cos];
  const rings = el.type === "camera"
    ? [[[-el.w / 2, -el.h / 2], [el.w / 2, -el.h / 2], [el.w / 2, el.h / 2], [-el.w / 2, el.h / 2]]]
    : (el.poly || [[[0, 0], [el.w, 0], [el.w, el.h], [0, el.h]]]);
  return [rings.map(ring => ring.map(tx))];
}

function labelFontSize(el) {
  const f = el.type === "spot" ? 0.5 : 0.32;
  return Math.min(2, Math.min(el.w, el.h) * f);
}

function buildChildren(g, el) {
  g.destroyChildren();
  const s = STYLES[el.type];
  const src = connectPick ? level().elements.find(x => x.id === connectPick.sourceId) : null;
  const srcList = src ? src[linkKey(src)] : null;
  const linked = srcList && srcList.includes(el.id);
  const strokeColor = oobIds.has(el.id) ? THEME.red : linked ? THEME.amber : s.stroke;
  const strokeWidth = oobIds.has(el.id) || linked ? 2.5 : 1.5;

  if (el.type === "camera") {
    // translucent field-of-view cone (rotation 0 = pointing up, like arrows)
    g.add(new Konva.Wedge({
      radius: el.range || CAM.range,
      angle: el.fov || CAM.fov,
      rotation: -90 - (el.fov || CAM.fov) / 2,
      fill: "rgba(255,190,11,.07)", stroke: "rgba(255,190,11,.22)",
      strokeWidth: 1, strokeScaleEnabled: false, listening: false
    }));
    // camera body, centred on the mount point
    g.add(new Konva.Rect({
      x: -el.w / 2, y: -el.h / 2, width: el.w, height: el.h,
      fill: s.fill, stroke: strokeColor, strokeWidth,
      strokeScaleEnabled: false, cornerRadius: 0.12
    }));
    g.add(new Konva.Circle({ radius: 0.13, fill: THEME.amber, listening: false }));
    const camText = displayLabel(el);
    if (camText) {
      g.add(new Konva.Text({
        name: "label", text: camText, x: -2, y: el.h / 2 + 0.12, width: 4, align: "center",
        fontSize: 0.42, fontFamily: "IBM Plex Mono", fontStyle: "600",
        fill: THEME.ink, listening: false
      }));
    }
    return;
  }

  if (el.poly) {
    // merged union shape: rings in local coords, first ring outer, rest holes
    const sh = new Konva.Shape({
      sceneFunc(ctx, shape) {
        ctx.beginPath();
        el.poly.forEach(ring => {
          ctx.moveTo(ring[0][0], ring[0][1]);
          for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
          ctx.closePath();
        });
        ctx.fillStrokeShape(shape);
      },
      fill: s.fill, stroke: strokeColor, strokeWidth,
      strokeScaleEnabled: false, fillRule: "evenodd"
    });
    sh.getSelfRect = () => ({ x: 0, y: 0, width: el.w, height: el.h });
    g.add(sh);
  } else {
    g.add(new Konva.Rect({
      width: el.w, height: el.h, fill: s.fill, stroke: strokeColor,
      strokeWidth, strokeScaleEnabled: false
    }));
    if (isConnector(el)) {
      const c = el.type === "entrance" ? THEME.green : THEME.red;
      const head = Math.min(el.w, el.h) * 0.3;
      g.add(new Konva.Arrow({
        points: [el.w / 2, el.h * 0.85, el.w / 2, el.h * 0.15],
        pointerLength: head, pointerWidth: head,
        stroke: c, fill: c, strokeWidth: 1.5, strokeScaleEnabled: false, listening: false
      }));
    }
  }
  // label (auto or custom) rendered on every element that has one
  const text = displayLabel(el);
  if (text) {
    g.add(new Konva.Text({
      name: "label", text,
      width: el.w, height: el.h, align: "center",
      verticalAlign: isConnector(el) ? "bottom" : "middle",
      fontSize: labelFontSize(el), fontFamily: "IBM Plex Mono", fontStyle: "600",
      fill: el.type === "spot" ? THEME.amber : THEME.ink, listening: false
    }));
  }
}

/* selection: the ONLY selected element is draggable; set via double-click.
   Cameras get rotate-only handles (fov/range live in properties). */
function setSelection(g) {
  if (g) {
    const el = elFor(g);
    tr.enabledAnchors(el && el.type === "camera" ? [] : ALL_ANCHORS);
  }
  tr.nodes(g ? [g] : []);
  world.getChildren().forEach(n => {
    if (n.getClassName() === "Group") n.draggable(toolsEnabled() && !spaceDown && n === g);
  });
  closeProps();
}

function addNode(el) {
  const g = new Konva.Group({
    id: el.id, x: el.x, y: el.y, rotation: el.rotation || 0,
    draggable: false   // becomes draggable only while selected
  });
  buildChildren(g, el);

  let lastValid = null;   // last inside-the-floor position during a drag
  g.on("dragstart", () => { lastValid = { x: g.x(), y: g.y() }; });
  g.on("dragmove", () => {
    if (snapActive()) g.position({ x: snapV(g.x()), y: snapV(g.y()) });
    const el2 = elFor(g);
    if (!el2) return;
    // live clamp: refuse positions that poke outside the floor
    const cand = { ...el2, x: g.x(), y: g.y() };
    if (floorPoly && !oobIds.has(el2.id) && !insideFloorEl(cand)) {
      if (lastValid) g.position(lastValid);
      flashBoundary();
    } else {
      lastValid = { x: g.x(), y: g.y() };
    }
    el2.x = g.x(); el2.y = g.y();
    linksLayer.batchDraw();
    showDims(el2.w, el2.h);
  });
  g.on("dragend", () => {
    const el2 = elFor(g);
    if (!el2) return;
    el2.x = g.x(); el2.y = g.y();
    markDirty(); clearDims(); updateOOB(); snapshot();
    renderProps();
  });
  g.on("dblclick", e => {
    if (!toolsEnabled() || tool === "erase" || connectPick) return;
    e.cancelBubble = true;
    setSelection(g);
    lastDblSelect = Date.now();
  });
  g.on("mousedown", e => {
    if (connectPick) return;   // handled at stage level
    if (tool === "erase" && e.evt.button === 0) {
      removeElement(g.id()); updateOOB(); snapshot(); e.cancelBubble = true;
    }
  });
  g.on("transformstart", () => {
    const el2 = elFor(g);
    if (el2) g._pre = JSON.stringify({ x: el2.x, y: el2.y, w: el2.w, h: el2.h, rotation: el2.rotation, poly: el2.poly || null });
  });
  g.on("transform", () => {
    const el2 = elFor(g);
    if (el2) { showDims(el2.w * g.scaleX(), el2.h * g.scaleY()); linksLayer.batchDraw(); }
  });
  g.on("transformend", () => {
    const el2 = elFor(g);
    if (!el2) return;

    if (el2.type === "camera") {
      // rotate-only: position + rotation, size is fixed
      const cand = { ...el2, x: g.x(), y: g.y(), rotation: g.rotation() };
      if (floorPoly && !oobIds.has(el2.id) && !insideFloorEl(cand)) {
        const pre = JSON.parse(g._pre);
        g.setAttrs({ x: pre.x, y: pre.y, rotation: pre.rotation, scaleX: 1, scaleY: 1 });
        flashBoundary("cameras must stay inside the floor");
        clearDims();
        return;
      }
      el2.x = g.x(); el2.y = g.y(); el2.rotation = g.rotation();
      g.scale({ x: 1, y: 1 });
      markDirty(); clearDims(); updateOOB(); snapshot();
      renderProps();
      return;
    }

    let w = Math.max(MIN_SIZE, el2.w * g.scaleX());
    let h = Math.max(MIN_SIZE, el2.h * g.scaleY());
    if (snapActive()) {
      w = Math.max(snapStep, Math.round(w / snapStep) * snapStep);
      h = Math.max(snapStep, Math.round(h / snapStep) * snapStep);
      g.position({ x: snapV(g.x()), y: snapV(g.y()) });
    }
    let candPoly = el2.poly || null;
    if (candPoly) {
      const fx = w / el2.w, fy = h / el2.h;
      candPoly = candPoly.map(ring => ring.map(([px, py]) => [px * fx, py * fy]));
    }
    const cand = { ...el2, x: g.x(), y: g.y(), w, h, rotation: g.rotation(), poly: candPoly };
    if (floorPoly && !oobIds.has(el2.id) && !insideFloorEl(cand)) {
      // reject: restore the pre-transform geometry
      const pre = JSON.parse(g._pre);
      Object.assign(el2, pre);
      if (!pre.poly) delete el2.poly;
      g.setAttrs({ x: pre.x, y: pre.y, rotation: pre.rotation, scaleX: 1, scaleY: 1 });
      buildChildren(g, el2);
      flashBoundary("elements must stay inside the floor");
      clearDims();
      linksLayer.batchDraw();
      return;
    }
    el2.w = w; el2.h = h;
    if (candPoly) el2.poly = candPoly;
    el2.x = g.x(); el2.y = g.y(); el2.rotation = g.rotation();
    g.scale({ x: 1, y: 1 });
    buildChildren(g, el2);
    markDirty(); clearDims(); updateOOB(); snapshot();
    renderProps();
  });

  world.add(g);
  return g;
}

function createElement(type, x, y, w, h, rotation = 0) {
  const el = {
    id: newId(type), type, x, y, w, h, rotation,
    label: "", autoLabel: nextAutoLabel(type), spotType: null
  };
  if (isConnector(el)) el.connects = [];
  if (type === "camera") { el.fov = CAM.fov; el.range = CAM.range; el.covers = []; }
  level().elements.push(el);
  addNode(el);
  applyZOrder();
  updateStats(); markDirty();
  return el;
}

function createPolygonElement(type, rings, label = "") {
  // rings arrive in world coords; normalise so the group origin is the bbox min
  const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  const el = {
    id: newId(type), type, x, y,
    w: Math.max(...xs) - x, h: Math.max(...ys) - y,
    rotation: 0, label, autoLabel: "", spotType: null,
    poly: rings.map(ring => ring.map(([px, py]) => [px - x, py - y]))
  };
  level().elements.push(el);
  addNode(el);
  applyZOrder();
  updateStats(); markDirty();
  return el;
}

/* draw-time creation: a new area element that overlaps same-type elements
   swallows them all into one union shape (link references to the swallowed
   pieces are remapped onto the merged element) */
function createOrUnion(type, x, y, w, h) {
  const pc = window.polygonClipping;
  if (!MERGE_TYPES.has(type) || !pc) return createElement(type, x, y, w, h);
  const newPoly = worldPolyOf({ type, x, y, w, h, rotation: 0 });
  const overlapping = level().elements.filter(e =>
    e.type === type && pc.intersection(newPoly, worldPolyOf(e)).length > 0);
  if (overlapping.length === 0) return createElement(type, x, y, w, h);
  const union = pc.union(newPoly, ...overlapping.map(worldPolyOf));
  const swallowed = new Set(overlapping.map(e => e.id));
  const keepLabel = (overlapping.find(e => e.label) || {}).label || "";
  overlapping.forEach(e => removeElement(e.id, { keepLinks: true }));
  let last = null;
  union.forEach(rings => { last = createPolygonElement(type, rings, keepLabel); });
  if (last) {
    level().elements.forEach(e => {
      ["connects", "covers"].forEach(k => {
        if (!e[k]) return;
        e[k] = [...new Set(e[k].map(id => swallowed.has(id) ? last.id : id))];
      });
    });
  }
  linksLayer.batchDraw();
  return last;
}

function removeElement(id, opts = {}) {
  const g = world.findOne("#" + id);
  if (g) { if (tr.nodes().includes(g)) setSelection(null); g.destroy(); }
  const els = level().elements;
  const i = els.findIndex(e => e.id === id);
  if (i >= 0) els.splice(i, 1);
  // strip the removed id from every connects/covers list on this level
  if (!opts.keepLinks) {
    els.forEach(e => {
      ["connects", "covers"].forEach(k => {
        if (!e[k]) return;
        const idx = e[k].indexOf(id);
        if (idx >= 0) e[k].splice(idx, 1);
      });
    });
  }
  if (connectPick && connectPick.sourceId === id) endPick();
  closeProps();
  updateStats(); markDirty();
  linksLayer.batchDraw();
}

/* Reorder the world's element groups to the fixed Z_ORDER (bottom -> top),
   keeping creation order within each type. The Transformer lives on its own
   layer, so selection handles stay visible regardless of an element's depth. */
function applyZOrder() {
  const groups = world.getChildren(n => n.getClassName() === "Group").slice();
  groups.sort((a, b) => zRank((elFor(a) || {}).type) - zRank((elFor(b) || {}).type));
  groups.forEach(g => g.moveToTop());   // ascending rank -> highest ends on top
  mainLayer.batchDraw();
}

function buildLevelNodes() {
  setSelection(null);
  world.destroyChildren();
  level().elements.forEach(addNode);
  applyZOrder();
  updateStats();
  linksLayer.batchDraw();
}

/* refresh the on-canvas label of one element after an edit */
function refreshLabel(el) {
  const g = world.findOne("#" + el.id);
  if (g) buildChildren(g, el);
  updateStats();
}

function updateStats() {
  const count = lv => lv.elements.filter(e => e.type === "spot").length;
  const total = state.levels.reduce((n, lv) => n + count(lv), 0);
  statEl.textContent = `${count(level())} SPOTS ON THIS LEVEL · ${total} TOTAL`;
}

/* ---------- out-of-bounds tracking ---------- */

function updateOOB() {
  oobIds.clear();
  if (floorPoly) {
    level().elements.forEach(el => { if (!insideFloorEl(el)) oobIds.add(el.id); });
  }
  oobWarnEl.textContent = oobIds.size
    ? `${oobIds.size} element${oobIds.size === 1 ? " is" : "s are"} outside the floor`
    : "";
  oobJumpBtn.hidden = oobIds.size === 0;
  world.getChildren().forEach(g => {
    if (g.getClassName() !== "Group") return;
    const el = elFor(g);
    if (el) buildChildren(g, el);
  });
  mainLayer.batchDraw();
  linksLayer.batchDraw();
}

let oobCursor = 0;
oobJumpBtn.addEventListener("click", () => {
  const ids = [...oobIds];
  if (!ids.length) return;
  const id = ids[oobCursor++ % ids.length];
  const el = level().elements.find(e => e.id === id);
  const g = world.findOne("#" + id);
  if (!el || !g) return;
  setToolRaw("select");
  setSelection(g);
  const c = elCenter(el);
  cam.x = stage.width() / 2 - c.x * cam.k;
  cam.y = stage.height() / 2 - c.y * cam.k;
  applyCamera();
});

/* ---------- undo / redo ---------- */

const undoBtn = document.getElementById("undo");
const redoBtn = document.getElementById("redo");
const HISTORY_MAX = 50;
let history = [], histIdx = -1;

/* push the current levels as a history entry (call AFTER each mutation) */
function snapshot() {
  history.length = histIdx + 1;   // drop any redo tail
  history.push(JSON.stringify({ levels: state.levels, active: state.active }));
  if (history.length > HISTORY_MAX) history.shift();
  histIdx = history.length - 1;
  updateHistoryButtons();
}

function restoreHistory(i) {
  const snap = JSON.parse(history[i]);
  state.levels = snap.levels;
  state.active = Math.min(snap.active, snap.levels.length - 1);
  histIdx = i;
  floorState.mode = "idle";
  floorState.nodes = [];
  floorState.pending = null;
  floorState.guides = null;
  endPick();
  refreshAll();
  markDirty();
  updateHistoryButtons();
}

function undo() { if (floorState.mode === "idle" && histIdx > 0) restoreHistory(histIdx - 1); }
function redo() { if (floorState.mode === "idle" && histIdx < history.length - 1) restoreHistory(histIdx + 1); }

function updateHistoryButtons() {
  undoBtn.disabled = histIdx <= 0;
  redoBtn.disabled = histIdx >= history.length - 1;
}

undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);

/* ---------- tools & gating ---------- */

const TOOL_ORDER = ["select", "spot", "lane", "wall", "pillar", "entrance", "exit", "camera", "erase"];
const toolButtons = [...document.querySelectorAll(".toolbtn")];

/* set the active tool without gating checks or floor-mode side effects */
function setToolRaw(name) {
  tool = name;
  toolButtons.forEach(b => b.classList.toggle("active", b.dataset.tool === name));
  if (name !== "select") setSelection(null);
  syncInteractivity();
  stage.container().style.cursor =
    name === "select" ? "default" :
    name === "erase" ? "pointer" : "crosshair";
}

function setTool(name) {
  if (name === "floor") {
    setToolRaw("floor");
    if (level().boundary) { if (floorState.mode !== "edit") beginFloorEdit(); }
    else if (floorState.mode !== "draw") beginFloorDraw();
    return;
  }
  if (!toolsEnabled()) return;   // gated until the floor exists
  setToolRaw(name);
}

/* reflect gating in the UI + element interactivity (no tool switching here) */
function syncInteractivity() {
  const enabled = toolsEnabled();
  toolButtons.forEach(b => {
    const isFloor = b.dataset.tool === "floor";
    const gated = !enabled && !isFloor;
    b.classList.toggle("gated", gated);
    b.title = gated ? "Map the floor boundary first." : "";
  });
  world.getChildren().forEach(g => {
    if (g.getClassName() !== "Group") return;
    g.listening(enabled);
    g.draggable(enabled && !spaceDown && tr.nodes().includes(g));
  });
  editFloorBtn.hidden = !(level().boundary && floorState.mode === "idle");
  confirmFloorBtn.hidden = floorState.mode !== "edit";
  cancelFloorBtn.hidden = floorState.mode === "idle";
  floorStatusEl.textContent =
    floorState.mode === "draw" ? "click to add points · drag for a curve · click the first point or press Enter to close" :
    floorState.mode === "edit" ? "drag points · double-click a point to toggle curve · double-click an edge to add · right-click removes" :
    level().boundary ? boundarySummary() :
    "no floor yet";
}

function boundarySummary() {
  const { pts } = flattenNodes(level().boundary.nodes, true);
  return `${level().boundary.nodes.length} points · ${polygonArea(pts).toFixed(1)} m² usable`;
}

/* force the Floor tool whenever the current level has no usable floor */
function updateGating() {
  if (!toolsEnabled() && floorState.mode === "idle" && !level().boundary) {
    setToolRaw("floor");
    beginFloorDraw();
    return;
  }
  if (!toolsEnabled() && tool !== "floor") setToolRaw("floor");
  // boundary exists and nothing is being edited: "floor" is not a useful idle tool
  if (toolsEnabled() && tool === "floor") { setToolRaw("select"); return; }
  syncInteractivity();
}

toolButtons.forEach(b => b.addEventListener("click", () => {
  if (b.classList.contains("gated")) return;
  setTool(b.dataset.tool);
}));

/* ---------- pan + draw ---------- */

let pan = null;    // {sx, sy, ox, oy}
let draft = null;  // {x0, y0, sx, sy, node}
let lastDblSelect = 0;   // keeps the click-half of a double-click from deselecting

/* true when the event target is the current selection or the transformer,
   so pressing on them must NOT start a new draft */
function ownedBySelection(target) {
  let n = target;
  while (n) {
    if (n === tr || tr.nodes().includes(n)) return true;
    n = n.getParent ? n.getParent() : null;
  }
  return false;
}

/* the world-group element that owns an event target (or null) */
function elementGroupOf(target) {
  let n = target;
  while (n && n.getParent) {
    if (n.getParent() === world && n.getClassName() === "Group") return n;
    n = n.getParent();
  }
  return null;
}

stage.on("contextmenu", e => {
  e.evt.preventDefault();
  if (floorState.mode !== "idle") return;   // node widgets own right-click while editing
  if (connectPick) { endPick(); return; }   // right-click also finishes picking
  openProps();
});
wrap.addEventListener("contextmenu", e => e.preventDefault());

stage.on("mousedown", e => {
  const mid = e.evt.button === 1;
  const spacePan = spaceDown && e.evt.button === 0;
  if (mid || spacePan) {
    pan = { sx: e.evt.clientX, sy: e.evt.clientY, ox: cam.x, oy: cam.y };
    if (mid) e.evt.preventDefault();
    stage.container().style.cursor = "grabbing";
    return;
  }
  if (e.evt.button !== 0) return;

  // link-pick mode: left-click toggles targets, nothing else happens
  if (connectPick) {
    const g = elementGroupOf(e.target);
    const src = level().elements.find(x => x.id === connectPick.sourceId);
    if (g && src && g.id() !== src.id) {
      const key = linkKey(src);
      const tEl = elFor(g);
      if (key === "covers" && (!tEl || tEl.type !== "spot")) {
        flashBoundary("cameras can only cover spots");
      } else if (key) {
        const list = src[key];
        const i = list.indexOf(g.id());
        if (i >= 0) list.splice(i, 1); else list.push(g.id());
        markDirty(); snapshot();
        if (tEl) buildChildren(g, tEl);
        linksLayer.batchDraw();
        renderProps();
      }
    }
    return;
  }

  if (tool === "floor" && floorState.mode === "draw") {
    // a pending node whose mouseup we never saw (released off-window): keep it
    if (floorState.pending) {
      floorState.nodes.push(floorState.pending.node);
      floorState.pending = null;
      refreshFloorHandles();
    }
    const p = worldPointer();
    // close by clicking the start node again
    if (floorState.nodes.length >= 3) {
      const s0 = toScreen(floorState.nodes[0]);
      const sp = stage.getPointerPosition();
      if (Math.hypot(sp.x - s0.x, sp.y - s0.y) <= CLOSE_PX) { tryCloseFloor(); return; }
    }
    floorState.pending = {
      node: { ...snapFloorPoint(p, floorState.nodes), h1: null, h2: null },
      sx: e.evt.clientX, sy: e.evt.clientY
    };
    return;
  }
  if (tool === "floor") return;   // edit mode: node widgets handle their own events

  if (!DRAW_TOOLS.has(tool)) return;
  if (ownedBySelection(e.target)) return;   // pressing the selection moves it instead
  const p = worldPointer();
  if (floorPoly && !pointInPoly(p, floorPoly)) {
    flashBoundary("draw inside the floor");
    return;
  }
  draft = {
    x0: p.x, y0: p.y,
    sx: e.evt.clientX, sy: e.evt.clientY,   // screen start, to tell a click from a drag
    node: tool === "camera"
      // camera: drag start = mount point, drag direction = aim
      ? new Konva.Arrow({
          points: [snapV(p.x), snapV(p.y), snapV(p.x), snapV(p.y)],
          stroke: THEME.amber, fill: THEME.amber, strokeWidth: 1.2,
          strokeScaleEnabled: false, pointerLength: 0.5, pointerWidth: 0.5, listening: false
        })
      : new Konva.Rect({
          stroke: THEME.amber, strokeWidth: 1.2, strokeScaleEnabled: false,
          dash: [6 / cam.k, 4 / cam.k], fill: "rgba(255,190,11,.06)", listening: false
        })
  };
  world.add(draft.node);
});

stage.on("mousemove", e => {
  setAlt(e.evt.altKey);   // modifier state rides along on mouse events too
  const p = worldPointer();
  roPos.textContent = `x ${p.x.toFixed(1)} · y ${p.y.toFixed(1)} m`;

  if (tool === "floor" && floorState.mode === "draw") {
    if (floorState.pending) {
      if (e.evt.buttons === 0) {
        // the mouseup happened outside the window: finalize the node now
        floorState.nodes.push(floorState.pending.node);
        floorState.pending = null;
        refreshFloorHandles();
      } else if (Math.hypot(e.evt.clientX - floorState.pending.sx, e.evt.clientY - floorState.pending.sy) > 4) {
        // click-drag pulls out symmetric bezier handles (smooth node)
        const n = floorState.pending.node;
        const h = { x: snapV(p.x), y: snapV(p.y) };
        n.h2 = h;
        n.h1 = { x: 2 * n.x - h.x, y: 2 * n.y - h.y };
      }
    }
    if (!floorState.pending) {
      floorState.cursor = snapFloorPoint(p, floorState.nodes);
    }
    updateFloorReadout();
    floorLayer.batchDraw();
    return;
  }

  if (draft) {
    if (tool === "camera") {
      const pts = draft.node.points();
      draft.node.points([pts[0], pts[1], p.x, p.y]);
      const deg = (Math.atan2(p.y - draft.y0, p.x - draft.x0) * 180 / Math.PI + 90 + 360) % 360;
      roDims.textContent = `aim ${deg.toFixed(0)}° · `;
    } else {
      const r = dragRect(draft.x0, draft.y0, p.x, p.y);
      draft.node.setAttrs({ x: r.x, y: r.y, width: r.w, height: r.h });
      showDims(r.w, r.h);
    }
  }
});

window.addEventListener("mousemove", e => {
  if (!pan) return;
  cam.x = pan.ox + e.clientX - pan.sx;
  cam.y = pan.oy + e.clientY - pan.sy;
  applyCamera();
});

window.addEventListener("mouseup", e => {
  if (pan) {
    pan = null;
    setToolRaw(tool);  // restore cursor
    return;
  }

  if (floorState.pending) {
    floorState.nodes.push(floorState.pending.node);
    floorState.pending = null;
    floorState.guides = null;
    refreshFloorHandles();
    updateFloorReadout();
    floorLayer.batchDraw();
    return;
  }

  if (!draft) return;
  const d = draft; draft = null;
  d.node.destroy();
  clearDims();
  const p = worldPointer();
  if (!p) return;
  // click vs drag is judged in SCREEN pixels so it behaves the same at any zoom
  const movedPx = Math.hypot(e.clientX - d.sx, e.clientY - d.sy);
  if (movedPx < 3) {
    // plain click: never creates - just deselect and close any menu
    // (unless this click was half of a double-click that just selected)
    if (Date.now() - lastDblSelect > 150) setSelection(null);
    return;
  }

  if (tool === "camera") {
    const x = snapV(d.x0), y = snapV(d.y0);
    let rot = (Math.atan2(p.y - d.y0, p.x - d.x0) * 180 / Math.PI + 90 + 360) % 360;
    if (snapActive()) rot = Math.round(rot / 15) * 15;
    const cand = { type: "camera", x, y, w: CAM.w, h: CAM.h, rotation: rot };
    if (floorPoly && !insideFloorEl(cand)) {
      flashBoundary("cameras must stay inside the floor");
      return;
    }
    createElement("camera", x, y, CAM.w, CAM.h, rot);
    updateOOB();
    snapshot();
    return;
  }

  const r = dragRect(d.x0, d.y0, p.x, p.y);
  const min = snapActive() ? snapStep : MIN_SIZE;
  const cand = { type: tool, x: r.x, y: r.y, w: Math.max(min, r.w), h: Math.max(min, r.h), rotation: 0 };
  if (floorPoly && !insideFloorEl(cand)) {
    flashBoundary("elements must stay inside the floor");
    return;
  }
  createOrUnion(cand.type, cand.x, cand.y, cand.w, cand.h);
  updateOOB();
  snapshot();
});

stage.on("dblclick", e => {
  if (connectPick) return;
  if (tool === "floor" && floorState.mode === "draw") {
    // Konva calls any two clicks within 400 ms a dblclick, even at different
    // spots - fast node placement must not close the path. Only close when
    // the second click landed on the just-placed node.
    const sp = stage.getPointerPosition();
    const last = floorState.nodes[floorState.nodes.length - 1];
    if (last) {
      const ls = toScreen(last);
      if (Math.hypot(sp.x - ls.x, sp.y - ls.y) > 8) return;
    }
    tryCloseFloor();
    return;
  }
  if (tool === "floor" && floorState.mode === "edit") {
    // insert a corner node on the nearest edge of the working path
    const p = worldPointer();
    const { pts, segOf } = flattenNodes(floorState.nodes, true);
    let best = { d: Infinity, seg: -1, pt: null };
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const abx = b[0] - a[0], aby = b[1] - a[1];
      const L2 = abx * abx + aby * aby || 1e-12;
      let t = ((p.x - a[0]) * abx + (p.y - a[1]) * aby) / L2;
      t = Math.max(0, Math.min(1, t));
      const q = { x: a[0] + abx * t, y: a[1] + aby * t };
      const d = Math.hypot(p.x - q.x, p.y - q.y) * cam.k;
      if (d < best.d) best = { d, seg: segOf[i], pt: q };
    }
    if (best.d <= 15) {
      floorState.nodes.splice(best.seg + 1, 0, { x: snapV(best.pt.x), y: snapV(best.pt.y), h1: null, h2: null });
      refreshFloorHandles();
      floorLayer.batchDraw();
    }
    return;
  }
  // double-click on empty canvas clears the selection
  if (e.target === stage) setSelection(null);
});

function dragRect(x0, y0, x1, y1) {
  let x = Math.min(x0, x1), y = Math.min(y0, y1);
  let w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  if (snapActive()) {
    const X = Math.min(snapV(x0), snapV(x1)), Y = Math.min(snapV(y0), snapV(y1));
    w = Math.abs(snapV(x1) - snapV(x0)); h = Math.abs(snapV(y1) - snapV(y0));
    x = X; y = Y;
  }
  return { x, y, w, h };
}

/* plain click on empty canvas (any tool): deselect + close the menu */
stage.on("click", e => {
  if (e.evt.button !== 0) return;
  if (tool === "floor" || connectPick) return;
  if (e.target === stage) setSelection(null);
});

/* ---------- properties menu (right-click) ---------- */

const escHtml = s => String(s).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
let propsFor = null;   // element id, or null for floor-plan props

function openProps() {
  const sp = stage.getPointerPosition();
  const sel = tr.nodes()[0];
  propsFor = sel ? sel.id() : null;
  propsEl.hidden = false;   // unhide BEFORE rendering (renderProps no-ops while hidden)
  renderProps();
  // clamp inside the canvas wrap
  const mw = propsEl.offsetWidth, mh = propsEl.offsetHeight;
  propsEl.style.left = Math.max(8, Math.min(sp.x, wrap.clientWidth - mw - 8)) + "px";
  propsEl.style.top  = Math.max(8, Math.min(sp.y, wrap.clientHeight - mh - 8)) + "px";
}

function closeProps() {
  propsEl.hidden = true;
  propsFor = null;
  if (connectPick) endPick();
}

/* re-render the open menu in place (after drags/edits change the values) */
function renderProps() {
  if (propsEl.hidden) return;
  const el = propsFor ? level().elements.find(x => x.id === propsFor) : null;
  if (propsFor && !el) { closeProps(); return; }
  propsEl.innerHTML = el ? elementPropsHtml(el) : floorPropsHtml();
  wireProps(el);
}

function elementPropsHtml(el) {
  const num = (k, v, step, label) =>
    `<label>${label}<input type="number" data-k="${k}" value="${round3(v)}" step="${step}"></label>`;
  let extra = "";
  if (el.type === "spot") {
    extra = `<label>Spot type<select data-k="spotType">${SPOT_TYPES.map(t =>
      `<option value="${t}"${(el.spotType || "standard") === t ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
  }
  if (isConnector(el)) {
    const rot = ((Math.round((el.rotation || 0) / 90) * 90) % 360 + 360) % 360;
    const cur = Object.keys(FACING).find(d => FACING[d] === rot) || "N";
    extra = `<label>Facing<select data-k="facing">${Object.keys(FACING).map(d =>
      `<option value="${d}"${cur === d ? " selected" : ""}>${d}</option>`).join("")}</select></label>`;
  }
  if (el.type === "camera") {
    extra = num("fov", el.fov || CAM.fov, 5, "FOV (°)") + num("range", el.range || CAM.range, 1, "Range (m)");
  }
  const geo = el.type === "camera"
    ? num("x", el.x, 0.5, "X (m)") + num("y", el.y, 0.5, "Y (m)") + num("rotation", el.rotation || 0, 15, "Rot (°)")
    : num("x", el.x, 0.5, "X (m)") + num("y", el.y, 0.5, "Y (m)") +
      num("w", el.w, 0.5, "W (m)") + num("h", el.h, 0.5, "H (m)") +
      num("rotation", el.rotation || 0, 15, "Rot (°)");
  const lk = linkKey(el);
  const picking = connectPick && connectPick.sourceId === el.id;
  const conn = !lk ? "" : `
    <div class="conn">
      <div class="conn-head">${lk === "covers" ? "COVERS (spots)" : "CONNECTS"} (${(el[lk] || []).length})</div>
      <ul class="conn-list">${(el[lk] || []).map(id => {
        const t = level().elements.find(x => x.id === id);
        return `<li><span>${escHtml(t ? (displayLabel(t) || t.type) : id)}</span><button class="conn-rm" data-rm="${id}" title="remove">&times;</button></li>`;
      }).join("") || '<li class="conn-none">none</li>'}</ul>
      <button class="linkbtn" id="props-pick">${picking ? "Done picking" : (lk === "covers" ? "Add covered spot" : "Add connection")}</button>
      ${picking ? '<p class="props-info">click elements on the canvas to toggle links · Esc to finish</p>' : ""}
    </div>`;
  return `<h4>${escHtml(el.type)}${el.poly ? " (merged)" : ""} · ${escHtml(displayLabel(el) || el.id)}</h4>
    <div class="props-grid">
      <label class="wide">Label<input type="text" data-k="label" value="${escHtml(el.label)}" placeholder="${escHtml(el.autoLabel || "(none)")}" maxlength="24"></label>
      ${geo}
      ${extra}
    </div>
    ${conn}
    <div class="row"><button class="btn btn-inline" id="props-delete">Delete</button></div>`;
}

function floorPropsHtml() {
  const lv = level();
  let floorInfo = "no floor boundary yet";
  if (lv.boundary) {
    const { pts } = flattenNodes(lv.boundary.nodes, true);
    floorInfo = `${polygonArea(pts).toFixed(1)} m² · perimeter ${pathLength(pts, true).toFixed(1)} m`;
  }
  const count = l => l.elements.filter(e => e.type === "spot").length;
  const total = state.levels.reduce((n, l) => n + count(l), 0);
  return `<h4>floor plan · ${escHtml(lv.name)}</h4>
    <div class="props-grid">
      <label class="wide">Level name<input type="text" data-k="levelName" value="${escHtml(lv.name)}" maxlength="40"></label>
      <label>Snap size<select data-k="snapStep">${[0.1, 0.25, 0.5, 1].map(v =>
        `<option value="${v}"${snapStep === v ? " selected" : ""}>${v} m</option>`).join("")}</select></label>
      <label class="chk"><input type="checkbox" data-k="snapOn"${snapEl.checked ? " checked" : ""}> snap enabled</label>
    </div>
    <p class="props-info">grid ${GRID} m minor / ${MAJOR} m major<br>floor: ${floorInfo}<br>${count(lv)} spot${count(lv) === 1 ? "" : "s"} on this level · ${total} total</p>
    <div class="row">${lv.boundary ? '<button class="linkbtn" id="props-editfloor">Edit floor</button>' : ""}</div>`;
}

function wireProps(el) {
  propsEl.querySelectorAll("[data-k]").forEach(input => {
    input.addEventListener("change", () => {
      const k = input.dataset.k;
      if (el) applyElementProp(el, k, input.type === "number" ? parseFloat(input.value) : (input.type === "checkbox" ? input.checked : input.value));
      else applyFloorProp(k, input.type === "checkbox" ? input.checked : input.value);
    });
  });
  propsEl.querySelectorAll(".conn-rm").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.rm;
      const list = el[linkKey(el)];
      const i = list.indexOf(id);
      if (i >= 0) list.splice(i, 1);
      markDirty(); snapshot();
      linksLayer.batchDraw();
      renderProps();
    });
  });
  const pick = propsEl.querySelector("#props-pick");
  if (pick) pick.addEventListener("click", () => {
    if (connectPick && connectPick.sourceId === el.id) endPick();
    else {
      connectPick = { sourceId: el.id };
      updateOOB();   // rebuilds children -> highlights linked targets
      renderProps();
    }
  });
  const del = propsEl.querySelector("#props-delete");
  if (del) del.addEventListener("click", () => {
    if (el) { removeElement(el.id); updateOOB(); snapshot(); }
    closeProps();
  });
  const ef = propsEl.querySelector("#props-editfloor");
  if (ef) ef.addEventListener("click", () => {
    closeProps();
    setToolRaw("floor");
    beginFloorEdit();
  });
}

function endPick() {
  if (!connectPick) return;
  connectPick = null;
  updateOOB();   // clears the highlight strokes
  linksLayer.batchDraw();
  renderProps();
}

function applyElementProp(el, key, value) {
  const g = world.findOne("#" + el.id);
  if (!g) return;
  if (key === "spotType") {
    el.spotType = value === "standard" ? null : value;
    markDirty(); snapshot();
    return;
  }
  if (key === "label") {
    el.label = String(value).trim();   // empty -> falls back to autoLabel
    refreshLabel(el);
    markDirty(); snapshot();
    renderProps();
    return;
  }
  if (key === "fov" || key === "range") {
    if (!isFinite(value)) { renderProps(); return; }
    el[key] = key === "fov" ? Math.min(360, Math.max(10, value)) : Math.min(100, Math.max(1, value));
    buildChildren(g, el);
    linksLayer.batchDraw();
    markDirty(); snapshot();
    renderProps();
    return;
  }
  const cand = { ...el, poly: el.poly };
  if (key === "facing") {
    cand.rotation = FACING[value];
  } else {
    if (!isFinite(value)) { renderProps(); return; }
    if (key === "w" || key === "h") value = Math.max(MIN_SIZE, value);
    cand[key] = value;
  }
  if (el.poly && (key === "w" || key === "h")) {
    const f = value / el[key];
    cand.poly = el.poly.map(r => r.map(([px, py]) =>
      key === "w" ? [px * f, py] : [px, py * f]));
  }
  if (floorPoly && !oobIds.has(el.id) && !insideFloorEl(cand)) {
    flashBoundary("that would leave the floor");
    renderProps();   // reset the field to the real value
    return;
  }
  el.x = cand.x; el.y = cand.y; el.w = cand.w; el.h = cand.h; el.rotation = cand.rotation;
  if (cand.poly) el.poly = cand.poly;
  g.setAttrs({ x: el.x, y: el.y, rotation: el.rotation || 0 });
  buildChildren(g, el);
  tr.forceUpdate();
  markDirty(); updateOOB(); snapshot();
  renderProps();
}

function applyFloorProp(key, value) {
  if (key === "levelName") {
    const name = String(value).trim();
    if (name) { level().name = name; markDirty(); renderTabs(); snapshot(); }
    renderProps();
    return;
  }
  if (key === "snapStep") {
    snapStep = parseFloat(value) || GRID;
    const lbl = document.getElementById("snap-label");
    if (lbl) lbl.textContent = `SNAP ${snapStep} M`;
    return;
  }
  if (key === "snapOn") {
    snapEl.checked = !!value;
    updateRotationSnaps();
  }
}

/* clicking anywhere outside the menu closes it (but not while picking) */
document.addEventListener("mousedown", e => {
  if (connectPick) return;
  if (!propsEl.hidden && !propsEl.contains(e.target)) closeProps();
});

/* ---------- dimension readout ---------- */

function showDims(w, h) { roDims.textContent = `${w.toFixed(2)} × ${h.toFixed(2)} m · `; }
function clearDims() { roDims.textContent = ""; }

/* ---------- keyboard ---------- */

window.addEventListener("keydown", e => {
  if (e.key === "Alt") { setAlt(true); e.preventDefault(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.code === "Space" && !spaceDown) {
    spaceDown = true;
    e.preventDefault();
    world.getChildren().forEach(g => { if (g.getClassName() === "Group") g.draggable(false); });
    stage.container().style.cursor = "grab";
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }

  if (e.key === "Enter") {
    if (floorState.mode === "draw") { e.preventDefault(); tryCloseFloor(); }
    else if (floorState.mode === "edit") { e.preventDefault(); confirmFloorEdit(); }
    return;
  }
  if (e.key === "Escape") {
    if (connectPick) { endPick(); return; }
    if (draft) { draft.node.destroy(); draft = null; clearDims(); return; }
    if (floorState.mode === "draw" && floorState.nodes.length) {
      floorState.nodes = []; floorState.pending = null; floorState.guides = null;
      refreshFloorHandles(); floorLayer.batchDraw(); clearDims();
    } else if (floorState.mode === "edit") {
      cancelFloorMode();
    } else {
      closeProps();
      setSelection(null);
    }
    return;
  }
  if (e.key === "Backspace" && floorState.mode === "draw") {
    e.preventDefault();
    floorState.nodes.pop();
    refreshFloorHandles(); updateFloorReadout(); floorLayer.batchDraw();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    const ids = tr.nodes().map(n => n.id());
    if (ids.length) { e.preventDefault(); ids.forEach(id => removeElement(id)); setSelection(null); updateOOB(); snapshot(); }
    return;
  }
  if (e.key === "0") { setTool("floor"); return; }
  const i = ["1","2","3","4","5","6","7","8","9"].indexOf(e.key);
  if (i >= 0) setTool(TOOL_ORDER[i]);
});

window.addEventListener("keyup", e => {
  if (e.key === "Alt") setAlt(false);
  if (e.code === "Space") { spaceDown = false; setToolRaw(tool); }
});

window.addEventListener("blur", () => { setAlt(false); spaceDown = false; pan = null; });

/* ---------- levels ---------- */

/* everything that must refresh when the active level (or its data) changes */
function refreshAll() {
  closeProps();
  renderTabs();
  buildLevelNodes();
  refreshFloorPoly();
  updateGating();
  updateOOB();
  refreshFloorHandles();
  floorLayer.batchDraw();
  linksLayer.batchDraw();
}

function renderTabs() {
  tabsEl.innerHTML = "";
  state.levels.forEach((lv, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === state.active ? " active" : "");
    b.textContent = lv.name;
    b.addEventListener("click", () => {
      if (i === state.active) return;
      state.active = i;
      floorState.mode = "idle"; floorState.nodes = []; floorState.pending = null; floorState.guides = null;
      endPick();
      setToolRaw(level().boundary ? "select" : "floor");
      refreshAll();
    });
    tabsEl.appendChild(b);
  });
}

document.getElementById("add-level").addEventListener("click", () => {
  state.levels.push(freshLevel(state.levels.length));
  state.active = state.levels.length - 1;
  floorState.mode = "idle"; floorState.nodes = []; floorState.pending = null; floorState.guides = null;
  endPick();
  markDirty(); refreshAll(); snapshot();
});

document.getElementById("delete-level").addEventListener("click", () => {
  if (state.levels.length === 1) { flash("a garage needs at least one level", true); return; }
  const lv = level();
  if (lv.elements.length > 0 && !confirm(`Delete "${lv.name}" and everything on it?`)) return;
  state.levels.splice(state.active, 1);
  state.active = Math.max(0, state.active - 1);
  floorState.mode = "idle"; floorState.nodes = []; floorState.pending = null; floorState.guides = null;
  endPick();
  markDirty(); refreshAll(); snapshot();
});

document.getElementById("rename-level").addEventListener("click", () => {
  const lv = level();
  const name = prompt("Level name", lv.name);
  if (name && name.trim()) { lv.name = name.trim(); markDirty(); renderTabs(); snapshot(); }
});

/* ---------- save / export ---------- */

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

function boundaryJson(b) {
  if (!b) return null;
  const { pts } = flattenNodes(b.nodes, true);
  return {
    closed: true,
    nodes: b.nodes.map(n => ({
      x: round3(n.x), y: round3(n.y),
      h1: n.h1 ? { x: round3(n.h1.x), y: round3(n.h1.y) } : null,
      h2: n.h2 ? { x: round3(n.h2.x), y: round3(n.h2.y) } : null
    })),
    polygon: pts.map(([x, y]) => ({ x: round3(x), y: round3(y) }))
  };
}

function blueprintJson() {
  return {
    name: nameEl.value.trim() || state.name || "untitled",
    gridSizeM: GRID,
    levels: state.levels.map(lv => ({
      name: lv.name,
      boundary: boundaryJson(lv.boundary),
      elements: lv.elements.map(el => {
        const o = { id: el.id, type: el.type, label: displayLabel(el) };
        if (el.type === "spot" && el.spotType) o.spotType = el.spotType;
        if (el.type === "camera") {
          o.x = round3(el.x); o.y = round3(el.y);
          o.rotation = round3(el.rotation || 0);
          o.fov = round3(el.fov || CAM.fov);
          o.range = round3(el.range || CAM.range);
          // covers may only reference spots that still exist on this level
          o.covers = (el.covers || []).filter(cid =>
            cid !== el.id && lv.elements.some(x => x.id === cid && x.type === "spot"));
          return o;
        }
        if (isConnector(el)) {
          // drop stale references (deleted / other-level ids) on the way out
          o.connects = (el.connects || []).filter(id =>
            id !== el.id && lv.elements.some(x => x.id === id));
        }
        if (el.poly) {
          // merged shape: bake rotation/position into world-coordinate rings
          const rings = worldPolyOf(el)[0].map(ring => ring.map(([px, py]) => [round3(px), round3(py)]));
          const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
          o.shape = "polygon";
          o.rings = rings;
          o.x = Math.min(...xs); o.y = Math.min(...ys);
          o.w = round3(Math.max(...xs) - o.x); o.h = round3(Math.max(...ys) - o.y);
          o.rotation = 0;
          return o;
        }
        o.x = round3(el.x); o.y = round3(el.y);
        o.w = round3(el.w); o.h = round3(el.h);
        o.rotation = round3(el.rotation || 0);
        return o;
      })
    }))
  };
}

/* refuse to save while any level lacks a floor or has strays outside it */
function saveBlockers() {
  for (const lv of state.levels) {
    if (!lv.boundary) return `"${lv.name}" has no floor boundary yet`;
    const poly = flattenNodes(lv.boundary.nodes, true).pts;
    const saved = floorPoly;
    floorPoly = poly;   // reuse insideFloorEl against this level's polygon
    const oob = lv.elements.filter(el => !insideFloorEl(el)).length;
    floorPoly = saved;
    if (oob) return `${oob} element${oob === 1 ? "" : "s"} outside the floor on "${lv.name}"`;
  }
  return null;
}

// Blueprints persist in garage-service through the gateway.
const blueprintEndpoint = () => `/api/garage/${encodeURIComponent(garageId)}/blueprint`;
const storageKey = () => `dockyard.blueprint.${garageId || "draft"}`;

async function save() {
  const blocker = saveBlockers();
  if (blocker) { flash(blocker, true); return; }
  const json = blueprintJson();
  try {
    const res = await apiSend("PUT", blueprintEndpoint(), json);
    if (res.status === 401) {
      localStorage.setItem(storageKey(), JSON.stringify(json));
      flash("session expired - blueprint kept locally; sign in again, then save", true);
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    localStorage.removeItem(storageKey());   // server copy is now the truth
    dirty = false;
    const body = await res.json().catch(() => ({}));
    flash(`saved ${body.spots != null ? "(" + body.spots + " spots) " : ""}` + new Date().toLocaleTimeString());
  } catch (e) {
    localStorage.setItem(storageKey(), JSON.stringify(json));
    dirty = false;
    flash("backend unreachable - saved locally " + new Date().toLocaleTimeString());
  }
}
document.getElementById("save").addEventListener("click", save);

document.getElementById("download").addEventListener("click", () => {
  const json = blueprintJson();
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (json.name || "blueprint") + ".blueprint.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

window.addEventListener("beforeunload", e => {
  if (dirty) { e.preventDefault(); e.returnValue = ""; }
});

/* ---------- load ---------- */

// Some static servers (npx serve with cleanUrls) drop the query string, so the
// dashboard also stashes the id in sessionStorage as a fallback.
garageId = new URLSearchParams(window.location.search).get("id")
  || sessionStorage.getItem("dockyard.garageId");
if (!garageId) window.location.href = "owner-dashboard.html";
if (garageId) sessionStorage.setItem("dockyard.garageId", garageId);

const loadErrorEl = document.getElementById("load-error");
const loadErrorText = document.getElementById("load-error-text");

function showLoadError(text) {
  loadErrorText.textContent = text;
  loadErrorEl.hidden = false;
  wrap.hidden = true;
}

function restoreFromDraft(json) {
  if (!json || !Array.isArray(json.levels) || json.levels.length === 0) return;
  state.levels = json.levels.map(lv => ({
    name: lv.name || "Level",
    boundary: (lv.boundary && Array.isArray(lv.boundary.nodes) && lv.boundary.nodes.length >= 3) ? {
      closed: true,
      nodes: lv.boundary.nodes.map(n => ({
        x: n.x, y: n.y,
        h1: n.h1 ? { x: n.h1.x, y: n.h1.y } : null,
        h2: n.h2 ? { x: n.h2.x, y: n.h2.y } : null
      }))
    } : null,
    elements: (lv.elements || []).map(e => {
      const el = {
        id: (typeof e.id === "string" && e.id) ? e.id : newId(e.type),
        type: e.type, x: e.x, y: e.y, w: e.w, h: e.h,
        rotation: e.rotation || 0,
        label: "", autoLabel: "",
        spotType: e.spotType || null
      };
      // a saved label matching this type's auto pattern is treated as auto;
      // anything else is a custom label
      const pre = AUTO_PREFIX[e.type];
      const raw = e.label == null ? "" : String(e.label);
      if (pre && new RegExp("^" + pre + "\\d+$").test(raw)) el.autoLabel = raw;
      else el.label = raw;
      if (e.type === "entrance" || e.type === "exit") {
        el.connects = Array.isArray(e.connects) ? e.connects.filter(x => typeof x === "string") : [];
      }
      if (e.type === "camera") {
        el.w = CAM.w; el.h = CAM.h;
        el.fov = typeof e.fov === "number" ? e.fov : CAM.fov;
        el.range = typeof e.range === "number" ? e.range : CAM.range;
        el.covers = Array.isArray(e.covers) ? e.covers.filter(x => typeof x === "string") : [];
      }
      if (e.shape === "polygon" && Array.isArray(e.rings) && e.rings.length) {
        const xs = e.rings[0].map(p => p[0]), ys = e.rings[0].map(p => p[1]);
        el.x = Math.min(...xs); el.y = Math.min(...ys);
        el.w = Math.max(...xs) - el.x; el.h = Math.max(...ys) - el.y;
        el.rotation = 0;
        el.poly = e.rings.map(r => r.map(([px, py]) => [px - el.x, py - el.y]));
      }
      return el;
    })
  }));
  // drop link ids that reference elements missing from the same level
  state.levels.forEach(lv => {
    const ids = new Set(lv.elements.map(e => e.id));
    lv.elements.forEach(e => {
      ["connects", "covers"].forEach(k => {
        if (e[k]) e[k] = e[k].filter(id => ids.has(id) && id !== e.id);
      });
    });
  });
  state.active = 0;
}

async function loadGarage() {
  loadErrorEl.hidden = true;
  wrap.hidden = false;

  let res;
  try {
    res = await apiGet(`/api/garage/${encodeURIComponent(garageId)}`);
  } catch (e) {
    showLoadError("Can't reach the server. Is the gateway running on :8080?");
    return;
  }
  if (res.status === 401) {
    clearSession();
    window.location.href = "owner-login.html";
    return;
  }
  if (res.status === 404) {
    showLoadError("This garage doesn't exist anymore. It may have been deleted.");
    return;
  }
  if (!res.ok) {
    showLoadError(`Couldn't load the garage (HTTP ${res.status}). If a service just restarted, wait a few seconds and retry.`);
    return;
  }

  const detail = await res.json();
  state.name = detail.name;
  nameEl.value = detail.name;

  // blueprint: server copy first, local draft as fallback
  let restored = false;
  try {
    const bres = await apiGet(`/api/garage/${encodeURIComponent(garageId)}/blueprint`);
    if (bres.ok) { restoreFromDraft(await bres.json()); restored = true; }
  } catch (e) { /* backend blueprint unavailable */ }
  if (!restored) {
    try { restoreFromDraft(JSON.parse(localStorage.getItem(storageKey()))); } catch (e) { /* corrupt draft */ }
  }

  refreshAll();
  applyCamera();
  updateRotationSnaps();

  history = []; histIdx = -1;
  snapshot();   // baseline so the first undo returns to the loaded state
}

document.getElementById("load-retry").addEventListener("click", loadGarage);
if (garageId) loadGarage();

/* debug/test hook */
window.__bp = {
  stage, cam, state, createElement, createOrUnion, blueprintJson, setTool, applyCamera,
  undo, redo, floorState, tryCloseFloor, confirmFloorEdit, beginFloorEdit, updateOOB,
  insideFloorEl, saveBlockers, toolsEnabled, setSelection, openProps, closeProps, endPick,
  displayLabel, nextAutoLabel, save,
  get connectPick() { return connectPick; },
  get selection() { return tr.nodes().map(n => n.id()); },
  get propsOpen() { return !propsEl.hidden; },
  get snapStep() { return snapStep; },
  get rotationSnaps() { return tr.rotationSnaps(); },
  get floorPoly() { return floorPoly; },
  get oob() { return [...oobIds]; },
  get tool() { return tool; },
  get history() { return { len: history.length, idx: histIdx }; }
};
