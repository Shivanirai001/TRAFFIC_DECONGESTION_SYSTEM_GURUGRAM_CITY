// db.js — SQLite data layer (uses Node's built-in node:sqlite, no native build step needed)
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'traffic.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS routes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    dist_km REAL NOT NULL,
    normal_min INTEGER NOT NULL,
    from_lat REAL NOT NULL,
    from_lng REAL NOT NULL,
    to_lat REAL NOT NULL,
    to_lng REAL NOT NULL,
    via_lat REAL,
    via_lng REAL,
    status_override TEXT,        -- 'clear' | 'moderate' | 'congested' | NULL (NULL = auto)
    current_min_override INTEGER,
    incident_reason TEXT,        -- e.g. 'Accident', 'Waterlogging', 'VIP Movement', NULL = none
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS landmarks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,          -- 'mall' | 'hospital'
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// --- Migration: add incident_reason to a routes table created before this column existed ---
try {
  const cols = db.prepare("PRAGMA table_info(routes)").all();
  if (!cols.some(c => c.name === 'incident_reason')) {
    db.exec('ALTER TABLE routes ADD COLUMN incident_reason TEXT');
    console.log('Migrated routes table: added incident_reason column.');
  }
} catch (err) {
  console.warn('Could not check/migrate incident_reason column:', err.message);
}

// --- Seed a default admin account on first run ---
const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
if (userCount === 0) {
  const defaultUser = process.env.SEED_ADMIN_USER || 'admin';
  const defaultPass = process.env.SEED_ADMIN_PASS || 'admin123';
  const hash = bcrypt.hashSync(defaultPass, 10);
  db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
    .run(defaultUser, hash, 'admin');
  console.log('─────────────────────────────────────────────');
  console.log(' Seeded default admin account:');
  console.log(`   username: ${defaultUser}`);
  console.log(`   password: ${defaultPass}`);
  console.log(' CHANGE THIS PASSWORD before deploying publicly.');
  console.log('─────────────────────────────────────────────');
}

// --- Seed the original 10 GMDA routes on first run, so the map isn't empty ---
const routeCount = db.prepare('SELECT COUNT(*) AS c FROM routes').get().c;
if (routeCount === 0) {
  const seedRoutes = [
    { id: 'r1',  name: 'NH-48: Shankar Chowk → Rajiv Chowk (Gurgaon)',              distKm: 5.2,  normalMin: 9,  from: [28.5050, 77.0850], to: [28.4457, 77.0336] },
    { id: 'r2',  name: 'Sohna Road: Rajiv Chowk → Badshahpur',                       distKm: 8.9,  normalMin: 16, from: [28.4457, 77.0336], to: [28.3930, 77.0460] },
    { id: 'r3',  name: 'MG Road: IFFCO Chowk → Sikanderpur',                         distKm: 2.4,  normalMin: 7,  from: [28.4721, 77.0726], to: [28.4814, 77.0931] },
    { id: 'r4',  name: 'Golf Course Road: Sikanderpur → Sector 54 Chowk',            distKm: 6.1,  normalMin: 12, from: [28.4814, 77.0931], to: [28.4329, 77.1049] },
    { id: 'r5',  name: 'Dwarka Expressway: Kherki Daula → Sector 21',                distKm: 14.5, normalMin: 20, from: [28.4000, 76.9830], to: [28.5144, 77.0730] },
    { id: 'r6',  name: 'Faridabad Road: Rajiv Chowk → Sector 58',                    distKm: 7.1,  normalMin: 13, from: [28.4457, 77.0336], to: [28.4230, 77.0810] },
    { id: 'r7',  name: 'Pataudi Road: Rajiv Chowk → Sector 10 (towards Pataudi)',    distKm: 9.2,  normalMin: 16, from: [28.4457, 77.0336], to: [28.4360, 76.9660] },
    { id: 'r8',  name: 'Mehrauli–Gurgaon Road: Ghitorni → IFFCO Chowk',              distKm: 8.2,  normalMin: 14, from: [28.5066, 77.1463], to: [28.4721, 77.0726] },
    { id: 'r9',  name: 'Netaji S.C. Bose Road: Subhash Chowk → Rajiv Chowk',         distKm: 7.6,  normalMin: 14, from: [28.4287, 77.0369], to: [28.4595, 77.0726], via: [28.4480, 77.0550] },
    { id: 'r10', name: 'Direct Route: Subhash Chowk Underpass → Rajiv Chowk',        distKm: 9.3,  normalMin: 13, from: [28.4287, 77.0369], to: [28.4595, 77.0726] },
  ];
  const stmt = db.prepare(`
    INSERT INTO routes (id, name, dist_km, normal_min, from_lat, from_lng, to_lat, to_lng, via_lat, via_lng)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of seedRoutes) {
    stmt.run(r.id, r.name, r.distKm, r.normalMin, r.from[0], r.from[1], r.to[0], r.to[1], r.via ? r.via[0] : null, r.via ? r.via[1] : null);
  }
  console.log(`Seeded ${seedRoutes.length} default routes.`);
}

// --- One-time correction for a handful of seed coordinates that were off by
// enough to distort the routed path (verified against Places), plus removal
// of r10, which duplicated r9's exact start/end points with a different path —
// drawing both together in the overview made two lines cross/overlap near
// Subhash Chowk, which is what read as a tangled "snake" rather than clean
// distinct roads. This only overwrites a route if it STILL has the original
// (wrong) seed value — any coordinate an admin has since edited by hand is
// left alone.
const coordFixes = [
  { id: 'r2', oldTo: [28.3930, 77.0460], newTo: [28.3983, 77.0536] },   // Badshahpur
  { id: 'r5', oldFrom: [28.4000, 76.9830], newFrom: [28.3956, 76.9818] }, // Kherki Daula Toll Plaza
  { id: 'r6', oldTo: [28.4230, 77.0810], newTo: [28.4200, 77.1105] },   // Sector 58
  { id: 'r7', oldTo: [28.4360, 76.9660], newTo: [28.4517, 77.0066] },   // Pataudi Rd, Sector 10
  { id: 'r8', oldFrom: [28.5066, 77.1463], newFrom: [28.4938, 77.1492] }, // Ghitorni Metro
  { id: 'r1', oldFrom: [28.5050, 77.0850], newFrom: [28.5078, 77.0820] }, // Shankar Chowk Rd
];
for (const fix of coordFixes) {
  const row = db.prepare('SELECT * FROM routes WHERE id = ?').get(fix.id);
  if (!row) continue;
  if (fix.newTo && row.to_lat === fix.oldTo[0] && row.to_lng === fix.oldTo[1]) {
    db.prepare('UPDATE routes SET to_lat = ?, to_lng = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(fix.newTo[0], fix.newTo[1], fix.id);
  }
  if (fix.newFrom && row.from_lat === fix.oldFrom[0] && row.from_lng === fix.oldFrom[1]) {
    db.prepare('UPDATE routes SET from_lat = ?, from_lng = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(fix.newFrom[0], fix.newFrom[1], fix.id);
  }
}
const r10 = db.prepare('SELECT * FROM routes WHERE id = ?').get('r10');
if (r10 && r10.name === 'Direct Route: Subhash Chowk Underpass → Rajiv Chowk'
    && r10.from_lat === 28.4287 && r10.to_lat === 28.4595) {
  db.prepare('DELETE FROM routes WHERE id = ?').run('r10');
  console.log('Removed duplicate seed route r10 (overlapped r9\'s A/B points).');
}

// --- Additional major Gurugram routes/corridors ---
const extraRoutes = [
  { id: 'r11', name: 'NH-48: Kherki Daula Toll → Signature Tower',                distKm: 6.4,  normalMin: 11, from: [28.3956, 76.9818], to: [28.4600, 77.0745] },
  { id: 'r12', name: 'Golf Course Extension Road: Sector 65 → Ghata Village',      distKm: 7.8,  normalMin: 14, from: [28.4180, 77.1010], to: [28.3980, 77.0630] },
  { id: 'r13', name: 'Southern Peripheral Road (SPR): Vatika Chowk → Ghata',       distKm: 9.5,  normalMin: 16, from: [28.4110, 77.0650], to: [28.3980, 77.0630] },
  { id: 'r14', name: 'Old Delhi Road: Bilaspur Chowk → Udyog Vihar',               distKm: 12.1, normalMin: 20, from: [28.4720, 76.9600], to: [28.5030, 77.0870] },
  { id: 'r15', name: 'Hero Honda Chowk → Sector 37 (NH-48 Service Road)',          distKm: 4.6,  normalMin: 9,  from: [28.4020, 76.9950], to: [28.4210, 76.9990] },
  { id: 'r16', name: 'Vatika Chowk → Sohna Road Badshahpur',                       distKm: 5.3,  normalMin: 10, from: [28.4110, 77.0650], to: [28.3983, 77.0536] },
  { id: 'r17', name: 'Cyber Hub → DLF Phase 3 (NH-48 Service Lane)',                distKm: 3.1,  normalMin: 8,  from: [28.4950, 77.0890], to: [28.4890, 77.0960] },
  { id: 'r18', name: 'Sector 29 → Sector 56 (via Golf Course Road)',                distKm: 8.7,  normalMin: 15, from: [28.4600, 77.0570], to: [28.4260, 77.1080] },
  { id: 'r19', name: 'Basai Road: Basai Chowk → Old Gurgaon (Sadar Bazaar)',        distKm: 4.9,  normalMin: 12, from: [28.4670, 77.0130], to: [28.4680, 77.0290] },
  { id: 'r20', name: 'Manesar–Gurgaon: IMT Manesar → Kherki Daula Toll',            distKm: 8.3,  normalMin: 13, from: [28.3560, 76.9330], to: [28.3956, 76.9818] },
  { id: 'r21', name: 'New Gurgaon: Sector 90 → Sector 108 (Dwarka Expressway)',     distKm: 6.9,  normalMin: 12, from: [28.4460, 76.9720], to: [28.5250, 77.0490] },
  { id: 'r22', name: 'Rajiv Chowk → Hero Honda Chowk (NH-48)',                      distKm: 5.8,  normalMin: 10, from: [28.4457, 77.0336], to: [28.4020, 76.9950] },
  { id: 'r23', name: 'Sector 14 → Rajendra Park (Central Gurugram)',                distKm: 3.6,  normalMin: 9,  from: [28.4670, 77.0400], to: [28.4790, 77.0210] },
  { id: 'r24', name: 'Ambience Island → Iffco Chowk (NH-48 Service Road)',          distKm: 4.2,  normalMin: 9,  from: [28.5010, 77.0960], to: [28.4721, 77.0726] },
  { id: 'r25', name: 'Palam Vihar → Dwarka Expressway Sector 21',                   distKm: 5.5,  normalMin: 11, from: [28.5100, 77.0400], to: [28.5144, 77.0730] },
];
{
  const insertRoute = db.prepare(`
    INSERT INTO routes (id, name, dist_km, normal_min, from_lat, from_lng, to_lat, to_lng, via_lat, via_lng)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let added = 0;
  for (const r of extraRoutes) {
    const exists = db.prepare('SELECT id FROM routes WHERE id = ?').get(r.id);
    if (exists) continue;
    insertRoute.run(r.id, r.name, r.distKm, r.normalMin, r.from[0], r.from[1], r.to[0], r.to[1], r.via ? r.via[0] : null, r.via ? r.via[1] : null);
    added++;
  }
  if (added) console.log(`Added ${added} additional major Gurugram routes.`);
}

// --- Seed malls & hospitals across Gurugram (public landmarks layer) ---
const seedLandmarks = [
  { id: 'm1',  name: 'Ambience Mall (NH-48)',            type: 'mall', lat: 28.5013, lng: 77.0966, address: 'NH-48, DLF Phase 3' },
  { id: 'm2',  name: 'DLF Mega Mall',                     type: 'mall', lat: 28.4720, lng: 77.0940, address: 'DLF Phase 1' },
  { id: 'm3',  name: 'DLF City Centre Mall',              type: 'mall', lat: 28.4738, lng: 77.0912, address: 'DLF Phase 1' },
  { id: 'm4',  name: 'MGF Metropolitan Mall',             type: 'mall', lat: 28.4780, lng: 77.0810, address: 'MG Road' },
  { id: 'm5',  name: 'Sahara Mall',                       type: 'mall', lat: 28.4699, lng: 77.0780, address: 'MG Road' },
  { id: 'm6',  name: 'South Point Mall',                  type: 'mall', lat: 28.4530, lng: 77.0790, address: 'Golf Course Road' },
  { id: 'm7',  name: 'Airia Mall',                        type: 'mall', lat: 28.4290, lng: 77.0960, address: 'Sector 68, Golf Course Extn Road' },
  { id: 'm8',  name: 'Vegas Mall',                        type: 'mall', lat: 28.4560, lng: 77.0780, address: 'Golf Course Road' },
  { id: 'm9',  name: 'Good Earth City Centre',            type: 'mall', lat: 28.4270, lng: 77.0980, address: 'Sector 50' },
  { id: 'm10', name: 'Raheja Mall',                       type: 'mall', lat: 28.4600, lng: 77.0640, address: 'Sohna Road' },
  { id: 'm11', name: 'Central Plaza Mall',                type: 'mall', lat: 28.4300, lng: 77.0480, address: 'Sohna Road' },
  { id: 'm12', name: 'Omaxe Celebration Mall',            type: 'mall', lat: 28.3870, lng: 76.9420, address: 'Sohna' },
  { id: 'm13', name: 'Emaar Palm Springs Plaza',          type: 'mall', lat: 28.4020, lng: 77.0960, address: 'Golf Course Extension Road' },
  { id: 'm14', name: 'Ninex City Mall',                   type: 'mall', lat: 28.3900, lng: 76.9860, address: 'Sohna Road, Sector 49' },
  { id: 'm15', name: 'Crown Interiorz Mall',              type: 'mall', lat: 28.4180, lng: 76.9680, address: 'Sector 38, Pataudi Road' },
  { id: 'h1',  name: 'Medanta – The Medicity',            type: 'hospital', lat: 28.4384, lng: 77.0463, address: 'Sector 38' },
  { id: 'h2',  name: 'Fortis Memorial Research Institute', type: 'hospital', lat: 28.4646, lng: 77.0870, address: 'Sector 44' },
  { id: 'h3',  name: 'Artemis Hospital',                  type: 'hospital', lat: 28.4351, lng: 77.0983, address: 'Sector 51' },
  { id: 'h4',  name: 'Max Hospital, Sector 56',           type: 'hospital', lat: 28.4160, lng: 77.1050, address: 'Sector 56' },
  { id: 'h5',  name: 'Columbia Asia Hospital',            type: 'hospital', lat: 28.4610, lng: 77.0930, address: 'Palam Vihar Road, Sector 5' },
  { id: 'h6',  name: 'Paras Hospital',                    type: 'hospital', lat: 28.4470, lng: 77.0620, address: 'Sohna Road, Sector 43' },
  { id: 'h7',  name: 'W Pratiksha Hospital',              type: 'hospital', lat: 28.4700, lng: 77.0500, address: 'Sector 56' },
  { id: 'h8',  name: 'Civil Hospital Gurugram',            type: 'hospital', lat: 28.4635, lng: 77.0180, address: 'Sector 10' },
  { id: 'h9',  name: 'CK Birla Hospital',                 type: 'hospital', lat: 28.4600, lng: 77.0320, address: 'Sector 51/Mayfield Garden area' },
  { id: 'h10', name: 'Aarvy Healthcare',                  type: 'hospital', lat: 28.4300, lng: 77.0870, address: 'Sector 51' },
  { id: 'h11', name: 'Signature Hospital',                type: 'hospital', lat: 28.4020, lng: 76.9900, address: 'Sohna Road' },
  { id: 'h12', name: 'Marengo Asia Hospital',              type: 'hospital', lat: 28.4550, lng: 77.0680, address: 'Sector 38 (Sohna Road)' },
];
{
  const insertLandmark = db.prepare(`
    INSERT INTO landmarks (id, name, type, lat, lng, address)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  let addedL = 0;
  for (const l of seedLandmarks) {
    const exists = db.prepare('SELECT id FROM landmarks WHERE id = ?').get(l.id);
    if (exists) continue;
    insertLandmark.run(l.id, l.name, l.type, l.lat, l.lng, l.address || null);
    addedL++;
  }
  if (addedL) console.log(`Seeded ${addedL} malls/hospitals as landmarks.`);
}

module.exports = db;
