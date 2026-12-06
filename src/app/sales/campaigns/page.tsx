'use client';
import React,{useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {MoneyInput} from '@/components/ui/TransactionMoneyFields';
import {formatMoney} from '@/lib/transaction-money';
import {ArrowLeft,BarChart3,CheckCircle2,Plus,RefreshCw,Trash2} from 'lucide-react';
import {campaignChannels,campaignStatuses,generateCampaignCode} from '@/lib/marketing-campaign';
type Campaign={
 id:string;code:string;name:string;channel:string;status:string;owner_email:string;owner_emails?:string[];
 budget_idr?:number;start_date:string;end_date:string;notes?:string;revision:number;
 total:number;qualified:number;converted:number;conversionRate:number;
};
type CampaignOwner={email:string;role:string};
const empty=()=>({code:'',name:'',channel:'webinar',status:'planned',owner_email:'',owner_emails:[] as string[],
 budget_idr:'0',start_date:'',end_date:'',notes:''});
const input='mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500 disabled:bg-slate-100';
const money=(n:number)=>formatMoney(n||0);
async function request(method:'GET'|'POST'|'PATCH'|'DELETE',body?:Record<string,unknown>){
 const res=await fetch('/api/marketing/campaigns',{method,credentials:'same-origin',cache:'no-store',
  headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const json=await res.json().catch(()=>null);
 if(!res.ok||!json?.success){
  const fallback=res.status===401?'Sesi login berakhir. Masuk kembali dan ulangi penyimpanan.'
   :res.status===403?'Akses ditolak. Pastikan akun memiliki role Marketing/Admin dan Access Policy mengizinkan Campaign.'
   :res.status===503?'Layanan Campaign belum siap. Periksa koneksi database atau migrasi.'
   :`Proses Campaign gagal (HTTP ${res.status}).`;
  throw Error(typeof json?.message==='string'?json.message:fallback);
 }
 return json;
}
export default function MarketingCampaigns(){
 const [campaigns,setCampaigns]=useState<Campaign[]>([]);
 const [role,setRole]=useState('');
 const [identityEmail,setIdentityEmail]=useState('');
 const [owners,setOwners]=useState<CampaignOwner[]>([]);
 const [ownerDirectory,setOwnerDirectory]=useState<'loading'|'ready'|'restricted'|'error'>('loading');
 const [error,setError]=useState('');
 const [editing,setEditing]=useState<Campaign|null>(null);
 const [form,setForm]=useState(empty());
 const [newMode,setNewMode]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const reload=useCallback(async()=>{
  setOwnerDirectory('loading');
  try{
   const d=await request('GET');
   setCampaigns(d.campaigns||[]);setRole(d.role||'');
   setIdentityEmail(d.email||'');setOwners(Array.isArray(d.owners)?d.owners:[]);
   setOwnerDirectory(d.role!=='admin'&&d.role!=='marketing'?'restricted':Array.isArray(d.owners)?'ready':'error');
   setError('');
  }catch(e){
   setRole('');setOwners([]);
   setOwnerDirectory('error');
   setError(e instanceof Error?e.message:String(e));
  }
 },[]);
 useEffect(()=>{void reload();},[reload]);
 const editable=role==='admin'||role==='marketing';
 const select=(c:Campaign)=>{
  setEditing(c);setNewMode(false);setMessage('');setError('');
  setForm({code:c.code,name:c.name,channel:c.channel,status:c.status,owner_email:c.owner_email,owner_emails:c.owner_emails||[c.owner_email],
   budget_idr:String(c.budget_idr??0),start_date:c.start_date,end_date:c.end_date,notes:c.notes||''});
 };
 const create=()=>{
  const selectedOwner=owners.find(x=>x.email===identityEmail)?.email
   ||owners.find(x=>x.role==='marketing')?.email||owners[0]?.email||'';
  setEditing(null);setNewMode(true);
  setForm({...empty(),code:generateCampaignCode(),owner_email:selectedOwner,owner_emails:selectedOwner?[selectedOwner]:[]});
  setMessage('');setError('');
 };
 const submit=async()=>{
  if(!form.owner_emails.length||!form.owner_emails.every(email=>owners.some(x=>x.email===email))){
   setError('Pilih Owner dari anggota aktif yang tersedia sebelum menyimpan Campaign.');return;
  }
  setBusy(true);setMessage('');setError('');
  try{
   const payload={...form,budget_idr:Number(form.budget_idr)};
   const result=editing
    ?await request('PATCH',{id:editing.id,revision:editing.revision,...payload})
    :await request('POST',payload);
   await reload();
   const feedback=result.status==='active'
    ?'Campaign aktif dan sudah dapat dipilih di registrasi Lead.'
    :'Campaign tersimpan dengan status '+result.status+'. Campaign baru tersedia untuk Lead setelah status diubah menjadi Active.';
   setMessage(editing?'Revisi campaign tersimpan dan tercatat di audit. '+feedback
    :`Campaign berhasil diregistrasi di database. Kode: ${result.code}. ${feedback}`);
   setEditing(null);setNewMode(false);setForm(empty());
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 };
 const removeCampaign=async(c:Campaign)=>{
  if(role!=='admin'||busy)return;
  if(c.total>0){
   setError('Campaign memiliki Lead terkait dan tidak dapat dihapus.');return;
  }
  const confirmed=window.confirm(
   `Hapus Campaign "${c.name}" (${c.code}) secara permanen?\n\n`+
   'Tindakan ini tidak bisa dibatalkan. Hanya Campaign tanpa Lead terkait yang dapat dihapus. Riwayat audit tetap disimpan.'
  );
  if(!confirmed)return;
  setBusy(true);setError('');setMessage('');
  try{
   await request('DELETE',{id:c.id,revision:c.revision,code:c.code});
   if(editing?.id===c.id){setEditing(null);setNewMode(false);setForm(empty());}
   await reload();
   setMessage(`Campaign "${c.name}" berhasil dihapus. Audit penghapusan tersimpan.`);
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 };
 const active=campaigns.filter(x=>x.status==='active').length;
 const leads=campaigns.reduce((s,x)=>s+x.total,0);
 const converted=campaigns.reduce((s,x)=>s+x.converted,0);
 const ownerValid=ownerDirectory==='ready'&&form.owner_emails.length>0&&form.owner_emails.every(email=>owners.some(x=>x.email===email));
 return <main className="min-w-0 space-y-5 pb-24">
  <header className="flex flex-wrap items-start justify-between gap-3">
   <div>
    <Link href="/sales/leads" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700"><ArrowLeft size={14}/> Marketing Leads</Link>
    <h1 className="mt-2 text-xl font-black text-slate-900 sm:text-2xl">Marketing Campaign Center</h1>
    <p className="mt-1 max-w-2xl text-xs text-slate-600">Campaign → Lead → Qualified → Converted Opportunity. Angka diambil dari transaksi database aktual, bukan estimasi atau data contoh.</p>
   </div>
   {editable&&<button type="button" disabled={busy} onClick={create} className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white"><Plus size={15}/> Campaign Baru</button>}
  </header>
  {message&&<p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">{message}</p>}
  {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800">{error}</p>}
  <section className="grid grid-cols-3 gap-2">
   {([['Campaign Aktif',active],['Lead Teratribusi',leads],['Converted',converted]] as const).map(([label,count])=>
    <div key={label} className="rounded-xl border bg-white p-3">
     <div className="text-[11px] text-slate-500">{label}</div>
     <div className="mt-1 text-xl font-black tabular-nums">{count}</div>
    </div>)}
  </section>
  <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
   <section className="min-w-0 space-y-3 rounded-xl border bg-white p-4">
    <div className="flex items-center justify-between">
     <h2 className="inline-flex items-center gap-2 text-sm font-bold"><BarChart3 size={16}/> Master Campaign</h2>
     <button type="button" disabled={busy} onClick={()=>void reload()} className="rounded-lg border p-2" aria-label="Refresh"><RefreshCw size={14}/></button>
    </div>
    {campaigns.length===0?<p className="rounded-lg bg-slate-50 p-4 text-xs text-slate-500">Belum ada Campaign atau akses Anda hanya menampilkan Campaign aktif. Marketing dapat membuat Campaign baru.</p>:
     campaigns.map(c=><div key={c.id} className={'overflow-hidden rounded-lg border '+(editing?.id===c.id?'border-blue-500 bg-blue-50':'hover:border-blue-200')}>
      <button type="button" disabled={busy} onClick={()=>select(c)} className="block w-full p-3 text-left disabled:opacity-60"
       aria-label={`Buka Campaign ${c.name}`}>
       <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs">{c.name}</strong><span className="rounded bg-slate-100 px-2 py-1 text-[10px] font-bold uppercase">{c.status}</span></div>
       <div className="mt-1 break-words text-[11px] text-slate-500">{c.code} · {c.channel} · {(c.owner_emails||[c.owner_email]).join(', ')}</div>
       <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-700">
        <span>Lead <b>{c.total}</b></span><span>Qualified <b>{c.qualified}</b></span>
        <span>Converted <b>{c.converted}</b></span><span>Conversion <b>{c.conversionRate}%</b></span>
       </div>
      </button>
      {role==='admin'&&<div className="flex items-center justify-end gap-2 border-t border-slate-100 px-3 py-2">
       {c.total>0&&<span className="text-[11px] text-slate-500">Terkunci: ada Lead terkait</span>}
       <button type="button" disabled={busy||c.total>0} onClick={()=>void removeCampaign(c)}
        title={c.total>0?'Campaign dengan Lead terkait tidak dapat dihapus':'Hapus Campaign permanen'}
        aria-label={`Hapus Campaign ${c.name}`}
        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40">
        <Trash2 size={15}/> Hapus
       </button>
      </div>}
     </div>)}
   </section>
   {newMode||editing?<section className="min-w-0 rounded-xl border bg-white p-4">
    <div className="flex items-center justify-between gap-3"><h2 className="font-bold">{editing?'Perbarui Campaign':'Registrasi Campaign'}</h2>
     {editing&&<span className="text-[11px] text-slate-500">Revision {editing.revision}</span>}
    </div>
    <p className="mt-1 text-xs text-slate-500">Hanya Marketing/Admin yang dapat membuat dan mengubah Campaign. Campaign final tidak dapat diedit.</p>
    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
     {([
      ['code','Kode unik (otomatis)','text'],['name','Nama campaign *','text'],
      ['budget_idr','Budget (IDR)','number'],
      ['start_date','Mulai','date'],['end_date','Berakhir','date']
     ] as const).filter(([key])=>editable||key!=='budget_idr').map(([key,label,type])=><label key={key} className="min-w-0 text-xs font-semibold text-slate-700">{label}
       {key==='budget_idr'?<MoneyInput label={label} className={input} disabled={!editable||busy} value={form.budget_idr} onChange={v=>setForm(x=>({...x,budget_idr:v}))}/>:<input className={input+(key==='code'?' bg-slate-50 font-mono font-semibold text-slate-700':'' )}
        type={type} readOnly={key==='code'} disabled={key==='code'||!editable||busy}
        aria-label={key==='code'?'Kode unik Campaign, dibuat otomatis':undefined}
        title={key==='code'?'Kode dibuat otomatis dan tidak dapat diubah.':''}
        value={form[key]} onChange={e=>{if(key!=='code')setForm(x=>({...x,[key]:e.target.value}));}}/>}
      {key==='code'&&<span className="mt-1 block text-[11px] font-normal leading-relaxed text-slate-500">
       Dibuat otomatis saat registrasi, unik per campaign, dan tetap saat revisi.
      </span>}
      </label>)}
     {ownerDirectory==='restricted'?<div className="min-w-0 text-xs text-slate-700"><p className="font-semibold">Owner Campaign</p><div className="mt-2 space-y-2">{form.owner_emails.map(email=><p key={email} className="break-all rounded-lg border bg-slate-50 p-2">{email}</p>)}</div><p className="mt-2 text-[11px] text-slate-500">Hanya Marketing/Admin yang dapat mengubah Owner. Status keaktifan anggota tidak diperiksa untuk role Sales.</p></div>:<fieldset className="min-w-0 text-xs font-semibold text-slate-700" disabled={!editable||busy||ownerDirectory!=='ready'}>
      <legend>Owner Campaign (anggota aktif)</legend>
      <div className="mt-1 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
       {owners.map(member=><label key={member.email} className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-teal-50">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-teal-700" checked={form.owner_emails.includes(member.email)}
         onChange={e=>{const checked=e.target.checked;setForm(x=>({...x,owner_emails:checked?[...x.owner_emails,member.email]:x.owner_emails.filter(email=>email!==member.email)}));}}/>
        <span className="min-w-0 break-all font-normal">{member.email} <span className="text-slate-500">({member.role})</span></span>
       </label>)}
      </div>
      {ownerDirectory==='loading'?<span role="status" className="mt-1 block text-[11px] font-normal text-slate-500">Memuat daftar anggota aktif…</span>
       :ownerDirectory==='error'?<span role="alert" className="mt-1 block text-[11px] font-normal text-red-700">Daftar anggota gagal dimuat. Status Owner belum dapat diperiksa. Gunakan Refresh untuk mencoba kembali.</span>
       :owners.length===0?<span className="mt-1 block text-[11px] font-normal text-red-700">Tidak ada anggota aktif dengan role Marketing, Sales, atau Admin dalam daftar yang diterima.</span>
       :!ownerValid&&form.owner_emails.length>0?<span className="mt-1 block text-[11px] font-normal text-red-700">Sebagian Owner tidak tersedia dalam daftar anggota yang memenuhi syarat. Periksa pilihan di bawah.</span>
       :<span className="mt-1 block text-[11px] font-normal text-slate-500">{form.owner_emails.length} Owner dipilih. Pilih 1–20 anggota; dapat memilih lebih dari satu.</span>}
      {ownerDirectory==='ready'&&form.owner_emails.filter(email=>!owners.some(x=>x.email===email)).map(email=><label key={email} className="mt-2 flex items-center gap-2 break-all font-normal text-red-700"><input type="checkbox" checked onChange={()=>setForm(x=>({...x,owner_emails:x.owner_emails.filter(value=>value!==email)}))}/>{email} (tidak tersedia dalam daftar Owner yang memenuhi syarat; hapus pilihan)</label>)}
     </fieldset>}
     <label className="text-xs font-semibold text-slate-700">Channel
      <select className={input} disabled={!editable||busy} value={form.channel} onChange={e=>setForm(x=>({...x,channel:e.target.value}))}>
       {campaignChannels.map(x=><option value={x} key={x}>{x}</option>)}
      </select></label>
     <label className="text-xs font-semibold text-slate-700">Status
      <select className={input} disabled={!editable||busy} value={form.status} onChange={e=>setForm(x=>({...x,status:e.target.value}))}>
       {campaignStatuses.map(x=><option value={x} key={x}>{x}</option>)}
      </select></label>
    </div>
    {editable&&<label className="mt-3 block text-xs font-semibold text-slate-700">Catatan Campaign
     <textarea rows={4} disabled={!editable||busy} className={input+' resize-y'} value={form.notes} onChange={e=>setForm(x=>({...x,notes:e.target.value}))}/>
    </label>}
    <div className="mt-4 flex flex-wrap items-center gap-2">
     {editable&&<button type="button" disabled={busy||!form.name.trim()||!form.code.trim()||!ownerValid||['cancelled','completed'].includes(editing?.status||'')}
      onClick={()=>void submit()} className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-40">
       <CheckCircle2 size={16}/>{editing?'Simpan Revisi':'Daftarkan Campaign'}
      </button>}
     <button type="button" onClick={()=>{setNewMode(false);setEditing(null);}} className="rounded-lg border px-4 py-2.5 text-xs">Tutup</button>
    </div>
    {error&&<p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800">{error}</p>}
    {editing&&editable&&<p className="mt-3 text-xs text-slate-500">Budget tercatat: {money(editing.budget_idr||0)}. Revisi harus menggunakan versi terkini; tab lama ditolak server.</p>}
   </section>:<section className="flex min-h-60 items-center justify-center rounded-xl border bg-white p-5 text-center text-sm text-slate-500">Pilih Campaign untuk melihat efektivitas lead, atau buat campaign sebelum mendaftarkan lead baru.</section>}
  </div>
 </main>;
}


