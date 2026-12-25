const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
const root=path.join(__dirname,'../');
const sql=n=>fs.readFileSync(path.join(root,'migrations',n),'utf8');
const domain=(name)=>{
 const src=fs.readFileSync(path.join(root,'src/lib',name+'.ts'),'utf8');
 const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 const mod={exports:{}};
 new Function('require','module','exports',js)(s=>{
  if(s==='./sales-workflow')return domain('sales-workflow');
  throw Error('Unexpected import '+s);
 },mod,mod.exports);
 return mod.exports;
};
const campaign=domain('marketing-campaign');
const valid={
 code:'FSI_Q4_2026',name:'Cyber FSI Webinar',channel:'webinar',status:'planned',
 owner_email:'marketing@example.test',budget_idr:15000000,start_date:'2026-10-22',
 end_date:'2026-11-30',notes:'Lead generation for SOC and VAPT'
};
test('Campaign domain checks real owner, status, budget, dates, and role permissions',()=>{
 assert.deepEqual(campaign.validateCampaign(valid),{...valid,owner_emails:[valid.owner_email]});
 const multiple=campaign.validateCampaign({...valid,owner_emails:[' SALES@example.test ','marketing@example.test','sales@example.test']});
 assert.deepEqual(multiple.owner_emails,['sales@example.test','marketing@example.test']);
 assert.deepEqual(campaign.campaignOwnerEmails(campaign.campaignOwnerStorage(multiple.owner_emails)),multiple.owner_emails);
 for(const owner_emails of [[],['bad-email'],['sales@example.test',null],Array(21).fill('sales@example.test')])
  assert.throws(()=>campaign.validateCampaign({...valid,owner_emails}));
 for(const bad of [
  {...valid,code:'$!'}, {...valid,name:''},{...valid,channel:'not-allowed'},
  {...valid,owner_email:'not-email'},{...valid,budget_idr:-1},
  {...valid,start_date:'2026-12-01',end_date:'2026-11-01'}
 ])assert.throws(()=>campaign.validateCampaign(bad));
 assert.equal(campaign.canEditCampaign('marketing'),true);
 assert.equal(campaign.canEditCampaign('admin'),true);
 assert.equal(campaign.canEditCampaign('sales'),false);
 assert.equal(campaign.canEditCampaign('viewer'),false);
 assert.equal(campaign.canSelectCampaign('active'),true);
 assert.equal(campaign.canSelectCampaign('paused'),false);
 assert.equal(campaign.campaignProgress({total:4,qualified:2,converted:1}).conversionRate,25);
 assert.equal(campaign.campaignProgress({total:0,qualified:0,converted:0}).conversionRate,0);
});
test('Campaign codes auto-generate securely, validate, and remain unique across new forms',()=>{
 const codes=Array.from({length:128},()=>campaign.generateCampaignCode());
 assert.equal(new Set(codes).size,codes.length);
 for(const code of codes){
  assert.match(code,/^CMP-[0-9]{8}-[A-F0-9]{12}$/);
  assert.equal(campaign.isAutoCampaignCode(code),true);
  assert.equal(campaign.validateCampaign({...valid,code}).code,code);
 }
 assert.equal(campaign.isAutoCampaignCode('FSI_Q4_2026'),false);
});
test('Campaign creation auto-generates missing code on server with collision handling and locks code on edit',()=>{
 const api=fs.readFileSync(path.join(root,'src/app/api/marketing/campaigns/route.ts'),'utf8');
 const page=fs.readFileSync(path.join(root,'src/app/sales/campaigns/page.tsx'),'utf8');
 assert.match(api,/typeof incoming\.code==='string'&&incoming\.code\.trim\(\)\?incoming\.code:generateCampaignCode\(\)/);
 assert.match(api,/isAutoCampaignCode\(v\.code\)/);
 assert.match(api,/UNIQUE constraint failed/);
 assert.match(api,/attempt<4/);
 assert.match(api,/body\.code\.trim\(\)\.toUpperCase\(\)!==current\.code/);
 assert.match(page,/code:generateCampaignCode\(\)/);
 assert.match(page,/Kode unik \(otomatis\)/);
 assert.match(page,/readOnly=\{key==='code'\}/);
 assert.doesNotMatch(page,/Kode unik \*/);
});
test('Campaign migration adds validated master and Lead attribution FK without fake rows',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON;CREATE TABLE rticore_schema_migrations(version INTEGER PRIMARY KEY)');
 db.exec("CREATE TABLE rticore_members(email TEXT PRIMARY KEY COLLATE NOCASE,role TEXT CHECK(role IN ('admin','finance','presales','sales','approver','viewer')),active INTEGER DEFAULT 1,created_at TEXT DEFAULT CURRENT_TIMESTAMP,created_by TEXT)");
 for(const name of ['0004_rticore_sales_isolation.sql','0005_marketing_lead_flow.sql','0009_lead_request_idempotency.sql','0010_marketing_campaigns.sql'])
  db.exec(sql(name));
 const add=db.prepare('INSERT INTO rticore_marketing_campaigns(id,tenant_id,code,name,channel,status,owner_email,budget_idr,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)');
 add.run('camp-1','defendit360','FSI_Q4_2026','Cyber FSI Webinar','webinar','active','marketing@example.test',15000000,'marketing@example.test','marketing@example.test');
 assert.throws(()=>add.run('camp-2','defendit360','FSI_Q4_2026','Duplicate','webinar','active','marketing@example.test',10000,'marketing@example.test','marketing@example.test'),/UNIQUE/);
 assert.throws(()=>add.run('camp-3','defendit360','OTHER','Invalid','fake_channel','active','marketing@example.test',10000,'marketing@example.test','marketing@example.test'),/CHECK/);
 assert.throws(()=>add.run('camp-4','defendit360','CAMP-4','Invalid','webinar','active','marketing@example.test',-1,'marketing@example.test','marketing@example.test'),/CHECK/);
 const insertLead=db.prepare("INSERT INTO rticore_marketing_leads(id,tenant_id,lead_number,account_name,source,campaign,campaign_id,service_family,assigned_sales_email,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
 insertLead.run('lead-1','defendit360','LD-1','PT UAT Cyber','Webinar','Cyber FSI Webinar','camp-1','VAPT','sales@example.test','marketing@example.test','marketing@example.test');
 assert.throws(()=>insertLead.run('lead-2','defendit360','LD-2','PT Other','Webinar','Other','camp-missing','VAPT','sales@example.test','marketing@example.test','marketing@example.test'),/FOREIGN KEY/);
 db.exec("UPDATE rticore_marketing_leads SET status='converted' WHERE id='lead-1'");
 assert.equal(db.prepare("SELECT COUNT(*) AS leads,SUM(CASE WHEN status='converted' THEN 1 ELSE 0 END) AS converted FROM rticore_marketing_leads WHERE campaign_id='camp-1'").get().converted,1);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rticore_marketing_campaigns').get().n,1);
 db.close();
});
test('Authenticated Marketing Campaign API and Lead link use D1; no demo or stored fake totals',()=>{
 const api=fs.readFileSync(path.join(root,'src/app/api/marketing/campaigns/route.ts'),'utf8');
 const leads=fs.readFileSync(path.join(root,'src/app/api/marketing/leads/route.ts'),'utf8');
 const mid=fs.readFileSync(path.join(root,'src/middleware.ts'),'utf8');
 for(const expected of ["authorizeBoQ(req)","canEditCampaign(role)","revision=revision+1","updated_at=CURRENT_TIMESTAMP","COUNT(l.id) AS total_leads","l.assigned_sales_email=?","rticore_marketing_campaigns"])
  assert.ok(api.includes(expected),expected);
 for(const expected of ["campaign_id","rticore_marketing_campaigns","selected.status!=='active'","v.campaign=selected.name"])
  assert.ok(leads.includes(expected),expected);
 assert.ok(mid.includes("'/api/marketing/campaigns'"));
});
test('Campaign and Lead UI have navigation, database-backed options and responsive layouts',()=>{
 const page=fs.readFileSync(path.join(root,'src/app/sales/campaigns/page.tsx'),'utf8');
 const leads=fs.readFileSync(path.join(root,'src/app/sales/leads/page.tsx'),'utf8');
 assert.match(page,/\/api\/marketing\/campaigns/);
 assert.match(page,/conversionRate/);
 assert.match(page,/request\('PATCH'/);
 assert.match(leads,/campaign_id:selected\?\.id\|\|''/);
 assert.match(leads,/Campaign terdaftar/);
 const sidebar=fs.readFileSync(path.join(root,'src/components/layout/Sidebar.tsx'),'utf8');
 const navigation=fs.readFileSync(path.join(root,'src/lib/enterprise-navigation.ts'),'utf8');
 assert.match(sidebar,/navigationForRole/);
 assert.match(navigation,/\/sales\/campaigns/);
});

test('Campaign form selects only active server-provided owners and surfaces a failed save without discarding draft',()=>{
 const api=fs.readFileSync(path.join(root,'src/app/api/marketing/campaigns/route.ts'),'utf8');
 const page=fs.readFileSync(path.join(root,'src/app/sales/campaigns/page.tsx'),'utf8');
 assert.match(api,/SELECT email,role FROM rticore_members WHERE active=1 AND role IN/);
 assert.match(api,/const owners=canEditCampaign\(role\)/);
 assert.match(api,/Owner tidak terdaftar atau tidak aktif/);
 assert.match(page,/type="checkbox"/);
 assert.match(page,/form\.owner_emails\.includes\(member.email\)/);
 assert.match(page,/selectedOwner=owners\.find/);
 assert.match(page,/!ownerValid/);
 assert.match(page,/setError\(e instanceof Error\?e\.message:String\(e\)\)/);
 assert.match(page,/role="alert"/);
 assert.doesNotMatch(page,/\['owner_email','Owner email aktif \*'/);
});

test('Campaign registration API persists valid active Owner, rejects unknown Owner and hides directory from Sales',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON;CREATE TABLE rticore_schema_migrations(version INTEGER PRIMARY KEY)');
 db.exec("CREATE TABLE rticore_members(email TEXT PRIMARY KEY COLLATE NOCASE,role TEXT CHECK(role IN ('admin','finance','presales','sales','approver','viewer')),active INTEGER DEFAULT 1,created_at TEXT DEFAULT CURRENT_TIMESTAMP,created_by TEXT)");
 for(const name of ['0004_rticore_sales_isolation.sql','0005_marketing_lead_flow.sql','0009_lead_request_idempotency.sql','0010_marketing_campaigns.sql'])
  db.exec(sql(name));
 db.exec("CREATE TABLE rticore_sales_audit(id TEXT PRIMARY KEY,tenant_id TEXT,entity_type TEXT,entity_id TEXT,action TEXT,actor_email TEXT,summary TEXT)");
 const members=[
  ['uat.admin@example.test','admin',1],['uat.marketing@example.test','marketing',1],
  ['uat.sales@example.test','sales',1],['uat.inactive@example.test','marketing',0]
 ];
 for(const member of members)db.prepare('INSERT INTO rticore_members(email,role,active) VALUES(?,?,?)').run(...member);
 const d1={
  prepare(q){return {_q:q,_args:[],
   bind(...a){this._args=a;return this;},
   async all(){return {results:db.prepare(this._q).all(...this._args),success:true};},
   async first(){return db.prepare(this._q).get(...this._args)||null;},
   async run(){const r=db.prepare(this._q).run(...this._args);return {success:true,meta:{changes:r.changes}};}
  };},
  async batch(items){
   db.exec('BEGIN IMMEDIATE');
   try{
    const results=items.map(x=>({success:true,meta:{changes:db.prepare(x._q).run(...x._args).changes}}));
    db.exec('COMMIT');return results;
   }catch(e){db.exec('ROLLBACK');throw e;}
  }
 };
 const mod={exports:{}};
 const js=ts.transpileModule(fs.readFileSync(path.join(root,'src/app/api/marketing/campaigns/route.ts'),'utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
 }).outputText;
 new Function('require','module','exports',js)(p=>{
  if(p==='@/lib/boq-auth')return {
   privateHeaders:{'Cache-Control':'no-store'},
   authorizeBoQ:async req=>{
    const email=req.headers.get('x-uat-email');
    const member=db.prepare('SELECT role,active FROM rticore_members WHERE email=?').get(email);
    return member?.active===1?{ok:true,identity:{db:d1,email,role:member.role}}:
     {ok:false,response:Response.json({success:false,message:'Access denied'},{status:403})};
   }
  };
  if(p==='@/lib/sales-workflow')return domain('sales-workflow');
  if(p==='@/lib/marketing-campaign')return campaign;
  if(p==='@/lib/native-session')return domain('native-session');
  if(p==='@/lib/db-error')return domain('db-error');
  throw Error('Unexpected campaign route import '+p);
 },mod,mod.exports);
 const call=async(method,email,payload)=>{
  const req=new Request('https://rticore-uat.example.test/api/marketing/campaigns',{
   method,headers:{origin:'https://rticore-uat.example.test','x-uat-email':email,'Content-Type':'application/json'},
   ...(payload?{body:JSON.stringify(payload)}:{})
  });
  const res=await mod.exports[method](req);
  return {status:res.status,body:await res.json()};
 };
 try{
  const admin='uat.admin@example.test';
  const list=await call('GET',admin);
  assert.equal(list.status,200);
  assert.equal(list.body.role,'admin');
  assert.equal(list.body.owners.length,3);
  assert.equal(list.body.owners.some(x=>x.email==='uat.inactive@example.test'),false);
  const sales=await call('GET','uat.sales@example.test');
  assert.equal(sales.status,200);
  assert.deepEqual(sales.body.owners,[]);
  const unauthorized=await call('POST','uat.sales@example.test',{...valid,owner_email:'uat.sales@example.test'});
  assert.equal(unauthorized.status,403);
  const missing=await call('POST',admin,{...valid,owner_email:'maria.hayu@defendit360.co.id'});
  assert.equal(missing.status,422);
  assert.match(missing.body.message,/Owner tidak terdaftar/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM rticore_marketing_campaigns').get().n,0);
  const owner_emails=['uat.marketing@example.test','uat.sales@example.test'];
  const multi=await call('POST',admin,{...valid,code:'',owner_emails});
  assert.equal(multi.status,201,JSON.stringify(multi.body));
  const multiList=await call('GET',admin);
  assert.deepEqual(multiList.body.campaigns.find(c=>c.id===multi.body.id).owner_emails,owner_emails);
  const badMulti=await call('PATCH',admin,{id:multi.body.id,revision:1,owner_emails:[...owner_emails,'missing@example.test']});
  assert.equal(badMulti.status,422);
  assert.deepEqual(JSON.parse(db.prepare('SELECT owner_email FROM rticore_marketing_campaigns WHERE id=?').get(multi.body.id).owner_email),owner_emails);
  const multiEdit=await call('PATCH',admin,{id:multi.body.id,revision:1,owner_emails:['uat.sales@example.test',admin]});
  assert.equal(multiEdit.status,200,JSON.stringify(multiEdit.body));
  assert.deepEqual((await call('GET',admin)).body.campaigns.find(c=>c.id===multi.body.id).owner_emails,['uat.sales@example.test',admin]);
  assert.equal((await call('DELETE',admin,{id:multi.body.id,revision:2,code:multi.body.code})).status,200);
  db.prepare("DELETE FROM rticore_sales_audit WHERE entity_id=?").run(multi.body.id);
  const created=await call('POST',admin,{...valid,code:'',owner_email:'uat.marketing@example.test'});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.match(created.body.code,/^CMP-/);
  assert.equal(db.prepare('SELECT owner_email FROM rticore_marketing_campaigns WHERE id=?').get(created.body.id).owner_email,'uat.marketing@example.test');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM rticore_sales_audit WHERE entity_type='campaign' AND action='CREATE'").get().n,1);
  // Planned campaigns are visible to Admin but not yet selectable by Sales.
  const plannedAdmin=await call('GET',admin);
  assert.equal(plannedAdmin.body.campaigns.length,1);
  assert.equal(plannedAdmin.body.campaigns[0].status,'planned');
  const plannedSales=await call('GET','uat.sales@example.test');
  assert.equal(plannedSales.body.campaigns.length,0);
  const activated=await call('PATCH',admin,{id:created.body.id,revision:1,status:'active'});
  assert.equal(activated.status,200,JSON.stringify(activated.body));
  assert.equal(db.prepare('SELECT status FROM rticore_marketing_campaigns WHERE id=?').get(created.body.id).status,'active');
  const activeSales=await call('GET','uat.sales@example.test');
  assert.equal(activeSales.body.campaigns.length,1);
  assert.equal(activeSales.body.campaigns[0].id,created.body.id);
  const deniedSalesDelete=await call('DELETE','uat.sales@example.test',{id:created.body.id,revision:2,code:created.body.code});
  assert.equal(deniedSalesDelete.status,403);
  const deniedMarketingDelete=await call('DELETE','uat.marketing@example.test',{id:created.body.id,revision:2,code:created.body.code});
  assert.equal(deniedMarketingDelete.status,403);
  assert.equal((await call('DELETE',admin,{id:created.body.id,revision:1,code:created.body.code})).status,409);
  assert.equal((await call('DELETE',admin,{id:created.body.id,revision:2,code:'WRONG'})).status,409);
  // Referential safety: existing Lead must never be orphaned by a Campaign delete.
  db.prepare("INSERT INTO rticore_marketing_leads(id,tenant_id,lead_number,account_name,source,campaign,campaign_id,service_family,assigned_sales_email,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
   .run('lead-with-campaign','defendit360','LD-DELETE-1','PT UAT','Webinar','Cyber FSI Webinar',created.body.id,'VAPT','uat.sales@example.test',admin,admin);
  const linkedDelete=await call('DELETE',admin,{id:created.body.id,revision:2,code:created.body.code});
  assert.equal(linkedDelete.status,409);
  assert.match(linkedDelete.body.message,/Lead terkait/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM rticore_marketing_campaigns').get().n,1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM rticore_sales_audit WHERE entity_type='campaign' AND action='DELETE'").get().n,0);
  // Completed but unlinked Campaign may be cleaned up by Admin only.
  const cleanup=await call('POST',admin,{...valid,code:'',owner_email:'uat.marketing@example.test'});
  assert.equal(cleanup.status,201);
  const completed=await call('PATCH',admin,{id:cleanup.body.id,revision:1,status:'completed'});
  assert.equal(completed.status,200);
  const deleteCompleted=await call('DELETE',admin,{id:cleanup.body.id,revision:2,code:cleanup.body.code});
  assert.equal(deleteCompleted.status,200,JSON.stringify(deleteCompleted.body));
  assert.equal(deleteCompleted.body.deleted,true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM rticore_marketing_campaigns WHERE id=?').get(cleanup.body.id).n,0);
  const tombstone=db.prepare("SELECT actor_email,summary FROM rticore_sales_audit WHERE entity_type='campaign' AND entity_id=? AND action='DELETE'").get(cleanup.body.id);
  assert.equal(tombstone.actor_email,admin);
  assert.match(tombstone.summary,/Deleted Campaign/);
  assert.equal((await call('DELETE',admin,{id:cleanup.body.id,revision:2,code:cleanup.body.code})).status,404);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.close();}
});

test('Lead form displays inactive campaigns but only enables active options, and surfaces load errors',()=>{
 const s=fs.readFileSync(path.join(root,'src/app/sales/leads/page.tsx'),'utf8');
 assert.match(s,/const activeCampaigns=campaigns\.filter\(x=>x\.status==='active'\)/);
 assert.match(s,/const inactiveCampaigns=campaigns\.filter\(x=>x\.status!=='active'\)/);
 assert.match(s,/inactiveCampaigns\.map\(x=><option key=\{x\.id\} value=\{x\.id\} disabled>/);
 assert.match(s,/\['admin','marketing'\]\.includes\(role\)/);
 assert.match(s,/await api\('PATCH','\/api\/marketing\/campaigns',\{id:c\.id,revision:c\.revision,status:'active'\}\)/);
 assert.match(s,/setCampaignError\(e instanceof Error\?e\.message:String\(e\)\)/);
 const campaign=fs.readFileSync(path.join(root,'src/app/sales/campaigns/page.tsx'),'utf8');
 assert.match(campaign,/Campaign baru tersedia untuk Lead setelah status diubah menjadi Active/);
});

test('Campaign Master delete control is Admin-only, individually confirmed and blocked for linked Leads',()=>{
 const ui=fs.readFileSync(path.join(root,'src/app/sales/campaigns/page.tsx'),'utf8');
 const api=fs.readFileSync(path.join(root,'src/app/api/marketing/campaigns/route.ts'),'utf8');
 assert.match(ui,/role==='admin'&&<div/);
 assert.match(ui,/window\.confirm/);
 assert.match(ui,/await request\('DELETE',\{id:c\.id,revision:c\.revision,code:c\.code\}\)/);
 assert.match(ui,/disabled=\{busy\|\|c\.total>0\}/);
 assert.match(ui,/<Trash2 size=\{15\}\/> Hapus/);
 assert.match(api,/export async function DELETE\(req:Request\)/);
 assert.match(api,/role!=='admin'/);
 assert.match(api,/NOT EXISTS \(SELECT 1 FROM rticore_marketing_leads/);
 assert.match(api,/await db\.batch\(\[/);
 assert.match(api,/'DELETE',\?,\?/);
});
