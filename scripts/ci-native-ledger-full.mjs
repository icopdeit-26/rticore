// Disposable GitHub Actions PostgreSQL only. Not a Neon or production migration entrypoint.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';
import {applyReviewedMigration,readLedger} from './native-migration-ledger.mjs';

const env=process.env;
assert.equal(env.CI,'true');
assert.equal(env.GITHUB_ACTIONS,'true');
assert.equal(env.PGHOST,'127.0.0.1');
assert.equal(env.PGPORT,'5432');
assert.equal(env.PGUSER,'cams_ci');
assert.equal(env.PGDATABASE,'cams_docking_ci');
for(const name of ['PGSERVICE','PGHOSTADDR','PGOPTIONS','PGSERVICEFILE'])assert.ok(!env[name],name+' must not redirect CI');
assert.ok(env.PGPASSWORD,'CI service password required');
const mode=process.argv[2];
assert.ok(['--apply','--verify'].includes(mode)&&process.argv.length===3);
const sourceSha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.match(sourceSha,/^[a-f0-9]{40}$/);
const manifest=nativeMigrationManifest();
assert.equal(manifest.length,43);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const tracked=new Map(manifest.map(entry=>[entry.path,digest(execFileSync('git',['show',sourceSha+':'+entry.path],{maxBuffer:16*1024*1024}))]));
assert.ok(manifest.every(entry=>tracked.get(entry.path)===entry.sha256),'checked out migration differs from tracked source');
const target={branch:'br-ci-local',database:'cams_docking_ci',owner:'cams_ci',sourceSha,verifySource:row=>row.source_sha===sourceSha&&tracked.get(row.path)===row.sha256};
const client=new pg.Client({host:'127.0.0.1',port:5432,database:'cams_docking_ci',user:'cams_ci',password:env.PGPASSWORD,ssl:false,connectionTimeoutMillis:10000,statement_timeout:120000});
try{
 await client.connect();
 const identity=(await client.query("SELECT current_database() AS db,current_user AS actor,session_user AS login,host(inet_server_addr()) AS host,inet_server_port() AS port")).rows[0];
 assert.equal(identity.db,target.database);assert.equal(identity.actor,target.owner);assert.equal(identity.login,target.owner);assert.equal(identity.port,5432);
 // Docker service has a private address; TCP connection is independently pinned to loopback above.
 assert.ok(identity.host,'TCP identity required');
 if(mode==='--apply'){
  const prior=(await client.query("SELECT to_regnamespace('rticore_migration_control') IS NULL AS fresh")).rows[0];
  assert.equal(prior.fresh,true,'disposable ledger must start empty');
  await client.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rticore_app') THEN CREATE ROLE rticore_app NOLOGIN; END IF; END $$");
  await client.query(readFileSync('deployment/hostinger/native-migration-ledger-bootstrap.sql','utf8'));
  await client.query("INSERT INTO rticore_migration_control.target(singleton,branch_id,scope) VALUES(true,'br-ci-local','isolated_staging')");
  const initial=await readLedger(client,target,manifest);
  assert.equal(initial.missing.length,manifest.length);
  for(const entry of manifest){
   const result=await applyReviewedMigration(client,{target,manifest,path:entry.path,expectedSha:entry.sha256,sourceSha,bytes:readFileSync(entry.path)});
   assert.equal(result.status,'applied',entry.path);
  }
  for(const entry of manifest){
   const result=await applyReviewedMigration(client,{target,manifest,path:entry.path,expectedSha:entry.sha256,sourceSha,bytes:readFileSync(entry.path)});
   assert.equal(result.status,'already_recorded',entry.path);
  }
 }
 const audit=await readLedger(client,target,manifest);
 assert.equal(audit.complete,true);assert.deepEqual(audit.invalid,[]);assert.deepEqual(audit.missing,[]);
 const receipts=(await client.query('SELECT stream,path,version,sha256,source_sha,applied_at,applied_by FROM rticore_migration_control.applied ORDER BY applied_at,path')).rows;
 assert.equal(receipts.length,manifest.length);
 assert.ok(receipts.every(row=>row.applied_by===target.owner));
 const acl=(await client.query("SELECT has_schema_privilege('rticore_app','rticore_migration_control','USAGE') AS app_usage,has_table_privilege('rticore_app','rticore_migration_control.applied','INSERT') AS app_insert")).rows[0];
 assert.equal(acl.app_usage,false);assert.equal(acl.app_insert,false);
 if(mode==='--verify'){
  mkdirSync('artifacts/wave09',{recursive:true});
  writeFileSync('artifacts/wave09/native-ledger-receipts.json',JSON.stringify({scope:'disposable_ci_only',source_sha:sourceSha,receipt_count:receipts.length,manifest_count:manifest.length,complete:true,production_certified:false,receipts},null,2)+'\n');
 }
 console.log('PASS: '+receipts.length+'/'+manifest.length+' actual disposable CI migration receipts ('+mode+')');
}finally{await client.end();}
