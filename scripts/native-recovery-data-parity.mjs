import {pathToFileURL} from 'node:url';

const requireCondition=(ok,message)=>{if(!ok)throw Error(message);};
const quoteIdent=name=>'"'+String(name).replaceAll('"','""')+'"';
const inventorySQL=`SELECT c.relname AS name,
 jsonb_agg(jsonb_build_array(a.attname::text,format_type(a.atttypid,a.atttypmod)) ORDER BY a.attname COLLATE "C") AS columns
 FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
 GROUP BY c.relname ORDER BY c.relname COLLATE "C"`;
export function recoveryDigestSQL(name){
 const table='public.'+quoteIdent(name);
 return `SELECT count(*)::text AS n,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE "C"),''),'UTF8')),'hex') AS digest
 FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h FROM ${table} t) s`;
}
export async function verifyRecovery(source,target,{allowAdditionalTables=false}={}){
 const clients=[source,target];
 try{
  for(const c of clients){
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   await c.query('SET LOCAL row_security=off');
   // Canonicalize session-dependent PostgreSQL JSON representations before hashing.
   await c.query("SET LOCAL search_path = pg_catalog");
   await c.query("SET LOCAL TimeZone = 'UTC'");
   await c.query("SET LOCAL DateStyle = 'ISO, YMD'");
   await c.query("SET LOCAL IntervalStyle = 'iso_8601'");
   await c.query("SET LOCAL extra_float_digits = 3");
   await c.query("SET LOCAL bytea_output = 'hex'");
   await c.query("SET LOCAL lc_monetary = 'C'");
   await c.query("SET LOCAL statement_timeout='120s'");
  }
  const [a,b]=await Promise.all(clients.map(c=>c.query(inventorySQL)));
  requireCondition(a.rows.length>0&&b.rows.length>0,'EMPTY_PUBLIC_INVENTORY');
  const map=new Map(b.rows.map(r=>[r.name,r]));
  const extra=b.rows.filter(r=>!a.rows.some(x=>x.name===r.name)).map(r=>r.name);
  const mismatch=[];let matched=0,records=0n,nonempty=0;
  for(const r of a.rows){
   const t=map.get(r.name);
   if(!t||JSON.stringify(r.columns)!==JSON.stringify(t.columns)){mismatch.push({table:r.name,reason:'missing_or_column_type_mismatch'});continue;}
   const [x,y]=await Promise.all(clients.map(c=>c.query(recoveryDigestSQL(r.name))));
   requireCondition(x.rows.length===1&&y.rows.length===1&&/^\d+$/.test(x.rows[0].n)&&/^\d+$/.test(y.rows[0].n)&&/^[a-f0-9]{64}$/.test(x.rows[0].digest)&&/^[a-f0-9]{64}$/.test(y.rows[0].digest),'INVALID_DIGEST_RESULT');
   const n=BigInt(x.rows[0].n);records+=n;if(n>0n)nonempty++;
   if(x.rows[0].n===y.rows[0].n&&x.rows[0].digest===y.rows[0].digest)matched++;
   else mismatch.push({table:r.name,reason:'row_count_or_digest_mismatch'});
  }
  for(const c of clients)await c.query('COMMIT');
  return {complete:mismatch.length===0&&(allowAdditionalTables||extra.length===0),sourceTables:a.rows.length,targetTables:b.rows.length,matched,sourceRecords:records.toString(),nonemptyTables:nonempty,additionalTables:extra,mismatch};
 }catch(e){await Promise.allSettled(clients.map(c=>c.query('ROLLBACK')));throw e;}
}
function endpoint(prefix){
 const u=new URL(process.env[prefix+'_DATABASE_URL']||'');
 requireCondition(['postgres:','postgresql:'].includes(u.protocol)&&u.username&&u.password&&u.hostname===process.env[prefix+'_EXPECTED_HOST']&&u.pathname==='/'+process.env[prefix+'_EXPECTED_DATABASE']&&u.searchParams.getAll('sslmode').length===1&&u.searchParams.get('sslmode')==='verify-full'&&[...u.searchParams.keys()].every(x=>x==='sslmode')&&!u.hash,'ENDPOINT_IDENTITY_OR_TLS_INVALID');
 requireCondition(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','TLS_REQUIRED');u.search='';return u;
}
async function main(){
 requireCondition(process.env.RTICORE_RECOVERY_CHECK_CONFIRM==='read_only_independently_verified_endpoints','EXPLICIT_CONFIRMATION_REQUIRED');
 const a=endpoint('RTICORE_RECOVERY_SOURCE'),b=endpoint('RTICORE_RECOVERY_TARGET');
 requireCondition(a.hostname!==b.hostname||a.pathname!==b.pathname,'DISTINCT_ENDPOINTS_REQUIRED');
 const pg=(await import('pg')).default;
 const clients=[a,b].map(u=>new pg.Client({connectionString:u.toString(),ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000}));
 try{
  await Promise.all(clients.map(c=>c.connect()));
  const result=await verifyRecovery(...clients,{allowAdditionalTables:process.env.RTICORE_RECOVERY_ALLOW_ADDITIONAL_TABLES==='1'});
  console.log(JSON.stringify(result,null,2));if(!result.complete)process.exitCode=2;
 }finally{await Promise.allSettled(clients.map(c=>c.end()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('Recovery verification failed closed. Inspect endpoints and privileges privately.');process.exitCode=1;});
