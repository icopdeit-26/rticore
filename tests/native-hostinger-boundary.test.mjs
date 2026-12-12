import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {spawnSync} from 'node:child_process';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('runtime cannot fall back to external worker or Access authentication',()=>{
 const runtime=read('src/lib/runtime-env.ts'),auth=read('src/lib/boq-auth.ts');assert.doesNotMatch(runtime,/getCloudflareContext|@opennextjs/);assert.doesNotMatch(auth,/cf-access-jwt-assertion|cdn-cgi\/access\/certs/);assert.match(runtime,/throw new Error\('RTICORE runtime not configured/);assert.match(auth,/verifyNativeOIDCToken/);assert.match(auth,/requireActiveNativeSession/);
});
test('native production start refuses missing configuration without opening a port',()=>{
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('RTICORE_')||key==='DATABASE_URL')delete env[key];const p=spawnSync(process.execPath,['--experimental-strip-types','scripts/start-hostinger.mjs'],{env,encoding:'utf8',timeout:5000});assert.equal(p.status,1);assert.match(p.stderr,/Native startup refused/);
});
test('public login is isolated and protected API does not redirect unauthorized callers',()=>{
 const nginx=read('deployment/hostinger/nginx-rticore.conf.example');assert.match(nginx,/location = \/login/);const api=nginx.split('location ^~ /api/ {')[1].split('location / {')[0];assert.match(api,/auth_request \/oauth2\/auth/);assert.doesNotMatch(api,/error_page 401/);assert.match(api,/proxy_set_header X-RTICore-OIDC-Token \$oidc_token/);
 const page=read('src/app/login/page.tsx'),logout=read('src/components/auth/LogoutButton.tsx');assert.doesNotMatch(page+logout,/Cloudflare Access|cdn-cgi\/access/);assert.match(page,/oauth2\/start/);assert.match(logout,/oauth2\/sign_out/);
});

test('native entity authorization requires complete enrolled credentials before scoped statements',async()=>{
 const {executeAuthorizedEntityBatch,entityScopeAuthorizationSQL}=await import('../src/lib/postgres-entity-scope.ts');
 for(const condition of ['c.enrolled_at IS NOT NULL','c.password_hash IS NOT NULL','length(c.password_hash)>0','c.totp_cipher IS NOT NULL','length(c.totp_cipher)>0','c.invite_hash IS NULL','c.invite_expires IS NULL'])assert.ok(entityScopeAuthorizationSQL.includes(condition),condition);
 const scope={sessionToken:'a'.repeat(43),tenant:'defendit360',entity:'entity-a',capability:'fixture.read',expectedActor:{email:'fixture@example.invalid',role:'finance'}};
 const statements=[{sql:'SELECT 42 AS fixture',args:[]}];
 for(const eligible of [false,true]){
  const calls=[];let released=false;
  const pool={connect:async()=>({query:async(sql,args)=>{calls.push(sql);
   if(sql.includes("nullif(current_setting("))return {rows:[{tenant:null,entity:null,owner:null,source:null}]};
   if(sql===entityScopeAuthorizationSQL){assert.equal(args.length,4);return {rows:eligible?[scope.expectedActor]:[]};}
   return {rows:[],rowCount:0,command:sql.split(' ')[0]};
  },release:()=>{released=true;}})};
  if(eligible){await executeAuthorizedEntityBatch(pool,scope,statements);assert.ok(calls.includes(statements[0].sql));assert.equal(calls.at(-1),'COMMIT');}
  else{await assert.rejects(executeAuthorizedEntityBatch(pool,scope,statements),/ENTITY_SCOPE_DENIED/);assert.ok(!calls.includes(statements[0].sql));assert.ok(!calls.some(x=>x.includes("set_config(")));assert.equal(calls.at(-1),'ROLLBACK');}
  assert.equal(released,true);
 }
});

test('entity transaction rejects all preexisting pooled scopes before IAM or business SQL',async()=>{
 const {executeAuthorizedEntityBatch}=await import('../src/lib/postgres-entity-scope.ts');
 const scope={sessionToken:'a'.repeat(43),tenant:'t',entity:'a',capability:'resource'};
 for(const field of ['tenant','entity','owner','source']){
  const calls=[];let discarded;
  const pool={connect:async()=>({query:async sql=>{
   calls.push(sql);
   if(sql.includes("nullif(current_setting("))return {rows:[{tenant:null,entity:null,owner:null,source:null,[field]:'contaminated'}]};
   return {rows:[],rowCount:0,command:sql.split(' ')[0]};
  },release:error=>{discarded=error;}})};
  await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[{sql:'SELECT 42',args:[]}]),/ENTITY_SCOPE_POOL_CONTAMINATED/);
  assert.equal(calls.length,3);assert.match(calls[0],/^BEGIN/);assert.match(calls[1],/rticore.report_owner_email/);assert.equal(calls[2],'ROLLBACK');
  assert.ok(discarded instanceof Error);
 }
});

test('entity batch discards uncertain BEGIN or COMMIT and failed ROLLBACK, without retrying work',async()=>{
 const {executeAuthorizedEntityBatch,entityScopeAuthorizationSQL}=await import('../src/lib/postgres-entity-scope.ts');
 const scope={sessionToken:'a'.repeat(43),tenant:'t',entity:'a',capability:'resource',expectedActor:{email:'fixture@example.invalid',role:'admin'}};
 const statement={sql:'SELECT 42 AS fixture',args:[]};
 for(const fault of ['begin','commit','work','rollback','none']){
  const calls=[];let released=0,discarded;
  const pool={connect:async()=>({query:async sql=>{
   calls.push(sql);
   if(sql.startsWith('BEGIN')&&fault==='begin')throw Error('begin interrupted');
   if(sql.includes("nullif(current_setting("))return {rows:[{tenant:null,entity:null,owner:null,source:null}]};
   if(sql===entityScopeAuthorizationSQL)return {rows:[scope.expectedActor]};
   if(sql===statement.sql&&['work','rollback'].includes(fault))throw Error('work rejected');
   if(sql==='COMMIT'&&fault==='commit')throw Error('commit interrupted');
   if(sql==='ROLLBACK'&&fault==='rollback')throw Error('rollback interrupted');
   return {rows:[],rowCount:0,command:sql.split(' ')[0]};
  },release:error=>{released++;discarded=error;}})};
  if(fault==='none')await executeAuthorizedEntityBatch(pool,scope,[statement]);
  else await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[statement]),/interrupted|rejected/);
  assert.equal(released,1,fault);
  assert.equal(discarded instanceof Error,['begin','commit','rollback'].includes(fault),fault);
  assert.equal(calls.filter(x=>x===statement.sql).length,fault==='begin'?0:1,fault);
  assert.equal(calls.at(-1),fault==='none'?'COMMIT':'ROLLBACK',fault);
 }
});

test('scoped resource output rejects coercible status, inconsistent counts and oversized batches',async()=>{
 const {readScopedResourceAllocations}=await import('../src/lib/scoped-resource-allocations.ts');
 const input={sessionToken:'a'.repeat(43),tenant:'t',entity:'a',opportunity:'o',email:'fixture@example.invalid'};
 const row={id:'allocation',opportunity_id:'o',allocation_month:'2026-12',person_days:3,status:'active',daily_cost_snapshot:999};
 const gate={rows:[{enforced:true}],rowCount:1};
 const read=(rows,rowCount=rows.length,check=gate)=>readScopedResourceAllocations(async()=>[check,{rows,rowCount}],input);
 assert.deepEqual(await read([row]),[{id:row.id,opportunity_id:'o',allocation_month:'2026-12',person_days:3,status:'active'}]);
 assert.deepEqual(await read([]),[]);
 for(const status of [['active'],{toString:()=> 'active'},null,1,'unknown'])await assert.rejects(read([{...row,status}]),/SCOPED_RESOURCE_INVALID_RESULT/);
 await assert.rejects(read([row],0),/SCOPED_RESOURCE_INVALID_RESULT/);
 await assert.rejects(read(Array.from({length:101},(_,i)=>({...row,id:'fixture-'+i}))),/SCOPED_RESOURCE_INVALID_RESULT/);
 await assert.rejects(read([row],1,{...gate,rowCount:0}),/SCOPED_RESOURCE_RLS_REQUIRED/);
});
