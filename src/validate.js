'use strict';
// Small input validation helpers (no extra dependency).
const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v || '');
const strArray = (v, maxItems = 20, maxLen = 60) =>
  Array.isArray(v) ? v.filter(x => typeof x === 'string').map(x => x.trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems) : [];
const num = (v, min = 0, max = 1e9) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);

function bad(res, msg) { return res.status(400).json({ error: msg }); }

module.exports = { str, isEmail, strArray, num, oneOf, bad };
