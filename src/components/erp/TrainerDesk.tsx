'use client';
import {useEffect,useState,type FormEvent,type ReactNode} from 'react';

type Trainer={id:string;registration_number:string;name:string;academy_codes:string[];status:string;headline?:string|null;email?:string|null;whatsapp?:string|null;city?:string|null};
type Assignment={id:string;trainer_id:string;trainer_name:string;program_code:string;program_title:string;client_name:string;mode:string;location:string;start_date:string;end_date:string;training_days:number;day_rate_cents:number;status:string;version:number;created_by:string;review_notes:string|null;closing_notes:string|null};
type Fee={id:string;assignment_id:string;gross_cents:number;tax_code:string;tax_cents:number;net_cents:number;status:string;version:number;created_by:string;reviewed_by:string|null;review_notes:string|null;paid_on:string|null;payout_bank?:string;payout_holder?:string;payout_last4?:string;bank_reference?:string|null};
type Desk={role:string;email:string;trainers:Trainer[];assignments:Assignment[];fees:Fee[]};
type Entity={id:string;label:string};

const API='/api/erp/trainers';
const INPUT='mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const PRIMARY='min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50';
const SECONDARY='min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 disabled:opacity-50';
const CARD='rounded-xl border border-slate-200 bg-white p-5 shadow-sm';
const MODES={onsite:'Tatap muka',online:'Online',hybrid:'Hybrid'};
const ASSIGNMENT_STATUS:Record<string,string>={draft:'Menunggu persetujuan',approved:'Disetujui',rejected:'Ditolak',cancelled:'Dibatalkan',completed:'Selesai'};
const FEE_STATUS:Record<string,string>={draft:'Menunggu persetujuan',approved:'Siap dibayar',rejected:'Ditolak',paid:'Sudah dibayar'};
const rupiah=(cents:number)=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(cents/100);
const day=(iso:string)=>new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(iso+'T00:00:00Z'));
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
/** Rupiah as typed ("1.500.000") to integer cents; NaN when it is not a whole amount. */
const cents=(value:string)=>/^\d{1,3}(\.?\d{3})*$|^\d+$/.test(value.trim())?Number(value.replace(/\./g,''))*100:NaN;

function Field({label,children}:{label:string;children:ReactNode}){return <label className="block text-sm font-medium text-slate-700">{label}{children}</label>;}
function Badge({children,tone='slate'}:{children:ReactNode;tone?:'slate'|'green'|'amber'|'red'}){
 const tones={slate:'bg-slate-100 text-slate-700',green:'bg-emerald-100 text-emerald-800',amber:'bg-amber-100 text-amber-900',red:'bg-rose-100 text-rose-800'};
 return <span className={'inline-flex rounded-md px-2 py-1 text-xs font-semibold '+tones[tone]}>{children}</span>;
}
const tone=(status:string)=>['completed','paid','active'].includes(status)?'green':['draft','approved'].includes(status)?'amber':['rejected','cancelled'].includes(status)?'red':'slate';

export default function TrainerDesk(){
 const [entities,setEntities]=useState<Entity[]|null>(null),[entity,setEntity]=useState(''),[desk,setDesk]=useState<Desk|null>(null);
 const [busy,setBusy]=useState(true),[notice,setNotice]=useState<{ok:boolean;text:string}|null>(null),[open,setOpen]=useState('');

 async function request<T>(url:string,init?:RequestInit):Promise<T>{
  const response=await fetch(url,{cache:'no-store',credentials:'same-origin',...init});
  const body=await response.json().catch(()=>({})) as T&{message?:string};
  if(!response.ok)throw Error(body.message||'Data tidak dapat dimuat.');
  return body;
 }
 const load=async(id:string)=>setDesk(await request<Desk>(API+'?legal_entity_id='+encodeURIComponent(id)));
 async function choose(id:string){
  setEntity(id);setDesk(null);setNotice(null);setBusy(true);
  try{await load(id);}catch(e){setNotice({ok:false,text:e instanceof Error?e.message:String(e)});}finally{setBusy(false);}
 }
 useEffect(()=>{
  let alive=true;
  request<{entities:Entity[]}>(API).then(async({entities})=>{
   if(!alive)return;
   setEntities(entities);
   if(entities.length===1){setEntity(entities[0].id);const data=await request<Desk>(API+'?legal_entity_id='+encodeURIComponent(entities[0].id));if(alive)setDesk(data);}
  }).catch(e=>{if(alive)setNotice({ok:false,text:e instanceof Error?e.message:String(e)});}).finally(()=>{if(alive)setBusy(false);});
  return()=>{alive=false;};
 },[]);

 async function act(payload:Record<string,unknown>,done:string){
  setBusy(true);setNotice(null);
  try{
   await request(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
   await load(entity);setOpen('');setNotice({ok:true,text:done});
  }catch(e){setNotice({ok:false,text:e instanceof Error?e.message:String(e)});}finally{setBusy(false);}
 }
 const values=(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();const data=new FormData(event.currentTarget);return (name:string)=>String(data.get(name)??'').trim();};

 function assign(event:FormEvent<HTMLFormElement>){
  const v=values(event),rate=cents(v('day_rate'));
  if(!Number.isFinite(rate))return setNotice({ok:false,text:'Honor per hari ditulis dalam rupiah tanpa desimal, misalnya 1.500.000.'});
  void act({action:'assign',legal_entity_id:entity,trainer_id:v('trainer_id'),program_code:v('program_code').toUpperCase(),program_title:v('program_title'),client_name:v('client_name'),mode:v('mode'),location:v('location'),start_date:v('start_date'),end_date:v('end_date'),training_days:Number(v('training_days')),day_rate_cents:rate},'Penugasan tersimpan dan menunggu persetujuan.');
 }
 function draftFee(event:FormEvent<HTMLFormElement>,assignment:Assignment){
  const v=values(event),tax=cents(v('tax'));
  if(!Number.isFinite(tax))return setNotice({ok:false,text:'Potongan pajak ditulis dalam rupiah tanpa desimal.'});
  void act({action:'draft_fee',assignment_id:assignment.id,tax_code:v('tax_code'),tax_cents:tax,payout_bank:v('payout_bank'),payout_holder:v('payout_holder'),payout_last4:v('payout_last4')},'Honor diajukan dan menunggu persetujuan.');
 }
 /** Approve/reject form shared by assignments and fees. */
 const review=(action:string,row:{id:string;version:number;created_by:string},label:string)=>row.created_by===desk?.email.toLowerCase()
  ?<p className="text-xs text-slate-600">Anda yang membuatnya, jadi harus disetujui Approver lain.</p>
  :<form className="flex flex-wrap items-end gap-2" onSubmit={event=>{const v=values(event),approve=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='yes';void act({action,id:row.id,version:row.version,approve,notes:v('notes')},label+(approve?' disetujui.':' ditolak.'));}}>
   <div className="min-w-56 flex-1"><Field label="Alasan keputusan"><input name="notes" required minLength={12} maxLength={800} className={INPUT}/></Field></div>
   <button className={PRIMARY} disabled={busy} value="yes">Setujui</button><button className={SECONDARY} disabled={busy} value="no">Tolak</button>
  </form>;

 const role=desk?.role,active=desk?.trainers.filter(t=>t.status==='active')??[];
 const feeOf=(id:string)=>desk?.fees.find(f=>f.assignment_id===id&&f.status!=='rejected');
 // AppShell already renders the page <main> landmark.
 return <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
  <header>
   <h1 className="text-2xl font-bold text-slate-900">Trainer, Penugasan & Honor</h1>
   <p className="mt-1 max-w-3xl text-sm text-slate-600">Data trainer berasal dari rtiinstitute.id dan diperbaiki di sana. Di sini Admin membuat penugasan, Finance mengajukan honor, dan Approver menyetujui keduanya. RTICORE mencatat pembayaran, tetapi tidak mentransfer uang.</p>
  </header>
  {notice&&<p role={notice.ok?'status':'alert'} className={'rounded-lg p-3 text-sm font-semibold '+(notice.ok?'bg-emerald-50 text-emerald-800':'bg-rose-50 text-rose-800')}>{notice.text}</p>}
  {entities&&entities.length===0&&<p className={CARD+' text-sm text-slate-700'}>Akun Anda belum memiliki akses HR atau Finance AP pada legal entity mana pun. Ajukan di Organization & ERP Access.</p>}
  {entities&&entities.length>1&&<div className="max-w-md"><Field label="Legal entity"><select className={INPUT} value={entity} onChange={e=>void choose(e.target.value)}><option value="" disabled>Pilih legal entity</option>{entities.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select></Field></div>}
  {busy&&!desk&&<p role="status" className="text-sm text-slate-600">Memuat data…</p>}

  {desk&&<>
   {role==='admin'&&<section className={CARD}>
    <h2 className="font-semibold text-slate-900">Buat penugasan</h2>
    {active.length===0?<p className="mt-2 text-sm text-slate-600">Belum ada trainer aktif. Setujui pendaftar di panel admin rtiinstitute.id lebih dulu.</p>:
    <form onSubmit={assign} className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
     <Field label="Trainer"><select name="trainer_id" required defaultValue="" className={INPUT}><option value="" disabled>Pilih trainer</option>{active.map(t=><option key={t.id} value={t.id}>{t.name} ({t.academy_codes.join(', ')})</option>)}</select></Field>
     <Field label="Kode program"><input name="program_code" required maxLength={20} pattern="[A-Za-z0-9\-]{3,20}" placeholder="IAC-02" className={INPUT}/></Field>
     <Field label="Judul program"><input name="program_title" required minLength={3} maxLength={200} className={INPUT}/></Field>
     <Field label="Klien"><input name="client_name" required minLength={2} maxLength={200} className={INPUT}/></Field>
     <Field label="Cara"><select name="mode" className={INPUT}>{Object.entries(MODES).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field>
     <Field label="Lokasi atau platform"><input name="location" required minLength={2} maxLength={200} className={INPUT}/></Field>
     <Field label="Mulai"><input name="start_date" type="date" required className={INPUT}/></Field>
     <Field label="Selesai"><input name="end_date" type="date" required className={INPUT}/></Field>
     <Field label="Hari mengajar"><input name="training_days" type="number" min={1} max={60} required className={INPUT}/></Field>
     <Field label="Honor per hari (Rp)"><input name="day_rate" inputMode="numeric" required placeholder="1.500.000" className={INPUT}/></Field>
     <div className="flex items-end"><button className={PRIMARY} disabled={busy}>Simpan penugasan</button></div>
    </form>}
   </section>}

   <section>
    <h2 className="text-lg font-semibold text-slate-900">Penugasan dan honor</h2>
    {desk.assignments.length===0&&<p className="mt-2 text-sm text-slate-600">Belum ada penugasan.</p>}
    <ul className="mt-3 space-y-3">{desk.assignments.map(a=>{
     const fee=feeOf(a.id),rejected=desk.fees.find(f=>f.assignment_id===a.id&&f.status==='rejected');
     return <li key={a.id} className={CARD+' space-y-3'}>
      <div className="flex flex-wrap items-start justify-between gap-3">
       <div className="min-w-0"><p className="font-semibold text-slate-900">{a.trainer_name}</p><p className="text-sm text-slate-700">{a.program_code} · {a.program_title}</p><p className="text-sm text-slate-600">{a.client_name} · {MODES[a.mode as keyof typeof MODES]} · {a.location}</p></div>
       <div className="flex flex-wrap gap-1.5"><Badge tone={tone(a.status)}>{ASSIGNMENT_STATUS[a.status]}</Badge>{fee&&<Badge tone={tone(fee.status)}>Honor: {FEE_STATUS[fee.status]}</Badge>}</div>
      </div>
      <p className="text-sm text-slate-700">{day(a.start_date)}{a.end_date!==a.start_date&&' sampai '+day(a.end_date)} · {a.training_days} hari × {rupiah(a.day_rate_cents)} = <strong>{rupiah(a.training_days*a.day_rate_cents)}</strong></p>
      {(a.closing_notes||a.review_notes)&&<p className="text-xs text-slate-600">Catatan: {a.closing_notes||a.review_notes}</p>}
      {role==='approver'&&a.status==='draft'&&review('review_assignment',a,'Penugasan')}
      {role==='admin'&&['draft','approved'].includes(a.status)&&(open===a.id?
       <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{const v=values(event),complete=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='complete';void act({action:complete?'complete_assignment':'cancel_assignment',id:a.id,version:a.version,notes:v('notes')},complete?'Penugasan ditandai selesai. Finance dapat mengajukan honor.':'Penugasan dibatalkan.');}}>
        <div className="min-w-56 flex-1"><Field label="Nomor daftar hadir atau berita acara, atau alasan pembatalan"><input name="notes" required minLength={12} maxLength={800} className={INPUT}/></Field></div>
        {a.status==='approved'&&a.end_date<=today()&&<button className={PRIMARY} disabled={busy} value="complete">Tandai selesai</button>}
        <button className={SECONDARY} disabled={busy} value="cancel">Batalkan penugasan</button><button type="button" className={SECONDARY} onClick={()=>setOpen('')}>Tutup</button>
       </form>:<button className={SECONDARY} onClick={()=>setOpen(a.id)}>Tutup atau batalkan</button>)}

      {fee&&<div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
       <p>Honor {rupiah(fee.gross_cents)}, potongan {fee.tax_code} {rupiah(fee.tax_cents)}, dibayar <strong>{rupiah(fee.net_cents)}</strong></p>
       {fee.payout_bank&&<p>Tujuan: {fee.payout_bank}, rekening berakhiran {fee.payout_last4}, atas nama {fee.payout_holder}</p>}
       {fee.paid_on&&<p>Dibayar {day(fee.paid_on)}{fee.bank_reference&&', referensi '+fee.bank_reference}</p>}
       {role==='approver'&&fee.status==='draft'&&review('review_fee',fee,'Honor')}
       {role==='finance'&&fee.status==='approved'&&<form className="flex flex-wrap items-end gap-2" onSubmit={event=>{const v=values(event);void act({action:'record_payment',id:fee.id,version:fee.version,paid_on:v('paid_on'),bank_reference:v('bank_reference')},'Pembayaran honor tercatat.');}}>
        <Field label="Tanggal transfer"><input name="paid_on" type="date" required max={today()} className={INPUT}/></Field>
        <div className="min-w-48 flex-1"><Field label="Nomor referensi bank"><input name="bank_reference" required minLength={3} maxLength={120} className={INPUT}/></Field></div>
        <button className={PRIMARY} disabled={busy}>Catat pembayaran</button>
       </form>}
      </div>}
      {!fee&&rejected&&<p className="text-xs text-rose-800">Pengajuan honor sebelumnya ditolak: {rejected.review_notes}</p>}
      {role==='finance'&&a.status==='completed'&&!fee&&<form onSubmit={event=>draftFee(event,a)} className="grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
       <Field label="Jenis potongan pajak"><input name="tax_code" required minLength={3} maxLength={60} placeholder="PPh 21" className={INPUT}/></Field>
       <Field label="Nilai potongan (Rp)"><input name="tax" inputMode="numeric" required className={INPUT}/></Field>
       <Field label="Bank tujuan"><input name="payout_bank" required minLength={2} maxLength={80} className={INPUT}/></Field>
       <Field label="Nama pemilik rekening"><input name="payout_holder" required minLength={3} maxLength={160} className={INPUT}/></Field>
       <Field label="Empat digit terakhir rekening"><input name="payout_last4" required inputMode="numeric" pattern="\d{4}" maxLength={4} className={INPUT}/></Field>
       <div className="flex items-end"><button className={PRIMARY} disabled={busy}>Ajukan honor</button></div>
      </form>}
     </li>;
    })}</ul>
   </section>

   <section>
    <h2 className="text-lg font-semibold text-slate-900">Trainer terdaftar ({desk.trainers.length})</h2>
    {desk.trainers.length===0?<p className="mt-2 text-sm text-slate-600">Belum ada data dari rtiinstitute.id.</p>:
    <ul className="mt-3 grid gap-3 md:grid-cols-2">{desk.trainers.map(t=><li key={t.id} className={CARD+' text-sm'}>
     <div className="flex items-start justify-between gap-2"><p className="font-semibold text-slate-900">{t.name}</p><Badge tone={tone(t.status)}>{t.status==='active'?'Aktif':'Nonaktif'}</Badge></div>
     {t.headline&&<p className="text-slate-700">{t.headline}</p>}
     <p className="text-slate-600">{t.registration_number} · {t.academy_codes.join(', ')}{t.city&&' · '+t.city}</p>
     {t.email&&<p className="mt-1 break-words text-slate-600">{t.email} · {t.whatsapp}</p>}
    </li>)}</ul>}
   </section>
  </>}
 </div>;
}
