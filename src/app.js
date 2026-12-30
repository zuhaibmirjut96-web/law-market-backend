'use strict';
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const db = require('./db');
const auth = require('./auth');
const { encryptJSON, decryptJSON, hasKey } = require('./crypto');
const { str, isEmail, strArray, num, oneOf, bad } = require('./validate');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '100kb' }));

const origins = (process.env.CORS_ORIGINS || 'https://law-market.vercel.app,http://localhost:8000')
  .split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({
  origin(origin, cb) {
    if (!origin || origins.includes(origin)) return cb(null, true);
    return cb(new Error('CORS blocked'));
  },
}));

const apiLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false });
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many login attempts — wait 15 minutes' } });
const writeLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
app.use('/api', apiLimit);

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Health ----------
app.get('/api/health', (req, res) => res.json({
  ok: true, service: 'law-market-backend', db: db.mode,
  adminConfigured: auth.adminConfigured(), encryptionConfigured: hasKey(),
}));

// ---------- Admin auth ----------
app.post('/api/admin/login', loginLimit, wrap(async (req, res) => {
  const { email, code } = req.body || {};
  if (!auth.adminConfigured()) return res.status(503).json({ error: 'Admin login not configured on server' });
  const ok = await auth.verifyAdmin(str(email, 120), str(code, 10));
  if (!ok) return res.status(401).json({ error: 'Wrong email or code' });
  return res.json({ token: auth.issueToken(), email: auth.ADMIN_EMAIL, role: 'admin' });
}));

app.get('/api/admin/me', auth.requireAdmin, (req, res) => res.json({ email: req.admin.sub, role: 'admin' }));
app.get('/api/admin/stats', auth.requireAdmin, wrap(async (req, res) => res.json(await db.stats())));

// ---------- Lawyers ----------
const publicLawyer = l => {
  const { licence_no, ...rest } = l || {};
  return rest; // licence number never exposed publicly
};

app.get('/api/lawyers', wrap(async (req, res) => {
  const rows = await db.listLawyers({
    country: str(req.query.country, 60) || undefined,
    city: str(req.query.city, 60) || undefined,
    specialization: str(req.query.specialization, 60) || undefined,
    language: str(req.query.language, 60) || undefined,
    status: 'verified', // public directory: verified lawyers only
  });
  res.json({ lawyers: rows.map(publicLawyer) });
}));

app.get('/api/lawyers/:id', wrap(async (req, res) => {
  const l = await db.getLawyer(req.params.id);
  if (!l || l.verification_status !== 'verified') return res.status(404).json({ error: 'Lawyer not found' });
  const reviews = await db.listReviews(l.id, true);
  res.json({ lawyer: publicLawyer(l), reviews });
}));

app.post('/api/lawyers/register', writeLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const d = {
    full_name: str(b.full_name, 120), email: str(b.email, 160).toLowerCase(),
    phone: str(b.phone, 40) || null, whatsapp: str(b.whatsapp, 40) || null,
    country: str(b.country, 60), city: str(b.city, 60),
    area: str(b.area, 120) || null, courts: str(b.courts, 200) || null,
    specializations: strArray(b.specializations), languages: strArray(b.languages),
    experience_years: num(b.experience_years, 0, 80) ?? 0,
    cases_solved: num(b.cases_solved, 0, 100000) ?? 0,
    consult_fee: num(b.consult_fee), case_fee: num(b.case_fee),
    currency: str(b.currency, 8).toUpperCase() || 'PKR',
    bar_council: str(b.bar_council, 160) || null, licence_no: str(b.licence_no, 80) || null,
  };
  if (!d.full_name || !isEmail(d.email) || !d.country || !d.city) {
    return bad(res, 'full_name, valid email, country and city are required');
  }
  try {
    const row = await db.createLawyer(d);
    return res.status(201).json({ lawyer: publicLawyer(row), message: 'Registration received — verification pending' });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'This email is already registered' });
    throw e;
  }
}));

// Admin lawyer management
app.get('/api/admin/lawyers', auth.requireAdmin, wrap(async (req, res) => {
  const rows = await db.listLawyers({ status: str(req.query.status, 30) || undefined, includeInactive: true });
  res.json({ lawyers: rows });
}));
app.patch('/api/admin/lawyers/:id', auth.requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.verification_status !== undefined) patch.verification_status = oneOf(b.verification_status, ['pending','under_review','verified','rejected'], undefined);
  if (b.is_featured !== undefined) patch.is_featured = !!b.is_featured;
  if (b.is_active !== undefined) patch.is_active = !!b.is_active;
  const row = await db.updateLawyer(req.params.id, patch);
  if (!row) return res.status(404).json({ error: 'Lawyer not found' });
  res.json({ lawyer: row });
}));
app.delete('/api/admin/lawyers/:id', auth.requireAdmin, wrap(async (req, res) => {
  const ok = await db.deleteLawyer(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Lawyer not found' });
  res.json({ deleted: true });
}));

// ---------- Cases ----------
app.post('/api/cases', writeLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const d = {
    client_name: str(b.client_name, 120), client_email: str(b.client_email, 160).toLowerCase() || null,
    client_phone: str(b.client_phone, 40) || null,
    country: str(b.country, 60), city: str(b.city, 60),
    case_type: str(b.case_type, 80), title: str(b.title, 200),
    description: str(b.description, 4000) || null,
    urgency: oneOf(b.urgency, ['low','normal','high','urgent'], 'normal'),
  };
  if (!d.client_name || !d.country || !d.city || !d.case_type || !d.title) {
    return bad(res, 'client_name, country, city, case_type and title are required');
  }
  if (d.client_email && !isEmail(d.client_email)) return bad(res, 'Invalid client_email');
  const row = await db.createCase(d);
  // Match count: verified lawyers in same city + specialization (no contact details leaked)
  const matches = await db.listLawyers({ country: d.country, city: d.city, specialization: d.case_type, status: 'verified' });
  res.status(201).json({ case: row, matching_verified_lawyers: matches.length });
}));

app.get('/api/admin/cases', auth.requireAdmin, wrap(async (req, res) => {
  res.json({ cases: await db.listCases({ status: str(req.query.status, 30) || undefined }) });
}));
app.patch('/api/admin/cases/:id', auth.requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.status !== undefined) patch.status = oneOf(b.status, ['posted','matched','hired','filing','hearings','closed','cancelled'], undefined);
  if (b.assigned_lawyer_id !== undefined) patch.assigned_lawyer_id = b.assigned_lawyer_id || null;
  if (b.urgency !== undefined) patch.urgency = oneOf(b.urgency, ['low','normal','high','urgent'], undefined);
  const row = await db.updateCase(req.params.id, patch);
  if (!row) return res.status(404).json({ error: 'Case not found' });
  res.json({ case: row });
}));

app.delete('/api/admin/cases/:id', auth.requireAdmin, wrap(async (req, res) => {
  const ok = await db.deleteCase(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Case not found' });
  res.json({ deleted: true });
}));

// ---------- Reviews ----------
app.post('/api/reviews', writeLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const lawyer = await db.getLawyer(str(b.lawyer_id, 60));
  if (!lawyer) return bad(res, 'lawyer_id not found');
  const rating = num(b.rating, 1, 5);
  if (!str(b.client_name, 120) || rating === null || !Number.isInteger(rating)) {
    return bad(res, 'client_name and integer rating 1-5 are required');
  }
  const row = await db.createReview({ lawyer_id: lawyer.id, client_name: str(b.client_name, 120), rating, comment: str(b.comment, 1000) || null });
  res.status(201).json({ review: row, message: 'Review submitted — visible after admin approval' });
}));
app.get('/api/admin/reviews', auth.requireAdmin, wrap(async (req, res) => {
  res.json({ reviews: await db.listAllReviews() });
}));
app.delete('/api/admin/reviews/:id', auth.requireAdmin, wrap(async (req, res) => {
  const ok = await db.deleteReview(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Review not found' });
  res.json({ deleted: true });
}));
app.post('/api/admin/reviews/:id/approve', auth.requireAdmin, wrap(async (req, res) => {
  const row = await db.approveReview(req.params.id);
  if (!row) return res.status(404).json({ error: 'Review not found' });
  res.json({ review: row });
}));

// ---------- Appointments ----------
app.post('/api/appointments', writeLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const when = new Date(b.scheduled_at);
  if (!str(b.client_name, 120) || Number.isNaN(when.getTime()) || when < new Date()) {
    return bad(res, 'client_name and a future scheduled_at are required');
  }
  const row = await db.createAppointment({
    lawyer_id: str(b.lawyer_id, 60) || null, client_name: str(b.client_name, 120),
    client_phone: str(b.client_phone, 40) || null, client_email: str(b.client_email, 160).toLowerCase() || null,
    mode: oneOf(b.mode, ['in_person','video','phone'], 'in_person'),
    scheduled_at: when.toISOString(), notes: str(b.notes, 1000) || null,
  });
  res.status(201).json({ appointment: row });
}));
app.get('/api/admin/appointments', auth.requireAdmin, wrap(async (req, res) => {
  res.json({ appointments: await db.listAppointments() });
}));
app.patch('/api/admin/appointments/:id', auth.requireAdmin, wrap(async (req, res) => {
  const patch = {};
  if (req.body?.status !== undefined) patch.status = oneOf(req.body.status, ['requested','confirmed','completed','cancelled','no_show'], undefined);
  const row = await db.updateAppointment(req.params.id, patch);
  if (!row) return res.status(404).json({ error: 'Appointment not found' });
  res.json({ appointment: row });
}));

// ---------- Settings (admin only; payout encrypted at rest) ----------
app.get('/api/admin/settings', auth.requireAdmin, wrap(async (req, res) => {
  const s = await db.getSettings();
  let payout = null; try { payout = decryptJSON(s && s.payout_encrypted); } catch (e) { payout = null; }
  res.json({
    commission_pct: Number((s && s.commission_pct) ?? 12.5),
    adsense_publisher_id: (s && s.adsense_publisher_id) || null,
    payout: payout ? { ...payout, iban: payout.iban ? '••••' + String(payout.iban).slice(-4) : null } : null,
    payout_configured: !!(s && s.payout_encrypted),
    encryption_configured: hasKey(),
  });
}));

app.put('/api/admin/settings', auth.requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.commission_pct !== undefined) {
    const c = num(b.commission_pct, 0, 50);
    if (c === null) return bad(res, 'commission_pct must be 0-50');
    patch.commission_pct = c;
  }
  if (b.adsense_publisher_id !== undefined) {
    const id = str(b.adsense_publisher_id, 40);
    if (id && !/^ca-pub-\d{10,}$/.test(id)) return bad(res, 'AdSense ID format: ca-pub-XXXXXXXXXXXXXXXX');
    patch.adsense_publisher_id = id || null;
  }
  if (b.payout !== undefined) {
    if (!hasKey()) return res.status(503).json({ error: 'SETTINGS_ENCRYPTION_KEY not configured on server' });
    const p = b.payout || {};
    const payout = {
      bank_name: str(p.bank_name, 120), account_title: str(p.account_title, 160),
      iban: str(p.iban, 40).replace(/\s/g, ''), payoneer_email: str(p.payoneer_email, 160).toLowerCase(),
      easypaisa: str(p.easypaisa, 40), jazzcash: str(p.jazzcash, 40),
    };
    patch.payout_encrypted = encryptJSON(payout); // AES-256-GCM; plaintext never stored
  }
  const s = await db.updateSettings(patch);
  res.json({ saved: true, commission_pct: Number((s && s.commission_pct) ?? 12.5), adsense_publisher_id: (s && s.adsense_publisher_id) || null, payout_configured: !!(s && s.payout_encrypted) });
}));

// Public, safe subset for frontend (commission + AdSense for ad slots)
app.get('/api/public-settings', wrap(async (req, res) => {
  const s = await db.getSettings();
  res.json({ commission_pct: Number((s && s.commission_pct) ?? 12.5), adsense_publisher_id: (s && s.adsense_publisher_id) || null });
}));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[law-market]', err.message);
  res.status(err.message === 'CORS blocked' ? 403 : 500).json({ error: err.message === 'CORS blocked' ? 'Origin not allowed' : 'Server error' });
});

module.exports = app;
