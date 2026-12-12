// Read-only catalog + receipt reconciliation. Does not apply DDL or certify deployment.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';
import {auditExport} from './native-ledger-offline-audit.mjs';
const kinds=['columns','constraint','index','trigger','routine','table_security'];
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const check=(ok,code)=>{if(!ok)throw Error(code)};
export function compareCatalog(production,rehearsal){
 check(production?.major===rehearsal?.major&&Number.isInteger(production?.major)&&production?.search_path===rehearsal?.search_path&&typeof production?.search_path==='string','CATALOG_CONTEXT_MISMATCH');
 const index=s=>{
  check(s.truncated===false&&Array.isArray(s.rows)&&s.rows.length===s.totalRowCount,'INCOMPLETE_CATALOG');
  const m=new Map();
  for(const r of s.rows){
   check(kinds.includes(r.kind)&&hex(r.identity_hash)&&hex(r.fingerprint),'INVALID_CATALOG_ROW');
   const k=r.kind+':'+r.identity_hash;check(!m.has(k),'DUPLICATE_CATALOG_IDENTITY');m.set(k,r);
  }
  check(kinds.every(k=>s.rows.some(r=>r.kind===k)),'INCOMPLETE_CATALOG_KINDS');return m;
 };
 const a=index(production),b=index(rehearsal);
 return kinds.map(kind=>{
  const ar=[...a.values()].filter(r=>r.kind===kind),br=[...b.values()].filter(r=>r.kind===kind);
  const key=r=>r.kind+':'+r.identity_hash;
  const missing=br.filter(r=>!a.has(key(r))).map(r=>r.identity_hash);
  const extra=ar.filter(r=>!b.has(key(r))).map(r=>r.identity_hash);
  const changed=ar.filter(r=>b.has(key(r))&&b.get(key(r)).fingerprint!==r.fingerprint).map(r=>r.identity_hash);
  return {kind,production:ar.length,rehearsal:br.length,missing,extra,changed};
 });
}
export function endpointConfig(env,prefix){
 const raw=env[prefix+'_URL'],host=env[prefix+'_EXPECTED_HOST'],database=env[prefix+'_EXPECTED_DATABASE'],role=env[prefix+'_EXPECTED_ROLE'];
 check(raw&&host&&database&&role&&env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','EXPLICIT_TLS_TARGET_REQUIRED');
 const u=new URL(raw);
 check(['postgres:','postgresql:'].includes(u.protocol)&&u.hostname===host&&u.pathname==='/'+database&&decodeURIComponent(u.username)===role&&u.password&&!u.hash&&u.searchParams.getAll('sslmode').length===1&&u.searchParams.get('sslmode')==='verify-full'&&[...u.searchParams.keys()].every(k=>k==='sslmode'),'TARGET_MISMATCH');
 u.search='';return {host,database,role,url:u.toString()};
}
export async function collectCatalog(client,target){
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const {rows}=await client.query("SELECT current_database() AS db,current_user AS role,session_user AS login,current_setting('server_version_num')::int AS version,current_setting('search_path') AS search_path,current_setting('transaction_read_only') AS ro");
  const r=rows[0];check(rows.length===1&&r.db===target.database&&r.role===target.role&&r.login===target.role&&r.ro==='on','LIVE_TARGET_MISMATCH');
  const fingerprints=await client.query(readFileSync(new URL('./v249-schema-definition-fingerprints.sql',import.meta.url),'utf8'));
  const security=await client.query(readFileSync(new URL('./v330-table-security-fingerprints.sql',import.meta.url),'utf8'));
  const scope=await client.query("SELECT count(*)::int AS scoped,count(*) FILTER(WHERE relrowsecurity)::int AS rls,count(*) FILTER(WHERE relforcerowsecurity)::int AS force_rls FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','legal_entity_id','source_tenant_id'))");
  const present=await client.query("SELECT to_regclass('rticore_migration_control.applied') IS NOT NULL AS ledger,to_regclass('rticore_migration_control.target') IS NOT NULL AS marker");
  let ledger=null;
  if(present.rows[0]?.ledger&&present.rows[0]?.marker){
   const marker=await client.query('SELECT branch_id,scope FROM rticore_migration_control.target WHERE singleton');
   const receipts=await client.query('SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied ORDER BY applied_at,path');
   ledger={observed_branch_id:target.branch,marker:marker.rows.length===1?marker.rows[0]:null,rows:receipts.rows};
  }
  await client.query('ROLLBACK');
  return {major:Math.floor(r.version/10000),search_path:r.search_path,rows:[...fingerprints.rows,...security.rows],totalRowCount:fingerprints.rowCount+security.rowCount,truncated:false,scope:scope.rows[0],ledger};
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
}
function git(...args){return execFileSync('git',args,{maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore']});}
const digest=b=>createHash('sha256').update(b).digest('hex');
export function sourceVerifier(head){
 const ancestors=new Set(),cache=new Map();
 return row=>{try{
  if(!/^[a-f0-9]{40}$/.test(row.source_sha||'')||! /^(deployment\/hostinger\/migrations|sql\/native-postgres)\/\d{4}_[a-z0-9_]+\.sql$/.test(row.path))return false;
  if(!ancestors.has(row.source_sha)){git('merge-base','--is-ancestor',row.source_sha,head);ancestors.add(row.source_sha);}
  const k=row.source_sha+':'+row.path;if(!cache.has(k))cache.set(k,digest(git('show',k)));return cache.get(k)===row.sha256;
 }catch{return false;}};
}
async function main(){
 const prod=endpointConfig(process.env,'RTICORE_CUTOVER_PRODUCTION'),stage=endpointConfig(process.env,'RTICORE_CUTOVER_REHEARSAL');
 prod.branch=process.env.RTICORE_CUTOVER_PRODUCTION_BRANCH;stage.branch=process.env.RTICORE_CUTOVER_REHEARSAL_BRANCH;
 check(prod.host!==stage.host&&prod.branch!==stage.branch&&[prod.branch,stage.branch].every(b=>/^br-[a-z0-9-]+$/.test(b||'')),'DISTINCT_TARGETS_REQUIRED');
 const head=git('rev-parse','HEAD').toString().trim(),manifest=nativeMigrationManifest(),verify=sourceVerifier(head);
 check(manifest.every(m=>digest(git('show',head+':'+m.path))===m.sha256),'DIRTY_MIGRATION_SOURCE');
 const {default:pg}=await import('pg');
 const clients=[prod,stage].map(t=>new pg.Client({connectionString:t.url,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000,statement_timeout:30000}));
 try{
  await Promise.all(clients.map(c=>c.connect()));
  const [a,b]=await Promise.all(clients.map((c,i)=>collectCatalog(c,[prod,stage][i])));
  const differences=compareCatalog(a,b);
  const audit=x=>x.ledger?auditExport(manifest,x.ledger,verify):{ledger_complete:false,recorded_count:0,expected_count:manifest.length,action:'native_ledger_absent_or_incomplete'};
  console.log(JSON.stringify({scope:'catalog_and_migration_metadata_only',release_sha:head,production_scope:a.scope,rehearsal_scope:b.scope,production_ledger:audit(a),rehearsal_ledger:audit(b),differences,production_certified:false,decision:'REVIEW_REQUIRED',limitations:['operator must independently verify endpoint-to-branch mapping','not policy correctness, column grants, application data parity, recovery or authenticated UAT']},null,2));
 }finally{await Promise.allSettled(clients.map(c=>c.end()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('CUTOVER_RECONCILIATION_FAILED_CLOSED');process.exitCode=1;});
