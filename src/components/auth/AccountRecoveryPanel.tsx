'use client';
import {useRef,useState,type FormEvent} from 'react';
import {AuthenticatorQr} from '@/components/auth/AuthenticatorQr';
import {PasswordVisibilityInput} from '@/components/auth/PasswordVisibilityInput';
import {callBusinessAuth} from '@/lib/business-auth-client';

type Mode='choose'|'password'|'authenticator'|'confirm';
export function AccountRecoveryPanel({onExit}:{onExit:(notice:string)=>void}){
 const [mode,setMode]=useState<Mode>('choose'),[email,setEmail]=useState(''),[code,setCode]=useState(''),[password,setPassword]=useState(''),[repeat,setRepeat]=useState(''),[otp,setOtp]=useState(''),[seed,setSeed]=useState(''),[ticket,setTicket]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const inFlight=useRef(false);
 function open(next:Mode){setMode(next);setPassword('');setRepeat('');setOtp('');setSeed('');setTicket('');setNotice('');}
 async function submit(e:FormEvent){
  e.preventDefault();if(inFlight.current)return;
  if(mode==='password'&&password!==repeat){setNotice('Kedua password baru belum sama.');return;}
  inFlight.current=true;setBusy(true);setNotice('');
  try{
   if(mode==='password'){await callBusinessAuth({action:'recover_password',email,code,otp,password});onExit('Password diganti dan semua sesi lama diakhiri. Tunggu kode autentikator berikutnya, lalu masuk.');return;}
   if(mode==='authenticator'){const b=await callBusinessAuth({action:'recover_mfa_start',email,code,password});setSeed(String(b.seed));setTicket(String(b.ticket));setEmail(String(b.email));setPassword('');setOtp('');setMode('confirm');return;}
   await callBusinessAuth({action:'recover_mfa_finish',ticket,otp});onExit('Autentikator baru aktif dan semua sesi lama diakhiri. Tunggu kode berikutnya, lalu masuk.');
  }catch(e){setNotice(e instanceof Error?e.message:'Layanan belum tersedia.');}finally{inFlight.current=false;setBusy(false);}
 }
 const input='mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm',label='block text-xs font-semibold';
 const option='min-h-14 w-full rounded-xl border border-slate-300 px-4 py-3 text-left text-sm font-semibold text-slate-800 hover:border-teal-700';
 const back=<button type="button" disabled={busy} className="text-xs font-semibold text-teal-700" onClick={()=>mode==='choose'?onExit(''):open('choose')}>{mode==='choose'?'Kembali ke login':'Kembali'}</button>;
 if(mode==='choose')return <section aria-label="Pemulihan akun" className="mt-5 space-y-3">
  <h2 className="text-base font-bold">Pulihkan akses akun</h2>
  <p className="text-xs leading-5 text-slate-600">Siapkan salah satu kode pemulihan yang Anda simpan saat aktivasi. Apa yang Anda butuhkan?</p>
  <button type="button" className={option} onClick={()=>open('password')}>Saya lupa password<span className="mt-1 block text-xs font-normal text-slate-600">Autentikator masih ada</span></button>
  <button type="button" className={option} onClick={()=>open('authenticator')}>Autentikator saya hilang atau diganti<span className="mt-1 block text-xs font-normal text-slate-600">Password masih ingat</span></button>
  <p className="text-xs leading-5 text-slate-600">Tidak punya kode pemulihan, atau kehilangan keduanya? Hubungi administrator RTICORE.</p>
  {back}
 </section>;
 return <form onSubmit={submit} aria-busy={busy} aria-label="Pemulihan akun" className="mt-5 space-y-3">
  <h2 className="text-base font-bold">{mode==='password'?'Buat password baru':mode==='authenticator'?'Ganti autentikator':'Hubungkan autentikator baru'}</h2>
  {mode!=='confirm'&&<>
   <label className={label}>Email perusahaan<input className={input} type="email" autoComplete="username" placeholder="nama@perusahaan.id" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></label>
   <label className={label}>Kode pemulihan<input className={input+' font-mono uppercase'} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" required minLength={16} maxLength={24} value={code} onChange={e=>setCode(e.target.value)}/></label>
  </>}
  {mode==='authenticator'&&<label className={label}>Password saat ini<PasswordVisibilityInput key="current" className={input} disabled={busy} autoComplete="current-password" required minLength={14} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>}
  {mode==='confirm'&&<div className="rounded-lg bg-amber-50 p-3 text-xs"><p className="font-semibold">Autentikator baru untuk {email}</p><p>Pindai QR code ini dalam 10 menit. Hapus entri RTICORE yang lama dari ponsel Anda setelah selesai. Jangan bagikan atau memotret layar ini.</p><AuthenticatorQr email={email} seed={seed}/><p>Tidak dapat memindai? Masukkan kunci ini secara manual (TOTP, 6 digit, 30 detik, SHA-1).</p><code className="break-all select-all">{seed}</code></div>}
  {mode!=='authenticator'&&<label className={label}>{mode==='confirm'?'Kode dari autentikator baru (6 digit)':'Kode autentikator (6 digit)'}<input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" required maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/></label>}
  {mode==='password'&&<>
   <label className={label}>Password baru (minimal 14 karakter)<PasswordVisibilityInput key="new" className={input} disabled={busy} autoComplete="new-password" required minLength={14} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>
   <label className={label}>Ulangi password baru<PasswordVisibilityInput key="repeat" className={input} disabled={busy} autoComplete="new-password" required minLength={14} maxLength={128} value={repeat} onChange={e=>setRepeat(e.target.value)}/></label>
  </>}
  <button type="submit" disabled={busy} className="min-h-12 w-full rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">{busy?'Memproses…':mode==='password'?'Ganti password':mode==='authenticator'?'Lanjutkan':'Aktifkan autentikator baru'}</button>
  {notice&&<p role="alert" className="text-xs text-slate-700">{notice}</p>}
  {back}
 </form>;
}
