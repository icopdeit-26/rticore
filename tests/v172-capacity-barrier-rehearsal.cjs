// Explicit isolated clone only. Requires the existing V171 synthetic A/B fixture.
// Never execute against production. Run node tests/v172-capacity-barrier-rehearsal.cjs.
'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
async function main(){
 assert.equal(process.env.RTICORE_REHEARSAL_CONFIRM,'v171-capacity-concurrency-20261130');
 const url=process.env.RTICORE_REHEARSAL_DATABASE_URL;
 assert.ok(url,'Set the isolated clone runtime URL privately');
 const pool=new Pool({connectionString:url,max:2,connectionTimeoutMillis:10000,statement_timeout:15000});
 let a,b;
 try{
  a=await pool.connect();b=await pool.connect();
  for(const c of [a,b]){
   const r=(await c.query("SELECT current_user AS actor,session_user AS login,EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rticore_capacity_guard_v171' AND NOT rolbypassrls AND NOT rolcanlogin) AS guard,EXISTS(SELECT 1 FROM public.rticore_resource_people WHERE id='v171-person' AND tenant_id='v161-ta' AND capacity_pd_month=10) AS fixture")).rows[0];
   assert.deepEqual(r,{actor:'rticore_app',login:'rticore_app',guard:true,fixture:true});
  }
  const month=process.env.RTICORE_REHEARSAL_MONTH;
  assert.match(month||'',/^20[0-9]{2}-(0[1-9]|1[0-2])$/);
  assert.notEqual(month,'2026-12','Use an unused synthetic test month');
  const begin=async(c,entity)=>{
   await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
   await c.query("SELECT set_config('rticore.tenant_id','v161-ta',true),set_config('rticore.legal_entity_id',$1,true)",[entity]);
   const r=(await c.query("SELECT pg_backend_pid() AS pid, txid_current_snapshot()::text AS snap,(SELECT count(*)::int FROM public.rticore_resource_allocations WHERE person_id='v171-person' AND allocation_month=$1) AS existing",[month])).rows[0];
   assert.equal(r.existing,0);return r;
  };
  const [sa,sb]=await Promise.all([begin(a,'v161-ea'),begin(b,'v161-eb')]);
  assert.notEqual(sa.pid,sb.pid);
  const insert=async(c,suffix,opp)=>{await c.query("INSERT INTO public.rticore_resource_allocations(id,tenant_id,opportunity_id,person_id,allocation_month,work_role,person_days,daily_cost_snapshot,created_by) VALUES($1,'v161-ta',$2,'v171-person',$3,'analyst',7,100,'qa@example.invalid')",['v172-'+month+'-'+suffix,opp,month]);await c.query('COMMIT')};
  // Both snapshots established before either writer starts.
  const results=await Promise.allSettled([insert(a,'a','v171-oa'),insert(b,'b','v171-ob')]);
  const accepted=results.filter(r=>r.status==='fulfilled');
  const denied=results.filter(r=>r.status==='rejected');
  assert.equal(accepted.length,1);assert.equal(denied.length,1);
  assert.equal(denied[0].reason.code,'40001','Overlapping snapshots must produce serialization failure');
  await Promise.allSettled([a.query('ROLLBACK'),b.query('ROLLBACK')]);
  // Retry the losing writer in a new transaction; global cap must now reject it.
  const loser=results[0].status==='rejected'?{c:a,e:'v161-ea',o:'v171-oa',s:'a'}:{c:b,e:'v161-eb',o:'v171-ob',s:'b'};
  await begin(loser.c,loser.e);
  await assert.rejects(insert(loser.c,loser.s,loser.o),/RESOURCE_CAPACITY_CONFLICT/);
  await loser.c.query('ROLLBACK');
  console.log(JSON.stringify({status:'PASS',distinct_backends:[sa.pid,sb.pid],accepted:1,serialization_failure:1,retry_capacity_rejected:1}));
 }finally{
  for(const c of [a,b])if(c){await c.query('ROLLBACK').catch(()=>{});c.release()}
  await pool.end();
 }
}
main().catch(e=>{console.error(e.code||e.name,e.message);process.exitCode=1});
