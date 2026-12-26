import {authorizeBoQ,type BoQIdentity} from '@/lib/boq-auth';
import {readBoundedJSON} from '@/lib/bounded-json';
import {erpAssert,erpAtom,erpDate,erpError,ERPError,erpGrant,erpId,erpOrigin,erpPositiveCents,erpReply,erpText} from '@/lib/erp-core';
import {jakartaDate} from '@/lib/operations';
import {TENANT} from '@/lib/sales-workflow';
export const dynamic='force-dynamic';
type Assignment={id:string;legal_entity_id:string;status:string;version:number;created_by:string;end_date:string;training_days:number;day_rate_cents:number};
type Fee={id:string;legal_entity_id:string;status:string;version:number;created_by:string;reviewed_by:string|null};
// Assignments use the hr grant and fees use the finance_ap grant, so no new capability is introduced.
const READ_CAPABILITIES:Record<string,readonly string[]>={admin:['hr'],finance:['finance_ap'],approver:['hr','finance_ap']};
const MESSAGES:[RegExp,string][]=[
 [/TRAINER_SCHEDULE_CONFLICT/,'Trainer sudah memiliki penugasan lain pada tanggal tersebut.'],
 [/TRAINER_ASSIGNMENT_DAYS_INVALID/,'Jumlah hari mengajar melebihi rentang tanggal.'],
 [/TRAINER_ASSIGNMENT_INVALID/,'Trainer tidak aktif. Periksa statusnya di rtiinstitute.id.'],
 [/rticore_trainer_fee_live/,'Honor untuk penugasan ini sudah diajukan.'],
];
function failure(e:unknown){
 if(!(e instanceof ERPError)){
  const known=MESSAGES.find(([pattern])=>pattern.test(String(e)));
  if(known)return erpReply({success:false,message:known[1]},409);
  if(/relation "?rticore_trainer/i.test(String(e)))return erpReply({success:false,message:'Modul trainer belum aktif. Migrasi 0095 perlu diterapkan operator.'},503);
 }
 return erpError(e);
}
async function readAccess(a:BoQIdentity,legal:string){
 let denied:unknown;
 for(const capability of READ_CAPABILITIES[a.role]){try{return await erpGrant(a,capability,legal);}catch(e){denied=e;}}
 throw denied;
}
export async function GET(req:Request){
 const auth=await authorizeBoQ(req);if(!auth.ok)return auth.response;
 const a=auth.identity,{db,role,email}=a;
 try{
  erpAssert(READ_CAPABILITIES[role],'Modul trainer hanya untuk Admin, Finance, dan Approver',403);
  const legal=new URL(req.url).searchParams.get('legal_entity_id');
  if(!legal){
   const units=await db.prepare("SELECT DISTINCT u.id,u.label FROM rticore_erp_capability_grants g JOIN rticore_erp_org_units u ON u.tenant_id=g.tenant_id AND u.id=g.unit_id AND u.kind='legal_entity' AND u.active=1 WHERE g.tenant_id=? AND lower(g.email)=? AND g.status='approved' AND g.capability IN ('hr','finance_ap') ORDER BY u.label").bind(TENANT,email.toLowerCase()).all();
   return erpReply({success:true,role,entities:units.results});
  }
  erpAssert(erpId(legal),'Legal entity tidak valid');await readAccess(a,legal);
  // Finance needs the name for payment, not the contact. Payout details stay with Finance and Approver.
  const contact=role==='finance'?'':',email,whatsapp,city,headline';
  const payout=role==='admin'?'':',payout_bank,payout_holder,payout_last4,bank_reference';
  const [trainers,assignments,fees]=await Promise.all([
   db.prepare(`SELECT id,registration_number,name,academy_codes,delivery_modes,status,synced_at${contact} FROM rticore_trainers WHERE tenant_id=? AND status<>'erased' ORDER BY name LIMIT 500`).bind(TENANT).all(),
   db.prepare('SELECT id,trainer_id,trainer_name,program_code,program_title,client_name,mode,location,start_date,end_date,training_days,day_rate_cents,status,version,created_by,reviewed_by,review_notes,closing_notes FROM rticore_trainer_assignments WHERE tenant_id=? AND legal_entity_id=? ORDER BY start_date DESC,created_at DESC LIMIT 300').bind(TENANT,legal).all(),
   db.prepare(`SELECT id,assignment_id,gross_cents,tax_code,tax_cents,net_cents,status,version,created_by,reviewed_by,review_notes,paid_by,paid_on${payout} FROM rticore_trainer_fees WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 300`).bind(TENANT,legal).all(),
  ]);
  return erpReply({success:true,role,email,trainers:trainers.results,assignments:assignments.results,fees:fees.results,payments_enabled:false});
 }catch(e){return failure(e);}
}
export async function POST(req:Request){
 const auth=await authorizeBoQ(req);if(!auth.ok)return auth.response;
 const a=auth.identity,{db,role}=a,actor=a.email.toLowerCase();
 try{
  erpOrigin(req);const v=await readBoundedJSON(req,6000);
  const same=(other:string|null)=>(other||'').toLowerCase()===actor;
  const decision=()=>erpAssert(typeof v.approve==='boolean'&&erpText(v.notes,12,800),'Isi keputusan dan alasan minimal 12 karakter');

  if(v.action==='assign'){
   erpAssert(role==='admin','Penugasan dibuat oleh Admin',403);
   erpAssert(erpId(v.legal_entity_id)&&erpId(v.trainer_id),'Pilih trainer dan legal entity');
   erpAssert(typeof v.program_code==='string'&&/^[A-Z0-9-]{3,20}$/.test(v.program_code)&&erpText(v.program_title,3,200)&&erpText(v.client_name,2,200)&&erpText(v.location,2,200)&&['onsite','online','hybrid'].includes(String(v.mode)),'Lengkapi kode program, judul, klien, cara, dan lokasi');
   erpAssert(erpDate(v.start_date)&&erpDate(v.end_date)&&v.start_date<=v.end_date,'Tanggal penugasan tidak valid');
   erpAssert(Number.isSafeInteger(v.training_days)&&Number(v.training_days)>0&&Number(v.training_days)<=60&&erpPositiveCents(v.day_rate_cents),'Jumlah hari dan honor per hari wajib lebih dari nol');
   await erpGrant(a,'hr',v.legal_entity_id);
   const trainer=await db.prepare("SELECT name FROM rticore_trainers WHERE tenant_id=? AND id=? AND status='active'").bind(TENANT,v.trainer_id).first<{name:string}>();
   erpAssert(trainer,'Trainer tidak ditemukan atau tidak aktif',409);
   const id=crypto.randomUUID();
   await erpAtom(a,'1=1',[],[db.prepare('INSERT INTO rticore_trainer_assignments(id,tenant_id,legal_entity_id,trainer_id,trainer_name,program_code,program_title,client_name,mode,location,start_date,end_date,training_days,day_rate_cents,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id,TENANT,v.legal_entity_id,v.trainer_id,trainer.name,v.program_code,v.program_title.trim(),v.client_name.trim(),String(v.mode),v.location.trim(),v.start_date,v.end_date,Number(v.training_days),v.day_rate_cents,actor)],'trainer',id,'ASSIGNMENT_DRAFT',{trainer_id:v.trainer_id,program_code:v.program_code});
   return erpReply({success:true,id},201);
  }

  if(['review_assignment','complete_assignment','cancel_assignment'].includes(String(v.action))){
   erpAssert(erpId(v.id)&&Number.isSafeInteger(v.version),'Penugasan tidak valid');
   const row=await db.prepare('SELECT id,legal_entity_id,status,version,created_by,end_date FROM rticore_trainer_assignments WHERE tenant_id=? AND id=?').bind(TENANT,v.id).first<Assignment>();
   erpAssert(row,'Penugasan tidak ditemukan',404);await erpGrant(a,'hr',row.legal_entity_id);
   erpAssert(row.version===v.version,'Penugasan sudah berubah. Muat ulang data.',409);
   const guard="EXISTS(SELECT 1 FROM rticore_trainer_assignments WHERE tenant_id=? AND id=? AND version=?)",args=[TENANT,row.id,row.version];
   if(v.action==='review_assignment'){
    erpAssert(role==='approver'&&!same(row.created_by),'Penugasan disetujui Approver yang bukan pembuatnya',403);decision();
    erpAssert(row.status==='draft','Penugasan sudah diputuskan',409);
    await erpAtom(a,guard,args,[db.prepare('UPDATE rticore_trainer_assignments SET status=?,version=version+1,reviewed_by=?,reviewed_at=now(),review_notes=? WHERE tenant_id=? AND id=?').bind(v.approve?'approved':'rejected',actor,String(v.notes).trim(),TENANT,row.id)],'trainer',row.id,'ASSIGNMENT_REVIEW',{approved:v.approve});
    return erpReply({success:true});
   }
   const complete=v.action==='complete_assignment';
   erpAssert(role==='admin','Penugasan ditutup oleh Admin',403);
   erpAssert(erpText(v.notes,12,800),complete?'Isi bukti pelaksanaan, misalnya nomor daftar hadir atau berita acara':'Isi alasan pembatalan minimal 12 karakter');
   erpAssert(complete?row.status==='approved':['draft','approved'].includes(row.status),'Status penugasan tidak sesuai',409);
   erpAssert(!complete||row.end_date<=jakartaDate(),'Penugasan belum berakhir',409);
   await erpAtom(a,guard,args,[db.prepare('UPDATE rticore_trainer_assignments SET status=?,version=version+1,closed_by=?,closed_at=now(),closing_notes=? WHERE tenant_id=? AND id=?').bind(complete?'completed':'cancelled',actor,v.notes.trim(),TENANT,row.id)],'trainer',row.id,complete?'ASSIGNMENT_COMPLETE':'ASSIGNMENT_CANCEL',{});
   return erpReply({success:true});
  }

  if(v.action==='draft_fee'){
   erpAssert(role==='finance','Honor diajukan oleh Finance',403);
   erpAssert(erpId(v.assignment_id)&&erpText(v.tax_code,3,60)&&Number.isSafeInteger(v.tax_cents)&&Number(v.tax_cents)>=0,'Isi jenis dan nilai potongan pajak');
   erpAssert(erpText(v.payout_bank,2,80)&&erpText(v.payout_holder,3,160)&&typeof v.payout_last4==='string'&&/^\d{4}$/.test(v.payout_last4),'Isi bank, nama pemilik, dan empat digit terakhir rekening');
   const row=await db.prepare('SELECT id,legal_entity_id,status,training_days,day_rate_cents FROM rticore_trainer_assignments WHERE tenant_id=? AND id=?').bind(TENANT,v.assignment_id).first<Assignment>();
   erpAssert(row,'Penugasan tidak ditemukan',404);await erpGrant(a,'finance_ap',row.legal_entity_id);
   erpAssert(row.status==='completed','Honor diajukan setelah penugasan selesai',409);
   const gross=Number(row.training_days)*Number(row.day_rate_cents),net=gross-Number(v.tax_cents);
   erpAssert(erpPositiveCents(gross)&&erpPositiveCents(net),'Potongan pajak melebihi honor');
   const id=crypto.randomUUID();
   await erpAtom(a,'1=1',[],[db.prepare('INSERT INTO rticore_trainer_fees(id,tenant_id,legal_entity_id,assignment_id,gross_cents,tax_code,tax_cents,net_cents,payout_bank,payout_holder,payout_last4,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id,TENANT,row.legal_entity_id,row.id,gross,v.tax_code.trim(),Number(v.tax_cents),net,v.payout_bank.trim(),v.payout_holder.trim(),v.payout_last4,actor)],'trainer',id,'FEE_DRAFT',{assignment_id:row.id,gross_cents:gross,net_cents:net});
   return erpReply({success:true,id},201);
  }

  if(v.action==='review_fee'||v.action==='record_payment'){
   erpAssert(erpId(v.id)&&Number.isSafeInteger(v.version),'Honor tidak valid');
   const row=await db.prepare('SELECT id,legal_entity_id,status,version,created_by,reviewed_by FROM rticore_trainer_fees WHERE tenant_id=? AND id=?').bind(TENANT,v.id).first<Fee>();
   erpAssert(row,'Honor tidak ditemukan',404);await erpGrant(a,'finance_ap',row.legal_entity_id);
   erpAssert(row.version===v.version,'Honor sudah berubah. Muat ulang data.',409);
   const guard='EXISTS(SELECT 1 FROM rticore_trainer_fees WHERE tenant_id=? AND id=? AND version=?)',args=[TENANT,row.id,row.version];
   if(v.action==='review_fee'){
    erpAssert(role==='approver'&&!same(row.created_by),'Honor disetujui Approver yang bukan pengajunya',403);decision();
    erpAssert(row.status==='draft','Honor sudah diputuskan',409);
    await erpAtom(a,guard,args,[db.prepare('UPDATE rticore_trainer_fees SET status=?,version=version+1,reviewed_by=?,reviewed_at=now(),review_notes=? WHERE tenant_id=? AND id=?').bind(v.approve?'approved':'rejected',actor,String(v.notes).trim(),TENANT,row.id)],'trainer',row.id,'FEE_REVIEW',{approved:v.approve});
    return erpReply({success:true});
   }
   erpAssert(role==='finance'&&!same(row.reviewed_by),'Pembayaran dicatat oleh Finance, bukan penyetujunya',403);
   erpAssert(row.status==='approved','Honor belum disetujui',409);
   erpAssert(erpDate(v.paid_on)&&v.paid_on<=jakartaDate()&&erpText(v.bank_reference,3,120),'Isi tanggal transfer dan nomor referensi bank');
   await erpAtom(a,guard,args,[db.prepare("UPDATE rticore_trainer_fees SET status='paid',version=version+1,paid_by=?,paid_on=?,bank_reference=? WHERE tenant_id=? AND id=?").bind(actor,v.paid_on,v.bank_reference.trim(),TENANT,row.id)],'trainer',row.id,'FEE_PAID',{paid_on:v.paid_on});
   return erpReply({success:true});
  }
  throw new ERPError('Aksi trainer tidak dikenali');
 }catch(e){return failure(e);}
}
