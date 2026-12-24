import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {compareCatalog,endpointConfig,expectedNeonTarget,collectCatalog,ledgerPresence,cutoverBlockers,buildScopedReview} from '../scripts/native-cutover-reconciliation.mjs';
import {nativeMigrationManifest} from '../scripts/native-migration-manifest.mjs';
const kinds=['columns','constraint','index','trigger','routine','table_security'];
const row=(kind,id=1,fp=2)=>({kind,identity_hash:String(id).repeat(64),fingerprint:String(fp).repeat(64)});
const identity={project_id:'test-project-123',branch_id:'br-stage-123',endpoint_id:'ep-stage-123'};
const target={database:'db',role:'audit',project:identity.project_id,branch:identity.branch_id,endpoint:identity.endpoint_id};
const snap=rows=>({major:18,search_path:'public',rows,totalRowCount:rows.length,truncated:false});
test('catalog identifies missing, extra and changed separately without conflating identity',()=>{
 const a=kinds.map(k=>row(k)),b=kinds.map(k=>row(k));
 a.push(row('columns',3));b.push(row('columns',4));b[1]=row('constraint',1,5);
 const out=compareCatalog(snap(a),snap(b));
 assert.deepEqual(out[0].missing,['4'.repeat(64)]);assert.deepEqual(out[0].extra,['3'.repeat(64)]);
 assert.deepEqual(out[1].changed,['1'.repeat(64)]);
 assert.throws(()=>compareCatalog({...snap(a),major:16},snap(b)),/CONTEXT/);
 assert.throws(()=>compareCatalog({...snap(a),truncated:true},snap(b)),/INCOMPLETE/);
 assert.throws(()=>compareCatalog(snap([...a,a[0]]),snap(b)),/DUPLICATE/);
});
test('historical observed receipt hashes match current source bytes; no claim of live production application',()=>{
 const e=JSON.parse(readFileSync('docs/evidence/v304-synthetic-ledger-observation-20261210.json','utf8'));
 assert.equal(e.production_certified,false);assert.equal(e.rows.length,43);
 assert.equal(new Set(e.rows.map(r=>r.path)).size,43);
 const manifest=nativeMigrationManifest();
 const present=manifest.filter(m=>e.rows.some(r=>r.path===m.path));
 assert.deepEqual(present.map(m=>m.path),e.rows.map(r=>r.path));
 for(const r of e.rows){assert.match(r.source_sha,/^[0-9a-f]{40}$/);assert.equal(createHash('sha256').update(readFileSync(r.path)).digest('hex'),r.sha256);}
});
test('target configuration rejects missing TLS, wrong host and extra options',()=>{
 const env={X_URL:'postgresql://audit:fake@stage.example.invalid/db?sslmode=verify-full',X_EXPECTED_HOST:'stage.example.invalid',X_EXPECTED_DATABASE:'db',X_EXPECTED_ROLE:'audit'};
 assert.equal(endpointConfig(env,'X').host,'stage.example.invalid');
 for(const url of [env.X_URL.replace('verify-full','require'),env.X_URL.replace('stage.','other.'),env.X_URL+'&options=x'])assert.throws(()=>endpointConfig({...env,X_URL:url},'X'));
});
test('catalog collection fails closed on wrong runtime identity without running inventory',async()=>{
 const calls=[];const client={async query(sql){calls.push(sql);return {rows:[{db:'wrong',role:'audit',login:'audit',ro:'on'}]};}};
 await assert.rejects(collectCatalog(client,{database:'expected',role:'audit'}),/LIVE_TARGET_MISMATCH/);
 assert.equal(calls.length,3);assert.equal(calls.at(-1),'ROLLBACK');
});

test('table security parity detects policy or runtime privilege drift and refuses legacy incomplete snapshots',()=>{
 const a=kinds.map(k=>row(k)),b=kinds.map(k=>row(k));
 b[b.length-1]=row('table_security',1,8);
 assert.deepEqual(compareCatalog(snap(a),snap(b)).at(-1).changed,['1'.repeat(64)]);
 assert.throws(()=>compareCatalog(snap(a.slice(0,-1)),snap(b)),/INCOMPLETE_CATALOG_KINDS/);
});
test('collector reads security inventory within the same read-only snapshot and rolls back',async()=>{
 const calls=[];const client={async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT current_database'))return {rows:[{db:'db',role:'audit',login:'audit',version:180000,search_path:'public',ro:'on',...identity}]};
  if(sql.includes('WITH defs AS'))return {rows:kinds.slice(0,-1).map(k=>row(k)),rowCount:5};
  if(sql.includes('WITH security_defs AS'))return {rows:[row('table_security')],rowCount:1};
  if(sql.includes('AS scoped'))return {rows:[{scoped:1,rls:0,force_rls:0}]};
  if(sql.includes('AS scope_columns'))return {rows:[{table_name:'fixture',scope_columns:['tenant_id'],rls:false,forced:false,policy_count:0,public_policy_count:0}]};
  if(sql.includes('to_regclass'))return {rows:[{ledger:false,marker:false}]};
  return {rows:[]};
 }};
 const snapshot=await collectCatalog(client,target);
 assert.equal(snapshot.totalRowCount,6);
 assert.deepEqual(snapshot.identity,identity);
 assert.equal(compareCatalog(snapshot,snapshot).at(-1).changed.length,0);
 assert.equal(calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 assert.equal(calls.at(-1),'ROLLBACK');
});

test('ledger state distinguishes partial bootstrap from absent or complete objects',()=>{
 assert.equal(ledgerPresence({ledger:false,marker:false}),'absent');
 assert.equal(ledgerPresence({ledger:true,marker:false}),'partial');
 assert.equal(ledgerPresence({ledger:false,marker:true}),'partial');
 assert.equal(ledgerPresence({ledger:true,marker:true}),'present');
 assert.throws(()=>ledgerPresence({ledger:'true',marker:false}),/INVALID_LEDGER_PRESENCE/);
});
test('cutover gate holds missing, partial or unverified receipts, scope gaps and schema drift',()=>{
 const clean={ledgerState:'present',scope:{scoped:2,rls:2,force_rls:2}};
 const diff=kinds.map(kind=>({kind,missing:[],extra:[],changed:[]}));
 const base={production:clean,rehearsal:clean,differences:diff,productionLedger:{ledger_complete:true},rehearsalLedger:{ledger_complete:true}};
 assert.deepEqual(cutoverBlockers(base),{blockers:[],decision:'REVIEW_REQUIRED',production_certified:false});
 for(const state of ['absent','partial']){
  const result=cutoverBlockers({...base,production:{...clean,ledgerState:state}});
  assert.equal(result.decision,'HOLD');assert.ok(result.blockers.includes('PRODUCTION_LEDGER_'+state.toUpperCase()));
 }
 assert.ok(cutoverBlockers({...base,rehearsalLedger:{ledger_complete:false}}).blockers.includes('REHEARSAL_LEDGER_UNVERIFIED'));
 assert.ok(cutoverBlockers({...base,production:{...clean,scope:{scoped:2,rls:1,force_rls:0}}}).blockers.includes('PRODUCTION_SCOPED_RLS_REVIEW'));
 assert.ok(cutoverBlockers({...base,differences:diff.map((d,i)=>i?d:{...d,changed:['fingerprint']})}).blockers.includes('CATALOG_DRIFT_REVIEW'));
 assert.throws(()=>cutoverBlockers({...base,production:{...clean,scope:{scoped:1,rls:2,force_rls:1}}}),/INVALID_SCOPE_COUNTS/);
 assert.throws(()=>cutoverBlockers({...base,differences:diff.slice(1)}),/INVALID_DIFFERENCES/);
});

const scopedRow=(table,options={})=>({table_name:table,scope_columns:['tenant_id'],rls:true,forced:true,policy_count:1,public_policy_count:0,...options});
const scopedSnapshot=rows=>({scopedInventory:rows,scope:{scoped:rows.length,rls:rows.filter(x=>x.rls).length,force_rls:rows.filter(x=>x.forced).length}});
test('scoped review separates absent tables, scope drift and policy metadata from policy certification',()=>{
 const p=scopedSnapshot([scopedRow('shared',{rls:false,forced:false,policy_count:0}),scopedRow('prod_only'),scopedRow('clean')]);
 const s=scopedSnapshot([scopedRow('shared',{scope_columns:['tenant_id','legal_entity_id'],public_policy_count:1}),scopedRow('stage_only'),scopedRow('clean')]);
 const result=buildScopedReview(p,s);
 assert.equal(result.productionCandidates,3);assert.equal(result.rehearsalCandidates,3);assert.equal(result.reviewRequired,3);
 assert.deepEqual(result.rows.find(x=>x.table==='clean').flags,[]);
 assert.ok(result.rows.find(x=>x.table==='shared').flags.includes('SCOPE_COLUMN_DRIFT'));
 assert.ok(result.rows.find(x=>x.table==='shared').flags.includes('PRODUCTION_NO_POLICY'));
 assert.ok(result.rows.find(x=>x.table==='shared').flags.includes('REHEARSAL_PUBLIC_POLICY_REVIEW'));
 assert.ok(result.rows.find(x=>x.table==='shared').flags.includes('POLICY_METADATA_DRIFT'));
 assert.ok(result.rows.find(x=>x.table==='prod_only').flags.includes('PRODUCTION_ONLY_SCOPE_CANDIDATE'));
 assert.ok(result.rows.find(x=>x.table==='stage_only').flags.includes('REHEARSAL_ONLY_SCOPE_CANDIDATE'));
 assert.equal(result.policyCorrectnessCertified,false);
});
test('scoped review refuses duplicate, inconsistent or malformed metadata',()=>{
 const row=scopedRow('x'),good=scopedSnapshot([row]);
 for(const bad of [scopedSnapshot([row,row]),scopedSnapshot([scopedRow('x',{public_policy_count:2})]),scopedSnapshot([scopedRow('x',{scope_columns:['unknown']})]),scopedSnapshot([scopedRow('x',{scope_columns:['tenant_id','tenant_id']})])]){
  assert.throws(()=>buildScopedReview(bad,good),/INVALID_SCOPED_INVENTORY/);
 }
 assert.throws(()=>buildScopedReview({...good,scope:{...good.scope,scoped:2}},good),/INCOMPLETE_SCOPED_INVENTORY/);
 assert.throws(()=>buildScopedReview({...good,scope:{...good.scope,rls:0}},good),/SCOPED_INVENTORY_COUNT_MISMATCH/);
});

test('cutover operator target requires independent project, branch and endpoint identifiers',()=>{
 const env={X_PROJECT:identity.project_id,X_BRANCH:identity.branch_id,X_ENDPOINT:identity.endpoint_id};
 assert.deepEqual(expectedNeonTarget(env,'X'),{project:identity.project_id,branch:identity.branch_id,endpoint:identity.endpoint_id});
 for(const key of Object.keys(env)){
  assert.throws(()=>expectedNeonTarget({...env,[key]:undefined},'X'),/EXPLICIT_NEON_TARGET_REQUIRED/);
  assert.throws(()=>expectedNeonTarget({...env,[key]:'postgresql://user:secret@host'},'X'),/EXPLICIT_NEON_TARGET_REQUIRED/);
 }
});
test('catalog collection rejects mismatched or missing observed Neon identities before inventory or receipt reads',async()=>{
 for(const key of Object.keys(identity))for(const bad of [null,'wrong-id']){
  const calls=[];
  const client={async query(sql){
   calls.push(sql);
   return {rows:[{db:'db',role:'audit',login:'audit',ro:'on',...identity,[key]:bad}]};
  }};
  await assert.rejects(collectCatalog(client,target),/LIVE_NEON_TARGET_MISMATCH/);
  assert.equal(calls.length,3);
  assert.equal(calls.at(-1),'ROLLBACK');
 }
});
test('catalog receipt export binds the branch to connected server metadata',async()=>{
 const calls=[];const client={async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT current_database'))return {rows:[{db:'db',role:'audit',login:'audit',version:180000,search_path:'public',ro:'on',...identity}]};
  if(sql.includes('WITH defs AS'))return {rows:kinds.slice(0,-1).map(k=>row(k)),rowCount:5};
  if(sql.includes('WITH security_defs AS'))return {rows:[row('table_security')],rowCount:1};
  if(sql.includes('AS scoped'))return {rows:[{scoped:1,rls:0,force_rls:0}]};
  if(sql.includes('AS scope_columns'))return {rows:[{table_name:'fixture',scope_columns:['tenant_id'],rls:false,forced:false,policy_count:0,public_policy_count:0}]};
  if(sql.includes('to_regclass'))return {rows:[{ledger:true,marker:true}]};
  if(sql.startsWith('SELECT branch_id,scope'))return {rows:[{branch_id:'br-inherited-wrong-marker',scope:'isolated_staging'}]};
  if(sql.startsWith('SELECT stream,path'))return {rows:[]};
  return {rows:[]};
 }};
 const snapshot=await collectCatalog(client,target);
 assert.deepEqual(snapshot.identity,identity);
 assert.equal(snapshot.ledger.observed_branch_id,identity.branch_id);
 assert.equal(snapshot.ledger.marker.branch_id,'br-inherited-wrong-marker');
 assert.equal(calls.at(-1),'ROLLBACK');
});
