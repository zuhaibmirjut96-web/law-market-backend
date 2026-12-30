'use strict';
// Usage: ADMIN_CODE=123456 npm run hash-admin-code
// Prints a bcrypt hash to put in ADMIN_CODE_HASH (Vercel env). Never commit the code.
const bcrypt = require('bcryptjs');
const code = process.env.ADMIN_CODE || process.argv[2];
if (!code || !/^\d{6}$/.test(code)) {
  console.error('Provide a 6-digit code: ADMIN_CODE=123456 npm run hash-admin-code');
  process.exit(1);
}
console.log(bcrypt.hashSync(code, 12));
