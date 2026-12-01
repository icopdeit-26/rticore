// Run from a restricted Hostinger cron/service account; never an automatic approval/posting job.
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {assertRuntimeLeastPrivilege} from './hostinger-runtime-privileges.mjs';
const {Client}=pg;
const env=process.env;
if(env.RTICORE_FG_MAINTENANCE_ENABLED!=='1'||!env.RTICORE_FG_MAINTENANCE_DATABASE_URL||!env.RTICORE_FG_MAINTENANCE_EXPECTED_DATABASE||!env.RTICORE_FG_MAINTENANCE_TENANT||!env.RTICORE_FG_MAINTENANCE_ENTITY||!env.RTICORE_FG_MAINTENANCE_ACTOR||env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('Explicit FlexGuard maintenance configuration required');
const u=new URL(env.RTICORE_FG_MAINTENANCE_DATABASE_URL);
if(!['postgres:','postgresql:'].includes(u.protocol)||u.searchParams.getAll('sslmode').length!==1||u.searchParams.get('sslmode')!=='verify-full'||[...u.searchParams.keys()].some(k=>k!=='sslmode')||decodeURIComponent(u.pathname.slice(1))!==env.RTICORE_FG_MAINTENANCE_EXPECTED_DATABASE)throw Error('Database scope or TLS invalid');
u.search='';
const db=new Client({connectionString:u.toString(),ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000,statement_timeout:30000});
try {
 await db.connect();
 const identity=(await db.query('SELECT current_database() AS db,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
 if(!identity||identity.db!==env.RTICORE_FG_MAINTENANCE_EXPECTED_DATABASE||identity.rolsuper||identity.rolcreatedb||identity.rolcreaterole||identity.rolbypassrls)throw Error('Unexpected or privileged maintenance role');
 await assertRuntimeLeastPrivilege(db);
 const args=[env.RTICORE_FG_MAINTENANCE_TENANT,env.RTICORE_FG_MAINTENANCE_ENTITY,env.RTICORE_FG_MAINTENANCE_ACTOR];
 if(env.RTICORE_NATIVE_JOB_QUEUE_ENABLED!=='1')throw Error('Explicit native job queue enablement required');
 // Every queue write, claim, side effect and failure acknowledgement uses
 // its own scoped transaction on this dedicated connection. Never use
 // session-wide settings or fall back to an unscoped query.
 const scoped=async work=>{
  await db.query('BEGIN');
  try{
   const prior=(await db.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant,nullif(current_setting('rticore.legal_entity_id',true),'') AS entity,nullif(current_setting('rticore.report_owner_email',true),'') AS owner")).rows;
   if(prior.length!==1||prior[0].tenant!==null||prior[0].entity!==null||prior[0].owner!==null)throw Error('Maintenance scope contaminated');
   await db.query("SELECT set_config('rticore.tenant_id',$1,true),set_config('rticore.legal_entity_id',$2,true)",args.slice(0,2));
   const auth=(await db.query('SELECT rticore_fg_maintenance_actor($1,$2,$3) AS allowed',args)).rows;
   if(auth.length!==1||auth[0].allowed!==true)throw Error('Maintenance authorization denied');
   const value=await work();
   await db.query('COMMIT');return value;
  }catch(e){
   await db.query('ROLLBACK');throw e;
  }
 };
 // Five minute idempotency window; repeated cron invocations do not duplicate work.
 await scoped(async()=>{
  const bucket=String((await db.query('SELECT floor(extract(epoch from statement_timestamp())/300)::bigint AS bucket')).rows[0]?.bucket);
  if(!/^\d+$/.test(bucket))throw Error('Maintenance clock unavailable');
  for(const kind of ['flexguard_retry','flexguard_expiry']){
   await db.query("INSERT INTO rticore_native_jobs(id,tenant_id,legal_entity_id,kind,idempotency_key,requested_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,legal_entity_id,kind,idempotency_key) DO NOTHING",[randomUUID(),args[0],args[1],kind,'scheduled-'+kind+'-'+bucket,args[2]]);
  }
 });
 const outcomes=[];
 for(let i=0;i<2;i++){
  const token=randomUUID();
  const job=await scoped(async()=>(await db.query('SELECT * FROM rticore_native_job_claim($1,$2,$3,$4)',[...args,token])).rows[0]);
  if(!job)break;
  try{
   await scoped(async()=>{
    // Lock the claimed row during side effects; a stale worker must not execute.
    const owned=(await db.query("SELECT id FROM rticore_native_jobs WHERE tenant_id=$1 AND legal_entity_id=$2 AND id=$3 AND lease_token=$4 AND status='running' AND lease_until>clock_timestamp() FOR UPDATE",[args[0],args[1],job.job_id,token])).rows[0];
    if(!owned)throw Error('Lease lost');
    if(job.job_kind==='flexguard_retry')await db.query('SELECT * FROM rticore_fg_retry_due($1,$2,$3,$4,25)',[...args,env.RTICORE_FG_MAINTENANCE_PERIOD||null]);
    else if(job.job_kind==='flexguard_expiry')await db.query('SELECT * FROM rticore_fg_expiry_due($1,$2,$3,25)',args);
    else throw Error('Unsupported job kind');
    const done=(await db.query("SELECT rticore_native_job_finish($1,$2,$3,$4,$5,true) AS ok FROM rticore_native_jobs WHERE tenant_id=$1 AND legal_entity_id=$2 AND id=$4 AND lease_token=$5 AND status='running' AND lease_until>clock_timestamp()",[...args,job.job_id,token])).rows[0];
    if(done?.ok!==true)throw Error('Job finish rejected');
   });
   outcomes.push('succeeded');
  }catch{
   const failed=await scoped(async()=>(await db.query('SELECT rticore_native_job_finish($1,$2,$3,$4,$5,false) AS ok',[...args,job.job_id,token])).rows[0]);
   outcomes.push(failed?.ok===true?'retry_or_dead_letter':'lease_lost');
  }
 }
 // Structured, bounded telemetry: no actor, tenant, credentials or raw SQL in logs.
 const counts=Object.fromEntries(['succeeded','retry_or_dead_letter','lease_lost'].map(status=>[status,outcomes.filter(x=>x===status).length]));
 console.log(JSON.stringify({event:'native_operations_cycle',outcomes,claimed:outcomes.length,counts,idle:outcomes.length===0,automatic_approval:false,automatic_posting:false}));
 if(outcomes.some(x=>x!=='succeeded'))process.exitCode=1;
}finally{await db.end()}
