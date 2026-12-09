const test=require('node:test');
const assert=require('node:assert/strict');
const {Pool}=require('pg');
test('real PostgreSQL atomic commit and rollback under concurrent batches',async()=>{
 assert.equal(process.env.CI,'true');
 const url=process.env.RTICORE_ATOMIC_TEST_URL;
 assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const {executeAtomicBatch}=await import('../src/lib/postgres-atomic-batch.ts');
 const pool=new Pool({connectionString:url,max:4});
 try{
  await pool.query('CREATE TABLE atomic_probe(id integer PRIMARY KEY, amount integer NOT NULL CHECK(amount>=0))');
  const insert=(id,amount)=>({sql:'INSERT INTO atomic_probe VALUES($1,$2)',args:[id,amount]});
  const [ok,bad]=await Promise.allSettled([executeAtomicBatch(pool,[insert(1,100),insert(2,200)]),executeAtomicBatch(pool,[insert(3,300),insert(4,-1)])]);
  assert.equal(ok.status,'fulfilled');assert.equal(bad.status,'rejected');
  assert.deepEqual((await pool.query('SELECT * FROM atomic_probe ORDER BY id')).rows,[{id:1,amount:100},{id:2,amount:200}]);
  const results=await executeAtomicBatch(pool,[{sql:'SELECT pg_backend_pid() AS pid',args:[]},{sql:'SELECT pg_backend_pid() AS pid',args:[]}]);
  assert.equal(results[0].rows[0].pid,results[1].rows[0].pid);
  const changeResults=await executeAtomicBatch(pool,[{sql:'UPDATE atomic_probe SET amount=amount+1 WHERE id=1',args:[]},{sql:'SELECT changes() AS n',args:[]}]);
  assert.equal(changeResults[1].rows[0].n,1);
  await assert.rejects(executeAtomicBatch(pool,[insert(5,100),insert(1,999)]));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM atomic_probe WHERE id=5')).rows[0].n,0);
 }finally{await pool.end();}
});

test('actual PostgreSQL: authenticated entity scope, denied scope, atomic rollback and pooled context reset',async()=>{
 assert.equal(process.env.CI,'true');
 const url=process.env.RTICORE_ATOMIC_TEST_URL;assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const {createHash,randomBytes}=require('node:crypto');
 const {executeAuthorizedEntityBatch}=await import('../src/lib/postgres-entity-scope.ts');
 const schema='scope_'+randomBytes(8).toString('hex');
 const root=new Pool({connectionString:url,max:1});let pool;
 try{
  await root.query('CREATE SCHEMA '+schema);
  pool=new Pool({connectionString:url,max:1,options:'-c search_path='+schema});
  await pool.query(`CREATE TABLE rticore_iam_sessions(token_hash text PRIMARY KEY,email text,expires_at timestamptz,last_seen timestamptz);
 CREATE TABLE rticore_members(email text PRIMARY KEY,active int,role text);
 CREATE TABLE rticore_iam_credentials(email text PRIMARY KEY,enrolled_at timestamptz,password_hash text,totp_cipher text,invite_hash text,invite_expires timestamptz);
 CREATE TABLE rticore_erp_org_units(tenant_id text,id text,active int,kind text,parent_id text);
 CREATE TABLE rticore_erp_staff_org(tenant_id text,email text,unit_id text,status text);
 CREATE TABLE rticore_erp_role_capability_matrix(role text,capability text,allowed int);
 CREATE TABLE rticore_erp_capability_grants(email text,tenant_id text,unit_id text,capability text,status text);
 CREATE TABLE scope_probe(id int PRIMARY KEY,amount int CHECK(amount>=0));`);
  const token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
  await pool.query("INSERT INTO rticore_iam_sessions VALUES($1,'qa@example.invalid',now()+interval '1 hour',now())",[hash]);
  await pool.query(`INSERT INTO rticore_members VALUES('qa@example.invalid',1,'finance');
 INSERT INTO rticore_iam_credentials VALUES('qa@example.invalid',now(),'synthetic-password-hash','synthetic-totp-cipher',NULL,NULL);
 INSERT INTO rticore_erp_org_units VALUES('t','a',1,'legal_entity',NULL),('t','b',1,'legal_entity',NULL),('t','dept',1,'department','a');
 INSERT INTO rticore_erp_staff_org VALUES('t','qa@example.invalid','dept','approved');
 INSERT INTO rticore_erp_role_capability_matrix VALUES('finance','forecast',1);
 INSERT INTO rticore_erp_capability_grants VALUES('qa@example.invalid','t','a','forecast','approved'),('qa@example.invalid','t','b','forecast','approved');`);
  const scope={sessionToken:token,tenant:'t',entity:'a',capability:'forecast'};
  const probe={sql:"SELECT current_setting('rticore.tenant_id',true) AS tenant,current_setting('rticore.legal_entity_id',true) AS entity,pg_backend_pid() AS pid",args:[]};
  const results=await executeAuthorizedEntityBatch(pool,scope,[probe,probe]);
  assert.equal(results[0].rows[0].tenant,'t');assert.equal(results[0].rows[0].entity,'a');assert.equal(results[0].rows[0].pid,results[1].rows[0].pid);
  const expected={...scope,expectedActor:{email:'qa@example.invalid',role:'finance'}};
  assert.equal((await executeAuthorizedEntityBatch(pool,expected,[probe]))[0].rows[0].entity,'a');
  for(const expectedActor of [{email:'other@example.invalid',role:'finance'},{email:'qa@example.invalid',role:'admin'}])await assert.rejects(executeAuthorizedEntityBatch(pool,{...scope,expectedActor},[probe]),/ENTITY_SCOPE_DENIED/);
  // Exercise each missing or pending credential on a real isolated PostgreSQL schema.
  for(const mutation of ["enrolled_at=NULL","password_hash=NULL","password_hash=''","totp_cipher=NULL","totp_cipher=''","invite_hash='pending-fixture'","invite_expires=now()+interval '1 hour'"]){
   await pool.query('UPDATE rticore_iam_credentials SET '+mutation);
   await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[{sql:'INSERT INTO scope_probe VALUES(9,10)',args:[]}]),/ENTITY_SCOPE_DENIED/);
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM scope_probe')).rows[0].n,0);
   await pool.query("UPDATE rticore_iam_credentials SET enrolled_at=now(),password_hash='synthetic-password-hash',totp_cipher='synthetic-totp-cipher',invite_hash=NULL,invite_expires=NULL");
  }
  assert.equal((await executeAuthorizedEntityBatch(pool,expected,[probe]))[0].rows[0].entity,'a');
  const reset=await pool.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant,nullif(current_setting('rticore.legal_entity_id',true),'') AS entity");
  assert.deepEqual(reset.rows,[{tenant:null,entity:null}]);
  for(const override of [{entity:'b'},{tenant:'other'},{capability:'other'},{sessionToken:randomBytes(32).toString('base64url')}])await assert.rejects(executeAuthorizedEntityBatch(pool,{...scope,...override},[probe]),/ENTITY_SCOPE_DENIED/);
  await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[{sql:'INSERT INTO scope_probe VALUES(1,10)',args:[]},{sql:'INSERT INTO scope_probe VALUES(2,-1)',args:[]}]));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM scope_probe')).rows[0].n,0);
  await pool.query("UPDATE rticore_iam_sessions SET last_seen=now()-interval '31 minutes'");
  await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[probe]),/ENTITY_SCOPE_DENIED/);
  await pool.query("UPDATE rticore_iam_sessions SET last_seen=now()");
  await pool.query("UPDATE rticore_members SET active=0");
  await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[probe]),/ENTITY_SCOPE_DENIED/);
  for(const key of ['rticore.tenant_id','rticore.legal_entity_id','rticore.report_owner_email','rticore.cams_source_tenant_id']){
   await pool.query("SELECT set_config($1,'contaminated',false)",[key]);
   await assert.rejects(executeAuthorizedEntityBatch(pool,scope,[probe]),/ENTITY_SCOPE_POOL_CONTAMINATED/);
   assert.deepEqual((await pool.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner,nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source")).rows,[{tenant:null,entity:null,owner:null,source:null}]);
  }
 }finally{await pool?.end();await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await root.end();}
});

test('scoped resource read pilot: fixed capability, actor binding, RLS fail-closed and strict output allowlist',async()=>{
 const {readScopedResourceAllocations,scopedResourceRLSCheckSQL,scopedResourceReadSQL}=await import('../src/lib/scoped-resource-allocations.ts');
 const input={sessionToken:'a'.repeat(43),tenant:'t',entity:'a',opportunity:'o',email:'qa@example.invalid'};
 const row={id:'allocation',opportunity_id:'o',allocation_month:'2026-12',person_days:3,status:'active',daily_cost_snapshot:999,person_id:'private'};
 const expected=[{id:'allocation',opportunity_id:'o',allocation_month:'2026-12',person_days:3,status:'active'}];
 const results=await readScopedResourceAllocations(async(scope,statements)=>{
  assert.deepEqual(scope,{sessionToken:input.sessionToken,tenant:'t',entity:'a',capability:'resource',expectedActor:{email:input.email,role:'admin'}});
  assert.deepEqual(statements,[{sql:scopedResourceRLSCheckSQL,args:[]},{sql:scopedResourceReadSQL,args:['t','a','o']}]);
  return [{rows:[{enforced:true}],rowCount:1},{rows:[row],rowCount:1}];
 },input);
 assert.deepEqual(results,expected);
 await assert.rejects(readScopedResourceAllocations(async()=>[{rows:[{enforced:false}],rowCount:1},{rows:[row],rowCount:1}],input),/SCOPED_RESOURCE_RLS_REQUIRED/);
 await assert.rejects(readScopedResourceAllocations(async()=>[{rows:[{enforced:true}],rowCount:1},{rows:[{...row,opportunity_id:'foreign'}],rowCount:1}],input),/SCOPED_RESOURCE_INVALID_RESULT/);
 await assert.rejects(readScopedResourceAllocations(async()=>{throw Error('must not execute')},{...input,entity:"a' OR 1=1"}),/ENTITY_SCOPE_INVALID/);
});

test('atomic and personal report batches discard uncertain connections without replay',async()=>{
 const {executeAtomicBatch}=await import('../src/lib/postgres-atomic-batch.ts');
 const {executePersonalReport}=await import('../src/lib/postgres-report-scope.ts');
 const scope={sessionToken:'a'.repeat(43),tenant:'defendit360',email:'qa@example.invalid',assignedRole:'admin'};
 for(const kind of ['atomic','report']){
  for(const fault of ['begin','commit','work','rollback','none']){
   const calls=[];let released=0,discarded;
   const pool={connect:async()=>({query:async sql=>{
    calls.push(sql);
    if(sql.startsWith('BEGIN')&&fault==='begin')throw Error('begin interrupted');
    if(sql.includes('nullif(current_setting('))return {rows:[{tenant:null,entity:null,owner:null,source:null}]};
    if(sql.includes('FROM rticore_iam_sessions'))return {rows:[{email:scope.email,role:scope.assignedRole}]};
    if((sql==='SELECT 42 AS fixture'||sql.startsWith('SELECT * FROM rticore_report_definitions'))&&['work','rollback'].includes(fault))throw Error('work rejected');
    if(sql==='COMMIT'&&fault==='commit')throw Error('commit interrupted');
    if(sql==='ROLLBACK'&&fault==='rollback')throw Error('rollback interrupted');
    return {rows:[],rowCount:0};
   },release:error=>{released++;discarded=error;}})};
   const run=()=>kind==='atomic'?executeAtomicBatch(pool,[{sql:'SELECT 42 AS fixture',args:[]}]):executePersonalReport(pool,scope,{kind:'list'});
   if(fault==='none')await run();else await assert.rejects(run(),/interrupted|rejected/);
   assert.equal(released,1,kind+fault);
   assert.equal(discarded instanceof Error,['begin','commit','rollback'].includes(fault),kind+fault);
   assert.equal(calls.filter(sql=>sql==='SELECT 42 AS fixture'||sql.startsWith('SELECT * FROM rticore_report_definitions')).length,fault==='begin'?0:1);
   assert.equal(calls.at(-1),fault==='none'?'COMMIT':'ROLLBACK');
  }
 }
});

test('actual PostgreSQL: personal report authorization, version conflict, audit rollback and pool reset',async()=>{
 assert.equal(process.env.CI,'true');
 const url=process.env.RTICORE_ATOMIC_TEST_URL;
 assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const {createHash,randomBytes}=require('node:crypto');
 const {executePersonalReport}=await import('../src/lib/postgres-report-scope.ts');
 const schema='report_'+randomBytes(8).toString('hex');
 const root=new Pool({connectionString:url,max:1});let pool;
 try{
  await root.query('CREATE SCHEMA '+schema);
  pool=new Pool({connectionString:url,max:1,options:'-c search_path='+schema});
  await pool.query(`CREATE TABLE rticore_iam_sessions(token_hash text PRIMARY KEY,email text,expires_at timestamptz,last_seen timestamptz);
 CREATE TABLE rticore_members(email text PRIMARY KEY,active int,role text);
 CREATE TABLE rticore_iam_credentials(email text PRIMARY KEY,enrolled_at timestamptz,password_hash text,totp_cipher text,invite_hash text,invite_expires timestamptz);
 CREATE TABLE rticore_report_definitions(id text PRIMARY KEY,tenant_id text,title text,owner_email text,definition_json text,version int,updated_at timestamptz DEFAULT now());
 CREATE TABLE rticore_operations_events(id text PRIMARY KEY,tenant_id text,area text,entity_id text,action text,actor_email text,snapshot_json text CHECK(snapshot_json <> 'reject-fixture'));`);
  const email='qa@example.invalid',token=randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO rticore_iam_sessions VALUES($1,$2,now()+interval '1 hour',now())",[createHash('sha256').update(token).digest('hex'),email]);
  await pool.query("INSERT INTO rticore_members VALUES($1,1,'admin')",[email]);
  await pool.query("INSERT INTO rticore_iam_credentials VALUES($1,now(),'synthetic-hash','synthetic-cipher',NULL,NULL)",[email]);
  const scope={sessionToken:token,tenant:'defendit360',email,assignedRole:'admin'};
  const save={kind:'save',id:'report-fixture',title:'Original',definition:'{}',version:0,auditSnapshot:'created'};
  const list=()=>executePersonalReport(pool,scope,{kind:'list'});
  const auditCount=async()=>(await pool.query('SELECT count(*)::int AS n FROM rticore_operations_events')).rows[0].n;
  const reset=async()=>assert.deepEqual((await pool.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant,nullif(current_setting('rticore.legal_entity_id',true),'') AS entity,nullif(current_setting('rticore.report_owner_email',true),'') AS owner,nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source")).rows,[{tenant:null,entity:null,owner:null,source:null}]);
  await assert.rejects(executePersonalReport(pool,scope,{...save,auditSnapshot:'reject-fixture'}),e=>e.code==='23514');
  assert.equal((await list()).rows.length,0);assert.equal(await auditCount(),0);await reset();
  await executePersonalReport(pool,scope,save);
  assert.equal(await auditCount(),1);await reset();
  await pool.query("INSERT INTO rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,version) VALUES('other','defendit360','Other','other@example.invalid','{}',1),('foreign','foreign','Foreign',$1,'{}',1)",[email]);
  assert.deepEqual((await list()).rows.map(x=>x.id),[save.id]);
  await assert.rejects(executePersonalReport(pool,scope,{...save,version:1,title:'Rejected update',auditSnapshot:'reject-fixture'}),e=>e.code==='23514');
  assert.deepEqual((await list()).rows.map(x=>[x.title,x.version]),[['Original',1]]);assert.equal(await auditCount(),1);await reset();
  await executePersonalReport(pool,scope,{...save,version:1,title:'Updated',auditSnapshot:'updated'});
  await assert.rejects(executePersonalReport(pool,scope,{...save,version:1,title:'Stale'}),/REPORT_WRITE_CONFLICT/);
  for(const id of ['other','foreign'])await assert.rejects(executePersonalReport(pool,scope,{...save,id,version:1}),/REPORT_WRITE_CONFLICT/);
  for(const override of [{email:'other@example.invalid'},{assignedRole:'sales'},{sessionToken:randomBytes(32).toString('base64url')}])await assert.rejects(executePersonalReport(pool,{...scope,...override},{kind:'list'}),/REPORT_SCOPE_DENIED/);
  assert.deepEqual((await list()).rows.map(x=>[x.title,x.version]),[['Updated',2]]);
  assert.equal(await auditCount(),2);await reset();
  for(const key of ['rticore.tenant_id','rticore.legal_entity_id','rticore.report_owner_email','rticore.cams_source_tenant_id']){
   await pool.query("SELECT set_config($1,'contaminated',false)",[key]);
   await assert.rejects(list(),/REPORT_SCOPE_POOL_CONTAMINATED/);
   await reset();
  }
 }finally{await pool?.end();await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await root.end();}
});

// Generic batch must never consume a connection with a persistent business scope.
test('actual PostgreSQL: generic atomic batch rejects contaminated shared scope without executing work',async()=>{
 assert.equal(process.env.CI,'true');
 const url=process.env.RTICORE_ATOMIC_TEST_URL;
 assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const {executeAtomicBatch}=await import('../src/lib/postgres-atomic-batch.ts');
 const pool=new Pool({connectionString:url,max:1});
 const keys=['rticore.tenant_id','rticore.legal_entity_id','rticore.report_owner_email','rticore.cams_source_tenant_id'];
 try{
  for(const key of keys){
   await pool.query("SELECT set_config($1,'synthetic-contamination',false)",[key]);
   await assert.rejects(executeAtomicBatch(pool,[{sql:'SELECT 1/0',args:[]}]),/ATOMIC_SCOPE_POOL_CONTAMINATED/);
   const clean=await pool.query("SELECT nullif(current_setting($1,true),'') AS scope",[key]);
   assert.equal(clean.rows[0].scope,null);
   const valid=await executeAtomicBatch(pool,[{sql:'SELECT 42 AS n',args:[]}]);
   assert.equal(valid[0].rows[0].n,42);
  }
 }finally{await pool.end();}
});
