'use strict';
// Data layer: Neon Postgres when DATABASE_URL is set, in-memory fallback for local test.
const crypto = require('crypto');

const usePg = !!process.env.DATABASE_URL;
let pool = null;
if (usePg) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
}

const mem = { lawyers: [], cases: [], reviews: [], appointments: [], settings: null };
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

// Self-healing schema: live DB may exist without tables/settings row (schema.sql
// not applied to the connected database) which made every route return 500.
// Create everything IF NOT EXISTS once per process before the first query.
const DDL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS lawyers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  phone TEXT, whatsapp TEXT, country TEXT NOT NULL, city TEXT NOT NULL,
  area TEXT, courts TEXT,
  specializations TEXT[] NOT NULL DEFAULT '{}',
  experience_years INT NOT NULL DEFAULT 0 CHECK (experience_years >= 0),
  cases_solved INT NOT NULL DEFAULT 0 CHECK (cases_solved >= 0),
  languages TEXT[] NOT NULL DEFAULT '{}',
  consult_fee NUMERIC(12,2), case_fee NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'PKR', bar_council TEXT, licence_no TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending','under_review','verified','rejected')),
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_name TEXT NOT NULL, client_email TEXT, client_phone TEXT,
  country TEXT NOT NULL, city TEXT NOT NULL, case_type TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT,
  urgency TEXT NOT NULL DEFAULT 'normal' CHECK (urgency IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'posted'
    CHECK (status IN ('posted','matched','hired','filing','hearings','closed','cancelled')),
  assigned_lawyer_id UUID REFERENCES lawyers(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lawyer_id UUID NOT NULL REFERENCES lawyers(id) ON DELETE CASCADE,
  client_name TEXT NOT NULL, rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT, is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lawyer_id UUID REFERENCES lawyers(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL, client_phone TEXT, client_email TEXT,
  mode TEXT NOT NULL DEFAULT 'in_person' CHECK (mode IN ('in_person','video','phone')),
  scheduled_at TIMESTAMPTZ NOT NULL, notes TEXT,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','confirmed','completed','cancelled','no_show')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS platform_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  commission_pct NUMERIC(5,2) NOT NULL DEFAULT 12.50,
  adsense_publisher_id TEXT, payout_encrypted TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
`;
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = pool.query(DDL).catch(e => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

async function query(text, params) {
  await ensureSchema();
  const res = await pool.query(text, params);
  return res.rows;
}

// ---- Lawyers ----
async function listLawyers({ country, city, specialization, language, status, includeInactive } = {}) {
  if (usePg) {
    const cond = includeInactive ? ['TRUE'] : ['is_active = TRUE']; const p = [];
    if (country) { p.push(country); cond.push(`country = $${p.length}`); }
    if (city) { p.push(city); cond.push(`city = $${p.length}`); }
    if (specialization) { p.push(specialization); cond.push(`$${p.length} = ANY(specializations)`); }
    if (language) { p.push(language); cond.push(`$${p.length} = ANY(languages)`); }
    if (status) { p.push(status); cond.push(`verification_status = $${p.length}`); }
    return query(`SELECT * FROM lawyers WHERE ${cond.join(' AND ')} ORDER BY is_featured DESC, created_at DESC LIMIT 200`, p);
  }
  return mem.lawyers.filter(l => (includeInactive || l.is_active !== false)
    && (!country || l.country === country) && (!city || l.city === city)
    && (!specialization || (l.specializations || []).includes(specialization))
    && (!language || (l.languages || []).includes(language))
    && (!status || l.verification_status === status));
}

async function getLawyer(id) {
  if (usePg) { if (!isUuid(id)) return null; return (await query('SELECT * FROM lawyers WHERE id = $1', [id]))[0] || null; }
  return mem.lawyers.find(l => l.id === id) || null;
}

async function createLawyer(d) {
  if (usePg) {
    const cols = ['full_name','email','phone','whatsapp','country','city','area','courts','specializations','experience_years','cases_solved','languages','consult_fee','case_fee','currency','bar_council','licence_no'];
    const vals = cols.map(c => d[c] ?? null);
    const ph = cols.map((_, i) => `$${i + 1}`).join(',');
    return (await query(`INSERT INTO lawyers (${cols.join(',')}) VALUES (${ph}) RETURNING *`, vals))[0];
  }
  if (mem.lawyers.some(l => l.email === d.email)) { const e = new Error('email already registered'); e.code = '23505'; throw e; }
  const row = { id: uuid(), verification_status: 'pending', is_featured: false, is_active: true, created_at: now(), updated_at: now(), ...d };
  mem.lawyers.push(row); return row;
}

async function updateLawyer(id, patch) {
  const allowed = ['full_name','phone','whatsapp','country','city','area','courts','specializations','experience_years','cases_solved','languages','consult_fee','case_fee','currency','bar_council','licence_no','verification_status','is_featured','is_active'];
  if (usePg && !isUuid(id)) return null;
  const entries = Object.entries(patch).filter(([k]) => allowed.includes(k));
  if (!entries.length) return getLawyer(id);
  if (usePg) {
    const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
    return (await query(`UPDATE lawyers SET ${sets}, updated_at = now() WHERE id = $1 RETURNING *`, [id, ...entries.map(([, v]) => v)]))[0] || null;
  }
  const row = mem.lawyers.find(l => l.id === id); if (!row) return null;
  Object.assign(row, Object.fromEntries(entries), { updated_at: now() }); return row;
}

async function deleteLawyer(id) {
  if (usePg) { if (!isUuid(id)) return false; return (await query('DELETE FROM lawyers WHERE id = $1 RETURNING id', [id])).length > 0; }
  const i = mem.lawyers.findIndex(l => l.id === id);
  if (i < 0) return false; mem.lawyers.splice(i, 1); return true;
}

// ---- Cases ----
async function listCases({ city, case_type, status } = {}) {
  if (usePg) {
    const cond = []; const p = [];
    if (city) { p.push(city); cond.push(`city = $${p.length}`); }
    if (case_type) { p.push(case_type); cond.push(`case_type = $${p.length}`); }
    if (status) { p.push(status); cond.push(`status = $${p.length}`); }
    return query(`SELECT c.*, l.full_name AS assigned_lawyer_name FROM cases c LEFT JOIN lawyers l ON l.id = c.assigned_lawyer_id ${cond.length ? 'WHERE ' + cond.map(x=>x.replace(/^(city|case_type|status)/,'c.$1')).join(' AND ') : ''} ORDER BY c.created_at DESC LIMIT 200`, p);
  }
  return mem.cases.filter(c => (!city || c.city === city) && (!case_type || c.case_type === case_type) && (!status || c.status === status));
}

async function createCase(d) {
  if (usePg) {
    const cols = ['client_name','client_email','client_phone','country','city','case_type','title','description','urgency'];
    const vals = cols.map(c => d[c] ?? null);
    const ph = cols.map((_, i) => `$${i + 1}`).join(',');
    return (await query(`INSERT INTO cases (${cols.join(',')}) VALUES (${ph}) RETURNING *`, vals))[0];
  }
  const row = { id: uuid(), status: 'posted', assigned_lawyer_id: null, created_at: now(), updated_at: now(), ...d };
  mem.cases.push(row); return row;
}

async function updateCase(id, patch) {
  if (usePg && !isUuid(id)) return null;
  if (patch.assigned_lawyer_id && !isUuid(patch.assigned_lawyer_id)) patch = { ...patch, assigned_lawyer_id: null };
  const allowed = ['title','description','urgency','status','assigned_lawyer_id'];
  const entries = Object.entries(patch).filter(([k]) => allowed.includes(k));
  if (usePg) {
    if (!entries.length) return (await query('SELECT * FROM cases WHERE id = $1', [id]))[0] || null;
    const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
    return (await query(`UPDATE cases SET ${sets}, updated_at = now() WHERE id = $1 RETURNING *`, [id, ...entries.map(([, v]) => v)]))[0] || null;
  }
  const row = mem.cases.find(c => c.id === id); if (!row) return null;
  Object.assign(row, Object.fromEntries(entries), { updated_at: now() }); return row;
}

// ---- Reviews ----
async function listReviews(lawyerId, approvedOnly = true) {
  if (usePg) return query(`SELECT * FROM reviews WHERE lawyer_id = $1 ${approvedOnly ? 'AND is_approved = TRUE' : ''} ORDER BY created_at DESC`, [lawyerId]);
  return mem.reviews.filter(r => r.lawyer_id === lawyerId && (!approvedOnly || r.is_approved));
}
async function createReview(d) {
  if (usePg) return (await query('INSERT INTO reviews (lawyer_id, client_name, rating, comment) VALUES ($1,$2,$3,$4) RETURNING *', [d.lawyer_id, d.client_name, d.rating, d.comment ?? null]))[0];
  const row = { id: uuid(), is_approved: false, created_at: now(), ...d };
  mem.reviews.push(row); return row;
}
async function approveReview(id) {
  if (usePg) { if (!isUuid(id)) return null; return (await query('UPDATE reviews SET is_approved = TRUE WHERE id = $1 RETURNING *', [id]))[0] || null; }
  const row = mem.reviews.find(r => r.id === id); if (!row) return null;
  row.is_approved = true; return row;
}

// ---- Appointments ----
async function listAppointments() {
  if (usePg) return query('SELECT a.*, l.full_name AS lawyer_name FROM appointments a LEFT JOIN lawyers l ON l.id = a.lawyer_id ORDER BY a.scheduled_at DESC LIMIT 200', []);
  return [...mem.appointments].sort((a, b) => String(b.scheduled_at).localeCompare(String(a.scheduled_at)));
}
async function createAppointment(d) {
  if (usePg) return (await query('INSERT INTO appointments (lawyer_id, client_name, client_phone, client_email, mode, scheduled_at, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [isUuid(d.lawyer_id) ? d.lawyer_id : null, d.client_name, d.client_phone ?? null, d.client_email ?? null, d.mode || 'in_person', d.scheduled_at, d.notes ?? null]))[0];
  const row = { id: uuid(), status: 'requested', created_at: now(), ...d };
  mem.appointments.push(row); return row;
}
async function updateAppointment(id, patch) {
  if (usePg && !isUuid(id)) return null;
  const allowed = ['status', 'scheduled_at', 'notes', 'mode'];
  const entries = Object.entries(patch).filter(([k]) => allowed.includes(k));
  if (usePg) {
    if (!entries.length) return (await query('SELECT * FROM appointments WHERE id = $1', [id]))[0] || null;
    const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
    return (await query(`UPDATE appointments SET ${sets} WHERE id = $1 RETURNING *`, [id, ...entries.map(([, v]) => v)]))[0] || null;
  }
  const row = mem.appointments.find(a => a.id === id); if (!row) return null;
  Object.assign(row, Object.fromEntries(entries)); return row;
}

async function deleteCase(id) {
  if (usePg) { if (!isUuid(id)) return false; return (await query('DELETE FROM cases WHERE id = $1 RETURNING id', [id])).length > 0; }
  const i = mem.cases.findIndex(c => c.id === id);
  if (i < 0) return false; mem.cases.splice(i, 1); return true;
}
async function listAllReviews() {
  if (usePg) return query('SELECT r.*, l.full_name AS lawyer_name FROM reviews r LEFT JOIN lawyers l ON l.id = r.lawyer_id ORDER BY r.created_at DESC LIMIT 200', []);
  return [...mem.reviews].reverse().map(r => ({ ...r, lawyer_name: (mem.lawyers.find(l => l.id === r.lawyer_id) || {}).full_name || null }));
}
async function deleteReview(id) {
  if (usePg) { if (!isUuid(id)) return false; return (await query('DELETE FROM reviews WHERE id = $1 RETURNING id', [id])).length > 0; }
  const i = mem.reviews.findIndex(r => r.id === id);
  if (i < 0) return false; mem.reviews.splice(i, 1); return true;
}

// ---- Settings ----
async function getSettings() {
  if (usePg) {
    const rows = await query(`INSERT INTO platform_settings (id) VALUES (1)
      ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id RETURNING *`, []);
    return rows[0];
  }
  if (!mem.settings) mem.settings = { id: 1, commission_pct: 12.5, adsense_publisher_id: null, payout_encrypted: null, updated_at: now() };
  return mem.settings;
}
async function updateSettings(patch) {
  const allowed = ['commission_pct', 'adsense_publisher_id', 'payout_encrypted'];
  const entries = Object.entries(patch).filter(([k]) => allowed.includes(k));
  if (usePg) {
    if (!entries.length) return getSettings();
    const cols = entries.map(([k]) => k);
    const ph = entries.map((_, i) => `$${i + 1}`).join(', ');
    const sets = cols.map(k => `${k} = EXCLUDED.${k}`).join(', ');
    return (await query(`INSERT INTO platform_settings (id, ${cols.join(', ')}) VALUES (1, ${ph})
      ON CONFLICT (id) DO UPDATE SET ${sets}, updated_at = now() RETURNING *`, entries.map(([, v]) => v)))[0];
  }
  const s = await getSettings();
  Object.assign(s, Object.fromEntries(entries), { updated_at: now() }); return s;
}

async function stats() {
  if (usePg) {
    const [r] = await query(`SELECT
      (SELECT COUNT(*)::int FROM lawyers) AS lawyers,
      (SELECT COUNT(*)::int FROM lawyers WHERE verification_status='verified') AS verified_lawyers,
      (SELECT COUNT(*)::int FROM cases) AS cases,
      (SELECT COUNT(*)::int FROM reviews) AS reviews,
      (SELECT COUNT(*)::int FROM appointments) AS appointments,
      (SELECT COUNT(*)::int FROM lawyers WHERE verification_status IN ('pending','under_review')) AS pending_lawyers,
      (SELECT COUNT(*)::int FROM cases WHERE status IN ('posted','matched')) AS open_cases,
      (SELECT COUNT(*)::int FROM reviews WHERE is_approved = FALSE) AS pending_reviews,
      (SELECT COUNT(*)::int FROM appointments WHERE status = 'requested') AS requested_appointments`, []);
    return r;
  }
  return {
    lawyers: mem.lawyers.length,
    verified_lawyers: mem.lawyers.filter(l => l.verification_status === 'verified').length,
    cases: mem.cases.length, reviews: mem.reviews.length, appointments: mem.appointments.length,
    pending_lawyers: mem.lawyers.filter(l => ['pending','under_review'].includes(l.verification_status)).length,
    open_cases: mem.cases.filter(c => ['posted','matched'].includes(c.status)).length,
    pending_reviews: mem.reviews.filter(r => !r.is_approved).length,
    requested_appointments: mem.appointments.filter(a => a.status === 'requested').length,
  };
}

module.exports = {
  mode: usePg ? 'postgres' : 'memory',
  listLawyers, getLawyer, createLawyer, updateLawyer, deleteLawyer,
  listCases, createCase, updateCase, deleteCase,
  listReviews, createReview, approveReview, listAllReviews, deleteReview,
  listAppointments, createAppointment, updateAppointment,
  getSettings, updateSettings, stats,
};
