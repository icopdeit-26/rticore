import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {nativeMigrationManifest} from '../scripts/native-migration-manifest.mjs';
import {migrationIdentity,migrationBody,stagingConfig,compareLedger,applyReviewedMigration} from '../scripts/native-migration-ledger.mjs';
const manifest=nativeMigrationManifest();
test('all reviewed native migration files have supported transaction envelopes',()=>{
  assert.equal(manifest.length,42);
  for(const entry of manifest){assert.ok(migrationBody(readFileSync(entry.path,'utf8')).trim());assert.ok(migrationIdentity(entry.path).version>0);}
});
test('transaction escape rejected, PLpgSQL and literal semicolons retained',()=>{
  assert.throws(()=>migrationBody("BEGIN; SELECT 1; COMMIT; SELECT 2;"));
  assert.throws(()=>migrationBody("SELECT 1; /* comment */ ROLLBACK;"));
  assert.throws(()=>migrationBody("BEGIN; SELECT 1; COMMIT; BEGIN; SELECT 2; COMMIT;"));
  assert.match(migrationBody("BEGIN; DO $$ BEGIN PERFORM 1; END $$; SELECT 'COMMIT;'; COMMIT;"),/PERFORM 1/);
});
test('missing entries are never inferred; mismatched checksum fails',()=>{
  assert.equal(compareLedger(manifest,[]).missing.length,42);
  const m=manifest[0],id=migrationIdentity(m.path);
  const row={...id,sha256:m.sha256,source_sha:'a'.repeat(40),applied_at:new Date()};
  assert.equal(compareLedger(manifest,[row]).missing.length,41);
  assert.equal(compareLedger(manifest,[{...row,sha256:'0'.repeat(64)}]).invalid.length,1);
});
test('staging endpoint identity and verified TLS mandatory',()=>{
  const env={RTICORE_NATIVE_MIGRATION_SCOPE:'isolated_staging',RTICORE_STAGING_BRANCH_ID:'br-test',RTICORE_STAGING_EXPECTED_HOST:'stage.example.invalid',RTICORE_STAGING_EXPECTED_DATABASE:'neondb',RTICORE_STAGING_EXPECTED_MIGRATION_OWNER:'owner',RTICORE_NATIVE_MIGRATION_EXPECTED_SOURCE_SHA:'a'.repeat(40),RTICORE_STAGING_MIGRATION_DATABASE_URL:'postgresql://owner:fake@stage.example.invalid/neondb?sslmode=verify-full'};
  assert.equal(stagingConfig(env).branch,'br-test');
  assert.throws(()=>stagingConfig({...env,RTICORE_STAGING_EXPECTED_HOST:'prod.example.invalid'}));
  assert.throws(()=>stagingConfig({...env,RTICORE_NATIVE_MIGRATION_SCOPE:'production'}));
});
test('migration failure rolls back; success records only after SQL execution',async()=>{
  const bytes=Buffer.from('BEGIN; SELECT 1; COMMIT;'),sha256=createHash('sha256').update(bytes).digest('hex'),path=manifest[0].path;
  for(const fail of [true,false]){
    const calls=[],client={query:async(q)=>{calls.push(q);if(q.includes('FROM rticore_migration_control.target'))return {rows:[{db:'db',role:'owner',login:'owner',schema_owner:'owner',owned_tables:2,branch_id:'br-test',scope:'isolated_staging'}]};if(q.startsWith('SELECT stream'))return {rows:[]};if(q.trim()==='SELECT 1;'&&fail)throw Error('injected');return {rows:[]};}};
    const promise=applyReviewedMigration(client,{target:{database:'db',branch:'br-test',owner:'owner',sourceSha:'a'.repeat(40),verifySource:()=>true},manifest:[{path,sha256}],path,expectedSha:sha256,sourceSha:'a'.repeat(40),bytes});
    if(fail){await assert.rejects(promise);assert.equal(calls.at(-1),'ROLLBACK');assert.ok(!calls.some(q=>q.startsWith('INSERT INTO')));}
    else{assert.equal((await promise).status,'applied');assert.ok(calls.findIndex(q=>q.startsWith('INSERT INTO'))>calls.findIndex(q=>q.trim()==='SELECT 1;'));assert.equal(calls.at(-1),'COMMIT');}
  }
});

test('ordered manifest prefix rejects skipped migrations and unverified historical source',()=>{
 const entry=manifest[1],row={...migrationIdentity(entry.path),sha256:entry.sha256,source_sha:'a'.repeat(40),applied_at:new Date()};
 assert.equal(compareLedger(manifest,[row]).invalid.length,1);
 assert.equal(compareLedger(manifest,[]).next,manifest[0].path);
 const first={...migrationIdentity(manifest[0].path),sha256:manifest[0].sha256,source_sha:'a'.repeat(40),applied_at:new Date()};
 assert.equal(compareLedger(manifest,[first],()=>false).invalid.length,1);
 assert.equal(compareLedger(manifest,[first]).next,entry.path);
});
test('runner rejects out-of-order and wrong owner before executing migration body',async()=>{
 const bytes=Buffer.from('SELECT 1;'),sha256=createHash('sha256').update(bytes).digest('hex'),path=manifest[1].path;
 for(const owner of ['owner','different']){
  const calls=[],client={query:async(q)=>{calls.push(q);if(q.includes('FROM rticore_migration_control.target'))return {rows:[{db:'db',role:'owner',login:'owner',schema_owner:'owner',owned_tables:2,branch_id:'br-test',scope:'isolated_staging'}]};return {rows:[]};}};
  await assert.rejects(applyReviewedMigration(client,{target:{database:'db',branch:'br-test',owner,sourceSha:'a'.repeat(40),verifySource:()=>true},manifest:[manifest[0],{path,sha256}],path,expectedSha:sha256,sourceSha:'a'.repeat(40),bytes}),owner==='owner'?/MIGRATION_OUT_OF_ORDER/:/STAGING_MARKER_MISMATCH/);
  assert.ok(!calls.includes('SELECT 1;'));assert.equal(calls.at(-1),'ROLLBACK');
 }
});


test('complete ledger rejects receipts applied in reverse chronological order across streams',()=>{
 const selected=[manifest[0],manifest.at(-1)];
 const row=(entry,time)=>({...migrationIdentity(entry.path),sha256:entry.sha256,source_sha:'a'.repeat(40),applied_at:new Date(time)});
 const first=row(selected[0],'2026-11-29T10:00:00.002Z');
 const second=row(selected[1],'2026-11-29T10:00:00.001Z');
 assert.equal(compareLedger(selected,[first,second],()=>true).complete,false);
 assert.deepEqual(compareLedger(selected,[first,second],()=>true).invalid,[second.path]);
 const valid={...second,applied_at:new Date('2026-11-29T10:00:00.003Z')};
 assert.equal(compareLedger(selected,[valid,first],()=>true).complete,true);
});
