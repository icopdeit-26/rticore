'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {PasswordVisibilityInput} from '@/components/auth/PasswordVisibilityInput';
import {RecoveryCodes} from '@/components/auth/RecoveryCodes';
import {callBusinessAuth} from '@/lib/business-auth-client';

export function AccountSecurity({email,enabled}:{email:string;enabled:boolean}){
 const [remaining,setRemaining]=useState<number|null>(null),[attempt,setAttempt]=useState(0),[password,setPassword]=useState(''),[otp,setOtp]=useState(''),[codes,setCodes]=useState<string[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const inFlight=useRef(false);
 useEffect(()=>{if(!enabled)return;let current=true;callBusinessAuth({action:'recovery_status'}).then(b=>{if(current)setRemaining(Number(b.remaining));}).catch(e=>{if(current)setNotice(e instanceof Error?e.message:'Status belum tersedia.');});return ()=>{current=false;};},[enabled,attempt]);
 async function submit(e:FormEvent){
  e.preventDefault();if(inFlight.current)return;inFlight.current=true;setBusy(true);setNotice('');
  try{const b=await callBusinessAuth({action:'recovery_codes',password,otp});setCodes(b.codes as string[]);setPassword('');setOtp('');}
  catch(e){setNotice(e instanceof Error?e.message:'Layanan belum tersedia.');}finally{inFlight.current=false;setBusy(false);}
 }
 const input='mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm';
 return <div className="mx-auto max-w-xl space-y-4">
  <header><h1 className="text-xl font-bold">Keamanan akun</h1><p className="mt-1 break-all text-sm text-slate-600">{email}</p></header>
  <section aria-label="Pemulihan akun" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
   {!enabled?<><h2 className="text-base font-bold">Kode pemulihan</h2><p className="mt-2 text-sm text-slate-600">Pemulihan mandiri belum diaktifkan. Bila lupa password atau kehilangan autentikator, hubungi administrator RTICORE.</p></>
   :codes.length?<RecoveryCodes codes={codes} doneLabel="Selesai" onDone={()=>{setCodes([]);setNotice('Kode pemulihan baru sudah aktif. Kode yang lama tidak berlaku lagi.');setAttempt(n=>n+1);}}/>
   :<form onSubmit={submit} aria-busy={busy} className="space-y-3">
    <h2 className="text-base font-bold">Kode pemulihan</h2>
    <p role="status" className={'rounded-lg p-3 text-sm '+(remaining!==null&&remaining<3?'bg-amber-50 text-amber-900':'bg-slate-100 text-slate-700')}>{remaining===null?'Memeriksa kode pemulihan…':remaining===0?'Anda belum memiliki kode pemulihan. Buat sekarang agar akun dapat dipulihkan tanpa administrator.':`Tersisa ${remaining} kode yang belum dipakai.`}</p>
    <p className="text-xs leading-5 text-slate-600">Membuat kode baru membatalkan semua kode lama. Masukkan password dan kode autentikator untuk melanjutkan.</p>
    <label className="block text-xs font-semibold">Password saat ini<PasswordVisibilityInput className={input} disabled={busy} autoComplete="current-password" required minLength={14} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>
    <label className="block text-xs font-semibold">Kode autentikator (6 digit)<input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" required maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/></label>
    <button type="submit" disabled={busy} className="min-h-12 w-full rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">{busy?'Memproses…':'Buat kode pemulihan baru'}</button>
   </form>}
   {notice&&!codes.length&&<p role="alert" className="mt-3 text-sm text-slate-700">{notice}</p>}
  </section>
 </div>;
}
