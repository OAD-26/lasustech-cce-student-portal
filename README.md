# LASUSTECH CCE Student Portal

**Civil & Construction Engineering Department — 100 Level**

> **Important Notice:** This is a student-run departmental academic portal for 100-level Civil & Construction Engineering students at Lagos State University of Science and Technology (LASUSTECH). It is not an official university website.

---

## 1. What Is Included in Phase 1

- **Public Departmental Homepage**: Responsive mobile-first landing page with department overview, latest public announcements, support desk details, and links to student activation, student login, and administrator sign-in.
- **Database Schema & Security Rules**: Complete PostgreSQL schema (`supabase/migrations/001_initial_schema.sql`) with Row Level Security (RLS) enabled on every table.
- **Live Supabase Setup Checker**: Built-in **Setup Checklist** screen inside the web app that verifies your environment secrets, checks whether database tables exist, and lets you copy the SQL migration script.
- **Secure Administrator Authentication**: Rate-limited backend sign-in powered by Supabase Auth, server-verified sessions, first-administrator one-time bootstrap, and a protected Administrator Console displaying live statistics and audit logs.

---

## 2. How to Connect Supabase (Step-by-Step for Beginners)

1. Go to [supabase.com](https://supabase.com), create a free account, and click **New Project**.
2. Give your project a name (for example `lasustech-cce-portal`), choose a strong database password, and select a nearby region. Wait 1–2 minutes for the database to finish starting.
3. Inside your Supabase project, click **Project Settings** (the gear icon at the bottom left) → **API Keys**.
4. Copy these three values:
   - **Project URL** → save as `SUPABASE_URL`
   - **Publishable key** (or legacy `anon` public key) → save as `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`)
   - **Secret key** (or legacy `service_role` key — keep this strictly private!) → save as `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`)

---

## 3. How to Configure Environment Variables

Add these environment variables in your **Secrets** panel (in AI Studio Settings → Secrets or Replit Secrets) or in a local `.env` file (never upload `.env` to GitHub):

- `SUPABASE_URL` — Your Supabase Project URL
- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) — Your Supabase publishable/anon key
- `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) — Your Supabase private secret key (server-only)
- `CODE_PEPPER` — Any long random secret phrase (used on the server to hash activation codes)
- `ADMIN_BOOTSTRAP_KEY` — Optional secret phrase protecting creation of the very first administrator account
- `ADMIN_ACTIVATION_CODE` — Optional server-side administrator activation code override (separate from `ADMIN_BOOTSTRAP_KEY`)
- `PORTAL_AUTH_DOMAIN` — Default: `portal.lasustech-cce.local` (hostname only, never a full URL)

See `.env.example` for the exact variable names.

---

## 4. How to Create Database Tables

1. Open your Supabase Dashboard → **SQL Editor** → **New Query**.
2. Open the file `supabase/migrations/001_initial_schema.sql` (or click **Copy SQL Migration** inside the app's **Setup Checklist** page). *(If you already ran `001` earlier, also run `002_activation_code_enhancements.sql` and `003_matric_and_admin_auth.sql`.)*
3. Paste the SQL into the Supabase editor and click **Run**.
4. Return to the portal's **Setup Checklist** page and click **Test Connection** to verify that all tables are ready.

---

## 5. How to Create and Sign Into the First Administrator

1. Once your Supabase connection and tables show green checkmarks on the **Setup Checklist** page, **Step 3** unlocks automatically.
2. Enter your **Administrator Username**, **12-digit Matriculation Number** (`260403010001`), **First Name**, **Surname**, and private **Administrator Activation Code**.
3. Click **Create First Administrator**. This assigns the `admin` role securely in PostgreSQL and permanently locks the one-time setup form.
4. Go to **Administrator Login** and sign in with all four fields (Username, 12-digit Matriculation Number, Surname, and Administrator Activation Code).

---

## 6. Student Matriculation Numbers & Verification

- **Format:** All Civil & Construction Engineering matriculation numbers are 12 digits starting with `260403010` (for example `260403010002`, `260403010003`). `260403010001` is reserved for Administration.
- **Pre-Upload Required:** Students cannot register freely. The administrator adds or CSV-imports student records first, approves class dues, and issues a single-use `CCE-XXXX-XXX` activation code.
- **Student Verification:** Students enter their 12-digit matriculation number and surname (case-insensitive), verify their `CCE-XXXX-XXX` activation code, create a private password, and then sign in.

---

## 6. How to Run Locally or on Replit

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server (runs Express backend + React Vite frontend on port 3000):
   ```bash
   npm run dev
   ```
3. Build for production:
   ```bash
   npm run build
   npm start
   ```

---

## 7. How to Back Up Your Database

1. Open your Supabase Dashboard → **Database** → **Backups** to download scheduled snapshots or enable Point-in-Time Recovery.
2. You can also export individual tables (like `students` and `payments`) as CSV files directly from the Supabase **Table Editor**.

---

## 8. Development Roadmap

- **Phase 1 (Complete):** Project setup, responsive homepage, Supabase connection, PostgreSQL schema + RLS, and secure administrator authentication.
- **Phase 2:** Student CSV import with preview & duplicate detection, manual class dues approval (₦500 default), hashed single-use activation codes, student activation & login, and admin-assisted password recovery.
- **Phase 3:** Student personalized dashboard, internal announcements with read receipts, and lecture/practical timetables.
- **Phase 4:** Protected course materials library (CEE 101, PHY 107, COS 101, MTH 101), past questions, and departmental media centre with signed storage URLs.
- **Phase 5:** End-to-end security verification, mobile polish, and deployment readiness.
