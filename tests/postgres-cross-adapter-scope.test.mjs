import test from 'node:test';
import assert from 'node:assert/strict';
import {executeAuthorizedEntityBatch} from '../src/lib/postgres-entity-scope.ts';
import {executePersonalReport} from '../src/lib/postgres-report-scope.ts';
import {executeAtomicBatch} from '../src/lib/postgres-atomic-batch.ts';
const token='a'.repeat(43);
const clean={tenant:null,entity:null,owner:null,source:null};
const actor={email:'synthetic@example.invalid',role:'finance'};
const adapters=[
 ['atomic',(pool)=>executeAtomicBatch(pool,[{sql:'SELECT 1',args:[]}]),/ATOMIC_SCOPE_POOL_CONTAMINATED/],
 ['entity',(pool)=>executeAuthorizedEntityBatch(pool,{sessionToken:token,tenant:'defendit360',entity:'synthetic-entity',capability:'synthetic-capability',expectedActor:actor},[{sql:'SELECT 1',args:[]}]),/ENTITY_SCOPE_POOL_CONTAMINATED/],
 ['report',(pool)=>executePersonalReport(pool,{sessionToken:token,tenant:'defendit360',email:actor.email,assignedRole:actor.role},{kind:'list'}),/REPORT_SCOPE_POOL_CONTAMINATED/],
];
function fixture(prior){
 const calls=[];let released=false,discard;
 const client={async query(sql){calls.push(sql);if(sql.includes('current_setting'))return {rows:[prior]};if(sql.includes('rticore_iam_sessions'))return {rows:[actor]};return {rows:[],rowCount:1,command:sql.split(' ')[0]};},release(error){released=true;discard=error;}};
 return {pool:{async connect(){return client;}},calls,release:()=>({released,discard})};
}
for(const [name,run,denied] of adapters){
 test(name+' rejects every contaminated shared-pool scope before authorization',async()=>{
  for(const key of Object.keys(clean)){
   const f=fixture({...clean,[key]:'synthetic-contamination'});
   await assert.rejects(run(f.pool),denied);
   assert.equal(f.calls.length,3);
   assert.match(f.calls[1],/rticore\.cams_source_tenant_id/);
   assert.equal(f.calls[2],'ROLLBACK');
   assert.equal(f.release().released,true);
   assert.ok(f.release().discard instanceof Error);
  }
 });
 test(name+' fails closed if source-scope result is absent',async()=>{
  const {source,...incomplete}=clean;
  const f=fixture(incomplete);
  await assert.rejects(run(f.pool),denied);
  assert.ok(f.release().discard instanceof Error);
 });
 test(name+' clean scope authorizes and commits normally',async()=>{
  const f=fixture(clean);
  await run(f.pool);
  assert.equal(f.calls.at(-1),'COMMIT');
  assert.equal(f.release().released,true);
  assert.equal(f.release().discard,undefined);
 });
}

test('entity scope rejects ambiguous transaction command tags and discards the connection',async()=>{
 const run=adapters.find(a=>a[0]==='entity')[1];
 for(const fault of ['begin','begin-missing','commit','commit-missing','rollback','rollback-missing']){
  const calls=[];let releases=0,discarded;
  const pool={connect:async()=>({query:async sql=>{
   calls.push(sql);
   if(sql.startsWith('BEGIN'))return {rows:[],command:fault==='begin'?'UNKNOWN':fault==='begin-missing'?undefined:'BEGIN'};
   if(sql.includes('current_setting'))return {rows:[clean]};
   if(sql.includes('rticore_iam_sessions'))return {rows:[actor]};
   if(sql==='SELECT 1'&&fault.startsWith('rollback'))throw Error('fixture work failed');
   if(sql==='COMMIT')return {rows:[],command:fault==='commit'?'ROLLBACK':fault==='commit-missing'?undefined:'COMMIT'};
   if(sql==='ROLLBACK')return {rows:[],command:fault==='rollback'?'UNKNOWN':fault==='rollback-missing'?undefined:'ROLLBACK'};
   return {rows:[],command:'SELECT'};
  },release:error=>{releases++;discarded=error;}})};
  await assert.rejects(run(pool),/UNCONFIRMED|fixture work failed/);
  assert.equal(releases,1,fault);assert.ok(discarded instanceof Error,fault);
  assert.equal(calls.filter(q=>q==='SELECT 1').length,fault.startsWith('begin')?0:1);
  assert.equal(calls.at(-1),'ROLLBACK');
 }
});
