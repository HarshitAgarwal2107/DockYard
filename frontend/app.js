// Dockyard frontend - shared helpers
const API = (window.DOCKYARD && window.DOCKYARD.gateway) || "http://localhost:8080";
const TOKEN_KEY = "dockyard.token";
const ROLE_KEY  = "dockyard.role";
const USER_KEY  = "dockyard.user";

async function login(username, password) {
  let res;
  try {
    res = await fetch(`${API}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
  } catch (e) {
    throw new Error("Can't reach the server. Is the gateway running on :8080?");
  }
  if (res.status === 401) throw new Error("Wrong username or password.");
  if (!res.ok) throw new Error(`Login failed (${res.status}).`);
  return res.json(); // { token, role, ... }
}

function saveSession(token, role, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(ROLE_KEY, role);
  if (user) localStorage.setItem(USER_KEY, user);
}
function getSession() {
  return {
    token: localStorage.getItem(TOKEN_KEY),
    role:  localStorage.getItem(ROLE_KEY),
    user:  localStorage.getItem(USER_KEY)
  };
}
function clearSession() {
  [TOKEN_KEY, ROLE_KEY, USER_KEY].forEach(k => localStorage.removeItem(k));
}

// Guard a dashboard: bounce to the login page unless the right role is present.
function requireRole(role, loginPage) {
  const s = getSession();
  if (!s.token || s.role !== role) window.location.href = loginPage;
  return s;
}

// Authenticated GET through the gateway.
async function apiGet(path) {
  const s = getSession();
  return fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${s.token}` } });
}

// Authenticated POST/PUT/DELETE through the gateway. Body is optional.
async function apiSend(method, path, body) {
  const s = getSession();
  const headers = { Authorization: `Bearer ${s.token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${API}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}
