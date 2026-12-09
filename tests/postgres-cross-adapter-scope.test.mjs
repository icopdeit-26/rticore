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
 const client={async query(sql){calls.push(sql);if(sql.includes('current_setting'))return {rows:[prior]};if(sql.includes('rticore_iam_sessions'))return {rows:[actor]};return {rows:[],rowCount:1};},release(error){released=true;discard=error;}};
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
