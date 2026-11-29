import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';

const fail=(ok,msg)=>{if(!ok)throw Error(msg)};
const digest=b=>createHash('sha256').update(b).digest('hex');
export function migrationIdentity(path){
  const m=/^(deployment\/hostinger\/migrations|sql\/native-postgres)\/([0-9]{4})_[a-z0-9_]+\.sql$/.exec(path);
  fail(m,'INVALID_NATIVE_MIGRATION_PATH');
  return {stream:m[1],path,version:Number(m[2])};
}
// The checked-in migrations use ordinary SQL or a single BEGIN/COMMIT envelope.
// Inspect top-level tokens, ignoring quoted SQL and dollar-quoted function bodies.
export function migrationBody(sql){
  let i=0,start=0,words=[],statements=[];
  const push=end=>{if(words.length)statements.push({start,end,words});words=[];start=end;};
  while(i<sql.length){
    const rest=sql.slice(i);
    if(rest.startsWith('--')){const n=rest.indexOf('\n');i+=n<0?rest.length:n+1;continue;}
    if(rest.startsWith('/*')){
      let depth=1;i+=2;
      while(i<sql.length&&depth){if(sql.startsWith('/*',i)){depth++;i+=2;}else if(sql.startsWith('*/',i)){depth--;i+=2;}else i++;}
      fail(depth===0,'UNCLOSED_SQL_COMMENT');continue;
    }
    const dollar=/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(rest);
    if(dollar){const n=sql.indexOf(dollar[0],i+dollar[0].length);fail(n>=0,'UNCLOSED_DOLLAR_QUOTE');i=n+dollar[0].length;continue;}
    if(rest[0]==="'"||rest[0]==='"'){
      const quote=rest[0],escaped=quote==="'"&&i>0&&/[eE]/.test(sql[i-1])&&(i===1||!/[\w$]/.test(sql[i-2]));
      let closed=false;i++;
      while(i<sql.length){if(escaped&&sql[i]==='\\'){i+=2;continue;}if(sql[i]===quote){if(sql[i+1]===quote){i+=2;continue;}i++;closed=true;break;}i++;}
      fail(closed,'UNCLOSED_SQL_QUOTE');continue;
    }
    if(rest[0]===';'){i++;push(i);continue;}
    fail(rest[0]!=='\\','PSQL_META_COMMAND_UNSUPPORTED');
    const word=/^[a-zA-Z_][a-zA-Z0-9_$]*/.exec(rest);
    if(word){words.push(word[0].toUpperCase());i+=word[0].length;continue;}
    i++;
  }
  push(sql.length);
  fail(statements.length>0,'EMPTY_MIGRATION');
  const first=statements[0],last=statements.at(-1);
  const wrapped=first.words.join(' ')==='BEGIN'&&last.words.join(' ')==='COMMIT';
  const work=wrapped?statements.slice(1,-1):statements;
  fail(work.length>0,'EMPTY_MIGRATION');
  for(const {words:w} of work)fail(!['BEGIN','COMMIT','END','ROLLBACK','ABORT','SAVEPOINT','RELEASE','START'].includes(w[0])&&!(w[0]==='PREPARE'&&w[1]==='TRANSACTION'),'UNSUPPORTED_TRANSACTION_CONTROL');
  return wrapped?sql.slice(first.end,last.start):sql;
}
export function stagingConfig(env){
  fail(env.RTICORE_NATIVE_MIGRATION_SCOPE==='isolated_staging','STAGING_ONLY');
  const branch=env.RTICORE_STAGING_BRANCH_ID;
  fail(/^br-[a-z0-9-]+$/.test(branch||''),'STAGING_BRANCH_REQUIRED');
  const u=new URL(env.RTICORE_STAGING_MIGRATION_DATABASE_URL||'');
  fail(['postgres:','postgresql:'].includes(u.protocol)&&u.hostname===env.RTICORE_STAGING_EXPECTED_HOST&&u.hostname&&u.pathname==='/'+env.RTICORE_STAGING_EXPECTED_DATABASE&&u.username&&u.password&&!u.hash&&u.searchParams.getAll('sslmode').length===1&&u.searchParams.get('sslmode')==='verify-full'&&[...u.searchParams.keys()].every(k=>k==='sslmode'),'STAGING_DATABASE_MISMATCH');
  fail(env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','TLS_REQUIRED');
  u.search='';
  return {branch,database:env.RTICORE_STAGING_EXPECTED_DATABASE,connectionString:u.toString()};
}
export function compareLedger(manifest,rows){
  const expected=new Map(manifest.map(x=>[x.path,x]));
  const seen=new Set(),invalid=[];
  for(const row of rows){
    const item=expected.get(row.path);
    if(!item||seen.has(row.path)||row.sha256!==item.sha256||row.stream!==migrationIdentity(item.path).stream||Number(row.version)!==migrationIdentity(item.path).version||!/^[a-f0-9]{40}$/.test(row.source_sha||'')||!Number.isFinite(Date.parse(row.applied_at)))invalid.push(row.path);
    seen.add(row.path);
  }
  return {complete:invalid.length===0&&seen.size===manifest.length,invalid,missing:manifest.filter(x=>!seen.has(x.path)).map(x=>x.path)};
}
async function verifyTarget(client,target){
  const {rows}=await client.query("SELECT current_database() AS db, current_user AS role, t.branch_id,t.scope FROM rticore_migration_control.target t WHERE t.singleton");
  fail(rows.length===1&&rows[0].db===target.database&&rows[0].branch_id===target.branch&&rows[0].scope==='isolated_staging'&&rows[0].role!=='rticore_app','STAGING_MARKER_MISMATCH');
}
const listSql='SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied ORDER BY stream,version';
export async function readLedger(client,target,manifest){
  await client.query('BEGIN READ ONLY');
  try{await verifyTarget(client,target);const {rows}=await client.query(listSql);const result=compareLedger(manifest,rows);await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK');throw e;}
}
export async function applyReviewedMigration(client,{target,manifest,path,expectedSha,sourceSha,bytes}){
  const id=migrationIdentity(path),entry=manifest.find(x=>x.path===path);
  fail(entry&&entry.sha256===expectedSha&&digest(bytes)===expectedSha&&/^[a-f0-9]{40}$/.test(sourceSha),'MIGRATION_SOURCE_MISMATCH');
  const body=migrationBody(bytes.toString('utf8'));
  await client.query('BEGIN');
  try{
    await verifyTarget(client,target);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('rticore-native-migration-ledger-v1'))");
    await client.query("SET LOCAL search_path = public, pg_catalog");
    await client.query("SET LOCAL standard_conforming_strings = on");
    const {rows}=await client.query(listSql);
    const audit=compareLedger(manifest,rows);fail(audit.invalid.length===0,'MIGRATION_LEDGER_DRIFT');
    if(rows.some(r=>r.path===path)){await client.query('COMMIT');return {path,status:'already_recorded'};}
    // Explicit per-file replay only. No backfill or object-presence inference.
    await client.query(body);
    await client.query('INSERT INTO rticore_migration_control.applied(stream,path,version,sha256,source_sha) VALUES($1,$2,$3,$4,$5)',[id.stream,id.path,id.version,expectedSha,sourceSha]);
    await client.query('COMMIT');return {path,status:'applied',sha256:expectedSha};
  }catch(e){await client.query('ROLLBACK');throw e;}
}
async function main(){
  const target=stagingConfig(process.env);
  const sourceSha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  fail(execFileSync('git',['status','--porcelain','--untracked-files=all','--','deployment/hostinger/migrations','sql/native-postgres','deployment/hostinger/native-migration-manifest.json','scripts/native-migration-ledger.mjs'],{encoding:'utf8'}).trim()==='','DIRTY_MIGRATION_SOURCE');
  const manifest=nativeMigrationManifest();
  const [action,path,expectedSha]=process.argv.slice(2);
  fail((action==='--status'&&!path)||(action==='--apply'&&path&&/^[a-f0-9]{64}$/.test(expectedSha||'')),'USE_STATUS_OR_EXPLICIT_PATH_AND_SHA256');
  const {default:pg}=await import('pg');
  const client=new pg.Client({connectionString:target.connectionString,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000,statement_timeout:120000});
  try{await client.connect();const result=action==='--status'?await readLedger(client,target,manifest):await applyReviewedMigration(client,{target,manifest,path,expectedSha,sourceSha,bytes:readFileSync(path)});console.log(JSON.stringify(result,null,2));if(action==='--status'&&!result.complete)process.exitCode=2;}finally{await client.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('Native migration ledger failed closed; inspect privately. No success receipt issued.');process.exitCode=1;});
