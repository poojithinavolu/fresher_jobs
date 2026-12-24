# Quantum Learnings Portal — Architecture & Latest State

**Live URL:** `https://quantum-hr-jobs.pages.dev` (Cloudflare Pages project: `quantum-hr-jobs`)

## 1. File Map (`d:\freelance\case study\hr_portal\`)
- `web/index.html` — 4-role SPA shell (`#loginView`, `#studentView`, `#facultyView`, `#hrView`, `#adminView`) + `#assessmentModal`.
- `web/styles.css` — Sidebar + topbar layout with 4 role themes (`theme-student`, `theme-faculty`, `theme-hr`, `theme-admin`) and glassmorphic job cards.
- `web/app.js` — Client router (hash-based `#/role/tab` + `hashchange`), role dashboards, attendance checkboxes, Excel `.xlsx` export, proof upload, and assessment modal.
- `web/functions/api/[[path]].js` — Cloudflare Pages Function API (Auth, Admin, Faculty, HR Scraper Dispatch/Status/Cancel, Student LMS, Profile Update, Edge Caching, Cloudflare D1 + async Google Sheets mirror).
- `web/wrangler.toml` — Binds Cloudflare D1 database `DB` (`quantum-portal-db`, ID `3ee918ad-b80e-4bd2-8111-83dd2468a2bb`).
- `web/schema.sql` — 9 indexed SQLite tables (`students`, `faculty`, `batches`, `topics`, `attendance`, `assessments`, `assessment_results`, `student_applications`, `portal_config`).
- `test_e2e_portal.py` — Full multi-user E2E test suite verifying Admin, 2 Faculty accounts, 2 Batches, Students, Attendance, Central Repo MCQ generation + Brevo email, Student Assessments, Profile Edit, My Applications, Faculty Marks, and HR.

## 2. Database & High-Concurrency Architecture
- **Cloudflare D1 (`quantum-portal-db`) + Cloudflare Edge Cache (`caches.default`, 60s TTL on `/api/jobs`)**: High-concurrency student logins, registrations, profile updates, topic assessments, score submissions, applications (`track-apply` / `upload-proof`), and Faculty marks run on D1 in milliseconds and mirror asynchronously to Google Sheets via `context.waitUntil(...)`.
- **1-Flag Revert:** Setting Cloudflare Pages secret `USE_D1=false` immediately reverts all routes to Google-Sheets-only mode without code changes.
- **Sheets Connected:**
  - Main Student & LMS Sheet: `1TT9getlFeLyieEC2Adp4-6TgJuJRb3KrYgthP9jFdas` (`Sheet1`, `PortalConfig`, `Batches`, `Faculty`, `Topics`, `Attendance`, `Assessments`, `AssessmentResults`, `StudentApplications`)
  - Central MCQ Repository: `1vorhN7QsDVYRjDGTO95IGXgNuxc3eCweUj7xBQRe60g`

## 3. Roles & Key Features
- **Student (`#/student/*`):** `Dashboard`, `Job Board`, `Topic Assessments`, `My Applications`, `My Profile` (editable via `POST /api/student/profile`).
- **Faculty (`#/faculty/*`):** `Dashboard`, `Mark Attendance` (checkboxes default unchecked = Absent, Select All Present checkbox), `Topics & Auto-Test` ("Mark Covered & Send Test" pulls 15–20 MCQs from Central Repo and emails batch students via Brevo), `Student Marks`.
- **HR (`#/hr/*`):** `Run Scraper` (`locations`, `lookback_hours`, `results_limit`, `with_interview_docs`), `Scrape Runs` (live polling + Cancel button), `Jobs & HR Contacts` (with HR email/phone + formatted `.xlsx` export).
- **Admin (`#/admin/*`):** `Overview`, `Donors & Topics`, `Batches & Students` (batch creation + bulk CSV student upload + relational counts), `Faculty Directory`, `Portal Settings`.
- **Default Passcodes (fallback if env secrets unset):** Admin `QuantumAdmin@2026`, Faculty `QuantumFaculty@2026` (plus individual Faculty email/password logins).
