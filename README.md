# GMDA Traffic Decongestion System — Login & Admin Panel

This adds a real backend (Node + Express + SQLite), an admin login, and an
admin panel to the existing traffic dashboard, so an administrator can
add/edit/delete routes and pin a live congestion status that shows up on the
public map immediately.

## What's new in this update

- **Redesigned login page** (`login.html`) — glassmorphism card, custom
  animated inline-SVG Gurugram skyline/highway/traffic-light illustration
  (no external stock photos, so nothing to worry about licensing-wise),
  Poppins/Inter fonts.
- **Redesigned admin dashboard** (`admin.html`) — matching visual refresh,
  plus:
  - **Full route management UI**: "+ Add Route" button and per-route
    **Edit**/**Delete** buttons (previously the dashboard was read-only —
    route CRUD only worked via raw API calls).
  - **Hourly Rush Chart**: a 24-hour congestion-index bar chart (Chart.js)
    showing the typical Gurugram morning (8–10 AM) and evening (6–9 PM)
    commute peaks, with the current hour highlighted, plus a details panel
    (morning/evening peak, worst hour today, calmest hour, right now).
  - **Malls & Hospitals summary** stat cards + a landmark grid.
- **Sudden traffic breakout reason**: routes can now carry an
  `incidentReason` (Accident, Waterlogging/Flooding, VIP Movement, Road
  Construction, Vehicle Breakdown, Protest/Dharna, Festival/Event Crowd, Tree
  Fall, Pipeline/Sewer Work, Signal Malfunction). Admins can set it when
  pinning a route's status; when a route isn't pinned, the live map/dashboard
  occasionally attaches a plausible reason automatically so a "Congested"
  status doesn't show up unexplained. Shown on the public map's route-info
  panel, the city overview list, and admin route cards.
- **15 additional major Gurugram routes** seeded (Golf Course Extension Road,
  Southern Peripheral Road, Old Delhi Road, Manesar–Gurgaon, New Gurgaon/
  Dwarka Expressway sectors, Cyber Hub, Basai Road, and more) — 24 routes
  total out of the box.
- **Malls & Hospitals layer on the public map** (`index.html`): toggle
  buttons show 15 real Gurugram malls and 12 hospitals as map markers, each
  with a popup showing straight-line distance from your current location
  (or the map center if location isn't available).

## What's inside

```
gmda-project/
├── server/
│   ├── server.js      # Express app: auth + route CRUD API
│   ├── db.js          # SQLite setup, schema, seed data
│   ├── auth.js        # JWT signing/verification
│   └── data/          # traffic.db is created here at first run (gitignored)
├── public/
│   ├── index.html     # your original dashboard, now fetching routes from the API
│   ├── login.html      # admin login page
│   └── admin.html      # admin panel (route management)
├── package.json
├── .env.example
└── README.md
```

## How it fits together

- **Routes are no longer hardcoded.** They live in a SQLite database
  (`server/data/traffic.db`) and are served at `GET /api/routes`.
- `index.html` fetches that list on load, and — because it already used
  ArcGIS routing to snap two-point routes onto real roads — the admin panel
  only needs a **from** and **to** coordinate (and an optional **via** point)
  per route. The existing snapping logic in `index.html` does the rest.
- An admin can pin a route's status to **Clear / Moderate / Congested** (with
  an optional exact travel time). While pinned, the dashboard's automatic
  TomTom/random congestion simulation skips that route — it shows exactly
  what the admin set. Set it back to **Auto** to hand control back to the
  live/simulated system.
- `index.html` re-fetches the route list on every live-update poll, so
  edits/adds/deletes made in the admin panel appear on the public map without
  needing a page refresh (within one poll interval).

## Setup

Requires **Node.js 22.5+** (uses the built-in `node:sqlite` module — no
native build tools needed).

```bash
cd gmda-project
npm install
cp .env.example .env      # edit JWT_SECRET, and the seed admin password if you like
npm start
```

The server starts on `http://localhost:4000` and serves the frontend too, so
you can just open:

- `http://localhost:4000/index.html` — the public live map
- `http://localhost:4000/login.html` — admin login
- `http://localhost:4000/admin.html` — admin panel (redirects to login if not signed in)

### Default admin account

On first run only, the server seeds one admin account and prints it to the
console:

```
username: admin
password: admin123
```

**Change this password immediately** — either edit `SEED_ADMIN_PASS` in `.env`
before the very first run, or log in and call:

```
POST /api/auth/change-password
Authorization: Bearer <your token>
{ "currentPassword": "admin123", "newPassword": "something-much-better" }
```

## Live traffic, directions, and location search

`public/index.html` no longer uses Google Maps Platform for anything — the
app relies entirely on free, keyless (or free-tier) sources:

1. **Directions.** `arcgisRoute()` calls OSRM (free, no key) first, and only
   asks OpenRouteService (`ORS_API_KEY`, optional) for a second opinion when
   OSRM's best route looks unusually indirect versus the straight-line
   distance.
2. **Congestion status per route.** `refreshRouteCongestion()` uses TomTom's
   flow API (`TOMTOM_API_KEY`, free tier) when a key is set, falling back to
   the built-in random simulator otherwise.
3. **Location search / geocoding.** The From/To boxes use ArcGIS's geocoder
   first (bounded to Gurugram, then a wider Haryana search), falling back to
   Nominatim (OpenStreetMap's free geocoder) if nothing relevant is found.
4. **Traffic map layer.** The "Live Traffic (TomTom)" button in the sidebar
   overlays TomTom's traffic flow tiles directly on the Leaflet map.

Nothing here needs a billing-enabled account — `ORS_API_KEY` and
`TOMTOM_API_KEY` (both near the top of the `<script>` block) are optional
free-tier keys; leave them blank and the app still works using OSRM, ArcGIS,
Nominatim, and the random congestion simulator.

## Deploying frontend and backend separately

If you host `public/` on a static host (Netlify, GitHub Pages, etc.) and the
`server/` on something else (Render, Railway, a VPS...), update the
`API_BASE` constant near the top of `index.html`, `login.html`, and
`admin.html` to point at your deployed backend's URL instead of relying on
same-origin/`localhost` detection.

## API reference

| Method | Path                        | Auth | Description                          |
|--------|-----------------------------|------|--------------------------------------|
| POST   | /api/auth/login             | no   | `{username, password}` → `{token}`   |
| GET    | /api/auth/me                | yes  | Returns the logged-in user           |
| POST   | /api/auth/change-password   | yes  | `{currentPassword, newPassword}`     |
| GET    | /api/routes                 | no   | List all routes (public map data)    |
| POST   | /api/routes                 | yes  | Create a route                       |
| PUT    | /api/routes/:id              | yes  | Update a route / set status override |
| DELETE | /api/routes/:id              | yes  | Delete a route                       |
| GET    | /api/landmarks               | no   | List malls/hospitals (`?type=mall\|hospital`) |
| POST   | /api/landmarks               | yes  | Create a landmark                    |
| PUT    | /api/landmarks/:id            | yes  | Update a landmark                    |
| DELETE | /api/landmarks/:id            | yes  | Delete a landmark                    |
| GET    | /api/incident-reasons         | no   | Reference list of breakout reasons   |

Send the JWT as `Authorization: Bearer <token>` on authenticated routes.

## Notes on security

This is a solid starting point, but before a real public deployment you
should also: use HTTPS, set a strong random `JWT_SECRET`, add rate-limiting
on `/api/auth/login`, and consider short-lived tokens with refresh if admins
stay logged in for long periods.
