// Disposable GitHub Actions only. Real reviewed source bytes, real PostgreSQL, real receipts.
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';
import {applyReviewedMigration,readLedger} from './native-migration-ledger.mjs';
import {cutoverCheckpoint,verifyCutoverCheckpoint} from './ci-cutover-checkpoint.mjs';

const e=process.env;
assert.equal(e.CI,'true');
assert.equal(e.GITHUB_ACTIONS,'true');
assert.equal(e.PGHOST,'127.0.0.1');
assert.equal(e.PGPORT,'5432');
assert.equal(e.PGUSER,'cams_ci');
assert.equal(e.PGDATABASE,'cams_docking_ci');
assert.ok(!e.PGSERVICE&&!e.PGHOSTADDR&&!e.PGOPTIONS);
const database='rticore_full_ledger_ci';
const config={host:'127.0.0.1',port:5432,user:'cams_ci',password:e.PGPASSWORD,ssl:false,connectionTimeoutMillis:5000,statement_timeout:120000};
const control=new pg.Client({...config,database:'cams_docking_ci'});
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const manifest=nativeMigrationManifest();
assert.equal(manifest.length,43,'review manifest additions explicitly before adjusting acceptance');
const sources=new Map(manifest.map(m=>[m.path,execFileSync('git',['show',sha+':'+m.path],{maxBuffer:16*1024*1024})]));
for(const m of manifest){assert.equal(hash(sources.get(m.path)),m.sha256);assert.equal(hash(readFileSync(m.path)),m.sha256);}
const target={branch:'br-ci-full-ledger',database,owner:'cams_ci',sourceSha:sha,verifySource:r=>r.source_sha===sha&&sources.has(r.path)&&hash(sources.get(r.path))===r.sha256};
await control.connect();
let client;
try{
 const id=(await control.query('SELECT current_database() AS db,current_user AS role,session_user AS login')).rows[0];
 assert.deepEqual(id,{db:'cams_docking_ci',role:'cams_ci',login:'cams_ci'});
 // Never reuse a DB with historical receipts; CREATE DATABASE fails closed if it exists.
 await control.query('CREATE DATABASE rticore_full_ledger_ci');
 const existing=(await control.query("SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='rticore_app'")).rows;
 if(!existing.length)await control.query('CREATE ROLE rticore_app NOLOGIN NOSUPERUSER NOBYPASSRLS');
 else assert.ok(!existing[0].rolsuper&&!existing[0].rolbypassrls);
 client=new pg.Client({...config,database});
 await client.connect();
 assert.deepEqual((await client.query('SELECT current_database() AS db,current_user AS role,session_user AS login')).rows[0],{db:database,role:'cams_ci',login:'cams_ci'});
 await client.query(readFileSync('rticore_postgresql_schema.sql','utf8'));
 await client.query(readFileSync('deployment/hostinger/native-migration-ledger-bootstrap.sql','utf8'));
 await client.query("INSERT INTO rticore_migration_control.target(singleton,branch_id,scope) VALUES(true,$1,'isolated_staging')",[target.branch]);
 const initial=await readLedger(client,target,manifest);
 assert.equal(initial.complete,false);assert.equal(initial.next,manifest[0].path);assert.equal(initial.missing.length,43);
 const apply=m=>applyReviewedMigration(client,{target,manifest,path:m.path,expectedSha:m.sha256,sourceSha:sha,bytes:sources.get(m.path)});
 await assert.rejects(apply(manifest[1]),/MIGRATION_OUT_OF_ORDER/);
 let beforeCutover;
 for(let i=0;i<manifest.length;i++){
   const m=manifest[i];
   const receipt=await apply(m);
   assert.equal(receipt.status,'applied',m.path);
   const state=await readLedger(client,target,manifest);
   assert.deepEqual(state.invalid,[]);
   assert.equal(state.missing.length,manifest.length-i-1);
   assert.equal(state.next,manifest[i+1]?.path??null);
   if(m.path.endsWith('/0071_native_ai_request_budget.sql'))beforeCutover=await cutoverCheckpoint(client,'before');
   // Match the existing rehearsal baseline: canonical triggers follow the first two structural migrations.
   if(i===1){
     await client.query(readFileSync('tests/flexguard-commercial-fixture.sql','utf8'));
     await client.query(readFileSync('rticore_postgresql_triggers.sql','utf8'));
   }
 }
 for(const m of manifest)assert.equal((await apply(m)).status,'already_recorded',m.path);
 const final=await readLedger(client,target,manifest);
 assert.deepEqual(final,{complete:true,invalid:[],missing:[],next:null});
 const rows=(await client.query('SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied ORDER BY applied_at,path')).rows;
 assert.equal(rows.length,manifest.length);
 assert.equal((await client.query("SELECT has_schema_privilege('rticore_app','rticore_migration_control','USAGE') AS allowed")).rows[0].allowed,false);
 assert.equal((await client.query("SELECT EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.rticore_finance_role_assignments'::regclass AND t.tgname='rticore_fin_role_review' AND t.tgenabled IN ('O','A') AND position('to_jsonb(NEW)' in p.prosrc)>0) AS enabled")).rows[0].enabled,true);
 assert.ok(beforeCutover,'pre-cutover checkpoint absent');
 const cutover=verifyCutoverCheckpoint(beforeCutover,await cutoverCheckpoint(client,'after'));
 mkdirSync('artifacts/wave09',{recursive:true});
 writeFileSync('artifacts/wave09/production-gap-cutover-evidence.json',JSON.stringify({...cutover,source_sha:sha,ordered_receipts:rows.length},null,2)+'\n');
 writeFileSync('artifacts/wave09/full-native-ledger-evidence.json',JSON.stringify({scope:'disposable_ci_actual_ordered_replay',source_sha:sha,expected:manifest.length,applied:rows.length,ordered_complete:final.complete,duplicate_replay:'already_recorded',finance_guard_present:true,production_applied:null,receipts:rows},null,2)+'\n');
 console.log('PASS: 43/43 actual ordered native migration receipts; disposable CI only');
}finally{if(client)await client.end();await control.end();}
