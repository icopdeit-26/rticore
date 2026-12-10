# RTICORE — Hostinger Business Web Hosting Production Cutover Runbook

Dokumen ini adalah panduan eksekusi end-to-end bagi operator berwenang untuk membawa RTICORE dari status `HOLD` menjadi **100% live produksi di Hostinger Business Web Hosting (Node.js 22 + External Neon PostgreSQL 18 + Native Business IAM TOTP + OpenAI-only)**.

> **Prinsip Fail-Closed:** Jangan pernah meng-commit kredensial, menyisipkan receipt migrasi secara manual, memakai `rticore_app` untuk DDL, menonaktifkan `sslmode=verify-full`, atau mengaktifkan feature flag Finance/FlexGuard/Catalog/Portal sebelum UAT terautentikasi dan sign-off selesai.

---

## Ringkasan Baseline Terverifikasi (Codebase)
- **Target Runtime:** Hostinger Business Web Hosting, Node.js 22, Next.js 16 (`npm run build` → `scripts/build-hostinger.mjs`, `npm start` → `scripts/start-hostinger.mjs`).
- **Database Target:** Neon PostgreSQL 18 (`sslmode=verify-full`), baseline produksi saat ini 189 tabel (`0053–0071` + CAMS `0053–0055` + 1 tabel postal produksi yang wajib dipertahankan).
- **Manifest Migrasi Terverifikasi:** **43/43 file** (`deployment/hostinger/migrations/0053–0093` + `sql/native-postgres/0053–0056`) sudah terbukti idempotent saat di-replay penuh di atas baseline 189 tabel sambil mempertahankan tabel postal produksi dan menghasilkan **0 gap** pada `checkNativeCompletion` & `checkSchemaInventory`.
- **Disposisi RLS Residual:** Seluruh **82 tabel** residual dari `v259` sudah terklasifikasi 100% di `deployment/hostinger/rls-residual-disposition.json` (0 unclassified).

---

## Fase 0 — Verifikasi Lokal Codebase (Sebelum Sentuh Produksi)

Jalankan pada workstation operator dengan checkout exact commit SHA yang akan dirilis:

```bash
npm ci
npm run hostinger:cutover:check
npm run hostinger:cutover:plan
npm run test:hostinger-cutover
npm run build
npm run typecheck
```

Catat exact commit SHA rilis:
```bash
export RELEASE_SHA="$(git rev-parse HEAD)"
```

---

## Fase 1 — Independent Encrypted Backup & Restore Verification (Wajib)

1. Buat backup terenkripsi independen dari Neon PostgreSQL 18 produksi menggunakan `scripts/native-independent-encrypted-backup.sh` ke penyimpanan eksternal terpisah (jangan andalkan kuota snapshot Neon).
2. Restore backup tersebut ke database isolasi sementara, verifikasi parity tabel/sequence/row digest, dan catat SHA-256 arsip terenkripsi:
   ```bash
   export RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256="<64-hex-sha256-arsip-backup>"
   ```
3. (Opsional, disarankan) Jalankan audit katalog read-only pra-cutover untuk membandingkan produksi vs rehearsal:
   ```bash
   node scripts/native-cutover-reconciliation.mjs > private-cutover-pre-audit.json
   ```

---

## Fase 2 — Migrasi Neon PostgreSQL 18 Produksi (43/43 Ledger Terverifikasi)

> Gunakan koneksi **migration owner** (mis. `neondb_owner`, BUKAN `rticore_app`) dengan `sslmode=verify-full`.

1. Bootstrap skema kontrol ledger produksi (hanya membuat tabel kontrol, tidak menulis receipt apa pun):
   ```bash
   psql "$RTICORE_PRODUCTION_MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f deployment/hostinger/native-production-ledger-bootstrap.sql
   ```
2. Masukkan 1 baris target marker produksi yang mengikat branch ID + SHA-256 backup terverifikasi:
   ```sql
   INSERT INTO rticore_migration_control.target (branch_id, scope, backup_archive_sha256, approved_by)
   VALUES ('<br-prod-branch-id>', 'approved_production_cutover', '<64-hex-backup-sha256>', '<operator-email>');
   ```
3. Set environment terproteksi dan jalankan replay penuh 43/43 migrasi secara berurutan & atomik:
   ```bash
   export RTICORE_NATIVE_MIGRATION_SCOPE="approved_production_cutover"
   export RTICORE_PRODUCTION_BRANCH_ID="<br-prod-branch-id>"
   export RTICORE_PRODUCTION_EXPECTED_HOST="<prod-neon-host>"
   export RTICORE_PRODUCTION_EXPECTED_DATABASE="<prod-db-name>"
   export RTICORE_PRODUCTION_EXPECTED_MIGRATION_OWNER="<neondb_owner>"
   export RTICORE_NATIVE_MIGRATION_EXPECTED_SOURCE_SHA="$RELEASE_SHA"
   export RTICORE_PRODUCTION_MIGRATION_DATABASE_URL="postgresql://<owner>:<pass>@<host>/<db>?sslmode=verify-full"

   node scripts/native-production-cutover-ledger.mjs --status
   node scripts/native-production-cutover-ledger.mjs --apply-all
   node scripts/native-production-cutover-ledger.mjs --status
   ```
   Pastikan output `--status` menunjukkan `"complete": true` (43/43 tercatat, 0 invalid, 0 missing) dan tabel postal produksi tetap ada.

4. Pastikan grant runtime least-privilege untuk role aplikasi (`rticore_app`): hanya `USAGE` schema `public` + hak tabel/sequence yang diperlukan, **tanpa** `CREATE` di `public`, tanpa ownership objek, tanpa `TRUNCATE`, tanpa akses ke `rticore_migration_control`.

---

## Fase 3 — Read-Only Runtime Preflight & Enrollment 2 Admin MFA

1. Siapkan minimal **2 akun administrator aktif** di `rticore_members` (`active = 1, role = 'admin'`) lalu terbitkan undangan aktivasi sekali pakai (berlaku 30 menit) dari workstation operator:
   ```bash
   npm run iam:invite -- admin1@company.com
   npm run iam:invite -- admin2@company.com
   ```
2. Setelah deployment staging/live aktif (Fase 4), kedua admin mengaktifkan password unik + TOTP authenticator pada `/login`.
3. Jalankan preflight read-only menggunakan kredensial runtime `rticore_app` (non-owner):
   ```bash
   node --experimental-strip-types scripts/hostinger-preflight.mjs
   ```
   Harus berakhir dengan: `Hostinger core preflight passed; Finance release certification remains separate.`

---

## Fase 4 — Konfigurasi & Deploy Hostinger hPanel (Node.js 22)

1. Buka **Hostinger hPanel → Website Dashboard (`https://rticore.store`)**:
   - **Framework / Preset:** Next.js
   - **Node.js Version:** `22`
   - **Package Manager:** `npm`
   - **Build Command:** `npm run build`
   - **Output Directory:** `.next`
   - **Start Command:** `npm start` (jangan hardcode `PORT`)
   - **Git Branch / Commit:** Exact approved SHA `$RELEASE_SHA` (nonaktifkan auto-deploy sampai verifikasi selesai).
2. Set **Environment Variables** melalui hPanel (jangan simpan di Git; referensi di `deployment/hostinger/business.env.example`):
   - `RTICORE_RUNTIME=hostinger`
   - `RTICORE_AUTH_MODE=business`
   - `RTICORE_LOCAL_MODE=0`
   - `RTICORE_DB_ENGINE=postgres`
   - `RTICORE_PUBLIC_ORIGIN=https://rticore.store`
   - `DATABASE_URL=postgresql://rticore_app:<password>@<neon-host>/<db>?sslmode=verify-full`
   - `RTICORE_IAM_ENCRYPTION_KEY=<32-byte-base64>`
   - `RTICORE_AI_ENCRYPTION_KEY=<existing-32-byte-key>`
   - `RTICORE_DOCUMENT_ENCRYPTION_KEY=<existing-32-byte-key>`
   - *(Opsional email undangan IAM)* `RTICORE_IAM_INVITE_EMAIL_ENABLED=true`, `RTICORE_IAM_MAIL_API_KEY=re_...`, `RTICORE_IAM_MAIL_FROM=...` — verifikasi via `GET /api/boq/iam?diagnostics=1` sebagai admin.
   - **Feature flags tetap OFF** (`RTICORE_FLEXGUARD_PRODUCT_ENABLED`, `RTICORE_SERVICE_CATALOG_ENABLED`, `RTICORE_FLEXGUARD_PORTAL_ENABLED` tidak di-set) sampai UAT & sign-off modul masing-masing selesai.
3. Validasi env lokal sebelum/sesudah menyalin ke hPanel:
   ```bash
   node scripts/hostinger-cutover-readiness.mjs --check-env
   ```
4. Trigger build & deploy di hPanel, lalu verifikasi:
   - `GET https://rticore.store/api/health/live` → `200 OK`
   - `GET https://rticore.store/api/health/ready` → `200 OK`
   - `GET https://rticore.store/` (tanpa sesi) → redirect ke `/login`
   - Header keamanan (`Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy`, tanpa `X-Powered-By`).

---

## Fase 5 — Live Smoke UAT, Cron Jobs & Signed Release Verification

1. Jalankan smoke boundary IAM native terhadap origin live:
   ```bash
   RTICORE_AUTH_MODE=business RTICORE_PUBLIC_ORIGIN=https://rticore.store npm run uat:native-iam
   ```
2. Konfigurasikan **Hostinger Cron Jobs** (jadwal UTC bertahap agar tidak overlap, pakai `--env-file` terproteksi dengan role cron non-owner):
   - Menit ke-5 tiap jam:
     ```sh
     /opt/alt/alt-nodejs22/root/bin/node --env-file=/home/USER/domains/rticore.store/hbuilds/config/.env /home/USER/domains/rticore.store/hbuilds/current/nodejs/scripts/run-native-sales-cron.mjs
     ```
   - Menit ke-35 tiap jam:
     ```sh
     /opt/alt/alt-nodejs22/root/bin/node --env-file=/home/USER/domains/rticore.store/hbuilds/config/.env /home/USER/domains/rticore.store/hbuilds/current/nodejs/scripts/business-iam-cleanup.mjs
     ```
   Pastikan `RTICORE_SALES_CRON_EXPECTED_DATABASE` dan `RTICORE_IAM_CLEANUP_EXPECTED_DATABASE` terisi eksplisit.
3. Jalankan UAT terautentikasi (login 2FA, replay denial, rate limit, logout, revocation, role/entity isolation) dan verifikasi paket bukti rilis bertanda tangan Ed25519:
   ```bash
   npm run verify:native-release
   ```

---

## Rollback Cepat Jika Terjadi Anomali
1. Di Hostinger hPanel, rollback release ke deployment sebelumnya atau hentikan traffic aplikasi sementara.
2. Jangan jalankan DDL ad-hoc di produksi. Jika terjadi anomali data pasca-cutover, pulihkan dari arsip backup terenkripsi Fase 1 (`RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256`) dan audit log `rticore_migration_control.applied`.
