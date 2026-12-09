const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
// Load the real guard into the same runtime environment as the route fixture.
function nativeGuard(env){const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/native-session.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,URL,process:{env}});return exports;}
function fixture(name,{role='finance',preview=false,enabled=true,authenticated=true,row=null,rows=[],failed=false,body={},origin='https://example.invalid'}={}){
 const source=fs.readFileSync('src/app/api/erp/'+name+'/route.ts','utf8'),exp={},queries=[];
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {first:async()=>row,all:async()=>({success:!failed,results:rows})};}})};
 vm.runInNewContext(code,{exports:exp,URL,process:{env:{RTICORE_RUNTIME:'hostinger',RTICORE_SERVICE_CATALOG_ENABLED:enabled?'1':'0',RTICORE_HISTORICAL_REVIEW_ENABLED:enabled?'1':'0',RTICORE_PUBLIC_ORIGIN:origin}},require:n=>{
  if(n==='@/lib/boq-auth')return {authorizeBoQ:async()=>authenticated?{ok:true,identity:{db,email:'review@example.invalid',role,rolePreview:preview}}:{ok:false,response:{status:401}}};
  if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
  if(n==='@/lib/bounded-json')return {readBoundedJSON:async()=>body};
  if(n==='@/lib/erp-core')return {erpAssert:(ok,m,status=422)=>{if(!ok)throw Object.assign(Error(m),{status});},erpId:x=>typeof x==='string'&&x.length>0,erpText:(x,min,max)=>typeof x==='string'&&x.trim().length>=min&&x.length<=max,erpOrigin:()=>{},erpReply:(body,status=200)=>({body,status}),erpError:e=>({status:e.status||503})};
  throw Error(n);
 }});
 return {queries,run:()=>exp.GET({url:'https://example.invalid/api/erp/'+name+'?legal_entity_id=entity-a'+(name==='pricing-engine'?'&snapshot_id=snapshot-a':'')}),get:q=>exp.GET({url:'https://example.invalid/api/erp/'+name+'?'+q}),exp};
}
test('pricing evidence checks runtime, role, scoped Finance grant and exact stored digest',async()=>{
 for(const [opts,status] of [[{authenticated:false},401],[{role:'sales'},403],[{preview:true},403],[{enabled:false},503],[{},403],[{row:{digest_valid:false}},409]])assert.equal((await fixture('pricing-engine',opts).run()).status,status);
 const f=fixture('pricing-engine',{row:{digest_valid:true,calculation_sha256:'a'.repeat(64),calculation:{formula_version:'0068-v1'},status:'draft'}});
 const r=await f.run();assert.equal(r.status,200);assert.equal(r.body.read_only,true);assert.equal(f.exp.POST,undefined);assert.match(f.queries[0].sql,/rticore_catalog_finance_access/);assert.match(f.queries[0].sql,/sha256\(convert_to/);assert.deepEqual(f.queries[0].args.slice(0,3),['defendit360','entity-a','snapshot-a']);
});
test('outbox monitor distinguishes denied scope from authorized empty register and never writes',async()=>{
 for(const [opts,status] of [[{authenticated:false},401],[{role:'admin'},403],[{preview:true},403],[{},403]])assert.equal((await fixture('finance-docking-bridge',opts).run()).status,status);
 const empty=await fixture('finance-docking-bridge',{rows:[{scope_id:'entity-a',id:null}]}).run();assert.equal(empty.status,200);assert.equal(empty.body.events.length,0);
 const f=fixture('finance-docking-bridge',{rows:[{scope_id:'entity-a',id:'event-a',digest_valid:false,journal_status:null}]});const r=await f.run();assert.equal(r.status,200);assert.equal(r.body.events[0].digest_valid,false);assert.equal(r.body.automatic_posting,false);assert.equal(f.exp.POST,undefined);assert.match(f.queries[0].sql,/x.legal_entity_id=s.id/);assert.match(f.queries[0].sql,/j.legal_entity_id=s.id/);assert.match(f.queries[0].sql,/a.business_unit_id IS NULL AND a.department_id IS NULL/);assert.doesNotMatch(f.queries[0].sql,/\b(INSERT|UPDATE|DELETE)\b/);
});
test('FlexGuard related reads retain entity and wallet isolation; scheduler uses database time',()=>{
 const fg=fs.readFileSync('src/app/api/erp/flexguard-enterprise/route.ts','utf8'),worker=fs.readFileSync('scripts/native-operations-worker.mjs','utf8');
 assert.match(fg,/e.legal_entity_id=l.legal_entity_id AND e.wallet_id=l.wallet_id AND e.lot_id=l.id/);assert.match(fg,/e.legal_entity_id=l.legal_entity_id AND e.id=l.finance_outbox_event_id/);
 assert.match(worker,/extract\(epoch from statement_timestamp\(\)\)/);assert.doesNotMatch(worker,/Date.now\(/);
});


function scopedRegister(name,{role='finance',failed=false,portalRows=[]}={}){
 const source=fs.readFileSync('src/app/api/erp/'+name+'/route.ts','utf8'),exp={},queries=[];
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {
  first:async()=>sql.includes('AS can_make')?{can_make:true,can_approve:true}:sql.includes(' AS role')?{role}:sql.includes('SELECT w.id')?{id:'wallet-a'}:null,
  all:async()=>({success:!failed,results:sql.includes('FROM rticore_native_fg_portal_grant')?portalRows:[]})
 };}})};
 vm.runInNewContext(code,{exports:exp,URL,process:{env:{RTICORE_RUNTIME:'hostinger',RTICORE_SERVICE_CATALOG_ENABLED:'1',RTICORE_FLEXGUARD_ENTERPRISE_ENABLED:'1'}},require:n=>{
  if(n==='@/lib/boq-auth')return {authorizeBoQ:async()=>({ok:true,identity:{db,email:'review@example.invalid',role,rolePreview:false}})};
  if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
  if(n==='@/lib/erp-core')return {erpAssert:(ok,m,status=422)=>{if(!ok)throw Object.assign(Error(m),{status});},erpId:x=>typeof x==='string'&&x.length>0,erpReply:(body,status=200)=>({body,status}),erpError:e=>({status:e.status||503})};
  if(n==='@/lib/bounded-json'||n==='@/lib/service-operations'||n==='@/lib/business-iam-crypto'||n==='@/lib/enterprise-pricing-engine')return {};
  throw Error(n);
 }});
 return {queries,get:q=>exp.GET({url:'https://example.invalid/api/erp/'+name+'?'+q})};
}
test('catalog rejects ambiguous scope, masks cost despite inconsistent role grant, and rejects failed reads',async()=>{
 const f=scopedRegister('service-catalog');assert.equal((await f.get('legal_entity_id=a&legal_entity_id=b')).status,422);assert.equal(f.queries.length,0);
 const sales=scopedRegister('service-catalog',{role:'sales'});const r=await sales.get('legal_entity_id=entity-a');
 assert.equal(r.status,200);assert.equal(r.body.cost_basis_visible,false);assert.equal(r.body.can_make,false);assert.equal(r.body.can_approve,false);
 assert.ok(!sales.queries.some(x=>x.sql.includes('rticore_catalog_pricing_snapshots')||x.sql.includes('internal_cost_rate_cents')));
 const finance=scopedRegister('service-catalog');assert.equal((await finance.get('legal_entity_id=entity-a')).body.cost_basis_visible,true);
 assert.equal((await scopedRegister('service-catalog',{failed:true}).get('')).status,503);
 assert.equal((await scopedRegister('service-catalog',{failed:true}).get('legal_entity_id=entity-a')).status,503);
});
test('FlexGuard rejects ambiguous scope before database access and joins portal acceptance by full scope',async()=>{
 for(const q of ['legal_entity_id=a&legal_entity_id=b','wallet_id=wallet-a','legal_entity_id=entity-a&portal_admin=1','legal_entity_id=entity-a&wallet_id=wallet-a&portal_admin=1&service_requests=1','legal_entity_id=','wallet_id=','legal_entity_id=entity-a&wallet_id=wallet-a&portal_admin=0','legal_entity_id=entity-a&wallet_id=wallet-a&service_requests=','legal_entity_id=entity-a&tenant_id=other']){
  const f=scopedRegister('flexguard-enterprise');assert.equal((await f.get(q)).status,422);assert.equal(f.queries.length,0);
 }
 const f=scopedRegister('flexguard-enterprise');const r=await f.get('legal_entity_id=entity-a&wallet_id=wallet-a&service_requests=1');
 assert.equal(r.status,200);assert.match(f.queries.find(x=>x.sql.includes('SELECT w.id')).sql,/c.customer_id=w.customer_id/);
 const sql=f.queries.find(x=>x.sql.includes('LEFT JOIN rticore_native_fg_portal_binding')).sql;assert.match(sql,/b.tenant_id=s.tenant_id AND b.legal_entity_id=s.legal_entity_id AND b.wallet_id=s.wallet_id/);
 for(const q of ['', 'legal_entity_id=entity-a','legal_entity_id=entity-a&wallet_id=wallet-a','legal_entity_id=entity-a&wallet_id=wallet-a&service_requests=1','legal_entity_id=entity-a&wallet_id=wallet-a&portal_admin=1'])assert.equal((await scopedRegister('flexguard-enterprise',{failed:true}).get(q)).status,503);
});

test('native scheduler rejects privileged connection before mutation and rolls back expired lease before commit',async()=>{
 const source=fs.readFileSync('scripts/native-operations-worker.mjs','utf8');
 // Use a synthetic CommonJS filename for the VM harness; .mjs forces ESM emit.
 // The production worker remains native ESM and all privilege/lease assertions remain intact.
 const compiled=ts.transpileModule(source,{fileName:'native-operations-worker.fixture.cts',reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}});
 const errors=(compiled.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
 assert.equal(errors.length,0,errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')).join('\n'));
 const code='(async()=>{\n'+compiled.outputText+'\n})()';
 async function run({privileged=false,expired=false,failedFinish=false,idle=false,contaminated=false,sourceContaminated=false,unauthorized=false}={}){
  const queries=[],logs=[],transactions=[];let claim=0,closed=false,privilegeChecked=false,tx=null,scoped=false,authorized=false;
  const process={env:{RTICORE_FG_MAINTENANCE_ENABLED:'1',RTICORE_FG_MAINTENANCE_DATABASE_URL:'postgresql://test:fixture@example.invalid/rticore?sslmode=verify-full',RTICORE_FG_MAINTENANCE_EXPECTED_DATABASE:'rticore',RTICORE_FG_MAINTENANCE_TENANT:'tenant-a',RTICORE_FG_MAINTENANCE_ENTITY:'entity-a',RTICORE_FG_MAINTENANCE_ACTOR:'worker@example.invalid',RTICORE_NATIVE_JOB_QUEUE_ENABLED:'1'}};
  class Client{
   async connect(){}
   async end(){closed=true;}
   async query(sql,args){queries.push({sql,args});
    if(sql==='BEGIN'){assert.equal(tx,null);tx=[];scoped=false;authorized=false;return {rows:[],command:sql};}
    if(sql==='COMMIT'||sql==='ROLLBACK'){assert.ok(tx);transactions.push({queries:tx,outcome:sql});tx=null;scoped=false;authorized=false;return {rows:[],command:sql};}
    if(tx)tx.push(sql);
    if(sql.includes("nullif(current_setting(")){assert.ok(tx);return {rows:[{tenant:contaminated?'other':null,entity:null,owner:null,source:sourceContaminated?'other':null}]};}
    if(sql.includes("set_config(")){assert.ok(tx);assert.deepEqual(Array.from(args),['tenant-a','entity-a']);assert.match(sql,/set_config\('rticore.tenant_id',\$1,true\)/);assert.match(sql,/set_config\('rticore.legal_entity_id',\$2,true\)/);scoped=true;return {rows:[]};}
    if(/rticore_native_jobs|rticore_native_job_claim|rticore_native_job_finish|rticore_fg_retry_due|rticore_fg_expiry_due/.test(sql)){assert.ok(tx&&scoped&&authorized,'business statement requires scoped authorized transaction');}
    if(sql.includes('current_database()'))return {rows:[{db:'rticore',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolbypassrls:false}]};
    if(sql.includes('rticore_fg_maintenance_actor')){assert.ok(tx&&scoped);authorized=!unauthorized;return {rows:[{allowed:authorized}]};}
    if(sql.includes('AS bucket'))return {rows:[{bucket:'123456'}]};
    if(sql.includes('rticore_native_job_claim'))return {rows:idle||claim++?[]:[{job_id:'job-a',job_kind:'flexguard_expiry'}]};
    if(sql.includes('FOR UPDATE'))return {rows:[{id:'job-a'}]};
    if(sql.includes('rticore_native_job_finish')&&sql.includes('true)'))return {rows:expired?[]:[{ok:true}]};
    if(sql.includes('rticore_native_job_finish')&&sql.includes('false)'))return {rows:[{ok:!failedFinish}]};
    return {rows:[]};
   }
  }
  const maintenanceTransaction=await import('../scripts/native-operations-transaction.mjs');
  let error;try{await vm.runInNewContext(code,{exports:{},URL,process,console:{log:x=>logs.push(JSON.parse(x))},require:n=>{if(n==='pg')return {Client};if(n==='node:crypto')return {randomUUID:()=> '12345678-1234-1234-1234-123456789abc'};if(n==='./native-operations-transaction.mjs')return maintenanceTransaction;if(n==='./hostinger-runtime-privileges.mjs')return {assertRuntimeLeastPrivilege:async()=>{privilegeChecked=true;if(privileged)throw Error('Runtime database privilege certification failed');}};throw Error('Unexpected worker import: '+n);}});}catch(e){error=e;}
  return {queries,logs,transactions,closed,privilegeChecked,error,exitCode:process.exitCode};
 }
 const denied=await run({privileged:true});assert.match(String(denied.error),/privilege certification failed/);assert.equal(denied.privilegeChecked,true);assert.equal(denied.closed,true);assert.ok(!denied.queries.some(x=>x.sql.includes('INSERT')));
 for(const opts of [{contaminated:true},{sourceContaminated:true},{unauthorized:true}]){const blocked=await run(opts);assert.match(String(blocked.error),/Maintenance transaction unavailable or uncertain/);assert.equal(blocked.closed,true);assert.equal(blocked.transactions[0].outcome,'ROLLBACK');assert.ok(!blocked.queries.some(x=>x.sql.includes('INSERT INTO')));}
 const empty=await run({idle:true});assert.equal(empty.error,undefined);assert.equal(empty.exitCode,undefined);assert.equal(empty.closed,true);assert.equal(empty.logs[0].idle,true);assert.equal(empty.logs[0].claimed,0);assert.equal(empty.logs[0].counts.succeeded,0);assert.equal(empty.transactions.length,2);assert.ok(empty.transactions.every(x=>x.outcome==='COMMIT'));assert.ok(!empty.queries.some(x=>x.sql.includes('FOR UPDATE')));
 const valid=await run();assert.equal(valid.error,undefined);assert.equal(valid.exitCode,undefined);assert.equal(valid.logs[0].outcomes[0],'succeeded');assert.equal(valid.logs[0].event,'native_operations_cycle');assert.equal(valid.logs[0].claimed,1);assert.equal(valid.logs[0].counts.succeeded,1);assert.equal(valid.logs[0].idle,false);assert.equal(valid.logs[0].automatic_posting,false);assert.ok(valid.queries.some(x=>x.sql==='COMMIT'));
 for(const failedFinish of [false,true]){
  const result=await run({expired:true,failedFinish});assert.equal(result.error,undefined);assert.equal(result.exitCode,1);assert.equal(result.closed,true);assert.ok(result.queries.some(x=>x.sql==='ROLLBACK'));assert.equal(result.transactions.find(x=>x.queries.some(q=>q.includes('FOR UPDATE'))).outcome,'ROLLBACK');assert.equal(result.transactions.find(x=>x.queries.some(q=>q.includes('rticore_native_job_finish')&&q.includes('false)'))).outcome,'COMMIT');assert.equal(result.logs[0].outcomes[0],failedFinish?'lease_lost':'retry_or_dead_letter');assert.equal(result.logs[0].counts[failedFinish?'lease_lost':'retry_or_dead_letter'],1);assert.equal(result.logs[0].counts.succeeded,0);
  assert.match(result.queries.find(x=>x.sql.includes('rticore_native_job_finish')&&x.sql.includes('true)')).sql,/lease_until>clock_timestamp\(\)/);
 }
});

test('executive management requires an explicit period and scoped Finance grant, preserves signed profit',async()=>{
 const keys=['opportunities','won','open_pipeline_idr','certified_projects','certified_revenue_cents','certified_profit_cents','certified_direct_cost_cents','certified_indirect_cost_cents','certified_billed_cents','certified_cash_collected_cents','certified_committed_cost_cents','approved_minutes','billable_minutes','available_credits','reserved_credits','consumed_credits','expired_credits','opex_budget_records','opex_budget_cents','opex_actual_cents','high_open_grc_risks'];
 const row=Object.fromEntries(keys.map(k=>[k,'0']));row.certified_profit_cents='-100';row.certified_projects='1';row.certified_revenue_cents='1000';row.certified_direct_cost_cents='900';row.certified_indirect_cost_cents='200';row.certified_billed_cents='800';row.certified_cash_collected_cents='500';row.certified_committed_cost_cents='300';
 const f=fixture('executive-command',{row});
 const url='https://example.invalid/api/erp/executive-command?legal_entity_id=entity-a&view=management&period=2026-11';
 const result=await f.exp.GET({url});assert.equal(result.status,200);assert.equal(result.body.management_metrics.certified_profit_cents,-100);assert.equal(result.body.management_metrics.certified_cash_collected_cents,500);assert.equal((await fixture('executive-command',{row:{...row,certified_profit_cents:'-99'}}).exp.GET({url})).status,503);assert.equal(result.body.automatic_posting,false);
 assert.match(f.queries[0].sql,/a.business_unit_id IS NULL AND a.department_id IS NULL/);
 assert.match(f.queries[0].sql,/certification_status='certified_closed'/);
 assert.match(f.queries[0].sql,/t.billable=1/);
 assert.doesNotMatch(f.queries[0].sql,/TLP:RED|rticore_native_cti_case|INSERT INTO|UPDATE /);
 assert.deepEqual(f.queries[0].args,['defendit360','entity-a','review@example.invalid','finance','review@example.invalid','2026-11']);
 assert.equal((await fixture('executive-command').exp.GET({url})).status,403);
 assert.equal((await fixture('executive-command',{role:'sales',row}).exp.GET({url})).status,403);
 assert.equal((await fixture('executive-command',{preview:true,row}).exp.GET({url})).status,403);
 for(const suffix of ['&period=2026-12','&view=commercial','&unknown=1'])assert.equal((await fixture('executive-command',{row}).exp.GET({url:url+suffix})).status,422);
 assert.equal((await fixture('executive-command',{row:{...row,approved_minutes:'1',billable_minutes:'2'}}).exp.GET({url})).status,503);
});

test('native CTI/GRC rejects foreign lifecycle, self-review and stale transitions before Vault access',async()=>{
 const source=fs.readFileSync('src/lib/native-cti-grc.ts','utf8'),exp={};
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 function runFixture({role='approver',cti=false,parent={created_by:'maker@example.invalid'},prior={status:'submitted',version:2,actor_email:'submitter@example.invalid'},grant=true}={}){
  const exports={},queries=[];let evidenceReads=0,mutations=0;
  const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {first:async()=>{
   if(sql.includes('rticore_native_cti_grc_actor'))return {role:grant?role:null};
   if(sql.includes('FROM rticore_delivery_projects'))return {opportunity_id:'opp-a',service_family:cti?'CTI':'GRC'};
   if(sql.startsWith('SELECT created_by FROM'))return parent;
   if(sql.startsWith('SELECT status,version,actor_email'))return prior;
   throw Error('Unexpected read '+sql);
  }};}})};
  class ERPError extends Error{constructor(message,status=422){super(message);this.status=status;}}
  vm.runInNewContext(code,{exports,process:{env:{RTICORE_RUNTIME:'hostinger'}},crypto:{randomUUID:()=> 'fixture-id'},require:n=>{
   if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
   if(n==='@/lib/erp-core')return {ERPError,erpAssert:(ok,m,status=422)=>{if(!ok)throw new ERPError(m,status);},erpId:x=>typeof x==='string'&&x.length>0,erpText:(x,min,max)=>typeof x==='string'&&x.trim().length>=min&&x.length<=max,erpProjectUnit:async()=> 'entity-a',erpReply:(body,status)=>({body,status}),erpAtom:async()=>{mutations++;}};
   if(n==='@/lib/service-operations')return {ServiceError:class extends Error{},supportingOriginal:async()=>{evidenceReads++;return {sha256:'a'.repeat(64)};}};
   throw Error(n);
  }});
  const identity={db,email:'review@example.invalid',role,rolePreview:false};
  return {queries,transition:v=>exports.nativeGrcTransition(identity,v),write:v=>exports.nativeGrcWrite(identity,v),counts:()=>({evidenceReads,mutations})};
 }
 const payload={project_id:'project-a',record_kind:'grc_risk',record_id:'risk-a',status:'reviewed',expected_version:2,document_id:'doc-a',notes:'Independent review notes'};
 for(const [opts,patch,status] of [
  [{parent:null},{},403],
  [{parent:{created_by:'REVIEW@example.invalid'}},{},403],
  [{prior:{status:'submitted',version:2,actor_email:'REVIEW@example.invalid'}},{},403],
  [{},{expected_version:1},409],
  [{prior:{status:'in_progress',version:2,actor_email:'maker@example.invalid'}},{},409],
  [{grant:false},{},403],
  [{cti:true,parent:null},{record_kind:'cti_case'},403]
 ]){
  const f=runFixture(opts);await assert.rejects(()=>f.transition({...payload,...patch}),e=>e.status===status);assert.deepEqual(f.counts(),{evidenceReads:0,mutations:0});
  if(opts.cti){const q=f.queries.find(x=>x.sql.startsWith('SELECT created_by FROM'));assert.match(q.sql,/tlp<>'TLP:RED'/);assert.deepEqual(q.args,['defendit360','entity-a','project-a','risk-a','review@example.invalid']);}
 }
 const ok=runFixture();assert.equal((await ok.transition(payload)).status,201);assert.deepEqual(ok.counts(),{evidenceReads:1,mutations:1});
 const control={project_id:'project-a',record_kind:'grc_control_test',control_id:'control-a',test_type:'design',assessment_status:'effective',test_notes:'Independent control review',document_id:'doc-a'};
 for(const parent of [null,{created_by:'REVIEW@example.invalid'}]){const f=runFixture({parent});await assert.rejects(()=>f.write(control),e=>e.status===403);assert.deepEqual(f.counts(),{evidenceReads:0,mutations:0});}
 const independent=runFixture();assert.equal((await independent.write(control)).status,201);assert.deepEqual(independent.counts(),{evidenceReads:1,mutations:1});
});

test('finance docking exact event lookup is entity scoped and fails closed',async()=>{
 const f=fixture('finance-docking-bridge',{rows:[{scope_id:'entity-a',id:'event-a',digest_valid:true}]});
 const r=await f.get('legal_entity_id=entity-a&event_id=event-a');assert.equal(r.status,200);assert.equal(r.body.event_id,'event-a');assert.deepEqual(f.queries[0].args,['defendit360','entity-a','review@example.invalid','finance','review@example.invalid','event-a','event-a']);assert.match(f.queries[0].sql,/x\.legal_entity_id=s\.id/);assert.match(f.queries[0].sql,/x\.id=\?/);
 for(const q of ['legal_entity_id=entity-a&event_id=a&event_id=b','legal_entity_id=a&legal_entity_id=b','legal_entity_id=entity-a&mode=all','legal_entity_id=entity-a&event_id=']){const invalid=fixture('finance-docking-bridge');assert.equal((await invalid.get(q)).status,422);assert.equal(invalid.queries.length,0);}
 assert.equal((await fixture('finance-docking-bridge',{rows:[{scope_id:'entity-a',id:null}]}).get('legal_entity_id=entity-a&event_id=foreign')).status,404);
 assert.equal((await fixture('finance-docking-bridge',{failed:true}).get('legal_entity_id=entity-a&event_id=event-a')).status,503);
});
test('FlexGuard historical review denies ambiguous selectors and failed reads, never authorizes recovery',async()=>{
 for(const mode of ['allocation','missing_outbox']){
  const valid=fixture('flexguard-historical-review',{rows:[{id:'candidate-a'}]});const r=await valid.get('legal_entity_id=entity-a&mode='+mode);assert.equal(r.status,200);assert.equal(r.body.mode,mode);assert.equal(r.body.legal_entity_id,'entity-a');assert.equal(r.body.recovery_authorized,false);assert.equal(r.body.metadata_only,true);assert.deepEqual(valid.queries[0].args,['defendit360','entity-a','review@example.invalid']);assert.doesNotMatch(valid.queries[0].sql,/\b(INSERT|UPDATE|DELETE)\b/);
  assert.equal((await fixture('flexguard-historical-review',{failed:true}).get('legal_entity_id=entity-a&mode='+mode)).status,503);
 }
 for(const q of ['legal_entity_id=a&legal_entity_id=b','legal_entity_id=entity-a&mode=allocation&mode=missing_outbox','legal_entity_id=entity-a&mode=invalid','legal_entity_id=entity-a&wallet_id=wallet-a']){const invalid=fixture('flexguard-historical-review');assert.equal((await invalid.get(q)).status,422);assert.equal(invalid.queries.length,0);}
 for(const [opts,status] of [[{authenticated:false},401],[{preview:true},403],[{role:'sales'},403],[{enabled:false},503]])assert.equal((await fixture('flexguard-historical-review',opts).get('legal_entity_id=entity-a')).status,status);
});
test('advisory pricing withholds incomplete registers and invalid or future service inputs',()=>{
 const source=fs.readFileSync('src/app/erp/service-catalog/page.tsx','utf8');
 const start=source.indexOf(' function preview(){'),end=source.indexOf(' const estimate=preview();',start);assert.ok(start>=0&&end>start);
 const run=vm.runInNewContext('(function(context){const {finance,canMake,tab,data,fields,today,approved}=context;'+ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return preview();})',{});
 const service={id:'svc',effective_date:'2026-01-01',min_mandays_tenths:5,max_mandays_tenths:100};
 const records={services:[service],activity_profiles:[{id:'profile',service_id:'svc',activities:[{resource_role:'analyst',resource_count:1,hours_hundredths:800,billable:true}]}],complexity_matrices:[{id:'matrix',factor_bps:10000}],rate_cards:[{role_code:'analyst',effective_date:'2026-01-01',version:1,internal_cost_rate_cents:10000,min_selling_rate_cents:15000,standard_selling_rate_cents:20000}]};
 const context={finance:true,canMake:true,tab:'pricing_snapshots',data:{},fields:{service_id:'svc',profile_id:'profile',complexity_id:'matrix'},today:'2026-11-28',approved:k=>records[k]};
 assert.ok(run(context)?.net>=15000);const vf={...context.fields,pricing_method:'value_based',customer_value_cents:250000,value_capture_bps:1000,value_rationale:'Documented customer value estimate'};assert.equal(run({...context,fields:vf}).net,25000);assert.equal(run({...context,fields:{...vf,customer_value_cents:100}}),null);assert.equal(run({...context,fields:{...vf,value_rationale:'short'}}),null);assert.equal(run({...context,fields:{...context.fields,pricing_method:'bundle',bundle_discount_bps:0}}),null);for(const pricing_method of ['tiered','volume_discount']){const fields={...context.fields,pricing_method,quantity:2,discount_threshold:2,discount_bps:1000};assert.equal(run({...context,fields}).net,pricing_method==='tiered'?33616:31847);assert.equal(run({...context,fields:{...fields,discount_bps:8000}}),null);assert.equal(run({...context,fields:{...fields,discount_threshold:1}}),null);}assert.equal(run({...context,fields:{...context.fields,pricing_method:'mandays_based'}}).net,20000);assert.equal(run({...context,fields:{...context.fields,pricing_method:'time_and_material'}}).net,20000);assert.equal(run({...context,fields:{...context.fields,pricing_method:'fixed_price',fixed_price_cents:25000}}).net,25000);assert.equal(run({...context,fields:{...context.fields,pricing_method:'fixed_price',fixed_price_cents:100}}),null);for(const pricing_method of ['subscription','retainer']){assert.equal(run({...context,fields:{...context.fields,pricing_method,contract_months:12,monthly_fee_cents:2000}}).net,24000);assert.equal(run({...context,fields:{...context.fields,pricing_method,contract_months:0,monthly_fee_cents:2000}}),null);assert.equal(run({...context,fields:{...context.fields,pricing_method,contract_months:1,monthly_fee_cents:100}}),null);}assert.equal(run({...context,fields:{...context.fields,pricing_method:'emergency_service'}}).net,22117);
 for(const patch of [{data:{truncated:true}},{data:{workflow_truncated:true}},{fields:{...context.fields,quantity:''}},{fields:{...context.fields,quantity:false}}])assert.equal(run({...context,...patch}),null);
 service.effective_date='2027-01-01';assert.equal(run(context),null);
});

 test('pricing migrations have one transaction and one command definition',()=>{for(const file of ['0090_native_pricing_fixed_tm.sql','0091_native_pricing_recurring.sql','0092_native_pricing_tier_volume.sql','0093_native_pricing_bundle_value.sql']){const sql=fs.readFileSync('deployment/hostinger/migrations/'+file,'utf8');assert.equal((sql.match(/COMMIT;/g)||[]).length,1);assert.equal((sql.match(/CREATE OR REPLACE FUNCTION rticore_catalog_workflow_command/g)||[]).length,1);}});

test('pricing evidence rejects unknown or duplicate scope before any database read',async()=>{
 for(const q of ['legal_entity_id=entity-a&snapshot_id=snapshot-a&mode=all','legal_entity_id=entity-a&snapshot_id=a&snapshot_id=b','legal_entity_id=a&legal_entity_id=b&snapshot_id=a']){
  const f=fixture('pricing-engine');assert.equal((await f.get(q)).status,422);assert.equal(f.queries.length,0);
 }
});
test('historical allocation API enforces independent role boundary before calling SQL',async()=>{
 const origin='https://example.invalid',body={legal_entity_id:'entity-a',lot_id:'lot-a',invoice_sha256:'a'.repeat(64),notes:'Review of original invoice evidence',original_documents_reviewed:true};
 for(const [role,action,status] of [['finance','approve',403],['approver','submit',403],['finance','submit',201],['approver','approve',200]]){
  const f=fixture('flexguard-historical-review',{role,body:{...body,action},row:{result:{status:'fixture'}}});
  const result=await f.exp.POST({url:origin+'/api/erp/flexguard-historical-review',headers:{get:()=>origin}});
  assert.equal(result.status,status);assert.equal(f.queries.length,status===403?0:1);
 }
});
test('CAMS acknowledgement refuses ambiguous selectors and failed financial line reads',async()=>{
 const source=fs.readFileSync('src/app/api/finance/cams-docking/route.ts','utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const key='OUTBOX-JRN-12345678-1234-1234-1234-123456789abc', origin='https://example.invalid';
 const contract={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/cams-journal-contract.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:contract,require});
 assert.equal(typeof contract.validJournalIdempotencyKey,'function');
 function setup(failed){
  const exports={},queries=[];
  class DockingError extends Error{constructor(code,status=422){super(code);this.code=code;this.status=status;}}
  const receipt={id:'receipt-a',source_tenant_id:'cams-a',source_journal_id:'journal-a',idempotency_key:key,payload_hash:'hash',legal_entity_id:'entity-a',period_code:'2026-11',mapped_lines_json:[{accountId:'a',debit:'100',credit:'0'}]};
  const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {first:async()=>sql.includes('rticore_cams_finance_inbox')?receipt:sql.includes('rticore_gl_journals')?{id:'gl-a',status:'posted',period:'2026-11'}:{currency:'IDR',exchange_rate_micro:1000000},all:async()=>({success:!failed,results:[{account_id:'a',debit_cents:100,credit_cents:0}]})};}})};
  vm.runInNewContext(code,{exports,URL,Response,process:{env:{CAMS_FINANCE_DOCKING_ENABLED:'true',CAMS_FINANCE_SOURCE_TENANT_ID:'cams-a',CAMS_FINANCE_LEGAL_ENTITY_ID:'entity-a',CAMS_FINANCE_COA_MAP_JSON:'{}'}},require:n=>{
   if(n==='node:crypto')return {randomUUID:()=> 'fixture'};
   if(n==='@/lib/postgres-db')return {getLocalPostgresDB:()=>db};
   if(n==='@/lib/cams-runtime-boundary')return {camsDatabaseMode:()=> 'hostinger'};
   if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
   if(n==='@/lib/bounded-json')return {RequestBodyError:class extends Error{}};
   if(n==='@/lib/cams-journal-contract')return {DockingError,serviceRequestContextAllowed:()=>true,validToken:()=>true,independentPostingEvidence:()=>true,lineSignature:()=> 'same',validJournalIdempotencyKey:contract.validJournalIdempotencyKey};
   throw Error(n);
  }});
  return {queries,get:q=>exports.GET({url:origin+'/?'+q,headers:{get:()=>null}})};
 }
 const a=setup(false);assert.equal((await a.get('idempotencyKey='+key+'&idempotencyKey='+key)).status,422);assert.equal(a.queries.length,0);
 const b=setup(false);assert.equal((await b.get('idempotencyKey='+key+'&entity=other')).status,422);assert.equal(b.queries.length,0);
 for(const invalid of ['OUTBOX-JRN-'+'-'.repeat(36),'OUTBOX-JRN-'+'a'.repeat(36),'outbox-jrn-'+key.slice(11),key+'x']){const f=setup(false);assert.equal((await f.get('idempotencyKey='+invalid)).status,422);assert.equal(f.queries.length,0);}
 const c=setup(true);assert.equal((await c.get('idempotencyKey='+key)).status,503);
 const d=setup(false);const result=await d.get('idempotencyKey='+key);assert.equal(result.status,200);assert.equal((await result.json()).status,'reconciled');
 const line=d.queries.find(x=>x.sql.includes('rticore_gl_lines'));assert.match(line.sql,/d\.journal_id=l\.journal_id/);assert.match(line.sql,/d\.legal_entity_id=\?/);assert.deepEqual(line.args,['entity-a','defendit360','gl-a']);
});


test('customer portal rejects ambiguous or foreign selectors and fails closed on unavailable reads or unpersisted submission',async()=>{
 const source=fs.readFileSync('src/app/api/portal/flexguard/route.ts','utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 function portal({allowed=true,readOK=true,writeOK=true,changes=1,returnedId='submission-fixture'}={}){
  const exp={},queries=[];const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {first:async()=>({allowed}),all:async()=>sql.startsWith('INSERT')?{success:writeOK,results:Array.from({length:changes},()=>({id:returnedId}))}:{success:readOK,results:[]}};}})};
  vm.runInNewContext(compiled,{exports:exp,URL,crypto:{randomUUID:()=> 'submission-fixture'},process:{env:{RTICORE_PUBLIC_ORIGIN:'https://example.invalid'}},require:n=>{
   if(n==='@/lib/runtime-env')return {getRuntimeEnv:async()=>({RTICORE_DB:db})};
   if(n==='@/lib/erp-core')return {erpAssert:(ok,m,status=422)=>{if(!ok)throw Object.assign(Error(m),{status});},erpId:x=>typeof x==='string'&&x.length>0,erpText:(x,min,max)=>typeof x==='string'&&x.trim().length>=min&&x.length<=max,erpReply:(body,status=200)=>({body,status}),erpError:e=>({status:e.status||503})};
   if(n==='@/lib/bounded-json')return {readBoundedJSON:async()=>({legal_entity_id:'entity-a',wallet_id:'wallet-a',notes:'Synthetic request notes',idempotency_key:'fixture-request-key',kind:'service_request'})};
   if(n==='@/lib/native-session')return {nativeRequestOriginAllowed:()=>true};
   if(n==='@/lib/flexguard-portal-auth')return {portalEnabled:()=>true,portalKey:()=> 'fixture',portalSession:async()=> 'customer@example.invalid'};
   if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};throw Error(n);
  }});
  return {queries,get:q=>exp.GET({url:'https://example.invalid/?'+q}),post:()=>exp.POST({})};
 }
 for(const q of ['legal_entity_id=a&legal_entity_id=b&wallet_id=w','legal_entity_id=a&wallet_id=w&wallet_id=x','customer_id=foreign','wallet_id=w']){const f=portal();assert.equal((await f.get(q)).status,422);assert.equal(f.queries.length,0);}
 const denied=portal({allowed:false});assert.equal((await denied.get('legal_entity_id=a&wallet_id=w')).status,403);assert.equal(denied.queries.length,1);
 for(const q of ['', 'legal_entity_id=a&wallet_id=w'])assert.equal((await portal({readOK:false}).get(q)).status,503);
 const ok=portal();assert.equal((await ok.get('legal_entity_id=a&wallet_id=w')).status,200);assert.match(ok.queries.find(x=>x.sql.includes('rticore_flexguard_credit_lots')).sql,/e\.legal_entity_id=l\.legal_entity_id AND e\.wallet_id=l\.wallet_id AND e\.lot_id=l\.id/);
 for(const opts of [{writeOK:false},{changes:0},{changes:2},{returnedId:'wrong-id'}])assert.equal((await portal(opts).post()).status,503);
 const acceptedPortal=portal(),accepted=await acceptedPortal.post();assert.match(acceptedPortal.queries.find(x=>x.sql.startsWith('INSERT')).sql,/RETURNING id$/);assert.equal(accepted.status,201);assert.equal(accepted.body.automatic_posting,false);assert.equal(accepted.body.internal_review_required,true);
});


test('COD-08 catalog denies unknown and empty scope before querying',async()=>{
 for(const q of ['legal_entity_id=','legal_entity_id=entity-a&mode=all','entity=other']){
  const f=scopedRegister('service-catalog');assert.equal((await f.get(q)).status,422);assert.equal(f.queries.length,0);
 }
});
test('COD-10 CAMS inbox rejects ambiguous selectors and distinguishes unavailable reads from empty results',async()=>{
 const source=fs.readFileSync('src/app/api/finance/cams-inbox/route.ts','utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 function fixture({scopeOK=true,rowsOK=true,grant=true}={}){
  const exports={},queries=[];
  const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {all:async()=>sql.includes('FROM rticore_finance_role_assignments')?{success:scopeOK,results:grant?[{finance_role:'financial_controller'}]:[]}:{success:rowsOK,results:[]}};}})};
  vm.runInNewContext(code,{exports,URL,Response,process:{env:{CAMS_FINANCE_DOCKING_ENABLED:'true',CAMS_FINANCE_LEGAL_ENTITY_ID:'entity-a'}},require:n=>{
   if(n==='@/lib/boq-auth')return {privateHeaders:{'Cache-Control':'no-store'},authorizeBoQ:async()=>({ok:true,identity:{db,email:'review@example.invalid',role:'finance',rolePreview:false}})};
   if(n==='@/lib/cams-runtime-boundary')return {camsDatabaseMode:()=> 'hostinger',camsInboxScope:(_env,e)=>e==='entity-a'?{entity:e,source:'cams-a'}:null,camsReviewAllowed:()=>false};
   if(n==='@/lib/native-session')return nativeGuard({RTICORE_RUNTIME:'hostinger',RTICORE_PUBLIC_ORIGIN:'https://example.invalid'});
   if(n==='@/lib/postgres-db')return {executeLocalCamsRehearsal:async()=>{throw Error('Hostinger fixture must not enter local rehearsal');}};
   if(n==='@/lib/local-auth')return {emailFromLocalSession:async()=>{throw Error('Hostinger fixture must not read local session');},isLoopbackRequest:()=>false};
   if(n==='@/lib/cams-review-actions'||n==='@/lib/bounded-json')return {};
   if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
   throw Error(n);
  }});
  return {queries,get:q=>exports.GET({url:'https://example.invalid/?'+q})};
 }
 for(const q of ['legalEntityId=entity-a&legalEntityId=other','legalEntityId=entity-a&source=other','legalEntityId=']){
  const f=fixture();assert.equal((await f.get(q)).status,400);assert.equal(f.queries.length,0);
 }
 const foreign=fixture();assert.equal((await foreign.get('legalEntityId=other')).status,403);assert.equal(foreign.queries.length,0);
 const failed=fixture({scopeOK:false});assert.equal((await failed.get('')).status,503);assert.equal(failed.queries.length,1);
 assert.equal((await fixture({grant:false}).get('')).status,403);
 assert.equal((await fixture({rowsOK:false}).get('')).status,503);
 const allowed=fixture();const r=await allowed.get('');assert.equal(r.status,200);assert.deepEqual((await r.json()).receipts,[]);assert.deepEqual(allowed.queries[1].args,['entity-a','cams-a']);
});
test('COD-07/09 pricing evidence and operational outbox remount state on entity changes',()=>{
 for(const [path,component] of [['src/app/erp/service-catalog/PricingEvidence.tsx','ScopedPricingEvidence'],['src/app/erp/operations-center/FinanceDocking.tsx','ScopedFinanceDocking']]){
  const s=fs.readFileSync(path,'utf8');assert.ok(s.includes('<'+component+' key={props.entity} {...props}/>'));
 }
});

test('FlexGuard portal governance reports bounded register truncation',async()=>{
 const f=scopedRegister('flexguard-enterprise',{portalRows:Array.from({length:201},(_,i)=>({id:'grant-'+i}))});const r=await f.get('legal_entity_id=entity-a&wallet_id=wallet-a&portal_admin=1');assert.equal(r.status,200);assert.equal(r.body.grants.length,200);assert.equal(r.body.truncated,true);assert.ok(f.queries.filter(q=>q.sql.includes('FROM rticore_native_fg_portal_')).every(q=>q.sql.includes('LIMIT 201')));
});

test('commercial binding workspace exposes canonical create/approve and current validity',async()=>{
 const s=fs.readFileSync('src/app/erp/service-catalog/page.tsx','utf8');
 assert.match(s,/key:'boq_bindings',label:'BoQ commercial bindings',create:'create_boq_binding',approve:'approve_boq_binding'/);
 assert.ok(s.includes("select('snapshot_id','Approved pricing snapshot',opt(approved('pricing_snapshots')"));
 assert.ok(s.includes('r.binding_valid===true'));
 const f=scopedRegister('service-catalog');assert.equal((await f.get('legal_entity_id=entity-a')).status,200);
 assert.ok(f.queries.some(q=>q.sql.includes('rticore_catalog_boq_binding_valid(tenant_id,legal_entity_id,boq_id)')));
 const sales=scopedRegister('service-catalog',{role:'sales'});await sales.get('legal_entity_id=entity-a');assert.ok(!sales.queries.some(q=>q.sql.includes('rticore_catalog_boq_bindings')));
});
test('frozen pricing evidence rejects non-object calculations even with matching digest',async()=>{
 for(const calculation of [null,undefined,[],[1],true,123,'{"method":"cost_plus"}']){
  const f=fixture('pricing-engine',{row:{digest_valid:true,calculation_sha256:'a'.repeat(64),calculation,status:'draft'}});
  assert.equal((await f.run()).status,409);
 }
 const valid=fixture('pricing-engine',{row:{digest_valid:true,calculation_sha256:'a'.repeat(64),calculation:{method:'cost_plus'},status:'draft'}});
 assert.equal((await valid.run()).status,200);
 assert.match(fs.readFileSync('src/app/erp/service-catalog/PricingEvidence.tsx','utf8'),/Array\.isArray\(b\.calculation\)/);
});

test('Finance outbox rejects non-object serialized payloads before preparing SQL',async()=>{
 const code=ts.transpileModule(fs.readFileSync('src/lib/finance-docking-bridge.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exp={};
 vm.runInNewContext(code,{exports:exp,crypto:require('node:crypto').webcrypto,TextEncoder,require:n=>{if(n==='./sales-workflow')return {TENANT:'test'};throw Error(n);}});
 let calls=0;
 const db={prepare:()=>{calls++;return {bind:(...args)=>args};}};
 const base={legalEntityId:'entity-a',eventType:'contract.approved',sourceDocumentId:'contract-a',idempotencyKey:'test-key-123'};
 for(const payload of [null,[],false,123,'text',{toJSON:()=>null},{toJSON:()=>[]},{toJSON:()=>undefined}]) await assert.rejects(exp.buildFinanceOutboxStatement(db,{...base,payload}),/INVALID finance payload/);
 assert.equal(calls,0);
 const result=await exp.buildFinanceOutboxStatement(db,{...base,payload:{amount:100}});
 assert.equal(calls,1);
 assert.equal(await exp.verifyFinancePayload(result.stmt[7],result.stmt[8]),true);
});

test('native PSA denies role preview and requires legal entity Finance scope before review',async()=>{
 const code=ts.transpileModule(fs.readFileSync('src/app/api/psa/timesheets/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exp={},queries=[];let preview=true;const body={action:'review',id:'ts-a',version:1,approve:true,notes:'Independent approval evidence'};
 const db={prepare:sql=>({bind:(...args)=>{queries.push({sql,args});return {first:async()=>sql.includes('FROM rticore_project_timesheets')?{project_id:'p-a',created_by:'maker@example.invalid',status:'submitted',version:1,cost_snapshot_cents:100}:null,all:async()=>({success:true,results:[]})};}})};
 vm.runInNewContext(code,{exports:exp,URL,Response,process:{env:{RTICORE_RUNTIME:'hostinger'}},require:n=>{if(n==='@/lib/boq-auth')return {privateHeaders:{},authorizeBoQ:async()=>({ok:true,identity:{db,email:'finance@example.invalid',role:'finance',rolePreview:preview}})};if(n==='@/lib/bounded-json')return {readBoundedJSON:async()=>body,RequestBodyError:Error};if(n==='@/lib/sales-workflow')return {TENANT:'test',safeID:x=>typeof x==='string'&&x.length>0};if(n==='@/lib/offense-team'||n==='@/lib/governance-team'||n==='@/lib/itdev-team')return {isOffenseRole:()=>false,isGovernanceRole:()=>false,isITDevRole:()=>false};if(n==='@/lib/sales-transactions')return {atomicSales:async()=>assert.fail('unauthorized write')};if(n==='@/lib/native-session')return nativeGuard({RTICORE_RUNTIME:'hostinger',RTICORE_PUBLIC_ORIGIN:'https://example.invalid'});return {};}});
 const req={url:'https://example.invalid/api/psa/timesheets',method:'POST',headers:new Headers({origin:'https://example.invalid'})};
 assert.equal((await exp.GET(req)).status,403);assert.equal((await exp.POST(req)).status,403);assert.equal(queries.length,0);
 preview=false;assert.equal((await exp.GET({...req,url:req.url+'?project_id=a&project_id=b'})).status,422);assert.equal(queries.length,0);
 assert.equal((await exp.GET(req)).status,200);assert.match(queries[0].sql,/fa.legal_entity_id=ps.legal_entity_id/);assert.match(queries[0].sql,/rticore_fg_actor_role/);
 assert.equal((await exp.POST(req)).status,403);assert.match(queries.at(-1).sql,/fa.can_approve=1/);
});

test('Finance outbox register rejects inconsistent scope and never leaks unlisted columns',async()=>{
 const row={scope_id:'entity-a',id:'event-a',event_type:'INVOICE',status:'pending',digest_valid:true,payload_json:'private-fixture',raw_error:'private-fixture',customer_email:'private@example.invalid'};
 const response=await fixture('finance-docking-bridge',{rows:[row]}).run();
 assert.equal(response.status,200);assert.equal(response.body.events.length,1);
 for(const key of ['scope_id','payload_json','raw_error','customer_email'])assert.equal(Object.hasOwn(response.body.events[0],key),false,key);
 for(const rows of [[{...row,scope_id:'entity-b'}],[{...row,id:undefined}],[row,row],[row,{scope_id:'entity-a',id:null}],Array.from({length:202},(_,i)=>({...row,id:'event-'+i}))]){
  assert.equal((await fixture('finance-docking-bridge',{rows}).run()).status,503);
 }
 const bounded=await fixture('finance-docking-bridge',{rows:Array.from({length:201},(_,i)=>({...row,id:'event-'+i}))}).run();
 assert.equal(bounded.status,200);assert.equal(bounded.body.events.length,200);assert.equal(bounded.body.truncated,true);
});

test('Finance docking rejects malformed identity, event type and digest before SQL',async()=>{
 const code=ts.transpileModule(fs.readFileSync('src/lib/finance-docking-bridge.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exp={};
 vm.runInNewContext(code,{exports:exp,crypto:require('node:crypto').webcrypto,TextEncoder,require:n=>{if(n==='./sales-workflow')return {TENANT:'test'};throw Error(n);}});
 let calls=0;
 const db={prepare:()=>{calls++;return {bind:(...args)=>args};}};
 const base={legalEntityId:'entity-a',eventType:'contract.approved',sourceDocumentId:'contract-a',idempotencyKey:'test-key-123',payload:{amount:100}};
 for(const key of ['legalEntityId','sourceDocumentId'])for(const value of [null,undefined,123,{},'',' entity','foreign/entity','x'.repeat(101)])await assert.rejects(exp.buildFinanceOutboxStatement(db,{...base,[key]:value}),/INVALID finance event scope or source/);
 for(const eventType of ['unknown','constructor','__proto__',null,1])await assert.rejects(exp.buildFinanceOutboxStatement(db,{...base,eventType}),/INVALID finance event type/);
 for(const idempotencyKey of [null,123,{},'short',' test-key-123','x'.repeat(161)])await assert.rejects(exp.buildFinanceOutboxStatement(db,{...base,idempotencyKey}),/INVALID finance idempotency key/);
 assert.equal(calls,0);
 const result=await exp.buildFinanceOutboxStatement(db,base);
 assert.equal(calls,1);
 const json=result.stmt[7],digest=result.stmt[8];
 assert.equal(await exp.verifyFinancePayload(json,digest),true);
 for(const invalid of [null,123,{},[digest],{toString:()=>digest}])assert.equal(await exp.verifyFinancePayload(json,invalid),false);
 assert.equal(await exp.verifyFinancePayload({toString:()=>json},digest),false);
 assert.equal(await exp.verifyFinancePayload('{"amount":101}',digest),false);
});


test('V25 CAMS scoped Inbox denies stale identity before work and never falls back to unscoped database',async()=>{
 const compile=path=>ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const runtime={};vm.runInNewContext(compile('src/lib/cams-runtime-boundary.ts'),{exports:runtime,URL});
 const code=compile('src/app/api/finance/cams-inbox/route.ts');
 const email='review@example.invalid';
 function scoped({signedEmail=email,assignedRole='finance',eligible=true,loopback=true,envPatch={}}={}){
  const exports={},calls={transactions:0,auth:0,work:0,fallback:0,denied:0};
  const env={NODE_ENV:'test',RTICORE_LOCAL_MODE:'1',RTICORE_DB_ENGINE:'postgres',DATABASE_URL:'postgresql://cams_ci:synthetic@127.0.0.1:5432/cams_docking_ci',CAMS_FINANCE_DOCKING_ENABLED:'true',CAMS_FINANCE_SCOPED_REHEARSAL:'true',CAMS_FINANCE_SOURCE_TENANT_ID:'source-a',CAMS_FINANCE_LEGAL_ENTITY_ID:'entity-a',...envPatch};
  const db={prepare:sql=>({bind:(...args)=>({all:async()=>({success:true,results:sql.includes('FROM rticore_finance_role_assignments')?[{finance_role:'financial_controller'}]:[]})})})};
  vm.runInNewContext(code,{exports,URL,Response,process:{env},require:n=>{
   if(n==='@/lib/boq-auth')return {privateHeaders:{'Cache-Control':'no-store'},authorizeBoQ:async()=>({ok:true,identity:{email,role:'finance',assignedRole,rolePreview:false,db:{prepare:()=>{calls.fallback++;throw Error('UNSCOPED_FALLBACK');}}}})};
   if(n==='@/lib/cams-runtime-boundary')return runtime;
   if(n==='@/lib/local-auth')return {emailFromLocalSession:async()=>signedEmail,isLoopbackRequest:()=>loopback};
   if(n==='@/lib/postgres-db')return {executeLocalCamsRehearsal:async(scope,authorize,work)=>{
    calls.transactions++;assert.equal(scope.tenant,'defendit360');assert.equal(scope.source,'source-a');assert.equal(scope.entity,'entity-a');
    const permitted=await authorize(async(sql,args)=>{calls.auth++;assert.equal(args.join('|'),email+'|finance|defendit360|entity-a');assert.match(sql,/m.active=1/);assert.match(sql,/a.status='approved'/);return {rows:eligible?[{}]:[]};});
    if(!permitted){calls.denied++;throw Error('SCOPE_DENIED');}
    calls.work++;return work(db);
   }};
   if(n==='@/lib/native-session'||n==='@/lib/cams-review-actions'||n==='@/lib/bounded-json')return {};
   if(n==='@/lib/sales-workflow')return {TENANT:'defendit360'};
   throw Error(n);
  }});
  return {calls,get:()=>exports.GET(new Request('http://127.0.0.1/api/finance/cams-inbox')),post:()=>exports.POST(new Request('http://127.0.0.1/api/finance/cams-inbox',{method:'POST'}))};
 }
 for(const patch of [{signedEmail:'other@example.invalid'},{assignedRole:'sales'},{eligible:false},{loopback:false},{envPatch:{DATABASE_URL:'postgresql://cams_ci@remote.invalid:5432/cams_docking_ci'}}]){
  const f=scoped(patch);assert.equal((await f.get()).status,503);assert.equal(f.calls.work,0);assert.equal(f.calls.fallback,0);
 }
 const ok=scoped();const response=await ok.get();assert.equal(response.status,200);assert.deepEqual((await response.json()).receipts,[]);assert.equal(ok.calls.transactions,1);assert.equal(ok.calls.auth,1);assert.equal(ok.calls.work,1);assert.equal(ok.calls.fallback,0);
 const host=scoped({envPatch:{RTICORE_RUNTIME:'hostinger',RTICORE_LOCAL_MODE:'0',CAMS_FINANCE_REVIEW_ENABLED:'true'}});assert.equal((await host.post()).status,503);assert.equal(host.calls.transactions,0);assert.equal(host.calls.fallback,0);
});
