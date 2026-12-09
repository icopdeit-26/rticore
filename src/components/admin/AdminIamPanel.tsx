'use client';
import {PasswordVisibilityInput} from '@/components/auth/PasswordVisibilityInput';
import {useRef,useState} from 'react';
type Action='invite'|'cancel'|'sessions'|'reset';
const labels:Record<Action,string>={invite:'Buat / perbarui token undangan',cancel:'Cabut undangan',sessions:'Cabut sesi pengguna',reset:'Reset password & MFA'};
const statusLabel:Record<string,string>={none:'Belum aktivasi',pending:'Undangan aktif',expired:'Undangan kedaluwarsa',enrolled:'MFA terdaftar'};
export default function AdminIamPanel({email,role,active,status,expiresAt,onChange}:{email:string;role:string;active:boolean;status?:string;expiresAt?:string;onChange:()=>Promise<void>}){
 const [action,setAction]=useState<Action|null>(null),[password,setPassword]=useState(''),[otp,setOtp]=useState(''),[token,setToken]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const submitting=useRef(false);
 const [failed,setFailed]=useState(false);
 const [sendEmail,setSendEmail]=useState(false),[recipientConfirmed,setRecipientConfirmed]=useState(false);
 const choose=(a:Action)=>{setFailed(false);setAction(a);setSendEmail(false);setRecipientConfirmed(false);setToken('');setMessage('');setPassword('');setOtp('');};
 async function submit(){
  if(!action||submitting.current||!password||!/^\d{6}$/.test(otp)||(sendEmail&&!recipientConfirmed))return;
  submitting.current=true;setBusy(true);setFailed(false);setMessage('');setToken('');
  try{
   const r=await fetch('/api/boq/iam',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,action,password,otp,delivery:sendEmail?'email':'manual',recipient_confirmed:recipientConfirmed})}),j=await r.json();
   if(!r.ok||!j.success)throw Error(j.message||'Operasi gagal');
   setToken(typeof j.token==='string'?j.token:'');setAction(null);setMessage(j.delivery==='accepted'?'Undangan diterima layanan email. Penerimaan inbox belum terkonfirmasi.':j.delivery==='unconfirmed'?'Pengiriman email belum terkonfirmasi. Token telah dibuat; gunakan kanal privat bila diperlukan.':j.token?'Token hanya ditampilkan sekarang. Berlaku 30 menit; sampaikan secara privat setelah identitas penerima diverifikasi.':'Operasi berhasil.');await onChange();
  }catch(e){setFailed(true);setMessage(e instanceof Error?e.message:'Operasi gagal');}finally{setPassword('');setOtp('');submitting.current=false;setBusy(false);}
 }
 if(!status)return null;
 const btn='rounded-lg border border-[#b29650] px-3 py-2 font-semibold text-[#75591d] disabled:opacity-50';
 return <section className="w-full space-y-2 rounded-xl border border-[#e3d5ad] bg-white p-3" aria-label={'Native IAM '+email}>
  <p className="font-semibold text-[#75591d]">{statusLabel[status]||status}</p>
  {status==='pending'&&expiresAt&&<p>Kedaluwarsa: {new Date(expiresAt).toLocaleString('id-ID')}</p>}
  <div className="flex flex-wrap gap-2">
   {active&&status!=='enrolled'&&<button type="button" className={btn} disabled={busy} onClick={()=>choose('invite')}>{labels.invite}</button>}
   {['pending','expired'].includes(status)&&<button type="button" className={btn} disabled={busy} onClick={()=>choose('cancel')}>{labels.cancel}</button>}
   {status==='enrolled'&&role!=='admin'&&<><button type="button" className={btn} disabled={busy} onClick={()=>choose('sessions')}>{labels.sessions}</button><button type="button" className={btn} disabled={busy} onClick={()=>choose('reset')}>{labels.reset}</button></>}
  </div>
  {action&&<form onSubmit={e=>{e.preventDefault();void submit();}} className="min-w-0 space-y-3 rounded-lg border p-3" aria-label="Verifikasi administrator">
   <p className="break-all font-semibold">{labels[action]} — {email}</p>
   {action==='invite'&&<div className="space-y-2 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={sendEmail} disabled={busy} onChange={e=>{setSendEmail(e.target.checked);setRecipientConfirmed(false);}}/> Kirim undangan aktivasi melalui email (jika layanan tersedia)</label>{sendEmail&&<label className="flex items-center gap-2"><input type="checkbox" checked={recipientConfirmed} disabled={busy} onChange={e=>setRecipientConfirmed(e.target.checked)}/> Saya telah memverifikasi identitas dan alamat email penerima.</label>}</div>}
   {action==='reset'&&<p>Reset mencabut kredensial dan seluruh sesi. Pengguna harus diundang kembali.</p>}
   <label className="block">Password administrator yang sedang login<PasswordVisibilityInput key={action} className="block min-h-11 w-full rounded border p-2" disabled={busy} autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/></label>
   <label className="block">Kode baru dari aplikasi autentikator administrator<input className="block min-h-11 w-full rounded border p-2 text-base tabular-nums" inputMode="numeric" autoComplete="one-time-code" required disabled={busy} pattern="[0-9]{6}" maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/><span className="block text-xs text-slate-600">Buka autentikator untuk akun administrator yang sedang login, bukan email atau SMS. Kode berganti setiap 30 detik. Kode yang sudah dipakai tidak dapat digunakan ulang, termasuk saat login. Aktifkan tanggal dan waktu otomatis pada ponsel.</span></label>
   <button type="submit" className="min-h-11 rounded-lg bg-[#8b6d2d] px-4 py-2 text-white disabled:opacity-50" disabled={busy||!password||!/^\d{6}$/.test(otp)||(sendEmail&&!recipientConfirmed)}>{busy?'Memproses…':'Konfirmasi'}</button> <button type="button" disabled={busy} className={btn} onClick={()=>{setAction(null);setPassword('');setOtp('');setMessage('');setFailed(false);}}>Batal</button>
  </form>}
  {message&&<p role={failed?'alert':'status'} className={failed?'break-words rounded-lg border border-red-200 bg-red-50 p-3 text-red-800':'break-words rounded-lg bg-slate-50 p-3 text-slate-700'}>{message}</p>}
  {token&&<div className="space-y-2"><input aria-label="Token undangan sekali pakai" className="w-full rounded border p-2 font-mono" readOnly value={token}/><button type="button" className={btn} onClick={()=>void navigator.clipboard.writeText(token).then(()=>setMessage('Token disalin. Sampaikan hanya melalui kanal privat.')).catch(()=>setMessage('Salin token secara manual.'))}>Salin Token</button> <button type="button" className={btn} onClick={()=>setToken('')}>Sembunyikan token</button></div>}
 </section>;
}
