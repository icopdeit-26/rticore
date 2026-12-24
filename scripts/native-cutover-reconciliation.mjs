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
// Require operator-supplied Neon inventory IDs and corroborate them in the same
// read-only transaction as the receipts. A configured branch is not evidence.
export function expectedNeonTarget(env,prefix){
 const project=env[prefix+'_PROJECT'],branch=env[prefix+'_BRANCH'],endpoint=env[prefix+'_ENDPOINT'];
 check(typeof project==='string'&&/^[a-z0-9][a-z0-9_-]{2,95}$/.test(project)
  &&typeof branch==='string'&&/^br-[a-z0-9][a-z0-9-]{2,92}$/.test(branch)
  &&typeof endpoint==='string'&&/^ep-[a-z0-9][a-z0-9-]{2,92}$/.test(endpoint),'EXPLICIT_NEON_TARGET_REQUIRED');
 return {project,branch,endpoint};
}
export function ledgerPresence(row){
 check(row&&typeof row.ledger==='boolean'&&typeof row.marker==='boolean','INVALID_LEDGER_PRESENCE');
 return row.ledger&&row.marker?'present':row.ledger||row.marker?'partial':'absent';
}
export function cutoverBlockers({production,rehearsal,differences,productionLedger,rehearsalLedger}){
 const blockers=[];
 for(const [label,snapshot,ledger] of [['PRODUCTION',production,productionLedger],['REHEARSAL',rehearsal,rehearsalLedger]]){
  check(['present','partial','absent'].includes(snapshot.ledgerState),'INVALID_LEDGER_STATE');
  if(snapshot.ledgerState!=='present')blockers.push(label+'_LEDGER_'+snapshot.ledgerState.toUpperCase());
  else if(ledger?.ledger_complete!==true)blockers.push(label+'_LEDGER_UNVERIFIED');
  const s=snapshot.scope;
  check(s&&[s.scoped,s.rls,s.force_rls].every(Number.isSafeInteger)&&s.scoped>=0&&s.force_rls>=0&&s.force_rls<=s.rls&&s.rls<=s.scoped,'INVALID_SCOPE_COUNTS');
  // Scope detection is deliberately broad: missing coverage needs classification,
  // not automatic ENABLE/FORCE RLS or a claim that every candidate requires RLS.
  if(s.rls<s.scoped||s.force_rls<s.scoped)blockers.push(label+'_SCOPED_RLS_REVIEW');
 }
 check(Array.isArray(differences)&&differences.length===kinds.length&&kinds.every(k=>differences.filter(d=>d.kind===k).length===1),'INVALID_DIFFERENCES');
 if(differences.some(d=>d.missing.length||d.extra.length||d.changed.length))blockers.push('CATALOG_DRIFT_REVIEW');
 return {blockers,decision:blockers.length?'HOLD':'REVIEW_REQUIRED',production_certified:false};
}
// Candidate inventory is metadata only, not a policy design or DDL authorization.
export const scopedInventorySQL=`SELECT c.relname AS table_name,
 ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','legal_entity_id','source_tenant_id') ORDER BY a.attname COLLATE "C") AS scope_columns,
 c.relrowsecurity AS rls,c.relforcerowsecurity AS forced,
 (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policy_count,
 (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid AND 0=ANY(p.polroles)) AS public_policy_count
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
 AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','legal_entity_id','source_tenant_id'))
 ORDER BY c.relname COLLATE "C"`;
export function buildScopedReview(production,rehearsal){
 const index=s=>{
  check(Array.isArray(s?.scopedInventory)&&s.scope&&s.scopedInventory.length===s.scope.scoped,'INCOMPLETE_SCOPED_INVENTORY');
  const m=new Map();
  for(const x of s.scopedInventory){
   check(typeof x?.table_name==='string'&&x.table_name.length>0&&!m.has(x.table_name)&&Array.isArray(x.scope_columns)&&x.scope_columns.length>0&&new Set(x.scope_columns).size===x.scope_columns.length&&x.scope_columns.every(k=>['tenant_id','legal_entity_id','source_tenant_id'].includes(k))&&typeof x.rls==='boolean'&&typeof x.forced==='boolean'&&Number.isSafeInteger(x.policy_count)&&x.policy_count>=0&&Number.isSafeInteger(x.public_policy_count)&&x.public_policy_count>=0&&x.public_policy_count<=x.policy_count,'INVALID_SCOPED_INVENTORY');
   m.set(x.table_name,x);
  }
  check([...m.values()].filter(x=>x.rls).length===s.scope.rls&&[...m.values()].filter(x=>x.forced).length===s.scope.force_rls,'SCOPED_INVENTORY_COUNT_MISMATCH');
  return m;
 };
 const a=index(production),b=index(rehearsal),names=[...new Set([...a.keys(),...b.keys()])].sort();
 const rows=names.map(table=>{
  const p=a.get(table),s=b.get(table),flags=[];
  if(!p)flags.push('REHEARSAL_ONLY_SCOPE_CANDIDATE');
  if(!s)flags.push('PRODUCTION_ONLY_SCOPE_CANDIDATE');
  if(p&&s&&JSON.stringify([...p.scope_columns].sort())!==JSON.stringify([...s.scope_columns].sort()))flags.push('SCOPE_COLUMN_DRIFT');
  for(const [label,x] of [['PRODUCTION',p],['REHEARSAL',s]])if(x){
   if(!x.rls||!x.forced)flags.push(label+'_RLS_CLASSIFICATION_REQUIRED');
   if(x.policy_count===0)flags.push(label+'_NO_POLICY');
   if(x.public_policy_count>0)flags.push(label+'_PUBLIC_POLICY_REVIEW');
  }
  if(p&&s&&[p.rls,p.forced,p.policy_count,p.public_policy_count].some((v,i)=>v!==[s.rls,s.forced,s.policy_count,s.public_policy_count][i]))flags.push('POLICY_METADATA_DRIFT');
  return {table,production:p??null,rehearsal:s??null,flags};
 });
 return {scope:'candidate_metadata_only',productionCandidates:a.size,rehearsalCandidates:b.size,reviewRequired:rows.filter(x=>x.flags.length>0).length,rows,policyCorrectnessCertified:false};
}
export async function collectCatalog(client,target){
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const {rows}=await client.query("SELECT current_database() AS db,current_user AS role,session_user AS login,current_setting('server_version_num')::int AS version,current_setting('search_path') AS search_path,current_setting('transaction_read_only') AS ro,current_setting('neon.project_id',true) AS project_id,current_setting('neon.branch_id',true) AS branch_id,current_setting('neon.endpoint_id',true) AS endpoint_id");
  const r=rows[0];check(rows.length===1&&r.db===target.database&&r.role===target.role&&r.login===target.role&&r.ro==='on','LIVE_TARGET_MISMATCH');
  const expected=expectedNeonTarget({X_PROJECT:target.project,X_BRANCH:target.branch,X_ENDPOINT:target.endpoint},'X');
  check(r.project_id===expected.project&&r.branch_id===expected.branch&&r.endpoint_id===expected.endpoint,'LIVE_NEON_TARGET_MISMATCH');
  const identity={project_id:r.project_id,branch_id:r.branch_id,endpoint_id:r.endpoint_id};
  const fingerprints=await client.query(readFileSync(new URL('./v249-schema-definition-fingerprints.sql',import.meta.url),'utf8'));
  const security=await client.query(readFileSync(new URL('./v330-table-security-fingerprints.sql',import.meta.url),'utf8'));
  const scope=await client.query("SELECT count(*)::int AS scoped,count(*) FILTER(WHERE relrowsecurity)::int AS rls,count(*) FILTER(WHERE relforcerowsecurity)::int AS force_rls FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','legal_entity_id','source_tenant_id'))");
  const scopedInventory=await client.query(scopedInventorySQL);
  const present=await client.query("SELECT to_regclass('rticore_migration_control.applied') IS NOT NULL AS ledger,to_regclass('rticore_migration_control.target') IS NOT NULL AS marker");
  check(present.rows.length===1,'INVALID_LEDGER_PRESENCE');
  const ledgerState=ledgerPresence(present.rows[0]);
  let ledger=null;
  if(ledgerState==='present'){
   const marker=await client.query('SELECT branch_id,scope FROM rticore_migration_control.target WHERE singleton');
   const receipts=await client.query('SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied ORDER BY applied_at,path');
   ledger={observed_branch_id:identity.branch_id,marker:marker.rows.length===1?marker.rows[0]:null,rows:receipts.rows};
  }
  await client.query('ROLLBACK');
  return {identity,major:Math.floor(r.version/10000),search_path:r.search_path,rows:[...fingerprints.rows,...security.rows],totalRowCount:fingerprints.rowCount+security.rowCount,truncated:false,scope:scope.rows[0],scopedInventory:scopedInventory.rows,ledger,ledgerState};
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
 const target=prefix=>({...endpointConfig(process.env,prefix),...expectedNeonTarget(process.env,prefix)});
 const prod=target('RTICORE_CUTOVER_PRODUCTION'),stage=target('RTICORE_CUTOVER_REHEARSAL');
 check(prod.host.toLowerCase()!==stage.host.toLowerCase()&&prod.branch!==stage.branch&&prod.endpoint!==stage.endpoint,'DISTINCT_TARGETS_REQUIRED');
 const head=git('rev-parse','HEAD').toString().trim(),manifest=nativeMigrationManifest(),verify=sourceVerifier(head);
 check(manifest.every(m=>digest(git('show',head+':'+m.path))===m.sha256),'DIRTY_MIGRATION_SOURCE');
 const {default:pg}=await import('pg');
 const clients=[prod,stage].map(t=>new pg.Client({connectionString:t.url,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000,statement_timeout:30000}));
 try{
  await Promise.all(clients.map(c=>c.connect()));
  const [a,b]=await Promise.all(clients.map((c,i)=>collectCatalog(c,[prod,stage][i])));
  const differences=compareCatalog(a,b);
  const audit=x=>x.ledger?auditExport(manifest,x.ledger,verify):{ledger_complete:false,recorded_count:0,expected_count:manifest.length,action:'native_ledger_absent_or_incomplete'};
  const productionLedger=audit(a),rehearsalLedger=audit(b);
  const scopedReview=buildScopedReview(a,b);
  const gate=cutoverBlockers({production:a,rehearsal:b,differences,productionLedger,rehearsalLedger});
  if(scopedReview.reviewRequired>0){gate.blockers.push('SCOPED_POLICY_METADATA_REVIEW');gate.decision='HOLD';}
  console.log(JSON.stringify({scope:'catalog_and_migration_metadata_only',release_sha:head,production_identity:a.identity,rehearsal_identity:b.identity,production_scope:a.scope,rehearsal_scope:b.scope,production_ledger_state:a.ledgerState,rehearsal_ledger_state:b.ledgerState,production_ledger:productionLedger,rehearsal_ledger:rehearsalLedger,differences,scoped_review:scopedReview,...gate,limitations:['server metadata must match independently verified Neon inventory; does not establish which endpoint Hostinger uses','not policy correctness, column grants, application data parity, recovery or authenticated UAT']},null,2));
  if(gate.decision==='HOLD')process.exitCode=2;
 }finally{await Promise.allSettled(clients.map(c=>c.end()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('CUTOVER_RECONCILIATION_FAILED_CLOSED');process.exitCode=1;});
