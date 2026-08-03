// Dockyard master-admin console - provision garage-owner accounts.
// Talks only to master-admin-service through the gateway. The MASTER token
// (issued by auth-service, validated by the gateway) scopes every call.

const GATEWAY = "http://localhost:8080";
const KEY = "dockyard.master";

const loginEl = document.getElementById("login");
const dashEl  = document.getElementById("dash");
const loginMsg = document.getElementById("login-msg");
const dashMsg  = document.getElementById("dash-msg");
const createMsg = document.getElementById("create-msg");
const ownersEl = document.getElementById("owners");

let auth = null;   // { token, username }

/* ---------- login ---------- */

function showLogin(msg) {
  loginEl.hidden = false;
  dashEl.hidden = true;
  document.getElementById("out").hidden = true;
  loginMsg.className = "msg error";
  loginMsg.textContent = msg || "";
}

document.getElementById("go").addEventListener("click", doLogin);
document.getElementById("p").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });

async function doLogin() {
  const username = document.getElementById("u").value.trim();
  const password = document.getElementById("p").value;
  if (!username || !password) { loginMsg.className = "msg error"; loginMsg.textContent = "Enter a username and password."; return; }
  loginMsg.className = "msg"; loginMsg.textContent = "Checking...";
  let res;
  try {
    res = await fetch(`${GATEWAY}/api/admin/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
  } catch (e) {
    loginMsg.className = "msg error"; loginMsg.textContent = "Can't reach the server. Is the gateway running on :8080?"; return;
  }
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    loginMsg.className = "msg error"; loginMsg.textContent = b.message || b.error || `Login failed (${res.status}).`;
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
  document.getElementById("who").textContent = auth.username || "master";
  dashMsg.textContent = "";
  loadOwners();
}

async function api(method, path, body) {
  return fetch(`${GATEWAY}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth.token}`,
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
}

async function loadOwners() {
  ownersEl.innerHTML = '<div class="owners-head">Owners</div><div class="owners-empty">loading...</div>';
  let res;
  try { res = await api("GET", "/api/admin/owners"); }
  catch { ownersEl.innerHTML = '<div class="owners-head">Owners</div><div class="owners-empty">can\'t reach the server</div>'; return; }
  if (res.status === 401 || res.status === 403) { localStorage.removeItem(KEY); showLogin("Session expired - sign in again."); return; }
  if (!res.ok) { ownersEl.innerHTML = `<div class="owners-head">Owners</div><div class="owners-empty">failed to load (${res.status})</div>`; return; }
  const owners = await res.json();

  let html = '<div class="owners-head">Owners &middot; ' + owners.length + '</div>';
  if (owners.length === 0) {
    html += '<div class="owners-empty">No owner accounts yet. Create the first one above.</div>';
  } else {
    for (const o of owners) {
      const created = o.createdAt ? new Date(o.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
      const disabled = o.enabled === false;
      html += `
        <div class="owners-row" data-user="${escAttr(o.username)}">
          <span class="u">${escHtml(o.username)}</span>
          <span class="badge ${disabled ? "badge-draft" : "badge-live"}">${disabled ? "DISABLED" : "ACTIVE"}</span>
          <span class="meta">${created}</span>
          <button class="linkbtn act-toggle">${disabled ? "Enable" : "Disable"}</button>
          <button class="linkbtn danger act-del" title="Delete owner">&times;</button>
        </div>`;
    }
  }
  ownersEl.innerHTML = html;

  ownersEl.querySelectorAll(".owners-row").forEach(row => {
    const user = row.dataset.user;
    const disabled = row.querySelector(".badge").textContent === "DISABLED";
    row.querySelector(".act-toggle").addEventListener("click", async () => {
      const r = await api("POST", `/api/admin/owners/${encodeURIComponent(user)}/enabled`, { enabled: disabled });
      if (r.ok) loadOwners();
      else flashDash(r);
    });
    row.querySelector(".act-del").addEventListener("click", async () => {
      if (!confirm(`Delete owner "${user}"? Their login stops working immediately.`)) return;
      const r = await api("DELETE", `/api/admin/owners/${encodeURIComponent(user)}`);
      if (r.ok) loadOwners();
      else flashDash(r);
    });
  });
}

async function flashDash(res) {
  const b = await res.json().catch(() => ({}));
  dashMsg.textContent = b.message || `action failed (${res.status})`;
}

document.getElementById("create-form").addEventListener("submit", async e => {
  e.preventDefault();
  const username = document.getElementById("new-user").value.trim();
  const password = document.getElementById("new-pass").value;
  if (!username || !password) { createMsg.className = "msg error"; createMsg.textContent = "username and password are both required"; return; }
  createMsg.className = "msg"; createMsg.textContent = "creating...";
  const r = await api("POST", "/api/admin/owners", { username, password });
  if (r.ok) {
    createMsg.className = "msg ok"; createMsg.textContent = `owner "${username}" created`;
    document.getElementById("new-user").value = "";
    document.getElementById("new-pass").value = "";
    loadOwners();
  } else {
    const b = await r.json().catch(() => ({}));
    createMsg.className = "msg error"; createMsg.textContent = b.message || b.error || `failed (${r.status})`;
  }
});

const escHtml = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const escAttr = s => escHtml(s);

/* ---------- boot ---------- */
(function boot() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && saved.token) { auth = saved; startDash(); return; }
  } catch (e) { /* fall through */ }
  showLogin();
})();
