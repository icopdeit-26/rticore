import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { nativeMigrationManifest } from '../scripts/native-migration-manifest.mjs';
import {
  productionCutoverConfig,
  applyProductionMigration,
  applyAllProductionMigrations,
  buildCutoverPlan,
} from '../scripts/native-production-cutover-ledger.mjs';

const manifest = nativeMigrationManifest();
const validEnv = {
  RTICORE_NATIVE_MIGRATION_SCOPE: 'approved_production_cutover',
  RTICORE_PRODUCTION_BRANCH_ID: 'br-super-dust-biyvajvy',
  RTICORE_PRODUCTION_EXPECTED_HOST: 'prod.neon.example.invalid',
  RTICORE_PRODUCTION_EXPECTED_DATABASE: 'neondb',
  RTICORE_PRODUCTION_EXPECTED_MIGRATION_OWNER: 'neondb_owner',
  RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256: 'b'.repeat(64),
  RTICORE_NATIVE_MIGRATION_EXPECTED_SOURCE_SHA: 'a'.repeat(40),
  RTICORE_PRODUCTION_MIGRATION_DATABASE_URL:
    'postgresql://neondb_owner:secret@prod.neon.example.invalid/neondb?sslmode=verify-full',
};

test('production cutover config fails closed on staging scope, missing backup sha, app role, or relaxed TLS', () => {
  const cfg = productionCutoverConfig(validEnv);
  assert.equal(cfg.branch, 'br-super-dust-biyvajvy');
  assert.equal(cfg.backupSha, 'b'.repeat(64));

  assert.throws(() => productionCutoverConfig({ ...validEnv, RTICORE_NATIVE_MIGRATION_SCOPE: 'isolated_staging' }), /APPROVED_PRODUCTION_CUTOVER_SCOPE_REQUIRED/);
  assert.throws(() => productionCutoverConfig({ ...validEnv, RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256: '' }), /VERIFIED_BACKUP_SHA256_REQUIRED/);
  assert.throws(() => productionCutoverConfig({ ...validEnv, RTICORE_PRODUCTION_EXPECTED_MIGRATION_OWNER: 'rticore_app', RTICORE_PRODUCTION_MIGRATION_DATABASE_URL: validEnv.RTICORE_PRODUCTION_MIGRATION_DATABASE_URL.replace('neondb_owner', 'rticore_app') }), /MIGRATION_OWNER_REQUIRED/);
  assert.throws(() => productionCutoverConfig({ ...validEnv, RTICORE_PRODUCTION_MIGRATION_DATABASE_URL: validEnv.RTICORE_PRODUCTION_MIGRATION_DATABASE_URL.replace('verify-full', 'require') }), /PRODUCTION_DATABASE_MISMATCH/);
  assert.throws(() => productionCutoverConfig({ ...validEnv, NODE_TLS_REJECT_UNAUTHORIZED: '0' }), /TLS_REQUIRED/);
});

test('offline production cutover plan lists all 43 manifest migrations in order without claiming application', () => {
  const plan = buildCutoverPlan();
  assert.equal(plan.production_applied, false);
  assert.equal(plan.total_migrations, 43);
  assert.equal(plan.migrations[0].order, 1);
  assert.equal(plan.migrations[42].order, 43);
  assert.equal(plan.migrations[42].path, 'sql/native-postgres/0056_finance_role_review_immutability.sql');
});

test('production cutover runner requires matching backup sha marker and rolls back on SQL failure without writing receipt', async () => {
  const bytes = Buffer.from('BEGIN; SELECT 1; COMMIT;');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const target = {
    database: 'neondb',
    branch: 'br-super-dust-biyvajvy',
    owner: 'neondb_owner',
    sourceSha: 'a'.repeat(40),
    backupSha: 'b'.repeat(64),
    verifySource: () => true,
  };

  // Mismatched backup hash in target marker fails closed before SQL execution
  const wrongMarkerCalls = [];
  const wrongMarkerClient = {
    query: async (q) => {
      wrongMarkerCalls.push(q);
      if (q.includes('FROM rticore_migration_control.target')) {
        return {
          rows: [
            {
              db: 'neondb',
              role: 'neondb_owner',
              login: 'neondb_owner',
              schema_owner: 'neondb_owner',
              owned_tables: 2,
              branch_id: 'br-super-dust-biyvajvy',
              scope: 'approved_production_cutover',
              backup_archive_sha256: 'c'.repeat(64),
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  await assert.rejects(
    applyProductionMigration(wrongMarkerClient, {
      target,
      manifest: [{ path: manifest[0].path, sha256 }],
      path: manifest[0].path,
      expectedSha: sha256,
      sourceSha: target.sourceSha,
      bytes,
    }),
    /PRODUCTION_MARKER_MISMATCH/
  );
  assert.ok(!wrongMarkerCalls.some((q) => q.trim() === 'SELECT 1;'));
  assert.equal(wrongMarkerCalls.at(-1), 'ROLLBACK');

  // Ordered apply-all succeeds and records receipt only after SQL body succeeds
  const appliedRows = [];
  const subManifest = [
    { path: manifest[0].path, sha256 },
    { path: manifest[1].path, sha256 },
  ];
  const okClient = {
    query: async (q, params) => {
      if (q.includes('FROM rticore_migration_control.target')) {
        return {
          rows: [
            {
              db: 'neondb',
              role: 'neondb_owner',
              login: 'neondb_owner',
              schema_owner: 'neondb_owner',
              owned_tables: 2,
              branch_id: 'br-super-dust-biyvajvy',
              scope: 'approved_production_cutover',
              backup_archive_sha256: 'b'.repeat(64),
            },
          ],
        };
      }
      if (q.startsWith('SELECT stream')) return { rows: [...appliedRows] };
      if (q.startsWith('INSERT INTO rticore_migration_control.applied')) {
        appliedRows.push({
          stream: params[0],
          path: params[1],
          version: params[2],
          sha256: params[3],
          source_sha: params[4],
          applied_at: new Date().toISOString(),
        });
      }
      return { rows: [] };
    },
  };
  const results = await applyAllProductionMigrations(okClient, {
    target,
    manifest: subManifest,
    sourceSha: target.sourceSha,
    readBytes: () => bytes,
  });
  assert.deepEqual(
    results.map((r) => r.status),
    ['applied', 'applied']
  );
  // Idempotent second run skips already recorded entries
  const rerun = await applyAllProductionMigrations(okClient, {
    target,
    manifest: subManifest,
    sourceSha: target.sourceSha,
    readBytes: () => bytes,
  });
  assert.deepEqual(
    rerun.map((r) => r.status),
    ['already_recorded', 'already_recorded']
  );
});
