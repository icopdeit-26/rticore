// Offline (+ optional env) Hostinger Business Web Hosting cutover readiness check.
// Validates codebase packaging, migration manifest integrity, residual RLS disposition,
// and optionally Hostinger runtime env vars without leaking any secrets.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeMigrationManifest } from './native-migration-manifest.mjs';
import { migrationBody } from './native-migration-ledger.mjs';
import { verifyResidualRlsDisposition } from './verify-rls-residual-disposition.mjs';
import { verifyHostingerSources } from './verify-hostinger-sources.mjs';

export function checkHostingerCutoverReadiness({ root = process.cwd(), env = null } = {}) {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const nextConfig = readFileSync(resolve(root, 'next.config.mjs'), 'utf8');

  verifyHostingerSources(root);

  const requiredScripts = [
    'build',
    'start',
    'typecheck',
    'iam:invite',
    'iam:revoke',
    'cron:iam',
    'cron:sales',
    'uat:native-iam',
    'verify:native-release',
  ];
  const missingScripts = requiredScripts.filter((s) => typeof pkg.scripts?.[s] !== 'string' || !pkg.scripts[s].trim());
  if (missingScripts.length) {
    throw new Error('MISSING_HOSTINGER_SCRIPTS: ' + missingScripts.join(', '));
  }
  if (!pkg.scripts.build.includes('build-hostinger.mjs') || !pkg.scripts.start.includes('start-hostinger.mjs')) {
    throw new Error('NON_HOSTINGER_BUILD_OR_START_SCRIPT');
  }
  if (!nextConfig.includes('poweredByHeader: false') || !nextConfig.includes("serverExternalPackages: ['unpdf', 'pg']")) {
    throw new Error('HOSTINGER_NEXT_CONFIG_HARDENING_MISSING');
  }

  const requiredAssets = [
    'deployment/hostinger/business.env.example',
    'deployment/hostinger/BUSINESS-HOSTING.md',
    'deployment/hostinger/PRODUCTION-CERTIFICATION.md',
    'deployment/hostinger/PRODUCTION-CUTOVER-RUNBOOK.md',
    'deployment/hostinger/native-migration-manifest.json',
    'deployment/hostinger/native-production-ledger-bootstrap.sql',
    'deployment/hostinger/rls-residual-disposition.json',
    'scripts/hostinger-preflight.mjs',
    'scripts/native-cutover-reconciliation.mjs',
    'scripts/native-production-cutover-ledger.mjs',
    'scripts/native-independent-encrypted-backup.sh',
  ];
  const missingAssets = requiredAssets.filter((p) => !existsSync(resolve(root, p)));
  if (missingAssets.length) {
    throw new Error('MISSING_CUTOVER_ASSETS: ' + missingAssets.join(', '));
  }

  const manifest = nativeMigrationManifest(root);
  for (const entry of manifest) {
    const body = migrationBody(readFileSync(resolve(root, entry.path), 'utf8'));
    if (!body.trim()) throw new Error('EMPTY_MIGRATION_BODY: ' + entry.path);
  }

  const rlsDisposition = verifyResidualRlsDisposition(root);

  let envValidated = false;
  if (env) {
    if (env.RTICORE_RUNTIME !== 'hostinger' || env.RTICORE_AUTH_MODE !== 'business') {
      throw new Error('HOSTINGER_BUSINESS_MODE_REQUIRED');
    }
    if (env.RTICORE_LOCAL_MODE && env.RTICORE_LOCAL_MODE !== '0') {
      throw new Error('LOCAL_MODE_MUST_BE_DISABLED');
    }
    if (env.RTICORE_DB_ENGINE !== 'postgres') {
      throw new Error('POSTGRES_ENGINE_REQUIRED');
    }
    const origin = new URL(env.RTICORE_PUBLIC_ORIGIN || '');
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash) {
      throw new Error('HTTPS_PUBLIC_ORIGIN_REQUIRED');
    }
    const db = new URL(env.DATABASE_URL || '');
    if (!['postgres:', 'postgresql:'].includes(db.protocol) || db.searchParams.get('sslmode') !== 'verify-full') {
      throw new Error('STRICT_POSTGRES_TLS_REQUIRED');
    }
    for (const keyName of ['RTICORE_IAM_ENCRYPTION_KEY', 'RTICORE_AI_ENCRYPTION_KEY', 'RTICORE_DOCUMENT_ENCRYPTION_KEY']) {
      if (typeof env[keyName] !== 'string' || env[keyName].trim().length < 32 || env[keyName].includes('REPLACE')) {
        throw new Error('ENCRYPTION_KEY_MISSING_OR_PLACEHOLDER: ' + keyName);
      }
    }
    envValidated = true;
  }

  return {
    scope: 'hostinger_codebase_cutover_readiness',
    codebase_ready: true,
    manifest_migrations_verified: manifest.length,
    residual_rls_classified: rlsDisposition.total_residual,
    residual_rls_unclassified: rlsDisposition.unclassified,
    env_validated: envValidated,
    live_production_certified: false,
    remaining_operator_steps: [
      'Create and restore-verify independent encrypted backup of Neon PG18 production database',
      'Bootstrap rticore_migration_control on production and run native-production-cutover-ledger.mjs --apply-all (43/43)',
      'Run scripts/hostinger-preflight.mjs with runtime role rticore_app',
      'Configure Hostinger hPanel Node.js 22 environment variables and deploy exact reviewed commit SHA',
      'Enroll at least 2 active admin MFA accounts (npm run iam:invite) and run npm run uat:native-iam',
      'Configure staggered Hostinger Cron Jobs (cron:sales & cron:iam) and verify signed release bundle (npm run verify:native-release)',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checkEnv = process.argv.includes('--check-env');
  const result = checkHostingerCutoverReadiness({ env: checkEnv ? process.env : null });
  console.log(JSON.stringify(result, null, 2));
}
