import test from 'node:test';
import assert from 'node:assert/strict';
import { checkHostingerCutoverReadiness } from '../scripts/hostinger-cutover-readiness.mjs';

test('offline Hostinger cutover readiness passes with 43 manifest migrations and 82 classified RLS tables', () => {
  const report = checkHostingerCutoverReadiness();
  assert.equal(report.codebase_ready, true);
  assert.equal(report.manifest_migrations_verified, 43);
  assert.equal(report.residual_rls_classified, 82);
  assert.equal(report.residual_rls_unclassified, 0);
  assert.equal(report.env_validated, false);
  assert.equal(report.live_production_certified, false);
  assert.ok(report.remaining_operator_steps.length >= 5);
});

test('env validation enforces Hostinger business mode, strict TLS, HTTPS origin and non-placeholder encryption keys', () => {
  const validEnv = {
    RTICORE_RUNTIME: 'hostinger',
    RTICORE_AUTH_MODE: 'business',
    RTICORE_LOCAL_MODE: '0',
    RTICORE_DB_ENGINE: 'postgres',
    RTICORE_PUBLIC_ORIGIN: 'https://rticore.store',
    DATABASE_URL: 'postgresql://rticore_app:pass@db.example.invalid/neondb?sslmode=verify-full',
    RTICORE_IAM_ENCRYPTION_KEY: 'A'.repeat(44),
    RTICORE_AI_ENCRYPTION_KEY: 'B'.repeat(44),
    RTICORE_DOCUMENT_ENCRYPTION_KEY: 'C'.repeat(44),
  };
  const ok = checkHostingerCutoverReadiness({ env: validEnv });
  assert.equal(ok.env_validated, true);

  assert.throws(() => checkHostingerCutoverReadiness({ env: { ...validEnv, RTICORE_LOCAL_MODE: '1' } }), /LOCAL_MODE_MUST_BE_DISABLED/);
  assert.throws(() => checkHostingerCutoverReadiness({ env: { ...validEnv, DATABASE_URL: validEnv.DATABASE_URL.replace('verify-full', 'require') } }), /STRICT_POSTGRES_TLS_REQUIRED/);
  assert.throws(() => checkHostingerCutoverReadiness({ env: { ...validEnv, RTICORE_IAM_ENCRYPTION_KEY: 'REPLACE_WITH_32_BYTE_BASE64' } }), /ENCRYPTION_KEY_MISSING_OR_PLACEHOLDER/);
});
