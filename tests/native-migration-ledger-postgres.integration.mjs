import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {applyReviewedMigration,readLedger} from '../scripts/native-migration-ledger.mjs';

test('actual isolated PostgreSQL: order, checksum, owner, atomic rollback and concurrent duplicate',async()=>{
 const url=new URL(process.env.RTICORE_LEDGER_CI_DATABASE_URL||'');
 assert.ok(['127.0.0.1','localhost'].includes(url.hostname));
 assert.equal(url.pathname,'/rticore_ledger_ci');
 assert.equal(process.env.GITHUB_ACTIONS,'true');
 const client=new pg.Client({connectionString:url.href}),second=new pg.Client({connectionString:url.href});
 await client.connect();await second.connect();
 try{
  const identity=(await client.query('SELECT current_database() AS db,current_user AS role')).rows[0];
  assert.equal(identity.db,'rticore_ledger_ci');assert.equal(identity.role,'postgres');
  await client.query('CREATE ROLE rticore_app NOLOGIN');
  await client.query(readFileSync('deployment/hostinger/native-migration-ledger-bootstrap.sql','utf8'));
  await client.query("INSERT INTO rticore_migration_control.target(singleton,branch_id,scope) VALUES(true,'br-ci','isolated_staging')");
  const sourceSha='a'.repeat(40);
  const target={branch:'br-ci',database:identity.db,owner:identity.role,sourceSha,verifySource:row=>row.source_sha===sourceSha&&manifest.some(m=>m.path===row.path&&m.sha256===row.sha256)};
  const entry=(version,sql)=>{const bytes=Buffer.from(sql);return {path:'deployment/hostinger/migrations/'+version+'_fixture.sql',bytes,sha256:createHash('sha256').update(bytes).digest('hex')}};
  const first=entry('0001','BEGIN; CREATE TABLE public.ledger_probe(id integer PRIMARY KEY); INSERT INTO public.ledger_probe VALUES(1); COMMIT;');
  const bad=entry('0002','BEGIN; CREATE TABLE public.rollback_probe(id integer); INSERT INTO public.ledger_probe VALUES(1); COMMIT;');
  const manifest=[first,bad];
  const apply=(db,e,overrides={})=>applyReviewedMigration(db,{target,manifest,path:e.path,expectedSha:e.sha256,sourceSha,bytes:e.bytes,...overrides});
  await assert.rejects(apply(client,bad),/MIGRATION_OUT_OF_ORDER/);
  await assert.rejects(apply(client,first,{expectedSha:'0'.repeat(64)}),/MIGRATION_SOURCE_MISMATCH/);
  await assert.rejects(apply(client,first,{sourceSha:'b'.repeat(40)}),/MIGRATION_SOURCE_MISMATCH/);
  await assert.rejects(apply(client,first,{target:{...target,owner:'rticore_app'}}),/STAGING_MARKER_MISMATCH/);
  const results=await Promise.all([apply(client,first),apply(second,first)]);
  assert.deepEqual(results.map(r=>r.status).sort(),['already_recorded','applied']);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM public.ledger_probe')).rows[0].n,1);
  await assert.rejects(apply(client,bad),/duplicate key/i);
  const state=await readLedger(client,target,manifest);
  assert.equal(state.complete,false);assert.deepEqual(state.missing,[bad.path]);assert.equal(state.next,bad.path);
  assert.equal((await client.query("SELECT to_regclass('public.rollback_probe') IS NULL AS ok")).rows[0].ok,true);
  assert.equal((await client.query("SELECT has_schema_privilege('rticore_app','rticore_migration_control','USAGE') AS allowed")).rows[0].allowed,false);
 }finally{await Promise.all([client.end(),second.end()]);}
});
