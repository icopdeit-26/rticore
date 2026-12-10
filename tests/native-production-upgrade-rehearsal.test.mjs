import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { nativeMigrationManifest } from '../scripts/native-migration-manifest.mjs';
import { migrationBody } from '../scripts/native-migration-ledger.mjs';
import { checkNativeCompletion } from '../scripts/hostinger-native-completion.mjs';
import { schemaInventory, checkSchemaInventory } from '../scripts/hostinger-schema-inventory.mjs';

test('189-table production baseline upgrades cleanly via full 43-file manifest replay while preserving extra postal table', async () => {
  const pg = await PGlite.create();
  try {
    const schema = fs.readFileSync('rticore_postgresql_schema.sql', 'utf8');
    const triggers = fs.readFileSync('rticore_postgresql_triggers.sql', 'utf8');
    await pg.exec(schema);
    await pg.exec(triggers);
    await pg.exec(
      "CREATE TABLE public.rticore_prod_postal_sentinel (id text PRIMARY KEY, note text NOT NULL); INSERT INTO public.rticore_prod_postal_sentinel VALUES ('p-1', 'preserve-me');"
    );

    const manifest = nativeMigrationManifest();
    assert.equal(manifest.length, 43);

    // Phase 1: simulate observed Neon production baseline (through 0071 + CAMS 0053-0055 + 1 extra postal table = 189)
    const baseline = manifest.filter((m) => {
      const num = Number(m.path.split('/').pop().slice(0, 4));
      return m.path.startsWith('deployment/hostinger/migrations/') ? num <= 71 : num <= 55;
    });
    assert.equal(baseline.length, 20);
    for (const m of baseline) {
      await pg.exec(migrationBody(fs.readFileSync(m.path, 'utf8')));
    }
    const baseCount = (await pg.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n;
    assert.equal(baseCount, 189);

    // Phase 2: ordered 43/43 full manifest replay (reconciles 0053-0071 + CAMS 0053-0055 idempotently, applies 0072-0093 + 0056)
    for (const m of manifest) {
      await pg.exec('BEGIN;\n' + migrationBody(fs.readFileSync(m.path, 'utf8')) + '\nCOMMIT;');
    }

    const finalCount = (await pg.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n;
    assert.equal(finalCount, 215); // 214 canonical + 1 preserved extra postal table

    const sentinel = await pg.query("SELECT note FROM public.rticore_prod_postal_sentinel WHERE id='p-1'");
    assert.equal(sentinel.rows[0]?.note, 'preserve-me');

    const completion = await checkNativeCompletion(pg);
    assert.equal(completion.source_manifest.length, 43);

    const nativeMigrations = manifest.map((m) => fs.readFileSync(m.path, 'utf8')).join('\n');
    const expected = schemaInventory(schema, triggers, nativeMigrations);
    const tables = (await pg.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map((r) => r.tablename);
    const activeTriggers = (
      await pg.query(`
        SELECT c.relname AS "table",t.tgname AS name,t.tgenabled AS enabled,p.proname AS function,pn.nspname AS function_schema
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
        WHERE NOT t.tgisinternal AND n.nspname='public'
      `)
    ).rows;
    const foreignKeys = (
      await pg.query(`
        SELECT c.relname AS "table",k.conname AS name,k.convalidated AS validated,
               r.relname AS target,rn.nspname AS target_schema,
               ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY AS x(num,ord)
                     JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.num ORDER BY x.ord) AS columns,
               ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY AS x(num,ord)
                     JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.num ORDER BY x.ord) AS target_columns
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_class r ON r.oid=k.confrelid JOIN pg_namespace rn ON rn.oid=r.relnamespace
        WHERE k.contype='f' AND n.nspname='public' AND left(c.relname,8)='rticore_'
      `)
    ).rows;
    const gaps = checkSchemaInventory(expected, { tables, triggers: activeTriggers, foreignKeys });
    assert.deepEqual(gaps, {
      missingTables: [],
      missingTriggers: [],
      missingVendorScopeFKs: [],
      unvalidatedForeignKeys: [],
    });
  } finally {
    await pg.close();
  }
});
