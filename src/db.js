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

async function query(text, params) {
  const res = await pool.query(text, params);
  return res.rows;
}

// ---- Lawyers ----
async function listLawyers({ country, city, specialization, language, status } = {}) {
  if (usePg) {
    const cond = ['is_active = TRUE']; const p = [];
    if (country) { p.push(country); cond.push(`country = $${p.length}`); }
    if (city) { p.push(city); cond.push(`city = $${p.length}`); }
    if (specialization) { p.push(specialization); cond.push(`$${p.length} = ANY(specializations)`); }
    if (language) { p.push(language); cond.push(`$${p.length} = ANY(languages)`); }
    if (status) { p.push(status); cond.push(`verification_status = $${p.length}`); }
    return query(`SELECT * FROM lawyers WHERE ${cond.join(' AND ')} ORDER BY is_featured DESC, created_at DESC LIMIT 200`, p);
  }
  return mem.lawyers.filter(l => l.is_active !== false
    && (!country || l.country === country) && (!city || l.city === city)
    && (!specialization || (l.specializations || []).includes(specialization))
    && (!language || (l.languages || []).includes(language))
    && (!status || l.verification_status === status));
}

async function getLawyer(id) {
  if (usePg) return (await query('SELECT * FROM lawyers WHERE id = $1', [id]))[0] || null;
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
  if (usePg) return (await query('DELETE FROM lawyers WHERE id = $1 RETURNING id', [id])).length > 0;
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
    return query(`SELECT * FROM cases ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 200`, p);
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
  if (usePg) return (await query('UPDATE reviews SET is_approved = TRUE WHERE id = $1 RETURNING *', [id]))[0] || null;
  const row = mem.reviews.find(r => r.id === id); if (!row) return null;
  row.is_approved = true; return row;
}

// ---- Appointments ----
async function listAppointments() {
  if (usePg) return query('SELECT * FROM appointments ORDER BY scheduled_at DESC LIMIT 200', []);
  return [...mem.appointments].sort((a, b) => String(b.scheduled_at).localeCompare(String(a.scheduled_at)));
}
async function createAppointment(d) {
  if (usePg) return (await query('INSERT INTO appointments (lawyer_id, client_name, client_phone, client_email, mode, scheduled_at, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [d.lawyer_id ?? null, d.client_name, d.client_phone ?? null, d.client_email ?? null, d.mode || 'in_person', d.scheduled_at, d.notes ?? null]))[0];
  const row = { id: uuid(), status: 'requested', created_at: now(), ...d };
  mem.appointments.push(row); return row;
}
async function updateAppointment(id, patch) {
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

// ---- Settings ----
async function getSettings() {
  if (usePg) return (await query('SELECT * FROM platform_settings WHERE id = 1', []))[0];
  if (!mem.settings) mem.settings = { id: 1, commission_pct: 12.5, adsense_publisher_id: null, payout_encrypted: null, updated_at: now() };
  return mem.settings;
}
async function updateSettings(patch) {
  const allowed = ['commission_pct', 'adsense_publisher_id', 'payout_encrypted'];
  const entries = Object.entries(patch).filter(([k]) => allowed.includes(k));
  if (usePg) {
    if (!entries.length) return getSettings();
    const sets = entries.map(([k], i) => `${k} = $${i + 1}`).join(', ');
    return (await query(`UPDATE platform_settings SET ${sets}, updated_at = now() WHERE id = 1 RETURNING *`, entries.map(([, v]) => v)))[0];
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
      (SELECT COUNT(*)::int FROM appointments) AS appointments`, []);
    return r;
  }
  return {
    lawyers: mem.lawyers.length,
    verified_lawyers: mem.lawyers.filter(l => l.verification_status === 'verified').length,
    cases: mem.cases.length, reviews: mem.reviews.length, appointments: mem.appointments.length,
  };
}

module.exports = {
  mode: usePg ? 'postgres' : 'memory',
  listLawyers, getLawyer, createLawyer, updateLawyer, deleteLawyer,
  listCases, createCase, updateCase,
  listReviews, createReview, approveReview,
  listAppointments, createAppointment, updateAppointment,
  getSettings, updateSettings, stats,
};
