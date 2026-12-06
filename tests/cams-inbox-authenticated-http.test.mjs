import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {createLocalSession,LOCAL_SESSION_COOKIE} from '../src/lib/local-auth.ts';

const require=createRequire(import.meta.url);
test('V25.3 authenticated HTTP CAMS Inbox read, denial, approve and independent post', {timeout:240000},async()=>{
 const e=process.env;
 assert.equal(e.CI,'true');assert.equal(e.PGHOST,'127.0.0.1');assert.equal(e.PGPORT,'5432');
 assert.equal(e.PGUSER,'cams_ci');assert.equal(e.PGDATABASE,'cams_docking_ci');
 assert.ok(!e.PGSERVICE&&!e.PGHOSTADDR&&!e.PGOPTIONS);
 const db=new pg.Client({host:'127.0.0.1',port:5432,user:'cams_ci',database:'cams_docking_ci',password:e.PGPASSWORD,ssl:false,connectionTimeoutMillis:5000});
 const secret=randomBytes(48).toString('hex');
 const origin='http://127.0.0.1:3107',url=origin+'/api/finance/cams-inbox';
 const dsn=new URL('postgresql://cams_ci@127.0.0.1:5432/cams_docking_ci');dsn.password=e.PGPASSWORD||'';
 const env={...e,NODE_ENV:'development',RTICORE_RUNTIME:'',RTICORE_LOCAL_MODE:'1',RTICORE_DB_ENGINE:'postgres',DATABASE_URL:dsn.href,RTICORE_LOCAL_SESSION_SECRET:secret,CAMS_FINANCE_DOCKING_ENABLED:'true',CAMS_FINANCE_SCOPED_REHEARSAL:'true',CAMS_FINANCE_REVIEW_ENABLED:'true',CAMS_FINANCE_SOURCE_TENANT_ID:'source-recovery',CAMS_FINANCE_LEGAL_ENTITY_ID:'cams-recovery-entity',NEXT_TELEMETRY_DISABLED:'1'};
 let child;
 const checker='cams-recovery-check@example.invalid',poster='cams-recovery-post@example.invalid',foreign='cams-recovery-other@example.invalid';
 const cookie=async actor=>LOCAL_SESSION_COOKIE+'='+await createLocalSession(secret,actor);
 const request=async(method,actor,body,params='',withOrigin=true)=>{
  const headers={};if(actor)headers.cookie=await cookie(actor);
  if(method==='POST'){headers['content-type']='application/json';if(withOrigin)headers.origin=typeof withOrigin==='string'?withOrigin:origin;}
  const resp=await fetch(url+params,{method,headers,body:body?JSON.stringify(body):undefined,redirect:'manual',signal:AbortSignal.timeout(15000)});
  return {status:resp.status,body:await resp.json()};
 };
 await db.connect();
 try{
  const id=(await db.query('SELECT current_database() AS db,current_user AS role,session_user AS login')).rows[0];
  assert.deepEqual(id,{db:'cams_docking_ci',role:'cams_ci',login:'cams_ci'});
  const guardFingerprint=async()=> (await db.query("SELECT pg_get_functiondef(p.oid) AS definition,t.tgenabled AS enabled FROM pg_proc p JOIN pg_trigger t ON t.tgfoid=p.oid WHERE p.oid='public.rticore_fin_role_review_fn()'::regprocedure AND t.tgrelid='public.rticore_finance_role_assignments'::regclass AND t.tgname='rticore_fin_role_review'")).rows;
  const baselineGuard=await guardFingerprint();
  assert.equal(baselineGuard.length,1);
  assert.equal(baselineGuard[0].enabled,'O');
  assert.match(baselineGuard[0].definition,/to_jsonb\(NEW\)/);

  const fixture=await db.query("INSERT INTO rticore_cams_finance_inbox(id,source_tenant_id,source_journal_id,idempotency_key,payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json) SELECT 'v253-http-receipt',source_tenant_id,'v253-http-journal','OUTBOX-JRN-v253-http',payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json FROM rticore_cams_finance_inbox WHERE id='cams-recovery-receipt'");
  assert.equal(fixture.rowCount,1);
  await db.query("SELECT cams_create_finance_draft('v253-http-receipt')");
  child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'dev','--webpack','-H','127.0.0.1','-p','3107'],{env,stdio:'ignore',detached:true});
  let ready=false;
  for(let n=0;n<60;n++){if(child.exitCode!==null)break;try{if((await request('GET')).status===401){ready=true;break;}}catch{}await delay(1000);}
  assert.ok(ready,'Local authenticated route did not become ready');
  assert.equal((await request('GET')).status,401);
  assert.equal((await request('GET',foreign)).status,503);
  assert.equal((await request('GET',checker,undefined,'?legalEntityId=other')).status,403);
  const valid=await request('GET',checker);assert.equal(valid.status,200);
  assert.ok(valid.body.receipts.some(r=>r.receiptId==='v253-http-receipt'));
  const command={receiptId:'v253-http-receipt',legalEntityId:'cams-recovery-entity',action:'approve',expectedVersion:1,notes:'Synthetic HTTP approval'};
  for(const invalidOrigin of [false,'https://foreign.example.invalid','http://127.0.0.1:3108','http://localhost:3107']){
   const rejected=await request('POST',checker,command,'',invalidOrigin);
   assert.equal(rejected.status,403);assert.equal(rejected.body.code,'ORIGIN_DENIED');
  }
  const denied=await request('POST',foreign,command);
  assert.equal(denied.status,409,JSON.stringify(denied.body));assert.equal(denied.body.code,'CAMS_REVIEW_DENIED_OR_CONFLICT');
  const approved=await request('POST',checker,command);assert.equal(approved.status,200,JSON.stringify(approved.body));assert.equal(approved.body.status,'approved');
  const post={...command,action:'post',expectedVersion:2,notes:'Synthetic HTTP posting'};
  assert.equal((await request('POST',checker,post)).status,409);
  const posted=await request('POST',poster,post);assert.equal(posted.status,200,JSON.stringify(posted.body));assert.equal(posted.body.status,'posted');
  assert.equal((await request('POST',poster,post)).status,409);
  const journal=(await db.query("SELECT status,reviewed_by,posted_by FROM rticore_gl_journals WHERE source_key='OUTBOX-JRN-v253-http'")).rows;
  assert.deepEqual(journal,[{status:'posted',reviewed_by:checker,posted_by:poster}]);
  assert.deepEqual(await guardFingerprint(),baselineGuard,'HTTP startup must not overwrite reviewed native Finance trigger');
 }finally{
  if(child?.pid){try{process.kill(-child.pid,'SIGTERM');}catch{}}
  await db.end();
 }
});
