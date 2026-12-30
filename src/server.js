'use strict';
const app = require('./app');
const db = require('./db');

const port = Number(process.env.PORT || 4000);
if (require.main === module) {
  app.listen(port, () => console.log(`[law-market] API on :${port} (db=${db.mode})`));
}
module.exports = app; // Vercel serverless entry
