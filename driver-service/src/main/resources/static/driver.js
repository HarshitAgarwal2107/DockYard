// Dockyard driver app - the full journey: plate capture -> verify -> spot
// assignment -> live navigation -> parked (running timer) -> exit navigation
// -> departed. Sessions RESUME across refreshes (per-garage localStorage key),
// and abandoned sessions are reaped server-side so spots never leak.
// The page only ever talks to driver-service THROUGH THE GATEWAY.

const GATEWAY = "http://localhost:8080";   // central config for this page
// visual-only: skip car tweening for users who prefer reduced motion
const REDUCED_MOTION = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

const entryEl = document.getElementById("entry");
const viewEl  = document.getElementById("view");
const entryMsg = document.getElementById("entry-msg");
const viewMsg  = document.getElementById("view-msg");
const journeyEl = document.getElementById("journey");

let session = null;      // { sessionId, garageId, garageName }
let lastView = null;     // latest aggregated payload
let activeLevel = 0;
let autoLevelDone = false;
let pollTimer = null;
let scanner = null;

// journey-local flags (in-flight requests, so the UI reacts instantly)
let busy = null;             // "capture" | "confirm" | null
let didAutoCapture = false;
// car tween between polls
let carAnim = null;          // {fx,fy,fh,tx,ty,th,t0,dur}
let rafOn = false;
// parked timer: server seconds + local drift
let parkBase = null;         // { s: parkedSeconds, at: Date.now() }
let timerTick = null;

const sessionKey = g => "dockyard.session." + g;

/* ---------- entry / connect / resume ---------- */

function showEntry(msg) {
  stopPolling();
  stopTimerTick();
  entryEl.hidden = false;
  viewEl.hidden = true;
  entryMsg.textContent = msg || "";
}

async function connect(garageId) {
  entryMsg.textContent = "connecting...";
  let res;
  try {
    res = await fetch(`${GATEWAY}/api/driver/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ garageId })
    });
  } catch (e) {
    showEntry("Can't reach the server - check your connection and try again.");
    return;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    showEntry(body.message || body.error || `Couldn't connect (${res.status}).`);
    return;
  }
  session = await res.json();
  localStorage.setItem(sessionKey(session.garageId), session.sessionId);
  didAutoCapture = false;
  startView();
}

/** resume-or-connect: never create a second session for the same garage */
async function connectOrResume(garageId) {
  const saved = localStorage.getItem(sessionKey(garageId));
  if (saved) {
    try {
      const res = await fetch(`${GATEWAY}/api/driver/session/${saved}`);
      if (res.ok) {
        const info = await res.json();
        if (info.garageId === garageId) {
          session = { sessionId: saved, garageId: info.garageId, garageName: info.garageName };
          // the journey continues exactly where it was
          didAutoCapture = info.state !== "CONNECTED";
          startView();
          return;
        }
      }
    } catch (e) { /* fall through to a fresh connect */ }
    localStorage.removeItem(sessionKey(garageId));
  }
  await connect(garageId);
}

/* QR scanning (html5-qrcode) - falls back to manual entry if no camera */
const scanBtn = document.getElementById("scan-btn");
const stopBtn = document.getElementById("scan-stop");
const readerEl = document.getElementById("reader");

scanBtn.addEventListener("click", async () => {
  readerEl.hidden = false;
  scanBtn.hidden = true;
  stopBtn.hidden = false;
  entryMsg.textContent = "";
  try {
    scanner = new Html5Qrcode("reader");
    await scanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: 220 },
      decoded => {
        stopScanner();
        let id = decoded.trim();
        try { id = new URL(decoded).searchParams.get("garage") || id; } catch (e) { /* raw id */ }
        connectOrResume(id);
      },
      () => { /* per-frame decode misses are normal */ }
    );
  } catch (e) {
    stopScanner();
    entryMsg.textContent = "Camera unavailable (needs https or localhost) - type the garage code instead.";
  }
});
stopBtn.addEventListener("click", stopScanner);

function stopScanner() {
  if (scanner) { scanner.stop().catch(() => {}); scanner = null; }
  readerEl.hidden = true;
  scanBtn.hidden = false;
  stopBtn.hidden = true;
}

document.getElementById("manual-form").addEventListener("submit", e => {
  e.preventDefault();
  const id = document.getElementById("manual-id").value.trim();
  if (id) connectOrResume(id);
});

document.getElementById("leave").addEventListener("click", async () => {
  if (session) {
    try { await post(`/api/driver/session/${session.sessionId}/leave`); } catch (e) { /* best effort */ }
    localStorage.removeItem(sessionKey(session.garageId));
  }
  session = null;
  history.replaceState(null, "", location.pathname);
  showEntry();
});

/* ---------- journey actions ---------- */

async function post(path, body) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new Error(b.message || b.error || `HTTP ${res.status}`);
  }
  return res.json().catch(() => ({}));
}

async function capturePlate() {
  if (busy) return;
  busy = "capture";
  didAutoCapture = true;
  renderJourney();
  try { await post(`/api/driver/session/${session.sessionId}/plate/capture`); }
  catch (e) { viewMsg.textContent = e.message; }
  busy = null;
  poll();
}

async function confirmPlate(plate) {
  if (busy) return;
  busy = "confirm";
  renderJourney();
  try { await post(`/api/driver/session/${session.sessionId}/plate/confirm`, { plate }); }
  catch (e) { viewMsg.textContent = e.message; }
  busy = null;
  poll();
}

async function startNavigation() {
  try { await post(`/api/driver/session/${session.sessionId}/navigation/start`); }
  catch (e) { viewMsg.textContent = e.message; }
  poll();
}

/** parked -> start the exit drive (the spot frees when the car departs) */
async function leaveSpot() {
  try { await post(`/api/driver/session/${session.sessionId}/leave`); }
  catch (e) { viewMsg.textContent = e.message; }
  poll();
}

/** after DEPARTED: clear this garage's session and start over */
async function newSession() {
  const g = session.garageId;
  try { await post(`/api/driver/session/${session.sessionId}/reset`); } catch (e) { /* best effort */ }
  localStorage.removeItem(sessionKey(g));
  session = null;
  autoLevelDone = false;
  carAnim = null;
  connectOrResume(g);
}

/* ---------- live view / polling ---------- */

function startView() {
  entryEl.hidden = true;
  viewEl.hidden = false;
  viewMsg.textContent = "";
  autoLevelDone = false;
  poll();
}

function stopPolling() {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
}

async function poll() {
  if (!session) return;
  stopPolling();
  let res;
  try {
    res = await fetch(`${GATEWAY}/api/driver/session/${session.sessionId}/view`);
  } catch (e) {
    viewMsg.textContent = "connection lost - retrying...";
    pollTimer = setTimeout(poll, 2000);
    return;
  }
  if (res.status === 404) {
    localStorage.removeItem(sessionKey(session.garageId));
    showEntry("Session expired - scan the QR again.");
    return;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    viewMsg.textContent = body.message || `temporary problem (${res.status}) - retrying...`;
    pollTimer = setTimeout(poll, 2500);
    return;
  }
  viewMsg.textContent = "";
  const v = await res.json();

  const moving = v.state === "NAVIGATING" || v.state === "EXITING";

  // tween the car from where it's currently drawn to the new detection
  if (v.car) {
    const from = displayedCar() || v.car;
    carAnim = {
      fx: from.x, fy: from.y, fh: from.heading,
      tx: v.car.x, ty: v.car.y, th: v.car.heading,
      t0: performance.now(),
      dur: REDUCED_MOTION ? 1 : (moving ? 420 : 200)
    };
  } else {
    carAnim = null;
  }

  // parked timer baseline (server seconds + local drift between polls)
  parkBase = (v.parkedSeconds != null) ? { s: v.parkedSeconds, at: Date.now() } : null;

  lastView = v;

  // when a spot is assigned, jump the map to its level once
  if (v.assignedSpot && !autoLevelDone && v.blueprint && v.blueprint.levels) {
    const i = v.blueprint.levels.findIndex(l => l.name === v.assignedSpot.level);
    if (i >= 0) { activeLevel = i; autoLevelDone = true; }
  }

  // kick the journey off automatically right after connecting
  if (v.state === "CONNECTED" && !didAutoCapture && !busy) capturePlate();

  render();
  ensureRaf();
  ensureTimerTick();

  pollTimer = setTimeout(poll, moving ? 400 : 1200);
}

function displayedCar() {
  if (!carAnim) return lastView && lastView.car ? lastView.car : null;
  const t = Math.min(1, (performance.now() - carAnim.t0) / carAnim.dur);
  let dh = ((carAnim.th - carAnim.fh + 540) % 360) - 180;
  return {
    x: carAnim.fx + (carAnim.tx - carAnim.fx) * t,
    y: carAnim.fy + (carAnim.ty - carAnim.fy) * t,
    heading: carAnim.fh + dh * t
  };
}

function ensureRaf() {
  if (rafOn) return;
  rafOn = true;
  const loop = () => {
    if (!lastView || viewEl.hidden) { rafOn = false; return; }
    const moving = lastView.state === "NAVIGATING" || lastView.state === "EXITING";
    const animating = moving || (carAnim && performance.now() - carAnim.t0 < carAnim.dur + 50);
    if (animating) drawFloor(currentLevel(), lastView.spots || []);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

/* the ARRIVED timer ticks locally between polls */
function ensureTimerTick() {
  if (timerTick) return;
  timerTick = setInterval(() => {
    const el = document.getElementById("j-timer");
    if (el && lastView && lastView.state === "ARRIVED") el.textContent = fmtDuration(liveParkedSeconds());
  }, 500);
}
function stopTimerTick() {
  if (timerTick) { clearInterval(timerTick); timerTick = null; }
}
function liveParkedSeconds() {
  if (!parkBase) return 0;
  const drift = (lastView && lastView.state === "ARRIVED") ? (Date.now() - parkBase.at) / 1000 : 0;
  return Math.floor(parkBase.s + drift);
}
function fmtDuration(total) {
  total = Math.max(0, Math.floor(total));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const p = n => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(s)}`;
}

const currentLevel = () => {
  const levels = (lastView.blueprint && lastView.blueprint.levels) || [];
  return levels[Math.min(activeLevel, Math.max(0, levels.length - 1))];
};

/* ---------- rendering ---------- */

function render() {
  const v = lastView;
  document.getElementById("v-name").textContent = v.garageName || v.garageId;
  document.getElementById("v-free").textContent = v.freeCount;
  document.getElementById("v-total").textContent = v.totalCount;
  document.getElementById("v-updated").textContent =
    "updated " + new Date().toLocaleTimeString();

  const levels = (v.blueprint && v.blueprint.levels) || [];
  const tabs = document.getElementById("v-tabs");
  tabs.innerHTML = "";
  if (activeLevel >= levels.length) activeLevel = 0;
  levels.forEach((lv, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === activeLevel ? " active" : "");
    const spotsHere = (v.spots || []).filter(s => s.level === lv.name);
    const freeHere = spotsHere.filter(s => !s.occupied).length;
    b.textContent = `${lv.name} · ${freeHere}/${spotsHere.length}`;
    b.addEventListener("click", () => { activeLevel = i; render(); });
    tabs.appendChild(b);
  });

  renderJourney();
  drawFloor(levels[activeLevel], v.spots || []);
}

/* the state-driven card above the map */
function renderJourney() {
  const v = lastView || {};
  const st = busy === "capture" ? "CAPTURING_PLATE"
           : busy === "confirm" ? "ASSIGNING"
           : v.state;
  let html = "";
  switch (st) {
    case "CAPTURING_PLATE":
      html = `<div class="j-card"><span class="spinner"></span> Entrance camera reading your plate&hellip;</div>`;
      break;
    case "VERIFY_PLATE":
      html = `<div class="j-card">
        <p class="j-q">Is this your number plate?</p>
        <div class="plate">${escapeHtml(v.plate || "")}</div>
        <div class="j-row">
          <button class="btn btn-inline" id="j-yes">Yes, that's mine</button>
          <button class="linkbtn" id="j-edit">Edit</button>
        </div>
        <form class="j-row" id="j-edit-form" hidden>
          <input type="text" id="j-plate-input" value="${escapeHtml(v.plate || "")}" maxlength="12">
          <button class="btn btn-inline" type="submit">Confirm</button>
        </form>
      </div>`;
      break;
    case "ASSIGNING":
      html = `<div class="j-card"><span class="spinner"></span> Finding you a spot&hellip;</div>`;
      break;
    case "ROUTE_READY": {
      const dist = routeLength(v.route);
      html = `<div class="j-card">
        <p class="j-q">Spot <b class="hi-label">${escapeHtml(v.assignedSpot ? v.assignedSpot.label : "?")}</b> is yours &middot; ~${dist} m ahead</p>
        <div class="j-row"><button class="btn btn-inline" id="j-start">Start navigation</button></div>
      </div>`;
      break;
    }
    case "NAVIGATING":
      html = `<div class="j-card slim"><span class="spinner"></span> Heading to <b class="hi-label">${escapeHtml(v.assignedSpot ? v.assignedSpot.label : "")}</b>&hellip; follow the amber line</div>`;
      break;
    case "ARRIVED":
      html = `<div class="j-card">
        <p class="j-q">Parked at <b class="hi-label">${escapeHtml(v.assignedSpot ? v.assignedSpot.label : "")}</b></p>
        <p class="j-timer-line">time parked <b id="j-timer" class="hi-label">${fmtDuration(liveParkedSeconds())}</b></p>
        <div class="j-row"><button class="btn btn-inline" id="j-leave-spot">Leave</button></div>
      </div>`;
      break;
    case "EXIT_ROUTING":
    case "EXITING":
      html = `<div class="j-card slim"><span class="spinner"></span> Leaving&hellip; follow the amber line to the exit</div>`;
      break;
    case "DEPARTED":
      html = `<div class="j-card">
        <p class="j-q">You've left. Total time parked: <b class="hi-label">${fmtDuration(v.parkedSeconds || 0)}</b></p>
        <div class="j-row"><button class="btn btn-inline" id="j-done">Done / new session</button></div>
      </div>`;
      break;
    case "GARAGE_FULL":
      html = `<div class="j-card">
        <p class="j-q">Sorry - the garage is full right now.</p>
        <div class="j-row"><button class="linkbtn" id="j-restart">Try again</button></div>
      </div>`;
      break;
    case "CONNECTED":
      if (didAutoCapture) {
        html = `<div class="j-card slim"><button class="btn btn-inline" id="j-restart">Restart demo journey</button></div>`;
      }
      break;
  }
  journeyEl.innerHTML = html;

  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
  on("j-yes", () => confirmPlate(lastView.plate));
  on("j-start", startNavigation);
  on("j-leave-spot", leaveSpot);
  on("j-done", newSession);
  on("j-restart", capturePlate);
  const edit = document.getElementById("j-edit");
  if (edit) edit.addEventListener("click", () => {
    document.getElementById("j-edit-form").hidden = false;
    edit.parentElement.hidden = true;
    document.getElementById("j-plate-input").focus();
  });
  const form = document.getElementById("j-edit-form");
  if (form) form.addEventListener("submit", e => {
    e.preventDefault();
    const p = document.getElementById("j-plate-input").value.trim();
    if (p) confirmPlate(p);
  });
}

function routeLength(route) {
  if (!route || route.length < 2) return 0;
  let L = 0;
  for (let i = 1; i < route.length; i++) L += Math.hypot(route[i].x - route[i-1].x, route[i].y - route[i-1].y);
  return Math.round(L);
}

const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* read-only top-down renderer (same world-meters math as the editor) */
function drawFloor(lv, spots) {
  const canvas = document.getElementById("floor");
  const ctx = canvas.getContext("2d");
  const W = canvas.width = canvas.clientWidth || 640;
  const H = canvas.height = Math.max(360, Math.round(W * 0.66));
  ctx.clearRect(0, 0, W, H);
  if (!lv) {
    ctx.fillStyle = "#868d98";
    ctx.font = "13px 'IBM Plex Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText("no blueprint published for this garage yet", W / 2, H / 2);
    return;
  }
  const v = lastView || {};

  const occ = {};
  spots.forEach(s => { occ[s.level + "|" + s.label] = s.occupied; });

  const pts = (lv.boundary && lv.boundary.polygon) ? lv.boundary.polygon.map(p => [p.x, p.y]) : [];
  (lv.elements || []).forEach(el => { pts.push([el.x, el.y], [el.x + (el.w || 1), el.y + (el.h || 1)]); });
  if (!pts.length) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  pts.forEach(([x, y]) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  });
  const pad = 24;
  const k = Math.min((W - pad * 2) / Math.max(1e-6, maxX - minX), (H - pad * 2) / Math.max(1e-6, maxY - minY));
  const ox = (W - (maxX - minX) * k) / 2 - minX * k;
  const oy = (H - (maxY - minY) * k) / 2 - minY * k;
  const X = wx => wx * k + ox, Y = wy => wy * k + oy;

  if (lv.boundary && lv.boundary.polygon && lv.boundary.polygon.length >= 3) {
    ctx.beginPath();
    lv.boundary.polygon.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y)));
    ctx.closePath();
    ctx.fillStyle = "rgba(233,235,238,.05)"; ctx.fill();
    ctx.strokeStyle = "#9aa1ac"; ctx.lineWidth = 2; ctx.stroke();
  }

  const styles = {
    lane:     { fill: "#2b313d" },
    wall:     { fill: "#4a5160" },
    pillar:   { fill: "#6a7180" },
    entrance: { fill: "rgba(61,220,132,.35)" },
    exit:     { fill: "rgba(255,93,93,.35)" }
  };

  for (const el of (lv.elements || [])) {
    if (el.type === "spot") continue;
    if (el.type === "camera") {
      ctx.save();
      ctx.translate(X(el.x), Y(el.y));
      ctx.rotate((el.rotation || 0) * Math.PI / 180);
      const r = (el.range || 12) * k;
      const half = ((el.fov || 90) / 2) * Math.PI / 180;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, -Math.PI / 2 - half, -Math.PI / 2 + half);
      ctx.closePath();
      ctx.fillStyle = "rgba(255,190,11,.05)"; ctx.fill();
      ctx.fillStyle = "#1c2028";
      ctx.strokeStyle = "#e9ebee"; ctx.lineWidth = 1;
      ctx.fillRect(-4, -4, 8, 8); ctx.strokeRect(-4, -4, 8, 8);
      ctx.restore();
      continue;
    }
    const s = styles[el.type] || { fill: "#3a4150" };
    ctx.save();
    if (el.shape === "polygon" && el.rings) {
      ctx.beginPath();
      el.rings.forEach(ring => {
        ring.forEach(([px, py], i) => i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py)));
        ctx.closePath();
      });
      ctx.fillStyle = s.fill; ctx.fill("evenodd");
    } else {
      ctx.translate(X(el.x), Y(el.y));
      ctx.rotate((el.rotation || 0) * Math.PI / 180);
      ctx.fillStyle = s.fill;
      ctx.fillRect(0, 0, (el.w || 0) * k, (el.h || 0) * k);
    }
    ctx.restore();
  }

  // spots, coloured by live occupancy; the assigned one gets the accent ring
  const assigned = v.assignedSpot && v.assignedSpot.level === lv.name ? v.assignedSpot : null;
  ctx.font = `600 ${Math.max(9, 1.1 * k)}px 'IBM Plex Mono', monospace`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const el of (lv.elements || [])) {
    if (el.type !== "spot") continue;
    const mine = assigned && el.label === assigned.label;
    const occupied = occ[lv.name + "|" + el.label] === true;
    ctx.save();
    ctx.translate(X(el.x), Y(el.y));
    ctx.rotate((el.rotation || 0) * Math.PI / 180);
    const w = el.w * k, h = el.h * k;
    ctx.fillStyle = mine ? "rgba(255,190,11,.35)" : occupied ? "rgba(255,93,93,.4)" : "rgba(61,220,132,.35)";
    ctx.strokeStyle = mine ? "#ffbe0b" : occupied ? "#ff5d5d" : "#3ddc84";
    ctx.lineWidth = mine ? 2.5 : 1.5;
    ctx.fillRect(0, 0, w, h); ctx.strokeRect(0, 0, w, h);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(el.label || "", w / 2, h / 2);
    ctx.restore();
  }

  // navigation overlay: route polyline + destination pulse + the car.
  // during EXITING the same route field holds the exit route, and its final
  // waypoint (the exit) is the destination.
  const navStates = ["ROUTE_READY", "NAVIGATING", "ARRIVED", "EXIT_ROUTING", "EXITING"];
  const showNav = v.route && v.route.length >= 2 && navStates.includes(v.state)
      && (!v.assignedSpot || v.assignedSpot.level === lv.name);
  if (showNav) {
    ctx.save();
    ctx.beginPath();
    v.route.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y)));
    ctx.strokeStyle = "rgba(255,190,11,.85)";
    ctx.lineWidth = 5;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();

    const dest = v.route[v.route.length - 1];
    const pulse = 6 + 3 * Math.sin(performance.now() / 260);
    ctx.beginPath();
    ctx.arc(X(dest.x), Y(dest.y), pulse + 6, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffbe0b"; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath();
    ctx.arc(X(dest.x), Y(dest.y), 3, 0, Math.PI * 2);
    ctx.fillStyle = "#ffbe0b"; ctx.fill();
  }

  const carStates = ["ROUTE_READY", "NAVIGATING", "ARRIVED", "EXIT_ROUTING", "EXITING", "DEPARTED"];
  const car = carStates.includes(v.state) ? displayedCar() : null;
  if (car && (!v.assignedSpot || v.assignedSpot.level === lv.name)) {
    ctx.save();
    ctx.translate(X(car.x), Y(car.y));
    ctx.rotate((car.heading || 0) * Math.PI / 180);
    ctx.beginPath();                     // arrow-nosed car marker
    ctx.moveTo(0, -9);
    ctx.lineTo(6, 7); ctx.lineTo(0, 4); ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fillStyle = "#e9ebee";
    ctx.strokeStyle = "#15171c"; ctx.lineWidth = 1.5;
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }
}

window.addEventListener("resize", () => { if (lastView) render(); });

/* ---------- boot ---------- */

(async function boot() {
  const garageParam = new URLSearchParams(location.search).get("garage");
  if (garageParam) { showEntry(); connectOrResume(garageParam); return; }
  showEntry();
})();
