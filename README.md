# BTA-SPOT — Black Thorne Academy Lost & Found (Cloudflare Workers)

BTA-SPOT is a campus Lost and Found web application for **Black Thorne Academy**, built to run 100% natively on **Cloudflare Workers + Workers Static Assets + D1 + Workers AI** (with optional **R2** object storage).

## Architecture

- **Frontend (`public/`)** — Served globally via Cloudflare Workers Static Assets with strict Content Security Policy and security headers.
- **Backend (`src/`)** — TypeScript Cloudflare Worker handling Student Portal and Staff Desk operations, role-based access control (`super_admin`, `admin`, `ac_reviewer`), CSRF protection, same-origin checks, and rate limiting.
- **Database (`migrations/`)** — Cloudflare D1 (SQLite) storing items, lost reports, ownership claims, evidence, notifications, sessions, and lossless image chunks (automatically uses Cloudflare R2 when a `BUCKET` binding is added).
- **Semantic Matching** — Powered by Cloudflare Workers AI (`@cf/baai/bge-m3`, 1,024-dim multilingual embeddings) with D1 embedding caching.

## Security Highlights

- No secrets, credentials, API keys, default passwords, or uploaded user media are committed to this repository.
- Server-side sessions stored in D1 with `HttpOnly`, `SameSite=Strict`, and `Secure` (`__Host-` prefix over HTTPS) cookies, rotated on login and logout.
- Passwords hashed with Web Crypto `PBKDF2-SHA256` (100,000 iterations) and verified in constant time.
- Optional `ADMIN_ALLOWED_IPS` Worker secret to restrict Staff Desk access to campus IP addresses (or layer Cloudflare Zero Trust Access in front of `/api/admin/*`).
- Student ID photos are permanently purged from storage upon registration approval/rejection and claim decisions.

## Prerequisites

- **Node.js 22.18+**
- **Cloudflare CLI (`cf`)**: `npm install --global cf`

## Setup & Deployment

### 1. Install Dependencies

```bash
npm install
```

### 2. Run Local Verification & Build

```bash
npm run typecheck
npm test
npm run build
```

### 3. Apply D1 Schema & Required Lookup Data

Create a D1 database (or use an existing one in `cloudflare.config.ts`) and apply `migrations/0001_initial.sql` and `migrations/0002_seed_lookups.sql`.

### 4. Create Your Initial Super Administrator

Generate a PBKDF2-SHA256 password hash locally and insert your first `super_admin` record into D1:

```bash
node -e '
const crypto = require("crypto");
const pass = "REPLACE_WITH_STRONG_PASSWORD";
const salt = crypto.randomBytes(16);
const derived = crypto.pbkdf2Sync(pass, salt, 100000, 32, "sha256");
console.log(["pbkdf2_sha256", "100000", salt.toString("base64"), derived.toString("base64")].join("$"));
'
```

```sql
INSERT INTO admins (name, password, role)
VALUES ('Super Administrator', '<hash-from-above>', 'super_admin');
```

### 5. Deploy to Cloudflare

```bash
cf auth login
cf deploy
```

### Optional Worker Secrets

Set optional notification or IP-restriction secrets via Cloudflare secrets (never commit them):

- `ADMIN_ALLOWED_IPS` — comma-separated list of IPs permitted to access Staff Desk endpoints
- `EMAILJS_SERVICE_ID`, `EMAILJS_TEMPLATE_ID`, `EMAILJS_PUBLIC_KEY`, `EMAILJS_BASE_URL`
- `TEXTBEE_API_KEY`, `TEXTBEE_BASE_URL`
