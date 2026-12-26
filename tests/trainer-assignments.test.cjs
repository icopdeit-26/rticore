// Actual route handlers against real PostgreSQL semantics (PGlite): schema, generated triggers and migration 0095.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Harness,users,tenant,expect,roleOf}=require('./helpers/sales-flow-harness.cjs');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const migration=read('deployment/hostinger/migrations/0095_trainer_assignments.sql');
const legal='legal-qa',other='legal-other',token='t'.repeat(40);
const trainerId='3f0c1b52-7a4e-4c0e-9c55-0d5a4d1f2a10';
const day=offset=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);

class PgHarness extends Harness{
 constructor(pg){super();this.pg=pg;this.sqlFor=this.load('src/lib/postgres-db.ts').translateSQLiteToPostgres;}
 prepare(sql){
  const h=this,run=args=>h.pg.query(h.sqlFor(sql),args);
  return {sql,args:[],bind(...args){this.args=args;return this;},async first(){return (await run(this.args)).rows[0]??null;},async all(){return {success:true,results:(await run(this.args)).rows};},async run(){await run(this.args);return {success:true};}};
 }
 batch(statements){return this.pg.transaction(async tx=>{for(const s of statements)await tx.query(this.sqlFor(s.sql),s.args);});}
}
let pg,h;
test.before(async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 pg=await PGlite.create();
 await pg.exec(read('rticore_postgresql_schema.sql'));await pg.exec(read('rticore_postgresql_triggers.sql'));
 await pg.exec(migration);await pg.exec(migration); // idempotent
 h=new PgHarness(pg);
 for(const [key,email] of Object.entries(users))await pg.query('INSERT INTO rticore_members(email,role,active) VALUES($1,$2,1) ON CONFLICT DO NOTHING',[email,roleOf(key)]);
 for(const id of [legal,other])await pg.query("INSERT INTO rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES($1,$2,$3,$4,'legal_entity','seed@qa.invalid')",[id,tenant,id.toUpperCase(),'Entity '+id]);
 for(const [email,capabilities] of [[users.admin,['hr']],[users.approver,['hr','finance_ap']],[users.finance,['finance_ap']]]){
  await pg.query("INSERT INTO rticore_erp_staff_org(tenant_id,email,unit_id,position_title,created_by,status,reviewed_by,review_notes) VALUES($1,$2,$3,'Synthetic QA staff','a@qa.invalid','approved','b@qa.invalid','Synthetic independent approval')",[tenant,email,legal]);
  for(const c of capabilities)await pg.query("INSERT INTO rticore_erp_capability_grants(id,tenant_id,email,capability,unit_id,status,requested_by,reviewed_by,review_notes) VALUES($1,$2,$3,$4,$5,'approved','a@qa.invalid','b@qa.invalid','Synthetic independent approval')",['g-'+email+c,tenant,email,c,legal]);
 }
});
test.after(async()=>{h?.close();await pg?.close();delete process.env.RTI_TRAINER_SYNC_TOKEN;});

const record=(change={})=>({schemaVersion:'rti-trainer/1',sourceSystem:'RTIINSTITUTE',trainerId,revision:2,status:'active',registrationNumber:'AT-2026-0123456789',name:'Contoh Trainer, S.E.',headline:'Praktisi audit intern bank',email:'contoh@example.invalid',whatsapp:'0812 0000 0000',city:'Bandung',academyCodes:['IAC'],deliveryModes:['INHOUSE'],...change});
async function sync(change={},headers={Authorization:'Bearer '+token}){
 const response=await h.load('src/app/api/erp/trainer-sync/route.ts').POST(new Request('https://rticore.invalid/api/erp/trainer-sync',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(record(change))}));
 return {status:response.status,body:await response.json()};
}
const post=(role,data)=>h.call('erp/trainers','POST',role,data);
const desk=async role=>(await expect(h.call('erp/trainers','GET',role,null,'?legal_entity_id='+legal),200)).body;
const plan=(change={})=>({action:'assign',legal_entity_id:legal,trainer_id:trainerId,program_code:'IAC-02',program_title:'Risk-Based Internal Audit',client_name:'Bank Contoh',mode:'onsite',location:'Bandung',start_date:day(-3),end_date:day(-2),training_days:2,day_rate_cents:250000000,...change});
const notes='Sudah diperiksa sesuai dokumen';
async function approved(change){
 const id=(await expect(post('admin',plan(change)),201)).body.id;
 await expect(post('approver',{action:'review_assignment',id,version:1,approve:true,notes}),200);
 return id;
}

test('penerima data mati tanpa token, menolak peramban, dan memeriksa kontrak',async()=>{
 delete process.env.RTI_TRAINER_SYNC_TOKEN;
 assert.deepEqual(await sync(),{status:503,body:{ok:false,code:'TRAINER_SYNC_DISABLED'}});
 process.env.RTI_TRAINER_SYNC_TOKEN=token;
 assert.equal((await sync({},{Authorization:'Bearer '+'x'.repeat(40)})).status,401);
 assert.equal((await sync({},{Authorization:'Bearer '+token,Origin:'https://evil.invalid'})).status,403);
 for(const bad of [{schemaVersion:'rti-trainer/2'},{revision:0},{trainerId:'1'},{status:'deleted'},{email:'bukan email'},{academyCodes:['iac']},{name:'A\u0000B'},{status:'erased'}])
  assert.equal((await sync(bad)).status,422,JSON.stringify(bad));
});

test('data trainer aman diulang dan tidak mundur ke revisi lama',async()=>{
 assert.deepEqual(await sync(),{status:200,body:{ok:true,trainerId,revision:2}});
 assert.equal((await sync()).status,200);
 assert.equal((await pg.query("SELECT count(*)::int n FROM rticore_operations_events WHERE area='trainer' AND action='TRAINER_SYNC'")).rows[0].n,1);
 assert.equal((await sync({revision:3,city:'Jakarta'})).status,200);
 assert.deepEqual((await sync({revision:2})).body.code,'STALE_REVISION');
 assert.equal((await sync({trainerId:trainerId.replace('3f0c','4f0c')})).status,409);
 assert.equal((await desk('admin')).trainers[0].city,'Jakarta');
 const events=JSON.stringify((await pg.query("SELECT * FROM rticore_operations_events WHERE area='trainer'")).rows);
 assert.ok(!events.includes('contoh@example.invalid')&&!events.includes('Contoh Trainer'));
});

test('hanya Admin, Finance, dan Approver yang berizin, dengan data sesuai perannya',async()=>{
 for(const role of ['sales','presales','viewer','legal','project_manager'])await expect(h.call('erp/trainers','GET',role,null,'?legal_entity_id='+legal),403);
 await expect(h.call('erp/trainers','GET','admin',null,'?legal_entity_id='+other),403);
 await expect(post('admin',plan({legal_entity_id:other})),403);
 assert.deepEqual((await expect(h.call('erp/trainers','GET','finance'),200)).body.entities,[{id:legal,label:'Entity '+legal}]);
 assert.ok((await desk('admin')).trainers[0].email);
 assert.equal((await desk('finance')).trainers[0].email,undefined);
});

test('penugasan memerlukan pembuat dan penyetuju berbeda, tanpa jadwal ganda',async()=>{
 await expect(post('finance',plan()),403);
 for(const bad of [{day_rate_cents:0},{training_days:0},{end_date:day(-9)},{start_date:'2026-02-30'},{program_code:'iac 02'},{mode:'lain'}])assert.equal((await post('admin',plan(bad))).status,422,JSON.stringify(bad));
 assert.match((await expect(post('admin',plan({training_days:5})),409)).body.message,/melebihi rentang/);
 const id=(await expect(post('admin',plan()),201)).body.id;
 await expect(post('admin',{action:'review_assignment',id,version:1,approve:true,notes}),403);
 await expect(post('approver',{action:'review_assignment',id,version:1,approve:true,notes:'ok'}),422);
 await expect(post('approver',{action:'review_assignment',id,version:1,approve:true,notes}),200);
 await expect(post('approver',{action:'review_assignment',id,version:1,approve:true,notes}),409);
 const clash=(await expect(post('admin',plan({start_date:day(-2),end_date:day(0),training_days:1})),201)).body.id;
 assert.match((await expect(post('approver',{action:'review_assignment',id:clash,version:1,approve:true,notes}),409)).body.message,/penugasan lain/);
 await expect(post('admin',{action:'cancel_assignment',id:clash,version:1,notes:'Jadwal bentrok dengan kelas lain'}),200);
 await assert.rejects(pg.query('UPDATE rticore_trainer_assignments SET day_rate_cents=1,version=version+1 WHERE id=$1',[id]),/IMMUTABLE/);
 await assert.rejects(pg.query('DELETE FROM rticore_trainer_assignments WHERE id=$1',[id]),/IMMUTABLE/);
});

test('honor hanya dari penugasan selesai, dihitung sistem, disetujui, lalu dicatat dibayar',async()=>{
 const future=await approved({start_date:day(5),end_date:day(6)});
 await expect(post('admin',{action:'complete_assignment',id:future,version:2,notes}),409);
 const id=(await desk('admin')).assignments.find(a=>a.status==='approved'&&a.id!==future).id;
 const fee={action:'draft_fee',assignment_id:id,tax_code:'PPh 21',tax_cents:12500000,payout_bank:'Bank Contoh',payout_holder:'Contoh Trainer',payout_last4:'1234'};
 await expect(post('finance',fee),409);
 await expect(post('admin',{action:'complete_assignment',id,version:2,notes:'Daftar hadir DH-2026-001'}),200);
 await expect(post('admin',fee),403);
 await expect(post('finance',{...fee,tax_cents:500000000}),422);
 await expect(post('finance',{...fee,payout_last4:'1234567890'}),422);
 const rejected=(await expect(post('finance',fee),201)).body.id;
 assert.match((await expect(post('finance',fee),409)).body.message,/sudah diajukan/);
 await expect(post('approver',{action:'review_fee',id:rejected,version:1,approve:false,notes:'Nilai potongan pajak belum sesuai'}),200);
 const feeId=(await expect(post('finance',fee),201)).body.id;
 await expect(post('finance',{action:'review_fee',id:feeId,version:1,approve:true,notes}),403);
 const payment={action:'record_payment',id:feeId,version:2,paid_on:day(0),bank_reference:'TRF-001'};
 await expect(post('finance',{...payment,version:1}),409);
 await expect(post('approver',{action:'review_fee',id:feeId,version:1,approve:true,notes}),200);
 await expect(post('approver',payment),403);
 await expect(post('finance',{...payment,paid_on:day(2)}),422);
 await expect(post('finance',payment),200);
 await expect(post('finance',payment),409);
 const saved=(await desk('finance')).fees.find(f=>f.id===feeId);
 assert.equal(Number(saved.gross_cents),500000000);assert.equal(Number(saved.net_cents),487500000);assert.equal(saved.status,'paid');
 assert.equal((await desk('admin')).fees.find(f=>f.id===feeId).payout_last4,undefined);
 await assert.rejects(pg.query("UPDATE rticore_trainer_fees SET net_cents=1 WHERE id=$1",[feeId]),/constraint|IMMUTABLE/);
});

test('trainer nonaktif tidak dapat ditugaskan, dan penghapusan data menyisakan bukti honor',async()=>{
 assert.equal((await sync({revision:4,status:'inactive'})).status,200);
 await expect(post('admin',plan({start_date:day(20),end_date:day(21)})),409);
 assert.equal((await sync({revision:5,status:'erased',name:'Data dihapus',headline:null,email:null,whatsapp:null,city:null,academyCodes:[],deliveryModes:[]})).status,200);
 const row=(await pg.query('SELECT * FROM rticore_trainers WHERE id=$1',[trainerId])).rows[0];
 assert.deepEqual([row.email,row.whatsapp,row.city,row.headline],[null,null,null,null]);
 const after=await desk('finance');
 assert.equal(after.trainers.length,0);assert.ok(after.assignments.some(a=>a.trainer_name==='Contoh Trainer, S.E.'));
 assert.equal((await sync({revision:6})).status,409);
});
