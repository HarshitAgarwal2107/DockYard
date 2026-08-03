// Dockyard security console - live activity dashboard for ONE garage.
// Login is verified against the garage's own security account; the SECURITY
// token carries a garageId claim that scopes every overview call. The page
// talks only to security-service, through the gateway.

const GATEWAY = "http://localhost:8080";   // central config for this page
// visual-only: skip car tweening for users who prefer reduced motion
const REDUCED_MOTION = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
const POLL_MS = 900;
const KEY = "dockyard.security";

const loginEl = document.getElementById("login");
const dashEl  = document.getElementById("dash");
const loginMsg = document.getElementById("login-msg");
const dashMsg  = document.getElementById("dash-msg");

let auth = null;        // { token, garageId, garageName }
let last = null;        // latest overview payload
let activeLevel = 0;
let pollTimer = null;
let carAnims = {};      // sessionId -> {fx,fy,fh,tx,ty,th,t0,dur}
let rafOn = false;

/* ---------- login ---------- */

const params = new URLSearchParams(location.search);
const garageParam = params.get("garage");

function showLogin(msg) {
  stopPolling();
  loginEl.hidden = false;
  dashEl.hidden = true;
  document.getElementById("out").hidden = true;
  loginMsg.className = "msg error";
  loginMsg.textContent = msg || "";
  if (garageParam) {
    document.getElementById("g").value = garageParam;
    document.getElementById("login-garage").textContent =
      "Sign in with the security credentials for this garage.";
  }
}

document.getElementById("go").addEventListener("click", doLogin);
document.getElementById("p").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });

async function doLogin() {
  const garageId = document.getElementById("g").value.trim();
  const username = document.getElementById("u").value.trim();
  const password = document.getElementById("p").value;
  if (!garageId || !username || !password) {
    loginMsg.className = "msg error";
    loginMsg.textContent = "Garage code, username and password are all required.";
    return;
  }
  loginMsg.className = "msg";
  loginMsg.textContent = "checking...";
  let res;
  try {
    res = await fetch(`${GATEWAY}/api/security/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ garageId, username, password })
    });
  } catch (e) {
    loginMsg.className = "msg error";
    loginMsg.textContent = "Can't reach the server. Is the gateway running on :8080?";
    return;
  }
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    loginMsg.className = "msg error";
    loginMsg.textContent = b.message || b.error || `Login failed (${res.status}).`;
    return;
  }
  auth = await res.json();
  localStorage.setItem(KEY, JSON.stringify(auth));
  startDash();
}

document.getElementById("out").addEventListener("click", () => {
  localStorage.removeItem(KEY);
  auth = null;
  showLogin();
});

/* ---------- dashboard ---------- */

function startDash() {
  loginEl.hidden = true;
  dashEl.hidden = false;
  document.getElementById("out").hidden = false;
  dashMsg.textContent = "";
  poll();
}

function stopPolling() {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
}

async function poll() {
  if (!auth) return;
  stopPolling();
  let res;
  try {
    res = await fetch(`${GATEWAY}/api/security/${encodeURIComponent(auth.garageId)}/overview`, {
      headers: { Authorization: `Bearer ${auth.token}` }
    });
  } catch (e) {
    dashMsg.textContent = "connection lost - retrying...";
    pollTimer = setTimeout(poll, 2500);
    return;
  }
  if (res.status === 401 || res.status === 403) {
    localStorage.removeItem(KEY);
    showLogin("Session expired - sign in again.");
    return;
  }
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    dashMsg.textContent = b.message || `temporary problem (${res.status}) - retrying...`;
    pollTimer = setTimeout(poll, 2500);
    return;
  }
  dashMsg.textContent = "";
  const v = await res.json();

  // tween every active car from its currently drawn position to the new one
  const seen = new Set();
  (v.activeDrivers || []).forEach(d => {
    if (!d.car) return;
    seen.add(d.sessionId);
    const cur = displayedCar(d.sessionId) || d.car;
    carAnims[d.sessionId] = {
      fx: cur.x, fy: cur.y, fh: cur.heading,
      tx: d.car.x, ty: d.car.y, th: d.car.heading,
      t0: performance.now(), dur: REDUCED_MOTION ? 1 : POLL_MS + 120
    };
  });
  Object.keys(carAnims).forEach(id => { if (!seen.has(id)) delete carAnims[id]; });

  last = v;
  render();
  ensureRaf();
  pollTimer = setTimeout(poll, POLL_MS);
}

function displayedCar(sessionId) {
  const a = carAnims[sessionId];
  if (!a) return null;
  const t = Math.min(1, (performance.now() - a.t0) / a.dur);
  let dh = ((a.th - a.fh + 540) % 360) - 180;
  return { x: a.fx + (a.tx - a.fx) * t, y: a.fy + (a.ty - a.fy) * t, heading: a.fh + dh * t };
}

function ensureRaf() {
  if (rafOn) return;
  rafOn = true;
  const loop = () => {
    if (!last || dashEl.hidden) { rafOn = false; return; }
    if ((last.activeDrivers || []).some(d => d.car)) drawFloor();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function render() {
  const v = last;
  document.getElementById("d-name").textContent = v.garageName || v.garageId;
  document.getElementById("d-free").textContent = v.freeCount;
  document.getElementById("d-total").textContent = v.totalCount;
  document.getElementById("d-drivers").textContent = (v.activeDrivers || []).length;
  document.getElementById("d-status").textContent = v.status;
  document.getElementById("d-status").style.color = v.status === "LIVE" ? "var(--green)" : "var(--muted)";
  document.getElementById("d-updated").textContent = "updated " + new Date().toLocaleTimeString();

  const levels = (v.blueprint && v.blueprint.levels) || [];
  const tabs = document.getElementById("d-tabs");
  tabs.innerHTML = "";
  if (activeLevel >= levels.length) activeLevel = 0;
  levels.forEach((lv, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === activeLevel ? " active" : "");
    const here = (v.spots || []).filter(s => s.level === lv.name);
    b.textContent = `${lv.name} · ${here.filter(s => !s.occupied).length}/${here.length}`;
    b.addEventListener("click", () => { activeLevel = i; render(); });
    tabs.appendChild(b);
  });

  // activity feed, newest first
  const feed = document.getElementById("d-feed");
  const evts = v.recentEvents || [];
  feed.innerHTML = evts.length ? "" : '<li><span class="t">no activity yet</span></li>';
  evts.forEach(e => {
    const li = document.createElement("li");
    li.className = "ev-" + (e.type || "");
    const time = new Date(e.t).toLocaleTimeString();
    li.innerHTML = `<span class="t">${time}</span>${escapeHtml(e.text || e.type)}`;
    feed.appendChild(li);
  });

  drawFloor();
}

const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* read-only top-down map + live cars (same world-meters math as the editor) */
function drawFloor() {
  const v = last;
  const levels = (v.blueprint && v.blueprint.levels) || [];
  const lv = levels[activeLevel];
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

  const occ = {};
  (v.spots || []).forEach(s => { occ[s.level + "|" + s.label] = s.occupied; });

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
    lane: { fill: "#2b313d" }, wall: { fill: "#4a5160" }, pillar: { fill: "#6a7180" },
    entrance: { fill: "rgba(61,220,132,.35)" }, exit: { fill: "rgba(255,93,93,.35)" }
  };
  for (const el of (lv.elements || [])) {
    if (el.type === "spot") continue;
    if (el.type === "camera") {
      ctx.save();
      ctx.translate(X(el.x), Y(el.y));
      ctx.rotate((el.rotation || 0) * Math.PI / 180);
      const r = (el.range || 12) * k, half = ((el.fov || 90) / 2) * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, -Math.PI / 2 - half, -Math.PI / 2 + half);
      ctx.closePath();
      ctx.fillStyle = "rgba(61,220,132,.05)"; ctx.fill();
      ctx.fillStyle = "#1c2028"; ctx.strokeStyle = "#e9ebee"; ctx.lineWidth = 1;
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

  ctx.font = `600 ${Math.max(9, 1.1 * k)}px 'IBM Plex Mono', monospace`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const el of (lv.elements || [])) {
    if (el.type !== "spot") continue;
    const occupied = occ[lv.name + "|" + el.label] === true;
    ctx.save();
    ctx.translate(X(el.x), Y(el.y));
    ctx.rotate((el.rotation || 0) * Math.PI / 180);
    const w = el.w * k, h = el.h * k;
    ctx.fillStyle = occupied ? "rgba(255,93,93,.4)" : "rgba(61,220,132,.35)";
    ctx.strokeStyle = occupied ? "#ff5d5d" : "#3ddc84";
    ctx.lineWidth = 1.5;
    ctx.fillRect(0, 0, w, h); ctx.strokeRect(0, 0, w, h);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(el.label || "", w / 2, h / 2);
    ctx.restore();
  }

  // live cars (only those whose assigned spot is on this level, or no spot info)
  (v.activeDrivers || []).forEach(d => {
    if (!d.car) return;
    if (d.assignedSpot && d.assignedSpot.level && d.assignedSpot.level !== lv.name) return;
    const c = displayedCar(d.sessionId) || d.car;
    ctx.save();
    ctx.translate(X(c.x), Y(c.y));
    ctx.rotate((c.heading || 0) * Math.PI / 180);
    ctx.beginPath();
    ctx.moveTo(0, -9); ctx.lineTo(6, 7); ctx.lineTo(0, 4); ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fillStyle = "#e9ebee"; ctx.strokeStyle = "#15171c"; ctx.lineWidth = 1.5;
    ctx.fill(); ctx.stroke();
    ctx.restore();
    if (d.plate) {
      // plate + dwell time once parked ("PB10AB1234 · 03:12")
      let label = d.plate;
      if (d.parkedSeconds != null) {
        const m = Math.floor(d.parkedSeconds / 60), s = Math.floor(d.parkedSeconds % 60);
        label += ` · ${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
      }
      ctx.fillStyle = "rgba(233,235,238,.8)";
      ctx.font = "10px 'IBM Plex Mono', monospace";
      ctx.fillText(label, X(c.x), Y(c.y) - 14);
    }
  });
}

window.addEventListener("resize", () => { if (last) render(); });

/* ---------- boot ---------- */

(function boot() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && saved.token && (!garageParam || saved.garageId === garageParam)) {
      auth = saved;
      startDash();
      return;
    }
  } catch (e) { /* fall through */ }
  showLogin();
})();
