# Dockyard

Indoor garage parking manager: owners draw a garage blueprint, cameras + CV
(later) publish spot occupancy, and drivers scan a QR at the entrance to see
free spots live - no app, no login.

## Services

| Service          | Port | What it does |
|------------------|------|--------------|
| discovery-server | 8761 | Eureka registry |
| api-gateway      | 8080 | Single entry point; JWT validation; public driver reads |
| auth-service     | 8081 | Identity store (file H2): MASTER/OWNER/SECURITY logins + DRIVER guest tokens; owner-account management (internal) |
| master-admin-service | 8085 | Master-admin BFF + console; provisions OWNER accounts (calls auth-service) |
| garage-service   | 8082 | Garages (DRAFT/LIVE lifecycle), blueprints, spots, per-garage security accounts. Persistent H2 (file) |
| driver-service   | 8083 | Driver BFF (`/api/driver/**`) + serves the driver web app at `/` |
| security-service | 8084 | Security BFF (`/api/security/**`) + serves the security console at `/` |

### Master admin → owner provisioning

Owner accounts are no longer hardcoded — a **MASTER** admin creates them.
- Console: **http://localhost:8085/** — sign in `admin` / `admin123`.
- Create/disable/delete OWNER accounts there; each new owner signs in at the
  owner console with the credentials you set.
- Garages are **scoped to the owner who created them**: an owner sees and
  manages only their own garages (garage-service stamps `ownerUsername` from the
  gateway's `X-User`; legacy garages with no owner stay visible until claimed).
- auth-service now uses **file H2** (`~/dockyard-data/authdb`) so created owners
  survive restarts. Bootstrap logins `owner`/`owner123` and `security`/`security123`
  are still seeded for convenience.

Start order: discovery-server first, then the rest (any order). Each module runs with:

```
mvn -f <module>/pom.xml spring-boot:run
```

(or run each application class from the IDE).

## Frontend (owner side)

`frontend/` is build-free static HTML/CSS/JS - serve it with any static server, e.g.

```
npx serve frontend      # http://localhost:3000 (or Live Server on :5500)
```

- `owner-login.html` - sign in (`owner` / `owner123`)
- `owner-dashboard.html` - garages list, create, per-garage **QR generator**
- `blueprint.html` - the editor: floor boundary (pen tool), spots/lanes/walls/
  pillars/entrances/exits/cameras, properties menus, undo/redo. Saving writes
  the blueprint JSON to garage-service and flattens spots into the DB.
- Gateway/driver-app URLs are centralized in `frontend/config.js`.

## Driver side

Served BY driver-service at **http://localhost:8083/**.

- Scanning a garage's QR opens `http://localhost:8083/?garage={id}` which
  auto-connects: driver-service validates the garage, mints a guest token via
  auth-service, opens a session, and the page polls the aggregated
  `/api/driver/session/{id}/view` endpoint (through the gateway) for the live
  floor plan + free/total counts.
- Without a QR param the page offers in-browser QR scanning (camera needs
  https or localhost) and manual garage-code entry.

## Demo flow

1. Start all six services + serve `frontend/`.
2. Sign in as owner, create a garage, draw a floor + spots (+ cameras), Save.
3. **Go live**: on the garage card hit "Go live" -> set the garage's security
   username/password -> Activate. Activation requires a saved blueprint with
   at least one spot AND security credentials (the button tells you what's
   missing). Drivers can only connect to LIVE garages.
4. Dashboard -> QR -> open the encoded URL (or Download PNG and scan it).
5. **Security console** (http://localhost:8084/?garage={id} - the URL shown in
   the activation panel): the guard signs in with the per-garage credentials
   and watches a live dashboard - floor map with occupancy, moving cars, and
   an activity feed (plate read, verified, spot assigned, navigating, arrived,
   left). Aggregated by security-service from garage-service + driver-service;
   the polling-based activity client is the marked seam to swap for a message
   broker later.
4. The driver page runs the full journey automatically:
   entrance camera "reads" the plate (simulated) -> you verify/correct it ->
   the nearest free spot is assigned (occupancy drops) -> an amber route is
   drawn entrance -> lane -> spot -> **Start navigation** drives the car marker
   live along the route until it parks (ARRIVED) -> **Leave** frees the spot so
   the demo can re-run.

Driver sessions RESUME across page refreshes (per-garage localStorage key), a
running **parking timer** shows while parked, and **Leave** drives the car out
along an exit route - the spot frees only when the car departs. Abandoned
sessions (closed tab, dead phone) are reaped server-side after
`dockyard.session-ttl-seconds` (default 180 s) of silence and their spots
auto-released, so occupancy can't leak. Deactivating a garage also frees all
its spots (the reset lever if driver-service restarts mid-journeys).

All "camera" data (plate reads + position detections `{plate,x,y,t}`) comes
from `driver-service/.../sim/CameraFeedSimulator.java` - the clearly-marked
temporary stand-in for the real CV service. Swap that one class for a consumer
of the real detection stream later; nothing else changes. Routing is an
equally-placeholder `RoutePlanner` (entrance -> lane centreline -> spot).

Data survives restarts: garage-service uses file-backed H2 at
`~/dockyard-data/garagedb` (user home, so IDE vs mvn launch dirs don't matter).

Troubleshooting: "Port 8082/8083 already in use" on IDE start usually means a
stray `mvn spring-boot:run` instance is still holding the port - find it with
`Get-NetTCPConnection -LocalPort 8083 -State Listen` and stop that PID.
