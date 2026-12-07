# BTA-SPOT — Black Thorne Academy Lost & Found Portal

BTA-SPOT is a campus Lost and Found web application for **Black Thorne Academy** built with PHP, PostgreSQL, vanilla JavaScript, and a local Python semantic matching service.

## Features

- **Student Portal** — Browse turned-in campus items, report lost belongings, view AI-assisted potential matches, submit ownership claims with photo evidence, and track claim status and notifications.
- **Staff Desk** — Manage found-item inventory, review student registrations, verify ownership claims with full-resolution evidence inspection, record optional rejection reasons, and manage staff roles (`super_admin`, `admin`, `ac_reviewer`).
- **Semantic Matching** — Scores similarity between lost reports and turned-in items using `intfloat/multilingual-e5-small`.

## Security Highlights

- Separation of least-privilege PostgreSQL roles between student and staff operations.
- Staff backend access restricted to localhost, private LAN subnets, or explicitly configured `ADMIN_ALLOWED_IPS`.
- Strict HTTP security headers, Content Security Policy, `HttpOnly` / `SameSite=Strict` sessions, CSRF validation, same-origin checks, and login/auth rate limiting.
- Uploaded student IDs, claim photos, and evidence images stored outside the public web root and served only through authenticated ownership/role checks.
- No secrets, credentials, or uploaded user media are committed to this repository.

## Prerequisites

- **PHP 8.1+** with `pdo_pgsql`, `curl`, `gd`, and `fileinfo` extensions enabled
- **PostgreSQL 14+**
- **Python 3.10+** (for the semantic matching service)

## Setup

### 1. Create the Database & Roles

Create a PostgreSQL database (for example, `bta_spot_db`), then run the SQL scripts in order:

1. `sql/lostandfounddb_script.sql` — creates tables, constraints, indexes, and helper functions.
2. `sql/lostandfounddb_necessary_data_script.sql` — seeds required categories and campus locations.
3. `sql/lostandfounddb_role_creation_sample_script.sql` — update the two placeholder passwords before executing to create least-privilege application roles.

### 2. Create Your Initial Super Administrator

No default administrator passwords are included in the repository. Generate a strong password hash locally with PHP and insert your first `super_admin` record into `admins`:

```bash
php -r "echo password_hash('REPLACE_WITH_STRONG_PASSWORD', PASSWORD_BCRYPT, ['cost' => 12]), PHP_EOL;"
```

```sql
INSERT INTO admins (name, password, role)
VALUES ('Your Admin Name', '<bcrypt-hash-from-above>', 'super_admin');
```

### 3. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your PostgreSQL credentials (and optional EmailJS / TextBee notification settings):

```bash
cp .env.example .env
```

Keep `.env` strictly on the host machine and never commit it to version control.

### 4. Start the Semantic Matching Service

```bash
cd semantic_service
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
python main.py
```

The matching service binds to `127.0.0.1:8100` by default.

### 5. Run the Web Application

On Windows, run `run.bat`, or start PHP's built-in router from the project root:

```bash
php -d upload_max_filesize=10M -d post_max_size=32M -d max_file_uploads=20 -S 127.0.0.1:8000 -t public public/router.php
```

Open `http://127.0.0.1:8000/` in your browser. For production deployments, point your web server's document root to `public/` behind HTTPS so `src/`, `sql/`, `storage/`, and `.env` remain completely outside the web root.
