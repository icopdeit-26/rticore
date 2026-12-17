import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRecovery,recoveryDigestSQL,recoveryCatalogSQL,compareRecoveryLedger} from '../scripts/native-recovery-data-parity.mjs';
const row={name:'example',columns:[['id','text']]};
const digest='a'.repeat(64);
function mock(rows=[row],d=digest,n='2'){
 const commands=[];
 return {commands,async query(q){commands.push(q);
 if(q.includes('AS schema_present'))return {rows:[{schema_present:false,target_present:false,applied_present:false}]};
 if(q.includes('jsonb_agg'))return {rows};
 if(q.includes('string_agg'))return {rows:[{n,digest:d}]};
 return {rows:[],command:q.startsWith('BEGIN')?'BEGIN':q};}};
}
test('identical data and columns, read-only snapshots and no digest output',async()=>{
 const a=mock(),b=mock();const r=await verifyRecovery(a,b);
 assert.equal(r.complete,true);assert.equal(r.matched,1);assert.equal(r.sourceRecords,'2');
 assert.ok(!JSON.stringify(r).includes(digest));
 assert.ok(a.commands[0].includes('READ ONLY'));assert.ok(b.commands.includes('SET LOCAL row_security=off'));
 assert.equal(a.commands.at(-1),'COMMIT');
});
test('mismatch and additive schema handling',async()=>{
 assert.equal((await verifyRecovery(mock(),mock([row],'b'.repeat(64)))).complete,false);
 const other={name:'extra',columns:[['id','text']]};
 assert.equal((await verifyRecovery(mock(),mock([row,other]))).complete,false);
 assert.equal((await verifyRecovery(mock(),mock([row,other]),{allowAdditionalTables:true})).complete,true);
 assert.equal((await verifyRecovery(mock(),mock([{...row,columns:[['id','int']]}]))).complete,false);
});
test('invalid or empty inventory fails closed and rolls back',async()=>{
 const a=mock([]),b=mock();await assert.rejects(verifyRecovery(a,b),/EMPTY_PUBLIC_INVENTORY/);
 assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
});
test('quoted identifiers cannot become SQL syntax',()=>{
 assert.ok(recoveryDigestSQL('x"; DROP TABLE y;--').includes('public."x""; DROP TABLE y;--"'));
});

test('both endpoints use canonical session settings before reading inventory',async()=>{
 const a=mock(),b=mock(); await verifyRecovery(a,b);
 const required=["SET LOCAL search_path = pg_catalog","SET LOCAL TimeZone = 'UTC'","SET LOCAL DateStyle = 'ISO, YMD'","SET LOCAL IntervalStyle = 'iso_8601'","SET LOCAL extra_float_digits = 3","SET LOCAL bytea_output = 'hex'","SET LOCAL lc_monetary = 'C'"];
 for(const c of [a,b]){const i=c.commands.findIndex(q=>q.includes('jsonb_agg'));for(const setting of required){assert.ok(c.commands.indexOf(setting)>0&&c.commands.indexOf(setting)<i,setting);}}
 assert.ok(recoveryDigestSQL('example').includes('ORDER BY h COLLATE "C"'));
});
test('session canonicalization failure aborts and rolls back both endpoints',async()=>{
 const a=mock(),b=mock(); const query=b.query.bind(b); b.query=async q=>{if(q.includes('TimeZone'))throw Error('setting failed');return query(q);};
 await assert.rejects(verifyRecovery(a,b),/setting failed/);
 assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
 assert.ok(!a.commands.some(q=>q.includes('jsonb_agg')));
});

const catalogCategories=['columns','constraints','indexes','routines','triggers','sequences','views','policies','owners','grants','routine_grants'];
function catalogMock({different=false,invalid=false,isCalled=true,sequenceValue='7',invalidState=false}={}){
 const client=mock();const query=client.query.bind(client);
 client.query=async q=>{if(q.includes("AS routine_grants")){client.commands.push(q);return {rows:[Object.fromEntries(catalogCategories.map(k=>[k,{n:'1',digest:invalid?'invalid':different&&k==='constraints'?'b'.repeat(64):digest}]))]};}if(q.includes('SELECT sequencename AS name'))return {rows:[{name:'fixture_seq'}]};if(q.includes('SELECT last_value::text AS last_value,is_called'))return {rows:[{last_value:sequenceValue,is_called:invalidState?'invalid':isCalled}]};return query(q);};return client;
}
test('exact catalog mode compares all categories in the read-only transaction',async()=>{
 const a=catalogMock(),b=catalogMock();const result=await verifyRecovery(a,b,{compareCatalog:true});
 assert.equal(result.complete,true);assert.equal(result.catalog.categories.length,11);assert.ok(result.catalog.categories.every(c=>c.matched));assert.ok(!JSON.stringify(result).includes(digest));
 assert.ok(a.commands.findIndex(q=>q.includes('AS routine_grants'))<a.commands.indexOf('COMMIT'));
 assert.ok(recoveryCatalogSQL().includes('pg_get_constraintdef'));
});
test('catalog mismatch fails verification without exposing digests',async()=>{
 const result=await verifyRecovery(catalogMock(),catalogMock({different:true}),{compareCatalog:true});assert.equal(result.complete,false);assert.deepEqual(result.catalog.categories.filter(c=>!c.matched).map(c=>c.category),['constraints']);
});
test('malformed catalog evidence rolls back and additive mode is rejected',async()=>{
 const a=catalogMock(),b=catalogMock({invalid:true});await assert.rejects(verifyRecovery(a,b,{compareCatalog:true}),/INVALID_CATALOG_DIGEST/);assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
 await assert.rejects(verifyRecovery(mock(),mock(),{compareCatalog:true,allowAdditionalTables:true}),/CATALOG_REQUIRES_EXACT_MODE/);
});

import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const restoreScript=fileURLToPath(new URL('../scripts/native-independent-encrypted-restore.sh',import.meta.url));
test('restore operator script parses and requires explicit confirmation',()=>{
 assert.equal(spawnSync('bash',['-n',restoreScript]).status,0);
 const r=spawnSync('bash',[restoreScript],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.notEqual(r.status,0);assert.match(r.stderr,/Explicit isolated restore confirmation required/);
});
test('isolated restore command contract with synthetic executables, not a real restore',()=>{
 const root=mkdtempSync(join(tmpdir(),'rticore-restore-contract-'));
 try{
  const bin=join(root,'bin'),backup=join(root,'backup'),evidence=join(root,'evidence');
  for(const d of [bin,backup,evidence])mkdirSync(d);
  const archive='synthetic encrypted archive fixture',metadata='source_host=source.example.invalid\\nsource_database=source_db\\nserver_version_num=180000\\nsource_tls=verified\\nstatus=encrypted_dump_created_not_restore_certified\\n'.replaceAll('\\n','\n');
  const digest=x=>createHash('sha256').update(x).digest('hex'),a=digest(archive),m=digest(metadata);
  for(const [name,value] of Object.entries({'database.dump.age':archive,'metadata.txt':metadata,'SHA256SUMS':a+'  database.dump.age\n'+m+'  metadata.txt\n',COMPLETE:'synthetic complete'}))writeFileSync(join(backup,name),value);
  const marker=join(root,'restore-called'),key=join(root,'identity'),pass=join(root,'passfile');
  writeFileSync(key,'synthetic');writeFileSync(pass,'synthetic');
  const mock=(name,body)=>writeFileSync(join(bin,name),'#!/bin/bash\nset -eu\n'+body+'\n',{mode:0o700});
  mock('psql','case "$*" in *server_version_num*) printf "180000|restore_db|restore_operator|t\\n";; *) printf "%s\\n" "$MOCK_EMPTY";; esac');
  mock('age','[[ "$MOCK_DECRYPT" == ok ]] || exit 3; cat "${@: -1}"');
  mock('pg_restore','if [[ "$1" == --version ]]; then echo "pg_restore (PostgreSQL) 18.1"; exit 0; fi; printf "%s\\n" "$*" > "$MOCK_MARKER"; cat >/dev/null; [[ "$MOCK_RESTORE" == ok ]]');
  const env={PATH:bin+':'+process.env.PATH,PGHOST:'target.example.invalid',PGPORT:'5432',PGDATABASE:'restore_db',PGUSER:'restore_operator',PGPASSFILE:pass,RTICORE_RESTORE_CONFIRM:'independently_verified_empty_isolated_target',RTICORE_RESTORE_EXPECTED_HOST:'target.example.invalid',RTICORE_RESTORE_EXPECTED_DATABASE:'restore_db',RTICORE_RESTORE_BACKUP_DIR:backup,RTICORE_RESTORE_AGE_IDENTITY:key,RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256:a,RTICORE_RESTORE_EXPECTED_METADATA_SHA256:m,RTICORE_RESTORE_EVIDENCE_DIR:evidence,MOCK_MARKER:marker,MOCK_EMPTY:'t',MOCK_DECRYPT:'ok',MOCK_RESTORE:'ok'};
  const run=extra=>spawnSync('bash',[restoreScript],{env:{...env,...extra},encoding:'utf8'});
  for(const override of [{PGHOST:'source.example.invalid',RTICORE_RESTORE_EXPECTED_HOST:'source.example.invalid'},{MOCK_EMPTY:'f'},{MOCK_DECRYPT:'bad'},{RTICORE_RESTORE_EXPECTED_ARCHIVE_SHA256:'0'.repeat(64)}]){
   const result=run(override);assert.notEqual(result.status,0,result.stderr);assert.equal(existsSync(marker),false);
  }
  assert.ok(readdirSync(evidence).every(d=>!existsSync(join(evidence,d,'RESTORE_COMPLETE'))));
  const failed=run({MOCK_RESTORE:'bad'});assert.notEqual(failed.status,0);
  assert.ok(readdirSync(evidence).every(d=>!existsSync(join(evidence,d,'RESTORE_COMPLETE'))));
  const result=run({});assert.equal(result.status,0,result.stderr);
  const args=readFileSync(marker,'utf8');assert.match(args,/--single-transaction/);assert.match(args,/--exit-on-error/);assert.doesNotMatch(args,/--clean|--create|--no-owner|--no-privileges/);
  const complete=readdirSync(evidence).filter(d=>existsSync(join(evidence,d,'RESTORE_COMPLETE')));assert.equal(complete.length,1);
  assert.match(readFileSync(join(evidence,complete[0],'restore-result.txt'),'utf8'),/status=restored_not_parity_certified/);
 }finally{rmSync(root,{recursive:true,force:true});}
});


test('maintenance transactions stop after ambiguous commit or rollback and never acknowledge failure',async()=>{
 const {createMaintenanceScope,runMaintenanceJob,MaintenanceTransactionUncertain}=await import('../scripts/native-operations-transaction.mjs');
 for(const fault of ['begin','begin-tag','scope','auth','commit','commit-tag','rollback','rollback-tag']){
  const calls=[];let ack=0;
  const db={query:async sql=>{
   calls.push(sql);
   if(sql==='BEGIN'&&fault==='begin')throw Error('begin failed');
   if(sql==='BEGIN'&&fault==='begin-tag')return {command:'UNKNOWN'};
   if(sql.includes("nullif(current_setting("))return {rows:[{tenant:fault==='scope'?'wrong':null,entity:null,owner:null,source:null}]};
   if(sql.includes('AS allowed'))return {rows:[{allowed:fault!=='auth'}]};
   if(sql==='COMMIT'&&fault==='commit')throw Error('connection interrupted');
   if(sql==='COMMIT'&&fault==='commit-tag')return {command:'ROLLBACK'};
   if(sql==='ROLLBACK'&&fault==='rollback')throw Error('connection interrupted');
   if(sql==='ROLLBACK'&&fault==='rollback-tag')return {command:'UNKNOWN'};
   return {command:sql,rows:[]};
  }};
  const scoped=createMaintenanceScope(db,['t','e','actor']);
  await assert.rejects(runMaintenanceJob(scoped,async()=>{if(fault==='rollback'||fault==='rollback-tag')throw Error('business failure');},async()=>{ack++;return {ok:true};}),MaintenanceTransactionUncertain);
  assert.equal(ack,0,fault);
  const count=calls.length;
  await assert.rejects(scoped(async()=>{throw Error('must not execute');}),MaintenanceTransactionUncertain);
  assert.equal(calls.length,count,fault);
 }
});

test('maintenance failure acknowledgement requires a confirmed rollback and separately scoped transaction',async()=>{
 const {createMaintenanceScope,runMaintenanceJob}=await import('../scripts/native-operations-transaction.mjs');
 const calls=[];let ack=0;
 const db={query:async(sql,args)=>{
  calls.push(sql);
  if(sql.includes("nullif(current_setting("))return {rows:[{tenant:null,entity:null,owner:null,source:null}]};
  if(sql.includes('set_config'))assert.deepEqual(args,['t','e']);
  if(sql.includes('AS allowed')){assert.deepEqual(args,['t','e','actor']);return {rows:[{allowed:true}]};}
  return {command:sql,rows:[]};
 }};
 const scoped=createMaintenanceScope(db,['t','e','actor']);
 const result=await runMaintenanceJob(scoped,async()=>{calls.push('work');throw Error('business failure');},async()=>{calls.push('ack');ack++;return {ok:true};});
 assert.equal(result,'retry_or_dead_letter');assert.equal(ack,1);
 assert.equal(calls.filter(x=>x==='BEGIN').length,2);
 assert.ok(calls.indexOf('work')<calls.indexOf('ROLLBACK'));
 assert.ok(calls.indexOf('ROLLBACK')<calls.lastIndexOf('BEGIN'));
 assert.ok(calls.lastIndexOf('BEGIN')<calls.indexOf('ack'));
 assert.equal(calls.at(-1),'COMMIT');
 assert.equal(await runMaintenanceJob(scoped,async()=>{},async()=>{throw Error('must not acknowledge');}),'succeeded');
 assert.equal(await runMaintenanceJob(scoped,async()=>{throw Error('lease lost');},async()=>({ok:false})),'lease_lost');
});

test('exact recovery detects sequence state mismatch even when catalog hashes agree',async()=>{
 for(const options of [{isCalled:false},{sequenceValue:'8'}]){
  const result=await verifyRecovery(catalogMock(),catalogMock(options),{compareCatalog:true});
  assert.equal(result.complete,false);
  assert.deepEqual(result.catalog.categories.filter(c=>!c.matched).map(c=>c.category),['sequences']);
 }
 const a=catalogMock(),b=catalogMock({invalidState:true});
 await assert.rejects(verifyRecovery(a,b,{compareCatalog:true}),/INVALID_SEQUENCE_STATE/);
 assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
});

test('exact catalog grant fingerprint includes explicit column ACLs',()=>{
 const sql=recoveryCatalogSQL();
 assert.match(sql,/aclexplode\(col\.attacl\)/);
 assert.match(sql,/col\.attname::text AS column_name/);
 assert.match(sql,/NULL::text AS column_name/);
});

test('maintenance refuses all four contaminated scopes and incomplete scope shape before authorization',async()=>{
 const {createMaintenanceScope,runMaintenanceJob,MaintenanceTransactionUncertain}=await import('../scripts/native-operations-transaction.mjs');
 const clean={tenant:null,entity:null,owner:null,source:null};
 for(const prior of [...Object.keys(clean).map(key=>({...clean,[key]:'synthetic-scope'})),{tenant:null,entity:null,owner:null}]){
  const calls=[];let work=0,ack=0;
  const db={query:async sql=>{
   calls.push(sql);
   if(sql.includes('current_setting'))return {rows:[prior]};
   return {command:sql,rows:[]};
  }};
  const scoped=createMaintenanceScope(db,['t','e','actor']);
  await assert.rejects(runMaintenanceJob(scoped,async()=>{work++;},async()=>{ack++;}),MaintenanceTransactionUncertain);
  assert.deepEqual([work,ack],[0,0]);
  assert.equal(calls.length,3);
  assert.match(calls[1],/rticore\.cams_source_tenant_id/);
  assert.equal(calls[2],'ROLLBACK');
  await assert.rejects(scoped(async()=>{work++;}),MaintenanceTransactionUncertain);
  assert.equal(calls.length,3);
 }
});

function ledgerMock(state='present',receiptDigest=digest){
 return {async query(q){
 if(q.includes('AS schema_present'))return {rows:[{schema_present:state!=='absent',target_present:state==='present',applied_present:state==='present'}]};
 if(q.includes('"target"'))return {rows:[{n:'1',digest}]};
 if(q.includes('"applied"'))return {rows:[{n:'43',digest:receiptDigest}]};
 throw Error('Unexpected query');
 }};
}
test('recovery detects missing or changed migration ledger without disclosing row digests',async()=>{
 const a=ledgerMock(),b=ledgerMock();
 const same=await compareRecoveryLedger(a,b);assert.equal(same.matched,true);assert.equal(same.sourceReceiptCount,'43');assert.equal(same.ledgerCertified,false);
 assert.ok(!JSON.stringify(same).includes(digest));
 for(const other of [ledgerMock('absent'),ledgerMock('partial'),ledgerMock('present','b'.repeat(64))])assert.equal((await compareRecoveryLedger(a,other)).matched,false);
 assert.equal((await compareRecoveryLedger(ledgerMock('partial'),ledgerMock('partial'))).matched,false);
 const absent=await compareRecoveryLedger(ledgerMock('absent'),ledgerMock('absent'));assert.equal(absent.matched,true);assert.equal(absent.ledgerCertified,false);
});
test('exact recovery mode includes migration ledger and rejects ledger mismatch',async()=>{
 const a=catalogMock(),b=catalogMock(),aq=a.query.bind(a),bq=b.query.bind(b);
 a.query=q=>q.includes('AS schema_present')||q.includes('FROM rticore_migration_control.')?ledgerMock().query(q):aq(q);
 b.query=q=>q.includes('AS schema_present')||q.includes('FROM rticore_migration_control.')?ledgerMock('present','b'.repeat(64)).query(q):bq(q);
 const result=await verifyRecovery(a,b,{compareCatalog:true});assert.equal(result.catalog.complete,true);assert.equal(result.migrationLedger.matched,false);assert.equal(result.complete,false);
});

test('native migration receipt counts accept decimal digits only',async()=>{
 for(const n of ['0','1','43','9007199254740993']){
  const client=ledgerMock(),query=client.query.bind(client);
  client.query=async q=>q.includes('"applied"')?{rows:[{n,digest}]}:query(q);
  const result=await compareRecoveryLedger(client,client);
  assert.equal(result.matched,true);assert.equal(result.sourceReceiptCount,n);
 }
 for(const n of ['', '1e2', '-1', ' 1', '1.2', 'd', 43]){
  const client=ledgerMock(),query=client.query.bind(client);
  client.query=async q=>q.includes('"applied"')?{rows:[{n,digest}]}:query(q);
  await assert.rejects(compareRecoveryLedger(client,client),/INVALID_NATIVE_LEDGER_DIGEST/);
 }
});

test('recovery refuses duplicate or malformed table and column inventory',async()=>{
 for(const inventory of [[row,row],[{name:'example',columns:[['id','text'],['id','text']]}],[{name:'example',columns:[]}],[{name:'example',columns:[['id',null]]}]]){
  const a=mock(inventory),b=mock();
  await assert.rejects(verifyRecovery(a,b),/INVALID_PUBLIC_INVENTORY/);
  assert.equal(a.commands.at(-1),'ROLLBACK');
 }
 const a=mock();
 await assert.rejects(verifyRecovery(a,a),/DISTINCT_RECOVERY_CLIENTS_REQUIRED/);
});
test('recovery requires typed digest counts and confirmed transaction boundaries',async()=>{
 for(const n of [2,'-1','1e2','']){
  await assert.rejects(verifyRecovery(mock([row],digest,n),mock()),/INVALID_DIGEST_RESULT/);
 }
 for(const fault of ['BEGIN','COMMIT','disconnect']){
  const a=mock(),b=mock(),query=b.query.bind(b);
  b.query=async q=>{
   if(fault==='BEGIN'&&q.startsWith('BEGIN'))return {command:'UNKNOWN'};
   if(fault==='COMMIT'&&q==='COMMIT')return {command:'ROLLBACK'};
   if(fault==='disconnect'&&q==='COMMIT')throw Error('connection lost');
   return query(q);
  };
  await assert.rejects(verifyRecovery(a,b),/RECOVERY_TRANSACTION_UNCONFIRMED|connection lost/);
  assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
 }
});
