import {randomUUID} from 'node:crypto';
import {NextResponse} from 'next/server';
import {getRuntimeEnv} from '@/lib/runtime-env';
import type {D1DB} from '@/lib/boq-auth';
import {readBoundedJSON,RequestBodyError} from '@/lib/bounded-json';
import {nativeRequestOriginAllowed} from '@/lib/native-session';
import {enroll,enrollmentDetails,loginBusiness,logoutBusiness} from '@/lib/business-iam';
import {SESSION_COOKIE} from '@/lib/business-iam-crypto';
import {ROLE_PREVIEW_COOKIE} from '@/lib/role-preview';
export const dynamic='force-dynamic';
const json=(b:unknown,status=200)=>NextResponse.json(b,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function POST(req:Request){
 if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business')return json({success:false},404);
 if(!nativeRequestOriginAllowed(req,process.env.RTICORE_PUBLIC_ORIGIN||''))return json({success:false},403);
 let stage='request';
 try{
 const body=await readBoundedJSON(req,2048);
 if(!['enrollment_details','enroll','logout','login'].includes(String(body.action)))return json({success:false},400);
 stage='runtime';
 const {RTICORE_DB:db}=await getRuntimeEnv<{RTICORE_DB:D1DB}>();
 stage=String(body.action);
 if(body.action==='enrollment_details'){const details=await enrollmentDetails(db,body.invite);return details?json({success:true,...details}):json({success:false,message:'Undangan tidak valid atau batas percobaan tercapai.'},401);}
 if(body.action==='enroll'){const ok=await enroll(db,body.invite,body.password,body.otp);return ok?json({success:true}):json({success:false,message:'Aktivasi gagal atau batas percobaan tercapai.'},401);}
 if(body.action==='logout'){await logoutBusiness(db,req);const res=json({success:true});res.cookies.set(SESSION_COOKIE,'',{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:0});res.cookies.delete(ROLE_PREVIEW_COOKIE);return res;}
 if(body.action!=='login')return json({success:false},400);
 const token=await loginBusiness(db,body.email,body.password,body.otp);
 if(!token)return json({success:false,message:'Login gagal atau batas percobaan tercapai.'},401);
 const res=json({success:true});res.cookies.set(SESSION_COOKIE,token,{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:28800});res.cookies.delete(ROLE_PREVIEW_COOKIE);return res;
 }catch(e){
 if(e instanceof RequestBodyError)return json({success:false,message:'Format permintaan tidak valid.'},e.status);
 const incidentId=randomUUID();
 // Never log request bodies, credentials, OTP, tokens, connection strings or raw exception messages.
 const code=typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'&&/^(?:[0-9A-Z]{5}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_OSSL_EVP_BAD_DECRYPT|ERR_CRYPTO_INVALID_AUTH_TAG)$/.test(e.code)?e.code:'UNCLASSIFIED';
 console.error('[native-iam] unavailable',{incidentId,stage,code});
 return json({success:false,message:'Layanan identitas belum siap. Referensi: '+incidentId},503);
 }
}
