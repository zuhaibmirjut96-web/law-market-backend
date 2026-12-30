'use strict';
const crypto = require('crypto');

// AES-256-GCM encryption for payout settings at rest.
// Key: SETTINGS_ENCRYPTION_KEY = 64 hex chars (32 bytes).
function getKey() {
  const hex = process.env.SETTINGS_ENCRYPTION_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

function encryptJSON(obj) {
  const key = getKey();
  if (!key) throw new Error('SETTINGS_ENCRYPTION_KEY not set (64 hex chars required)');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

function decryptJSON(payload) {
  const key = getKey();
  if (!key || !payload) return null;
  try {
    const [ivB, tagB, dataB] = payload.split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]);
    return JSON.parse(dec.toString('utf8'));
  } catch {
    return null;
  }
}

module.exports = { encryptJSON, decryptJSON, hasKey: () => !!getKey() };
