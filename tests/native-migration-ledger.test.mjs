import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {nativeMigrationManifest} from '../scripts/native-migration-manifest.mjs';
import {migrationIdentity,migrationBody,stagingConfig,compareLedger,applyReviewedMigration,readLedger} from '../scripts/native-migration-ledger.mjs';
const manifest=nativeMigrationManifest();
test('all reviewed native migration files have supported transaction envelopes',()=>{
  assert.equal(manifest.length,45);
  assert.deepEqual(manifest.slice(0,44).map(x=>x.path), ["deployment/hostinger/migrations/0053_finance_vendor_bank_entity_scope.sql","deployment/hostinger/migrations/0054_finance_entity_constraints.sql","deployment/hostinger/migrations/0057_flexguard_native_enterprise.sql","deployment/hostinger/migrations/0058_flexguard_finance_receiver.sql","deployment/hostinger/migrations/0059_flexguard_wallet_onboarding.sql","deployment/hostinger/migrations/0060_flexguard_allocation_and_journal_controls.sql","deployment/hostinger/migrations/0061_flexguard_maintenance_queue.sql","deployment/hostinger/migrations/0062_business_iam.sql","deployment/hostinger/migrations/0063_flexguard_product_terms.sql","deployment/hostinger/migrations/0064_flexguard_product_commands.sql","deployment/hostinger/migrations/0065_flexguard_contract_binding.sql","deployment/hostinger/migrations/0066_flexguard_psa_bridge.sql","deployment/hostinger/migrations/0067_enterprise_service_catalog.sql","deployment/hostinger/migrations/0068_catalog_pricing_workflow.sql","deployment/hostinger/migrations/0069_catalog_boq_binding.sql","deployment/hostinger/migrations/0070_flexguard_historical_review.sql","deployment/hostinger/migrations/0071_native_ai_request_budget.sql","deployment/hostinger/migrations/0072_native_feature_governance.sql","deployment/hostinger/migrations/0073_native_operations_queue.sql","deployment/hostinger/migrations/0074_native_job_recovery.sql","deployment/hostinger/migrations/0075_flexguard_historical_review_guard.sql","deployment/hostinger/migrations/0076_flexguard_acknowledgement_guard.sql","deployment/hostinger/migrations/0077_native_dfir_custody.sql","deployment/hostinger/migrations/0078_native_soc_sla.sql","deployment/hostinger/migrations/0079_native_vapt_engagement.sql","deployment/hostinger/migrations/0080_native_vapt_findings.sql","deployment/hostinger/migrations/0081_native_cti_grc_registers.sql","deployment/hostinger/migrations/0082_native_flexguard_service_request.sql","deployment/hostinger/migrations/0083_native_flexguard_portal.sql","deployment/hostinger/migrations/0084_native_backup_drill.sql","deployment/hostinger/migrations/0085_native_fg_portal_acceptance_binding.sql","deployment/hostinger/migrations/0086_native_technical_team_scope.sql","deployment/hostinger/migrations/0087_native_cti_grc_lifecycle.sql","deployment/hostinger/migrations/0088_flexguard_expiry_recovery_evidence.sql","deployment/hostinger/migrations/0089_native_pricing_mandays_emergency.sql","deployment/hostinger/migrations/0090_native_pricing_fixed_tm.sql","deployment/hostinger/migrations/0091_native_pricing_recurring.sql","deployment/hostinger/migrations/0092_native_pricing_tier_volume.sql","deployment/hostinger/migrations/0093_native_pricing_bundle_value.sql","deployment/hostinger/migrations/0094_business_iam_recovery.sql","deployment/hostinger/migrations/0095_trainer_assignments.sql","sql/native-postgres/0053_cams_finance_inbox.sql","sql/native-postgres/0054_cams_draft.sql","sql/native-postgres/0055_cams_independent_review.sql"]);
  assert.equal(manifest[44].path,'sql/native-postgres/0056_finance_role_review_immutability.sql');
  for(const entry of manifest){assert.ok(migrationBody(readFileSync(entry.path,'utf8')).trim());assert.ok(migrationIdentity(entry.path).version>0);}
});
test('transaction escape rejected, PLpgSQL and literal semicolons retained',()=>{
  assert.throws(()=>migrationBody("BEGIN; SELECT 1; COMMIT; SELECT 2;"));
  assert.throws(()=>migrationBody("SELECT 1; /* comment */ ROLLBACK;"));
  assert.throws(()=>migrationBody("BEGIN; SELECT 1; COMMIT; BEGIN; SELECT 2; COMMIT;"));
  assert.match(migrationBody("BEGIN; DO $$ BEGIN PERFORM 1; END $$; SELECT 'COMMIT;'; COMMIT;"),/PERFORM 1/);
});
test('missing entries are never inferred; mismatched checksum fails',()=>{
  assert.equal(compareLedger(manifest,[]).missing.length,45);
  const m=manifest[0],id=migrationIdentity(m.path);
  const row={...id,sha256:m.sha256,source_sha:'a'.repeat(40),applied_at:new Date()};
  assert.equal(compareLedger(manifest,[row]).missing.length,44);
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
    const calls=[],client={query:async(q)=>{calls.push(q);if(q.includes('FROM rticore_migration_control.target'))return {rows:[{db:'db',role:'owner',login:'owner',schema_owner:'owner',owned_tables:2,branch_id:'br-test',scope:'isolated_staging'}]};if(q.startsWith('SELECT stream'))return {rows:[]};if(q.trim()==='SELECT 1;'&&fail)throw Error('injected');return {rows:[],command:q.startsWith('BEGIN')?'BEGIN':q.startsWith('INSERT INTO')?'INSERT':q,rowCount:q.startsWith('INSERT INTO')?1:0};}};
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
  const calls=[],client={query:async(q)=>{calls.push(q);if(q.includes('FROM rticore_migration_control.target'))return {rows:[{db:'db',role:'owner',login:'owner',schema_owner:'owner',owned_tables:2,branch_id:'br-test',scope:'isolated_staging'}]};return {rows:[],command:q.startsWith('BEGIN')?'BEGIN':q.startsWith('INSERT INTO')?'INSERT':q,rowCount:q.startsWith('INSERT INTO')?1:0};}};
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

// Read-only offline ledger regression in native schema CI.
import './native-ledger-offline-audit.test.mjs';

test('migration receipt is never issued for rollback, ambiguous commit or unconfirmed insertion',async()=>{
 const bytes=Buffer.from('SELECT 1;'),sha256=createHash('sha256').update(bytes).digest('hex'),path=manifest[0].path;
 const target={database:'db',branch:'br-test',owner:'owner',sourceSha:'a'.repeat(40),verifySource:()=>true};
 const entry={path,sha256},existing={...migrationIdentity(path),sha256,source_sha:target.sourceSha,applied_at:new Date()};
 for(const scenario of ['begin','insert','commit','disconnect','existing','read']){
  const calls=[];
  const client={query:async q=>{
   calls.push(q);
   if(q.startsWith('BEGIN'))return {command:scenario==='begin'?undefined:'BEGIN'};
   if(q.includes('FROM rticore_migration_control.target'))return {rows:[{db:'db',role:'owner',login:'owner',schema_owner:'owner',owned_tables:2,branch_id:'br-test',scope:'isolated_staging'}]};
   if(q.startsWith('SELECT stream'))return {rows:scenario==='existing'||scenario==='read'?[existing]:[]};
   if(q.startsWith('INSERT INTO'))return {command:'INSERT',rowCount:scenario==='insert'?0:1};
   if(q==='COMMIT'){
    if(scenario==='disconnect')throw Error('connection lost');
    return {command:['commit','existing','read'].includes(scenario)?'ROLLBACK':'COMMIT'};
   }
   return {command:q,rows:[]};
  }};
  const operation=scenario==='read'?readLedger(client,target,[entry]):applyReviewedMigration(client,{target,manifest:[entry],path,expectedSha:sha256,sourceSha:target.sourceSha,bytes});
  await assert.rejects(operation,/MIGRATION_(TRANSACTION_UNCONFIRMED|RECEIPT_INSERT_UNCONFIRMED)|connection lost/);
  assert.equal(calls.at(-1),'ROLLBACK');
  if(scenario==='begin')assert.ok(!calls.includes('SELECT 1;'));
  if(scenario==='insert')assert.ok(!calls.includes('COMMIT'));
  if(scenario==='existing'||scenario==='read')assert.ok(!calls.includes('SELECT 1;'));
 }
});
