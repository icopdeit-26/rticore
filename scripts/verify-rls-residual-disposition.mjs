// Verifies that all 82 residual scoped tables from v259 have an explicit,
// reviewed RLS disposition before any candidate policy rollout.
// Read-only verification; does not enable RLS or mutate any database.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_POLICY_CLASSES = [
  'cams_source_entity',
  'personal_report_owner',
  'parent_entity_join',
  'document_vault_scoped',
  'direct_tenant_scoped',
];

export const ALLOWED_RUNTIME_ADAPTERS = [
  'executeCamsScopedTransaction',
  'executePersonalReport',
  'executeAuthorizedEntityBatch',
  'tenant_scoped_transaction_required',
];

export function verifyResidualRlsDisposition(root = process.cwd()) {
  const evidence = JSON.parse(
    readFileSync(resolve(root, 'docs/evidence/v259-rls-residual-dependencies-20261206.json'), 'utf8')
  );
  const disposition = JSON.parse(
    readFileSync(resolve(root, 'deployment/hostinger/rls-residual-disposition.json'), 'utf8')
  );

  if (disposition.production_rls_enabled !== false) {
    throw new Error('DISPOSITION_MUST_NOT_CLAIM_LIVE_RLS');
  }
  if (!Array.isArray(disposition.tables) || disposition.tables.length !== evidence.tables.length) {
    throw new Error(
      `DISPOSITION_COUNT_MISMATCH: expected ${evidence.tables.length}, got ${disposition.tables?.length ?? 0}`
    );
  }

  const evidenceByName = new Map(evidence.tables.map((t) => [t.table_name, t]));
  const seen = new Set();
  const countsByClass = Object.fromEntries(ALLOWED_POLICY_CLASSES.map((c) => [c, 0]));
  const errors = [];

  for (const entry of disposition.tables) {
    const name = entry?.table_name;
    if (!name || !evidenceByName.has(name)) {
      errors.push(`Unknown table in disposition: ${name}`);
      continue;
    }
    if (seen.has(name)) {
      errors.push(`Duplicate table in disposition: ${name}`);
      continue;
    }
    seen.add(name);

    const source = evidenceByName.get(name);
    if (!ALLOWED_POLICY_CLASSES.includes(entry.policy_class)) {
      errors.push(`Invalid policy_class for ${name}: ${entry.policy_class}`);
    } else {
      countsByClass[entry.policy_class]++;
    }
    if (!ALLOWED_RUNTIME_ADAPTERS.includes(entry.runtime_adapter)) {
      errors.push(`Invalid runtime_adapter for ${name}: ${entry.runtime_adapter}`);
    }
    if (JSON.stringify(entry.scope_columns) !== JSON.stringify(source.scope_columns)) {
      errors.push(`Scope columns mismatch for ${name}`);
    }
    if (typeof entry.rationale !== 'string' || entry.rationale.trim().length < 10) {
      errors.push(`Missing rationale for ${name}`);
    }
    if (entry.acceptance_fixture) {
      if (!existsSync(resolve(root, entry.acceptance_fixture))) {
        errors.push(`Missing acceptance fixture for ${name}: ${entry.acceptance_fixture}`);
      }
    }
    if (entry.policy_class === 'cams_source_entity' && entry.runtime_adapter !== 'executeCamsScopedTransaction') {
      errors.push(`CAMS table ${name} must require executeCamsScopedTransaction`);
    }
    if (entry.policy_class === 'personal_report_owner' && entry.runtime_adapter !== 'executePersonalReport') {
      errors.push(`Personal report table ${name} must require executePersonalReport`);
    }
  }

  const missing = evidence.tables.filter((t) => !seen.has(t.table_name)).map((t) => t.table_name);
  if (missing.length) {
    errors.push(`Unclassified residual tables: ${missing.join(', ')}`);
  }
  if (errors.length) {
    throw new Error(errors.join('\n'));
  }

  return {
    scope: 'residual_rls_disposition_audit',
    total_residual: disposition.tables.length,
    unclassified: 0,
    counts_by_class: countsByClass,
    with_ci_fixture: disposition.tables.filter((t) => Boolean(t.acceptance_fixture)).length,
    production_rls_enabled: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = verifyResidualRlsDisposition();
  console.log(JSON.stringify(report, null, 2));
}
