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
// Include sequence ownership, not just its numeric parameters. Detached serial
// sequences otherwise look identical after restore.
export const recoverySequenceCatalogSQL="SELECT s.schemaname,s.sequencename,s.data_type,s.start_value,s.min_value,s.max_value,s.increment_by,s.cycle,s.cache_size,s.last_value,\n (SELECT coalesce(jsonb_agg(jsonb_build_array(tn.nspname,t.relname,a.attname,d.deptype) ORDER BY tn.nspname COLLATE \"C\",t.relname COLLATE \"C\",a.attname COLLATE \"C\",d.deptype),'[]'::jsonb)\n FROM pg_class c JOIN pg_namespace sn ON sn.oid=c.relnamespace\n JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=c.oid AND d.objsubid=0 AND d.refclassid='pg_class'::regclass AND d.refobjsubid>0 AND d.deptype IN ('a','i')\n JOIN pg_class t ON t.oid=d.refobjid JOIN pg_namespace tn ON tn.oid=t.relnamespace\n JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid\n WHERE c.relkind='S' AND sn.nspname=s.schemaname AND c.relname=s.sequencename) AS owned_by\n FROM pg_sequences s WHERE s.schemaname='public'";
// Exact public-catalog comparison only; not a full cluster/restore certification.
const catalogQueries={
  "columns": "SELECT c.relname AS tbl,a.attname AS col,a.attnum AS ordinal,format_type(a.atttypid,a.atttypmod) AS typ,a.attnotnull AS required,a.attidentity AS identity,a.attgenerated AS generated,pg_get_expr(d.adbin,d.adrelid) AS def FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped",
  "constraints": "SELECT c.relname AS tbl,k.conname AS name,pg_get_constraintdef(k.oid,true) AS def,k.convalidated AS valid FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid WHERE c.relnamespace='public'::regnamespace",
  "indexes": "SELECT tablename AS tbl,indexname AS name,indexdef AS def FROM pg_indexes WHERE schemaname='public'",
  "routines": "SELECT p.proname AS name,pg_get_function_identity_arguments(p.oid) AS args,pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p','w')",
  "triggers": "SELECT c.relname AS tbl,t.tgname AS name,pg_get_triggerdef(t.oid,true) AS def,t.tgenabled AS enabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal",
  "sequences": recoverySequenceCatalogSQL,
  "views": "SELECT schemaname,viewname,viewowner,definition FROM pg_views WHERE schemaname='public'",
  "policies": "SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public'",
  "owners": "SELECT relname,relkind,pg_get_userbyid(relowner) AS owner,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','S','f')",
  "grants": "SELECT c.relname,c.relkind,CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,pg_get_userbyid(a.grantor) AS grantor,a.privilege_type,a.is_grantable FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::\"char\" ELSE 'r'::\"char\" END,c.relowner))) a WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','S','f')",
  "routine_grants": "SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS args,pg_get_userbyid(p.proowner) AS owner,CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,pg_get_userbyid(a.grantor) AS grantor,a.privilege_type,a.is_grantable FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.pronamespace='public'::regnamespace"
};
export function recoveryCatalogSQL(){
 return 'SELECT '+Object.entries(catalogQueries).map(([key,q])=>`(SELECT jsonb_build_object('n',count(*)::text,'digest',encode(sha256(convert_to(coalesce(string_agg(to_jsonb(x)::text,chr(10) ORDER BY to_jsonb(x)::text COLLATE "C"),''),'UTF8')),'hex')) FROM (${q}) x) AS ${key}`).join(',');
}
async function compareRecoveryCatalog(source,target){
 const [a,b]=await Promise.all([source,target].map(client=>client.query(recoveryCatalogSQL())));
 requireCondition(a.rows.length===1&&b.rows.length===1,'INVALID_CATALOG_RESULT');
 const results=Object.keys(catalogQueries).map(category=>{
  const x=a.rows[0][category],y=b.rows[0][category];
  requireCondition(x&&y&&typeof x.n==='string'&&typeof y.n==='string'&&/^[0-9]+$/.test(x.n)&&/^[0-9]+$/.test(y.n)&&typeof x.digest==='string'&&typeof y.digest==='string'&&/^[a-f0-9]{64}$/.test(x.digest)&&/^[a-f0-9]{64}$/.test(y.digest),'INVALID_CATALOG_DIGEST');
  return {category,sourceCount:x.n,targetCount:y.n,matched:x.n===y.n&&x.digest===y.digest};
 });
 return {complete:results.every(x=>x.matched),categories:results};
}
export async function verifyRecovery(source,target,{allowAdditionalTables=false,compareCatalog=false}={}){
 requireCondition(!(allowAdditionalTables&&compareCatalog),'CATALOG_REQUIRES_EXACT_MODE');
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
  const catalog=compareCatalog?await compareRecoveryCatalog(source,target):null;
  for(const c of clients)await c.query('COMMIT');
  return {complete:mismatch.length===0&&(allowAdditionalTables||extra.length===0)&&(!catalog||catalog.complete),...(catalog?{catalog}:{}),sourceTables:a.rows.length,targetTables:b.rows.length,matched,sourceRecords:records.toString(),nonemptyTables:nonempty,additionalTables:extra,mismatch};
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
  const result=await verifyRecovery(...clients,{allowAdditionalTables:process.env.RTICORE_RECOVERY_ALLOW_ADDITIONAL_TABLES==='1',compareCatalog:process.env.RTICORE_RECOVERY_COMPARE_CATALOG==='1'});
  console.log(JSON.stringify(result,null,2));if(!result.complete)process.exitCode=2;
 }finally{await Promise.allSettled(clients.map(c=>c.end()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('Recovery verification failed closed. Inspect endpoints and privileges privately.');process.exitCode=1;});
