import {NextResponse} from 'next/server';
import {authorizeBoQ,privateHeaders} from '@/lib/boq-auth';
import {nativeRequestOriginAllowed} from '@/lib/native-session';
import {readBoundedJSON,RequestBodyError} from '@/lib/bounded-json';
import {validEmail} from '@/lib/business-iam-crypto';
import {recordIamSecurityEvent} from '@/lib/iam-security-log';
import {adminIamActions,adminIamStatus,adminIamStepUpResult,adminIamMutation,type AdminIamAction} from '@/lib/admin-business-iam';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const out=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:privateHeaders});
const enabled=()=>process.env.RTICORE_RUNTIME==='hostinger'&&process.env.RTICORE_AUTH_MODE==='business';
export async function GET(req:Request){
 const a=await authorizeBoQ(req);if(!a.ok)return a.response;
 if(a.identity.role!=='admin'||a.identity.rolePreview)return out({success:false,message:'Admin diperlukan'},403);
 if(!enabled())return out({success:false,message:'Native Business IAM tidak aktif'},503);
 try{
  if(new URL(req.url).searchParams.get('diagnostics')==='1'){
   const {inviteMailReadiness}=await import('@/lib/iam-invite-mail');
   return out({success:true,feature:'iam-invite-email',mail:inviteMailReadiness()});
  }
  return out({success:true,users:await adminIamStatus(a.identity.db)});
 }catch{return out({success:false,message:'Status IAM tidak tersedia'},503);}
}
export async function POST(req:Request){
 const a=await authorizeBoQ(req);if(!a.ok)return a.response;
 const i=a.identity;
 if(i.role!=='admin'||i.rolePreview)return out({success:false,message:'Admin diperlukan'},403);
 if(!enabled())return out({success:false,message:'Native Business IAM tidak aktif'},503);
 if(!nativeRequestOriginAllowed(req,process.env.RTICORE_PUBLIC_ORIGIN||''))return out({success:false,message:'Origin ditolak'},403);
 let p:Record<string,unknown>;try{p=await readBoundedJSON(req,2000);}catch(e){return out({success:false,message:'Permintaan tidak valid'},e instanceof RequestBodyError?e.status:400);}
 const email=typeof p.email==='string'?p.email.trim().toLowerCase():'',action=p.action as AdminIamAction;
 if(!validEmail(email)||email===i.email||!adminIamActions.includes(action))return out({success:false,message:'Target atau tindakan tidak valid; akun sendiri tidak diizinkan'},422);
 const emailDelivery=p.delivery==='email';
 if(p.delivery!==undefined&&p.delivery!=='manual'&&p.delivery!=='email')return out({success:false,message:'Metode undangan tidak valid'},422);
 if(emailDelivery&&(action!=='invite'||p.recipient_confirmed!==true))return out({success:false,message:'Verifikasi identitas penerima terlebih dahulu'},422);
 try{
  const mail=emailDelivery?await import('@/lib/iam-invite-mail'):null;
  const config=mail?.inviteMailConfig();
  if(emailDelivery&&!config)return out({success:false,message:'Pengiriman email undangan belum dikonfigurasi. Pilih metode manual.'},503);
  const verification=await adminIamStepUpResult(i.db,i.email,p.password,p.otp);
  if(verification!=='verified')recordIamSecurityEvent(verification==='rate_limited'?'admin_step_up_rate_limited':'admin_step_up_rejected',i.email);
  if(verification==='rate_limited')return out({success:false,code:'IAM_RATE_LIMITED',message:'Batas verifikasi tercapai. Tunggu hingga 15 menit sebelum mencoba lagi.'},429);
  if(verification==='invalid_credentials')return out({success:false,code:'IAM_INVALID_CREDENTIALS',message:'Verifikasi administrator gagal. Periksa password akun yang sedang login dan format OTP enam digit.'},403);
  if(verification==='invalid_otp')return out({success:false,code:'IAM_INVALID_OTP',message:'Kode autentikator tidak cocok atau kedaluwarsa. Aktifkan tanggal dan waktu otomatis pada ponsel, lalu gunakan kode RTICORE yang baru.'},403);
  if(verification!=='verified')return out({success:false,code:'IAM_STALE_OTP',message:'Kode mungkin sudah digunakan saat login atau konfirmasi sebelumnya, atau kredensial berubah. Tunggu kode baru (30 detik) dan coba lagi; jika tetap gagal, periksa sesi administrator.'},403);
  const changed=await adminIamMutation(i.db,req,i.email,email,action);
  if(!changed)return out({success:false,message:'Tidak ada perubahan. Periksa status akun dan kebijakan pemulihan administrator.'},409);
  if(mail&&config&&changed.token){
   const delivery=await mail.deliverInvitation(config,email,changed.token);
   if(delivery==='accepted')return out({success:true,delivery:'accepted',expiresIn:1800});
   // The token is already committed; do not misreport mutation failure or automatically reissue.
   return out({success:true,delivery:'unconfirmed',token:changed.token,expiresIn:1800});
  }
  return out({success:true,...(changed.token?{token:changed.token,expiresIn:1800}:{})});
 }catch{return out({success:false,message:'Operasi IAM tidak dapat diselesaikan'},503);}
}
