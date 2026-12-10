import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { verifyResidualRlsDisposition } from '../scripts/verify-rls-residual-disposition.mjs';
import { nativeMigrationManifest } from '../scripts/native-migration-manifest.mjs';
import { migrationBody } from '../scripts/native-migration-ledger.mjs';

test('all 82 residual RLS tables have explicit reviewed dispositions and valid CI fixtures', () => {
  const report = verifyResidualRlsDisposition();
  assert.equal(report.total_residual, 82);
  assert.equal(report.unclassified, 0);
  assert.equal(report.production_rls_enabled, false);
  assert.equal(report.counts_by_class.cams_source_entity, 1);
  assert.equal(report.counts_by_class.personal_report_owner, 1);
  assert.equal(report.counts_by_class.parent_entity_join, 14);
  assert.equal(report.counts_by_class.document_vault_scoped, 4);
  assert.equal(report.counts_by_class.direct_tenant_scoped, 62);
});

test('every classified residual RLS table and declared scope column exists in migrated PostgreSQL schema', async () => {
  const disposition = JSON.parse(fs.readFileSync('deployment/hostinger/rls-residual-disposition.json', 'utf8'));
  const pg = await PGlite.create();
  try {
    await pg.exec(fs.readFileSync('rticore_postgresql_schema.sql', 'utf8'));
    await pg.exec(fs.readFileSync('rticore_postgresql_triggers.sql', 'utf8'));
    for (const m of nativeMigrationManifest()) {
      await pg.exec(migrationBody(fs.readFileSync(m.path, 'utf8')));
    }
    const cols = await pg.query(
      "SELECT table_name, array_agg(column_name ORDER BY column_name) AS cols FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name"
    );
    const byTable = new Map(cols.rows.map((r) => [r.table_name, new Set(r.cols)]));
    for (const entry of disposition.tables) {
      const tableCols = byTable.get(entry.table_name);
      assert.ok(tableCols, `Missing table in PostgreSQL schema: ${entry.table_name}`);
      for (const scopeCol of entry.scope_columns) {
        assert.ok(tableCols.has(scopeCol), `Missing scope column ${scopeCol} on ${entry.table_name}`);
      }
    }
  } finally {
    await pg.close();
  }
});
