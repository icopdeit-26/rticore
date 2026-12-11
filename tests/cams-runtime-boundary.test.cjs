const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {camsDatabaseMode,camsInboxScope,camsReviewAllowed}=require('../src/lib/cams-runtime-boundary.ts');
const host={NODE_ENV:'production',RTICORE_RUNTIME:'hostinger',RTICORE_LOCAL_MODE:'0',RTICORE_DB_ENGINE:'postgres',DATABASE_URL:'fixture',CAMS_FINANCE_DOCKING_ENABLED:'true',CAMS_FINANCE_SOURCE_TENANT_ID:'source',CAMS_FINANCE_LEGAL_ENTITY_ID:'entity'};
test('native Hostinger and local runtime are separate, fail closed on inconsistent configuration',()=>{
 assert.equal(camsDatabaseMode(host),'hostinger');
 for(const patch of [{RTICORE_LOCAL_MODE:'1'},{RTICORE_DB_ENGINE:'sqlite'},{RTICORE_DB_ENGINE:undefined},{DATABASE_URL:undefined},{RTICORE_RUNTIME:undefined}] )assert.equal(camsDatabaseMode({...host,...patch}),null);
 assert.equal(camsDatabaseMode({NODE_ENV:'test',RTICORE_LOCAL_MODE:'1',DATABASE_URL:'fixture'}),'local');
 assert.equal(camsDatabaseMode({NODE_ENV:'production',RTICORE_LOCAL_MODE:'1',DATABASE_URL:'fixture'}),null);
});
test('configured CAMS source and entity mandatory; Hostinger posting never enabled by docking flag',()=>{
 assert.deepEqual(camsInboxScope(host,'entity'),{mode:'hostinger',source:'source',entity:'entity'});
 for(const [env,entity] of [[host,'other'],[host,null],[{...host,CAMS_FINANCE_DOCKING_ENABLED:'false'},'entity'],[{...host,CAMS_FINANCE_SOURCE_TENANT_ID:undefined},'entity']])assert.equal(camsInboxScope(env,entity),null);
 assert.equal(camsReviewAllowed(host),false);
 assert.equal(camsReviewAllowed({...host,RTICORE_LOCAL_MODE:'1'}),false);
 assert.equal(camsReviewAllowed({...host,CAMS_FINANCE_REVIEW_ENABLED:'true'}),false);
 const local={...host,NODE_ENV:'test',RTICORE_RUNTIME:undefined,RTICORE_LOCAL_MODE:'1'};
 assert.equal(camsReviewAllowed(local),false);assert.equal(camsReviewAllowed({...local,CAMS_FINANCE_REVIEW_ENABLED:'true'}),true);
});
test('inbox checks verified Finance role, assignment and both receipt scope fields; native mutations held',()=>{
 const s=fs.readFileSync('src/app/api/finance/cams-inbox/route.ts','utf8');
 assert.match(s,/a.identity.rolePreview/);
 assert.match(s,/business_unit_id IS NULL AND department_id IS NULL/);
 assert.match(s,/WHERE i.legal_entity_id=\? AND i.source_tenant_id=\?/);
 assert.match(s,/bind\(config.entity,config.source\)/);
 assert.match(s,/if\(!camsReviewAllowed\(process.env\)\)/);
 assert.match(fs.readFileSync('src/app/api/finance/cams-docking/route.ts','utf8'),/!camsDatabaseMode\(process.env\)/);
});

test('separate commands derive actor from session, require version and origin; never combine approve and post',()=>{const s=fs.readFileSync('src/app/api/finance/cams-inbox/route.ts','utf8');assert.match(s,/bind\(TENANT,config.entity,config.source,receiptId,email,action,expectedVersion/);assert.match(s,/!strictMutationRequestOriginAllowed\(req\)/);assert.doesNotMatch(s,/CAMS_JOURNAL_APPROVED_POSTED/);});

test('CAMS receiver receipt reads constrain idempotency key, source tenant and legal entity in SQL',()=>{
 const s=fs.readFileSync('src/app/api/finance/cams-docking/route.ts','utf8');
 assert.match(s,/WHERE idempotency_key=\? AND source_tenant_id=\? AND legal_entity_id=\?/);
 assert.match(s,/\.bind\(key,source,entity\)\.first<Receipt>/);
 assert.equal((s.match(/load\(db,e\.idempotencyKey,source,entity\)/g)||[]).length,2);
 assert.match(s,/load\(db,key,source,entity\)/);
 assert.doesNotMatch(s,/SELECT \* FROM rticore_cams_finance_inbox/);
 assert.match(s,/ON CONFLICT DO NOTHING/);
 assert.match(s,/if\(!saved\|\|saved\.source_tenant_id!==source\|\|saved\.legal_entity_id!==entity/);
});

const {executeCamsScopedTransaction}=require('../src/lib/postgres-cams-scope.ts');
const camsScope={tenant:'defendit360',source:'source-a',entity:'entity-a'};
function camsPool({prior={tenant:null,entity:null,owner:null,source:null},fail='',rollbackFail=false,mutateAt='',mutated={}}={}){
 const calls=[];let released;let connects=0;
 let current={...prior};
 const client={async query(sql,args){calls.push([sql,args]);if(sql===fail||(rollbackFail&&sql==='ROLLBACK'))throw Error('injected failure');if(sql.includes("set_config('rticore.tenant_id'"))current={tenant:args[0],entity:args[1],source:args[2],owner:null};if(sql===mutateAt)current={...current,...mutated};return {rows:sql.includes('current_setting')?[{...current}]:[],rowCount:0};},release(error){released=error;}};
 return {pool:{async connect(){connects++;return client;}},calls,get released(){return released;},get connects(){return connects;}};
}
test('CAMS scoped transaction binds one connection, authenticates before work and expires callback',async()=>{
 const p=camsPool();let retained;
 const result=await executeCamsScopedTransaction(p.pool,camsScope,camsScope,async query=>{await query('AUTH');return true;},async query=>{retained=query;await query('WORK');return 17;});
 assert.equal(result,17);assert.equal(p.connects,1);assert.deepEqual(p.calls[2][1],['defendit360','entity-a','source-a']);
 assert.deepEqual(p.calls.slice(3).map(x=>x[0].includes('current_setting')?'SCOPE_CHECK':x[0]),['SCOPE_CHECK','AUTH','SCOPE_CHECK','WORK','SCOPE_CHECK','COMMIT']);assert.equal(p.released,undefined);assert.throws(()=>retained('LATE'),/TRANSACTION_CLOSED/);
});
test('CAMS scoped transaction rejects untrusted mapping before connection',async()=>{
 for(const patch of [{entity:'other'},{source:'other'},{tenant:'other'},{source:''},{source:' source-a'}]){
  const p=camsPool();await assert.rejects(executeCamsScopedTransaction(p.pool,{...camsScope,...patch},camsScope,async()=>true,async()=>1),/SCOPE_DENIED/);assert.equal(p.connects,0);
 }
});
test('CAMS scoped transaction discards contaminated pooled connections',async()=>{
 for(const k of ['tenant','entity','owner','source']){
  const p=camsPool({prior:{tenant:null,entity:null,owner:null,source:null,[k]:'stale'}});
  await assert.rejects(executeCamsScopedTransaction(p.pool,camsScope,camsScope,async()=>true,async()=>1),/POOL_CONTAMINATED/);
  assert.equal(p.calls.at(-1)[0],'ROLLBACK');assert.ok(p.released instanceof Error);assert.equal(p.calls.length,3);
 }
});
test('CAMS scoped transaction rolls back denied authorization before work',async()=>{
 const p=camsPool();let work=false;
 await assert.rejects(executeCamsScopedTransaction(p.pool,camsScope,camsScope,async()=>false,async()=>{work=true;}),/SCOPE_DENIED/);
 assert.equal(work,false);assert.equal(p.calls.at(-1)[0],'ROLLBACK');assert.equal(p.released,undefined);
});
test('CAMS scoped transaction rolls back a failed operation',async()=>{
 const p=camsPool({fail:'WORK'});
 await assert.rejects(executeCamsScopedTransaction(p.pool,camsScope,camsScope,async()=>true,async query=>query('WORK')),/injected failure/);
 assert.equal(p.calls.at(-1)[0],'ROLLBACK');assert.equal(p.released,undefined);
});
test('CAMS scoped transaction discards connection on uncertain BEGIN, COMMIT or rollback',async()=>{
 for(const opts of [{fail:'BEGIN ISOLATION LEVEL SERIALIZABLE'},{fail:'COMMIT'},{fail:'WORK',rollbackFail:true}]){
  const p=camsPool(opts);await assert.rejects(executeCamsScopedTransaction(p.pool,camsScope,camsScope,async()=>true,async query=>query('WORK')),/injected failure/);assert.ok(p.released instanceof Error);
 }
});

const {camsScopedRehearsalAllowed}=require('../src/lib/cams-runtime-boundary.ts');
test('scoped CAMS rehearsal only permits explicit disposable local PostgreSQL',()=>{
 const local={...host,NODE_ENV:'test',RTICORE_RUNTIME:undefined,RTICORE_LOCAL_MODE:'1',DATABASE_URL:'postgresql://cams_ci:synthetic@127.0.0.1:5432/cams_docking_ci',CAMS_FINANCE_SCOPED_REHEARSAL:'true'};
 assert.equal(camsScopedRehearsalAllowed(local),true);
 for(const patch of [{...host,CAMS_FINANCE_SCOPED_REHEARSAL:'true'},{NODE_ENV:'production'},{CAMS_FINANCE_SCOPED_REHEARSAL:'false'},{CAMS_FINANCE_DOCKING_ENABLED:'false'},{RTICORE_DB_ENGINE:'sqlite'},{DATABASE_URL:'postgresql://cams_ci@remote.invalid:5432/cams_docking_ci'},{DATABASE_URL:'postgresql://cams_ci@127.0.0.1:5432/neondb'},{DATABASE_URL:'postgresql://owner@127.0.0.1:5432/cams_docking_ci'},{DATABASE_URL:'postgresql://cams_ci@127.0.0.1:5432/cams_docking_ci?host=remote.invalid'},{PGSERVICE:'other'},{PGHOSTADDR:'10.0.0.1'}])assert.equal(camsScopedRehearsalAllowed({...local,...patch}),false);
});
test('CAMS rehearsal receiver wraps both methods and rechecks service identity and entity in one transaction',()=>{
 const s=fs.readFileSync('src/app/api/finance/cams-docking/route.ts','utf8');
 assert.equal((s.match(/return await withDockingDB\(req,ctx,async db=>/g)||[]).length,2);
 assert.match(s,/if\(!camsScopedRehearsalAllowed\(process.env\)\)throw new DockingError/);
 assert.match(s,/executeLocalCamsRehearsal\(\{tenant:TENANT,source:ctx.source,entity:ctx.entity\}/);
 assert.match(s,/await query\("SELECT id FROM rticore_erp_org_units WHERE tenant_id=\$1 AND id=\$2 AND kind='legal_entity' AND active=1"/);
 const db=fs.readFileSync('src/lib/postgres-db.ts','utf8');
 assert.match(db,/if\(!exec.camsScope\)throw Error/);
 assert.match(db,/id.rows\[0\].db!=='cams_docking_ci'/);
 assert.match(db,/new PostgresPrepared\(this.sql, args,this.scopedQuery\)/);
 assert.match(db,/prepare:sql=>new PostgresPrepared\(sql,\[\],query\)/);
});

test('CAMS Inbox scoped rehearsal authenticates local session, rechecks role and approved entity assignment',()=>{
 const s=fs.readFileSync('src/app/api/finance/cams-inbox/route.ts','utf8');
 assert.equal((s.match(/return await withInboxDB\(req,a.identity,config,async db=>/g)||[]).length,2);
 assert.match(s,/!camsScopedRehearsalAllowed\(process.env\)\|\|!isLoopbackRequest\(req\)/);
 assert.match(s,/identity.role!==identity.assignedRole/);
 assert.match(s,/emailFromLocalSession\(req.headers.get\('cookie'\),process.env.RTICORE_LOCAL_SESSION_SECRET\)!==identity.email/);
 assert.match(s,/m.email=\$1 AND m.active=1 AND m.role=\$2/);
 assert.match(s,/a.tenant_id=\$3 AND a.legal_entity_id=\$4/);
 assert.match(s,/a.status='approved' AND a.business_unit_id IS NULL AND a.department_id IS NULL/);
 assert.match(s,/\[identity.email,identity.role,TENANT,config.entity\]/);
 assert.match(s,/if\(!row\?\.result\)throw Error\('REVIEW_UNAVAILABLE'\)/);
 assert.match(s,/if\(!camsReviewAllowed\(process.env\)\)return reply/);
});

test('CAMS scope changes during authorization or work fail closed and discard the connection',async()=>{
 for(const mutateAt of ['AUTH','WORK'])for(const mutated of [{tenant:'foreign'},{entity:'foreign'},{source:'foreign'},{owner:'unexpected'}]){
  const p=camsPool({mutateAt,mutated});let worked=false;
  await assert.rejects(executeCamsScopedTransaction(p.pool,camsScope,camsScope,async q=>{await q('AUTH');return true;},async q=>{worked=true;await q('WORK');}),/CAMS_SCOPE_CHANGED/);
  assert.equal(worked,mutateAt==='WORK');assert.ok(p.released instanceof Error);assert.equal(p.calls.at(-1)[0],'ROLLBACK');assert.ok(!p.calls.some(x=>x[0]==='COMMIT'));
 }
});
