require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const path = require('path');

const db = require('./db');
const { signToken, requireAuth } = require('./auth');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// Serve the frontend (index.html, login.html, admin.html) as static files too,
// so the whole project can run from a single server if you want.
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- helpers ----------
function routeRowToApi(row) {
  return {
    id: row.id,
    name: row.name,
    distKm: row.dist_km,
    normalMin: row.normal_min,
    via: row.via_lat != null ? [row.via_lat, row.via_lng] : null,
    coords: [[row.from_lat, row.from_lng], [row.to_lat, row.to_lng]],
    statusOverride: row.status_override || null,
    currentMinOverride: row.current_min_override,
    incidentReason: row.incident_reason || null,
    updatedAt: row.updated_at,
  };
}

function landmarkRowToApi(row) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    lat: row.lat,
    lng: row.lng,
    address: row.address || null,
  };
}

const INCIDENT_REASONS = [
  'Accident', 'Waterlogging / Flooding', 'VIP Movement', 'Road Construction',
  'Vehicle Breakdown', 'Protest / Dharna', 'Festival / Event Crowd',
  'Tree Fall', 'Pipeline / Sewer Work', 'Signal Malfunction',
];

const VALID_STATUSES = ['clear', 'moderate', 'congested'];

// ---------- auth routes ----------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' });
  }
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  const token = signToken(user);
  res.json({ token, user: { username: user.username, role: user.role } });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ username: req.user.username, role: req.user.role });
});

// Change password for the logged-in admin
app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'currentPassword and newPassword (min 6 chars) are required' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);
  if (!user || !bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  res.json({ ok: true });
});

// ---------- public route data (consumed by the live map) ----------
app.get('/api/routes', (req, res) => {
  const rows = db.prepare('SELECT * FROM routes ORDER BY id').all();
  res.json(rows.map(routeRowToApi));
});

// ---------- admin-only route management ----------
app.post('/api/routes', requireAuth, (req, res) => {
  const { id, name, distKm, normalMin, from, to, via, statusOverride, currentMinOverride, incidentReason } = req.body || {};
  if (!id || !name || !distKm || !normalMin || !from || !to) {
    return res.status(400).json({ error: 'id, name, distKm, normalMin, from {lat,lng}, to {lat,lng} are required' });
  }
  if (statusOverride !== undefined && statusOverride !== null && !VALID_STATUSES.includes(statusOverride)) {
    return res.status(400).json({ error: `statusOverride must be one of ${VALID_STATUSES.join(', ')} or null` });
  }
  const exists = db.prepare('SELECT id FROM routes WHERE id = ?').get(id);
  if (exists) return res.status(409).json({ error: `Route id "${id}" already exists` });

  db.prepare(`
    INSERT INTO routes (id, name, dist_km, normal_min, from_lat, from_lng, to_lat, to_lng, via_lat, via_lng, status_override, current_min_override, incident_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, name, distKm, normalMin, from.lat, from.lng, to.lat, to.lng,
    via ? via.lat : null, via ? via.lng : null,
    statusOverride || null, currentMinOverride != null ? currentMinOverride : null, incidentReason || null
  );

  const row = db.prepare('SELECT * FROM routes WHERE id = ?').get(id);
  res.status(201).json(routeRowToApi(row));
});

app.put('/api/routes/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT * FROM routes WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Route not found' });

  const {
    name = row.name,
    distKm = row.dist_km,
    normalMin = row.normal_min,
    from = { lat: row.from_lat, lng: row.from_lng },
    to = { lat: row.to_lat, lng: row.to_lng },
    via,
    statusOverride,   // 'clear' | 'moderate' | 'congested' | null (null clears override -> back to auto)
    currentMinOverride,
    incidentReason,   // free text reason for a sudden traffic breakout, or null to clear
  } = req.body || {};

  if (statusOverride !== undefined && statusOverride !== null && !VALID_STATUSES.includes(statusOverride)) {
    return res.status(400).json({ error: `statusOverride must be one of ${VALID_STATUSES.join(', ')} or null` });
  }

  const nextVia = via === undefined ? { lat: row.via_lat, lng: row.via_lng } : (via || { lat: null, lng: null });
  const nextStatusOverride = statusOverride === undefined ? row.status_override : statusOverride;
  const nextCurrentMinOverride = currentMinOverride === undefined ? row.current_min_override : currentMinOverride;
  const nextIncidentReason = incidentReason === undefined ? row.incident_reason : incidentReason;

  db.prepare(`
    UPDATE routes SET
      name = ?, dist_km = ?, normal_min = ?,
      from_lat = ?, from_lng = ?, to_lat = ?, to_lng = ?,
      via_lat = ?, via_lng = ?,
      status_override = ?, current_min_override = ?, incident_reason = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    name, distKm, normalMin,
    from.lat, from.lng, to.lat, to.lng,
    nextVia.lat, nextVia.lng,
    nextStatusOverride, nextCurrentMinOverride, nextIncidentReason,
    id
  );

  const updated = db.prepare('SELECT * FROM routes WHERE id = ?').get(id);
  res.json(routeRowToApi(updated));
});

app.delete('/api/routes/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT id FROM routes WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Route not found' });
  db.prepare('DELETE FROM routes WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- landmarks (malls & hospitals) ----------
app.get('/api/landmarks', (req, res) => {
  const { type } = req.query;
  let rows;
  if (type === 'mall' || type === 'hospital') {
    rows = db.prepare('SELECT * FROM landmarks WHERE type = ? ORDER BY name').all(type);
  } else {
    rows = db.prepare('SELECT * FROM landmarks ORDER BY type, name').all();
  }
  res.json(rows.map(landmarkRowToApi));
});

app.post('/api/landmarks', requireAuth, (req, res) => {
  const { id, name, type, lat, lng, address } = req.body || {};
  if (!id || !name || !type || lat == null || lng == null) {
    return res.status(400).json({ error: 'id, name, type (mall|hospital), lat, lng are required' });
  }
  if (!['mall', 'hospital'].includes(type)) {
    return res.status(400).json({ error: 'type must be "mall" or "hospital"' });
  }
  const exists = db.prepare('SELECT id FROM landmarks WHERE id = ?').get(id);
  if (exists) return res.status(409).json({ error: `Landmark id "${id}" already exists` });

  db.prepare('INSERT INTO landmarks (id, name, type, lat, lng, address) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name, type, lat, lng, address || null);

  const row = db.prepare('SELECT * FROM landmarks WHERE id = ?').get(id);
  res.status(201).json(landmarkRowToApi(row));
});

app.put('/api/landmarks/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT * FROM landmarks WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Landmark not found' });
  const { name = row.name, type = row.type, lat = row.lat, lng = row.lng, address = row.address } = req.body || {};
  if (!['mall', 'hospital'].includes(type)) {
    return res.status(400).json({ error: 'type must be "mall" or "hospital"' });
  }
  db.prepare('UPDATE landmarks SET name = ?, type = ?, lat = ?, lng = ?, address = ? WHERE id = ?')
    .run(name, type, lat, lng, address, id);
  const updated = db.prepare('SELECT * FROM landmarks WHERE id = ?').get(id);
  res.json(landmarkRowToApi(updated));
});

app.delete('/api/landmarks/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  const row = db.prepare('SELECT id FROM landmarks WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Landmark not found' });
  db.prepare('DELETE FROM landmarks WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- reference data: possible "sudden traffic breakout" reasons ----------
app.get('/api/incident-reasons', (req, res) => {
  res.json(INCIDENT_REASONS);
});

app.listen(PORT, () => {
  console.log(`GMDA traffic backend running on http://localhost:${PORT}`);
});
