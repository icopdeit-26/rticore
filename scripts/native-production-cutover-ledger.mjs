// Fail-closed operator runner for an approved Hostinger/Neon production migration cutover.
// Keeps scripts/native-migration-ledger.mjs strictly isolated_staging-only.
// Never fabricates receipts; requires independent backup SHA-256, strict TLS verify-full,
// non-app migration owner, clean Git source, and exact approved commit SHA.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { nativeMigrationManifest } from './native-migration-manifest.mjs';
import { migrationIdentity, migrationBody, compareLedger } from './native-migration-ledger.mjs';

const fail = (ok, code) => {
  if (!ok) throw Error(code);
};
const digest = (b) => createHash('sha256').update(b).digest('hex');
const listSql = 'SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied ORDER BY stream,version';

export function productionCutoverConfig(env) {
  fail(env.RTICORE_NATIVE_MIGRATION_SCOPE === 'approved_production_cutover', 'APPROVED_PRODUCTION_CUTOVER_SCOPE_REQUIRED');
  const branch = env.RTICORE_PRODUCTION_BRANCH_ID;
  fail(/^br-[a-z0-9-]+$/.test(branch || ''), 'PRODUCTION_BRANCH_REQUIRED');
  const backupSha = env.RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256;
  fail(/^[0-9a-f]{64}$/.test(backupSha || ''), 'VERIFIED_BACKUP_SHA256_REQUIRED');
  const raw = env.RTICORE_PRODUCTION_MIGRATION_DATABASE_URL || '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Error('PRODUCTION_DATABASE_MISMATCH');
  }
  const host = env.RTICORE_PRODUCTION_EXPECTED_HOST;
  const database = env.RTICORE_PRODUCTION_EXPECTED_DATABASE;
  const owner = env.RTICORE_PRODUCTION_EXPECTED_MIGRATION_OWNER;
  const sourceSha = env.RTICORE_NATIVE_MIGRATION_EXPECTED_SOURCE_SHA;
  fail(
    ['postgres:', 'postgresql:'].includes(u.protocol) &&
      host &&
      u.hostname === host &&
      database &&
      u.pathname === '/' + database &&
      u.username &&
      u.password &&
      !u.hash &&
      u.searchParams.getAll('sslmode').length === 1 &&
      u.searchParams.get('sslmode') === 'verify-full' &&
      [...u.searchParams.keys()].every((k) => k === 'sslmode'),
    'PRODUCTION_DATABASE_MISMATCH'
  );
  fail(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TLS_REQUIRED');
  fail(owner && owner !== 'rticore_app' && decodeURIComponent(u.username) === owner, 'MIGRATION_OWNER_REQUIRED');
  fail(/^[0-9a-f]{40}$/.test(sourceSha || ''), 'REVIEWED_SOURCE_SHA_REQUIRED');
  u.search = '';
  return { branch, database, owner, sourceSha, backupSha, connectionString: u.toString() };
}

async function verifyProductionTarget(client, target) {
  const { rows } = await client.query(
    "SELECT current_database() AS db,current_user AS role,session_user AS login,t.branch_id,t.scope,t.backup_archive_sha256,(SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='rticore_migration_control') AS schema_owner,(SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='rticore_migration_control' AND c.relname IN ('target','applied') AND c.relkind='r' AND pg_get_userbyid(c.relowner)=current_user) AS owned_tables FROM rticore_migration_control.target t WHERE t.singleton"
  );
  fail(
    rows.length === 1 &&
      rows[0].db === target.database &&
      rows[0].branch_id === target.branch &&
      rows[0].scope === 'approved_production_cutover' &&
      rows[0].backup_archive_sha256 === target.backupSha &&
      target.owner &&
      target.owner !== 'rticore_app' &&
      rows[0].role === target.owner &&
      rows[0].login === target.owner &&
      rows[0].schema_owner === target.owner &&
      rows[0].owned_tables === 2,
    'PRODUCTION_MARKER_MISMATCH'
  );
}

export async function readProductionLedger(client, target, manifest) {
  await client.query('BEGIN READ ONLY');
  try {
    await verifyProductionTarget(client, target);
    const { rows } = await client.query(listSql);
    const result = compareLedger(manifest, rows, target.verifySource);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

export async function applyProductionMigration(client, { target, manifest, path, expectedSha, sourceSha, bytes }) {
  const id = migrationIdentity(path);
  const entry = manifest.find((x) => x.path === path);
  fail(
    entry &&
      entry.sha256 === expectedSha &&
      digest(bytes) === expectedSha &&
      /^[0-9a-f]{40}$/.test(sourceSha) &&
      sourceSha === target.sourceSha &&
      typeof target.verifySource === 'function' &&
      target.verifySource({ path, sha256: expectedSha, source_sha: sourceSha }),
    'MIGRATION_SOURCE_MISMATCH'
  );
  const body = migrationBody(bytes.toString('utf8'));
  await client.query('BEGIN');
  try {
    await verifyProductionTarget(client, target);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('rticore-native-production-cutover-v1'))");
    await client.query('SET LOCAL search_path = public, pg_catalog');
    await client.query('SET LOCAL standard_conforming_strings = on');
    const { rows } = await client.query(listSql);
    const audit = compareLedger(manifest, rows, target.verifySource);
    fail(audit.invalid.length === 0, 'MIGRATION_LEDGER_DRIFT');
    if (rows.some((r) => r.path === path)) {
      await client.query('COMMIT');
      return { path, status: 'already_recorded' };
    }
    fail(audit.next === path, 'MIGRATION_OUT_OF_ORDER');
    await client.query(body);
    await client.query(
      'INSERT INTO rticore_migration_control.applied(stream,path,version,sha256,source_sha) VALUES($1,$2,$3,$4,$5)',
      [id.stream, id.path, id.version, expectedSha, sourceSha]
    );
    await client.query('COMMIT');
    return { path, status: 'applied', sha256: expectedSha };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

export async function applyAllProductionMigrations(client, { target, manifest, sourceSha, readBytes = (p) => readFileSync(p) }) {
  const results = [];
  for (const entry of manifest) {
    const res = await applyProductionMigration(client, {
      target,
      manifest,
      path: entry.path,
      expectedSha: entry.sha256,
      sourceSha,
      bytes: readBytes(entry.path),
    });
    results.push(res);
  }
  return results;
}

export function buildCutoverPlan(root = process.cwd()) {
  const manifest = nativeMigrationManifest(root);
  return {
    scope: 'offline_production_cutover_plan_only',
    production_applied: false,
    total_migrations: manifest.length,
    bootstrap_file: 'deployment/hostinger/native-production-ledger-bootstrap.sql',
    required_env: [
      'RTICORE_NATIVE_MIGRATION_SCOPE=approved_production_cutover',
      'RTICORE_PRODUCTION_BRANCH_ID',
      'RTICORE_PRODUCTION_EXPECTED_HOST',
      'RTICORE_PRODUCTION_EXPECTED_DATABASE',
      'RTICORE_PRODUCTION_EXPECTED_MIGRATION_OWNER',
      'RTICORE_PRODUCTION_BACKUP_ARCHIVE_SHA256',
      'RTICORE_NATIVE_MIGRATION_EXPECTED_SOURCE_SHA',
      'RTICORE_PRODUCTION_MIGRATION_DATABASE_URL',
    ],
    migrations: manifest.map((m, idx) => ({ order: idx + 1, ...m })),
  };
}

async function main() {
  const [action] = process.argv.slice(2);
  if (action === '--plan') {
    console.log(JSON.stringify(buildCutoverPlan(), null, 2));
    return;
  }
  fail(action === '--status' || action === '--apply-all', 'USE_PLAN_STATUS_OR_APPLY_ALL');
  const target = productionCutoverConfig(process.env);
  const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fail(sourceSha === target.sourceSha, 'REVIEWED_SOURCE_SHA_MISMATCH');
  fail(
    execFileSync(
      'git',
      [
        'status',
        '--porcelain',
        '--untracked-files=all',
        '--',
        'deployment/hostinger/migrations',
        'sql/native-postgres',
        'deployment/hostinger/native-migration-manifest.json',
        'deployment/hostinger/native-production-ledger-bootstrap.sql',
        'scripts/native-production-cutover-ledger.mjs',
        'scripts/native-migration-manifest.mjs',
      ],
      { encoding: 'utf8' }
    ).trim() === '',
    'DIRTY_MIGRATION_SOURCE'
  );
  const manifest = nativeMigrationManifest();
  const ancestorCache = new Map();
  const sourceCache = new Map();
  target.verifySource = ({ path, sha256, source_sha }) => {
    try {
      migrationIdentity(path);
      if (!/^[0-9a-f]{40}$/.test(source_sha)) return false;
      if (!ancestorCache.has(source_sha)) {
        execFileSync('git', ['merge-base', '--is-ancestor', source_sha, sourceSha], { stdio: 'ignore' });
        ancestorCache.set(source_sha, true);
      }
      const key = source_sha + ':' + path;
      if (!sourceCache.has(key)) {
        sourceCache.set(key, digest(execFileSync('git', ['show', key], { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })));
      }
      return sourceCache.get(key) === sha256;
    } catch {
      return false;
    }
  };
  fail(manifest.every((x) => target.verifySource({ ...x, source_sha: sourceSha })), 'REVIEWED_MANIFEST_SOURCE_MISMATCH');

  const { default: pg } = await import('pg');
  const client = new pg.Client({
    connectionString: target.connectionString,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 120000,
  });
  try {
    await client.connect();
    if (action === '--status') {
      const result = await readProductionLedger(client, target, manifest);
      console.log(JSON.stringify(result, null, 2));
      if (!result.complete) process.exitCode = 2;
    } else {
      const applied = await applyAllProductionMigrations(client, { target, manifest, sourceSha });
      const status = await readProductionLedger(client, target, manifest);
      console.log(JSON.stringify({ applied_count: applied.filter((x) => x.status === 'applied').length, total: applied.length, ledger: status }, null, 2));
      if (!status.complete) process.exitCode = 2;
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Production cutover ledger failed closed:', err?.message || 'UNKNOWN_ERROR');
    process.exitCode = 1;
  });
}
