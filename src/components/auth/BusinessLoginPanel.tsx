'use client';
import {PasswordVisibilityInput} from '@/components/auth/PasswordVisibilityInput';
import {AuthenticatorQr} from '@/components/auth/AuthenticatorQr';
import {AccountRecoveryPanel} from '@/components/auth/AccountRecoveryPanel';
import {RecoveryCodes} from '@/components/auth/RecoveryCodes';
import {useRef,useState,type FormEvent} from 'react';
export function BusinessLoginPanel({recovery=false}:{recovery?:boolean}){
 const [mode,setMode]=useState<'login'|'invite'|'enroll'>('login'),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[otp,setOtp]=useState(''),[invite,setInvite]=useState(''),[seed,setSeed]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[recovering,setRecovering]=useState(false),[codes,setCodes]=useState<string[]>([]);
 const inFlight=useRef(false);
 async function submit(e:FormEvent){e.preventDefault();if(inFlight.current)return;inFlight.current=true;setBusy(true);setNotice('');
 const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),20000);
 try{
 const action=mode==='login'?'login':mode==='invite'?'enrollment_details':'enroll';
 const payload=action==='login'?{action,email,password,otp}:action==='enroll'?{action,invite,password,otp}:{action,invite};
 const res=await fetch('/api/business-auth',{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
 if(!(res.headers.get('content-type')||'').includes('application/json'))throw Error('Respons layanan identitas tidak tersedia. Silakan coba lagi.');
 const b=await res.json();if(!res.ok||!b.success)throw Error(b.message||'Permintaan tidak berhasil.');
 if(mode==='invite'){setSeed(b.seed);setEmail(b.email);setMode('enroll');}
 else if(mode==='enroll'){setMode('login');setInvite('');setSeed('');setPassword('');setOtp('');setNotice('Aktivasi berhasil. Tunggu kode autentikator berikutnya, lalu masuk.');if(Array.isArray(b.recoveryCodes))setCodes(b.recoveryCodes);}
 else{setPassword('');setOtp('');window.location.replace('/');}
 }catch(e){setNotice(controller.signal.aborted?'Waktu tunggu layanan habis. Periksa status sesi sebelum mencoba lagi dengan kode MFA baru.':e instanceof Error?e.message:'Layanan belum tersedia.');}finally{clearTimeout(timeout);inFlight.current=false;setBusy(false);}
 }
 const input='mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm';
 if(codes.length)return <RecoveryCodes codes={codes} doneLabel="Lanjut ke login" onDone={()=>setCodes([])}/>;
 if(recovering)return <AccountRecoveryPanel onExit={message=>{setRecovering(false);setNotice(message);}}/>;
 return <form onSubmit={submit} aria-busy={busy} className="mt-5 space-y-3">
 {mode==='login'?<label className="block text-xs font-semibold">Email perusahaan<input className={input} type="email" autoComplete="username" placeholder="nama@perusahaan.id" required value={email} maxLength={254} onChange={e=>setEmail(e.target.value)}/></label>:mode==='invite'?<label className="block text-xs font-semibold">Token undangan administrator<input className={input} type="password" autoComplete="off" required value={invite} onChange={e=>setInvite(e.target.value)}/></label>:<div className="rounded-lg bg-amber-50 p-3 text-xs"><p className="font-semibold">Aktivasi autentikator untuk {email}</p><p>Pindai QR code berikut dengan Google Authenticator, Microsoft Authenticator, atau aplikasi TOTP lain. Jangan bagikan atau memotret layar ini.</p><AuthenticatorQr email={email} seed={seed}/><p>Tidak dapat memindai? Tambahkan akun berbasis waktu (TOTP), 6 digit, 30 detik, SHA-1, lalu masukkan kunci berikut secara manual.</p><code className="break-all select-all">{seed}</code></div>}
 {mode!=='invite'&&<><label className="block text-xs font-semibold">Password<PasswordVisibilityInput key={mode} className={input} disabled={busy} placeholder="Password akun Anda" autoComplete={mode==='enroll'?'new-password':'current-password'} required minLength={14} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label><label className="block text-xs font-semibold">Kode 2FA / aplikasi autentikator (6 digit)<input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" required maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/><span className="mt-1 block text-xs font-normal leading-5 text-slate-600">Buka aplikasi Google Authenticator, Microsoft Authenticator, atau autentikator yang sudah terhubung ke RTICORE. Kode berubah setiap 30 detik; tidak dikirim melalui email atau SMS.</span></label></>}
 <button type="submit" disabled={busy} className="min-h-12 w-full rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">{busy?'Memproses…':mode==='login'?'Masuk dengan MFA':mode==='invite'?'Verifikasi undangan':'Aktifkan MFA'}</button>
 <button type="button" disabled={busy} className="text-xs font-semibold text-teal-700" onClick={()=>{setMode(mode==='login'?'invite':'login');setInvite('');setSeed('');setPassword('');setOtp('');setNotice('');}}>{mode==='login'?'Aktivasi akun pertama kali':'Kembali ke login'}</button>
 {mode==='login'&&<p className="text-xs leading-5 text-slate-600">Kode tidak muncul? Aktifkan tanggal dan waktu otomatis pada perangkat. Jika perangkat autentikator hilang atau akun belum terhubung, hubungi administrator untuk pemulihan resmi. Jangan bagikan kode atau kunci autentikator.</p>}
 {mode==='login'&&recovery&&<button type="button" disabled={busy} className="min-h-11 text-xs font-semibold text-teal-700" onClick={()=>{setRecovering(true);setPassword('');setOtp('');setNotice('');}}>Lupa password atau kehilangan autentikator?</button>}
 {busy&&<p role="status" className="text-xs text-slate-600">Memverifikasi identitas dan kode MFA…</p>}
 {notice&&<p role="alert" className="text-xs text-slate-700">{notice}</p>}
 </form>;
}
