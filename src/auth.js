'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const ADMIN_EMAIL = 'zuhaibmirjut1@gmail.com';

// Admin code: preferred ADMIN_CODE_HASH (bcrypt). Dev fallback ADMIN_CODE (plain,
// hashed in memory at boot — never stored). No code is hard-coded in source.
let codeHash = process.env.ADMIN_CODE_HASH || null;
if (!codeHash && process.env.ADMIN_CODE) {
  codeHash = bcrypt.hashSync(process.env.ADMIN_CODE, 12);
  if (process.env.NODE_ENV === 'production') {
    console.warn('[law-market] WARNING: ADMIN_CODE plain env in production — switch to ADMIN_CODE_HASH.');
  }
}

function adminConfigured() { return !!codeHash; }

async function verifyAdmin(email, code) {
  if (!codeHash) return false;
  if (String(email || '').trim().toLowerCase() !== ADMIN_EMAIL) return false;
  if (!/^\d{6}$/.test(String(code || ''))) return false;
  return bcrypt.compare(String(code), codeHash);
}

function issueToken() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET not set');
  return jwt.sign({ sub: ADMIN_EMAIL, role: 'admin' }, secret, { expiresIn: process.env.JWT_EXPIRES_IN || '12h' });
}

function requireAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Admin login required' });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (payload.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Session expired or invalid — login again' });
  }
}

module.exports = { ADMIN_EMAIL, adminConfigured, verifyAdmin, issueToken, requireAdmin };
