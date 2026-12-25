import {randomUUID} from 'node:crypto';
import {NextResponse} from 'next/server';
import {getRuntimeEnv} from '@/lib/runtime-env';
import type {D1DB} from '@/lib/boq-auth';
import {readBoundedJSON,RequestBodyError} from '@/lib/bounded-json';
import {nativeRequestOriginAllowed} from '@/lib/native-session';
import {enrollBusiness,enrollmentDetails,loginBusinessResult,logoutBusiness} from '@/lib/business-iam';
import {DEVICE_COOKIE,DEVICE_TTL_SECONDS,issueDeviceMarker} from '@/lib/iam-device-trust';
import {finishAuthenticatorRecovery,issueInitialRecoveryCodes,recoverPassword,recoveryEnabled,recoveryStatus,replaceRecoveryCodes,startAuthenticatorRecovery,type RecoveryFailure} from '@/lib/iam-recovery';
import {recordIamSecurityEvent} from '@/lib/iam-security-log';
import {SESSION_COOKIE} from '@/lib/business-iam-crypto';
import {ROLE_PREVIEW_COOKIE} from '@/lib/role-preview';
export const dynamic='force-dynamic';
const json=(b:unknown,status=200)=>NextResponse.json(b,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const recoveryActions=['recovery_status','recovery_codes','recover_password','recover_mfa_start','recover_mfa_finish'];
const clearSession=(res:NextResponse)=>{res.cookies.set(SESSION_COOKIE,'',{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:0});res.cookies.delete(ROLE_PREVIEW_COOKIE);return res;};
async function recovery(db:D1DB,req:Request,body:Record<string,unknown>){
 if(body.action==='recovery_status'){const status=await recoveryStatus(db,req);return status?json({success:true,...status}):json({success:false,message:'Login dan MFA diperlukan.'},401);}
 const failed=(result:RecoveryFailure,message:string)=>{
  recordIamSecurityEvent(result.status==='rate_limited'?'recovery_rate_limited':'recovery_rejected',typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):String(body.action));
  return json({success:false,message},401);
 };
 if(body.action==='recovery_codes'){const result=await replaceRecoveryCodes(db,req,body.password,body.otp);return result.status==='issued'?json({success:true,codes:result.codes}):failed(result,'Verifikasi gagal atau batas percobaan tercapai. Gunakan kode autentikator yang baru.');}
 // One answer for unknown accounts, wrong codes, wrong factors and throttling.
 const refusal='Pemulihan gagal atau batas percobaan tercapai. Periksa kembali data Anda, atau hubungi administrator.';
 if(body.action==='recover_mfa_start'){const result=await startAuthenticatorRecovery(db,body.email,body.code,body.password);return result.status==='started'?json({success:true,email:result.email,seed:result.seed,ticket:result.ticket}):failed(result,refusal);}
 const result=body.action==='recover_password'?await recoverPassword(db,body.email,body.code,body.otp,body.password):await finishAuthenticatorRecovery(db,body.ticket,body.otp);
 return result.status==='recovered'?clearSession(json({success:true})):failed(result,refusal);
}
export async function POST(req:Request){
 if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business')return json({success:false},404);
 if(!nativeRequestOriginAllowed(req,process.env.RTICORE_PUBLIC_ORIGIN||''))return json({success:false},403);
 let stage='request';
 try{
 const body=await readBoundedJSON(req,2048);
 if(!['enrollment_details','enroll','logout','login',...recoveryActions].includes(String(body.action)))return json({success:false},400);
 const recoverable=recoveryEnabled();
 if(recoveryActions.includes(String(body.action))&&!recoverable)return json({success:false,message:'Pemulihan mandiri belum diaktifkan. Hubungi administrator.'},404);
 stage='runtime';
 const {RTICORE_DB:db}=await getRuntimeEnv<{RTICORE_DB:D1DB}>();
 stage=String(body.action);
 if(body.action==='enrollment_details'){const details=await enrollmentDetails(db,body.invite);return details?json({success:true,...details}):json({success:false,message:'Undangan tidak valid atau batas percobaan tercapai.'},401);}
 if(recoveryActions.includes(stage))return await recovery(db,req,body);
 if(body.action==='enroll'){
  const email=await enrollBusiness(db,body.invite,body.password,body.otp);
  if(!email){recordIamSecurityEvent('enroll_rejected','enrollment');return json({success:false,message:'Aktivasi gagal atau batas percobaan tercapai.'},401);}
  // The account is already active: a problem with the codes must not look like a failed activation.
  const recoveryCodes=recoverable?await issueInitialRecoveryCodes(db,email).catch(()=>{console.error('[native-iam] recovery codes unavailable after activation');return null;}):null;
  return json({success:true,...(recoveryCodes?{recoveryCodes}:{})});
 }
 if(body.action==='logout'){await logoutBusiness(db,req);return clearSession(json({success:true}));}
 if(body.action!=='login')return json({success:false},400);
 const result=await loginBusinessResult(db,body.email,body.password,body.otp,req.headers.get('cookie'));
 // The public answer stays identical for unknown accounts, wrong factors and throttling.
 if(result.status!=='verified'){recordIamSecurityEvent(result.status==='rate_limited'?'login_rate_limited':'login_rejected',typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'invalid');return json({success:false,message:'Login gagal atau batas percobaan tercapai.'},401);}
 const res=json({success:true});res.cookies.set(DEVICE_COOKIE,issueDeviceMarker(result.email),{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:DEVICE_TTL_SECONDS});res.cookies.set(SESSION_COOKIE,result.token,{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:28800});res.cookies.delete(ROLE_PREVIEW_COOKIE);return res;
 }catch(e){
 if(e instanceof RequestBodyError)return json({success:false,message:'Format permintaan tidak valid.'},e.status);
 const incidentId=randomUUID();
 // Never log request bodies, credentials, OTP, tokens, connection strings or raw exception messages.
 const code=typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'&&/^(?:[0-9A-Z]{5}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_OSSL_EVP_BAD_DECRYPT|ERR_CRYPTO_INVALID_AUTH_TAG)$/.test(e.code)?e.code:'UNCLASSIFIED';
 console.error('[native-iam] unavailable',{incidentId,stage,code});
 return json({success:false,message:'Layanan identitas belum siap. Referensi: '+incidentId},503);
 }
}
