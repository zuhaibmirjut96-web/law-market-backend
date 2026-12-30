# Law Market — Backend API

Secure backend for Law Market (https://law-market.vercel.app/). Express + Neon Postgres,
with an in-memory fallback for local testing. **No real secrets in code** — admin code,
JWT secret, DB URL and encryption key come only from environment variables.

## Security design
- **Admin auth:** fixed admin email `zuhaibmirjut1@gmail.com` + 6-digit code checked
  against a **bcrypt hash** (`ADMIN_CODE_HASH`); success returns a **JWT** session (12h).
  Login rate-limited to 10 attempts / 15 min.
- **Helmet** headers, **CORS** allow-list, global + write **rate limits**, 100kb body cap.
- **Input validation** on every route; lawyer licence numbers never exposed publicly.
- **Payout settings encrypted at rest** with AES-256-GCM (`SETTINGS_ENCRYPTION_KEY`);
  IBAN is only ever returned masked (`••••7890`). Plaintext bank details are never stored.
- Public directory shows **verified lawyers only**; reviews visible only after admin approval.

## API
| Method | Route | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | – | status, db mode, config flags |
| POST | `/api/admin/login` | – | `{email, code}` → JWT |
| GET | `/api/admin/me` · `/api/admin/stats` | admin | session + counts |
| GET | `/api/lawyers?country&city&specialization&language` | – | verified directory |
| GET | `/api/lawyers/:id` | – | profile + approved reviews |
| POST | `/api/lawyers/register` | – | lawyer registration (status: pending) |
| GET/PATCH/DELETE | `/api/admin/lawyers[/:id]` | admin | verify/feature/remove lawyers |
| POST | `/api/cases` | – | post case, returns matching verified count |
| GET/PATCH | `/api/admin/cases[/:id]` | admin | manage/assign cases |
| POST | `/api/reviews` | – | submit review (pending approval) |
| POST | `/api/admin/reviews/:id/approve` | admin | approve review |
| POST | `/api/appointments` | – | book appointment (in_person/video/phone) |
| GET/PATCH | `/api/admin/appointments[/:id]` | admin | manage appointments |
| GET/PUT | `/api/admin/settings` | admin | commission %, AdSense ID, encrypted payout |
| GET | `/api/public-settings` | – | commission + AdSense ID only |

## Local test (no database needed)
```bash
npm install
npm test          # 22 smoke checks, in-memory DB, test-only code
ADMIN_CODE=123456 JWT_SECRET=dev-secret npm start   # http://localhost:4000/api/health
```

## Deploy: Neon + Vercel (free tiers)
1. **Neon:** create a NEW project (never reuse AI Realtor's DB), copy the connection
   string, run `schema.sql` in the Neon SQL editor.
2. **Generate secrets locally:**
   ```bash
   ADMIN_CODE=<admin-6-digit-code> npm run hash-admin-code   # → ADMIN_CODE_HASH
   openssl rand -hex 32   # → JWT_SECRET
   openssl rand -hex 32   # → SETTINGS_ENCRYPTION_KEY
   ```
3. **GitHub:** push this `backend/` folder to a repo (e.g. `law-market-backend`)
   under the owner's account. `.env` is git-ignored — never commit it.
4. **Vercel:** import the repo, framework "Other". Set env vars from `.env.example`:
   `DATABASE_URL`, `ADMIN_CODE_HASH`, `JWT_SECRET`, `SETTINGS_ENCRYPTION_KEY`,
   `CORS_ORIGINS=https://law-market.vercel.app`, `NODE_ENV=production`.
   Do **not** set plain `ADMIN_CODE` in production.
5. **Verify:** open `https://<api-project>.vercel.app/api/health` →
   `{"ok":true,"db":"postgres","adminConfigured":true,"encryptionConfigured":true}`.
6. **Frontend:** point Law Market admin/forms at the API base URL; store JWT in
   sessionStorage and send `Authorization: Bearer <token>` for admin calls.

## Owner-only steps (cannot be done by the agent)
- Choosing/entering the admin code hash, JWT secret and encryption key in Vercel env.
- Creating the Neon project and Vercel project under the owner's accounts.
- AdSense account + bank/Payoneer payout details (entered via admin settings only,
  never in chat).

## Honest status
Built and smoke-tested locally (22/22). Not deployed. Real payments/escrow, email/SMS
reminders, file-vault uploads and video calls still need provider integrations —
this API covers auth, directory, cases, reviews, appointments and settings.
