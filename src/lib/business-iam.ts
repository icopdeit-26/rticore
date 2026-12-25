import type {D1DB} from './boq-auth';
import {trustedDevice} from './iam-device-trust';
import {base32,decryptSeed,hashPassword,newToken,readSessionCookie,tokenHash,totpStep,validEmail,validPassword,validToken,verifyPassword} from './business-iam-crypto';
type Credential={email:string;password_hash:string|null;totp_cipher:string};
const rateSQL='INSERT INTO rticore_iam_rate(bucket,window_id,attempts) VALUES(?,floor(extract(epoch from statement_timestamp())/CAST(? AS bigint))::bigint,1) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN rticore_iam_rate.window_id=excluded.window_id THEN rticore_iam_rate.attempts+1 ELSE 1 END,window_id=excluded.window_id WHERE rticore_iam_rate.window_id<excluded.window_id OR (rticore_iam_rate.window_id=excluded.window_id AND rticore_iam_rate.attempts<?) RETURNING attempts';
export const consumeRate=async(db:D1DB,bucket:string,window:number,limit:number)=>!!await db.prepare(rateSQL).bind(bucket,window,limit).first();
/** Bounded bucket count (65,536 per kind). 12-bit buckets made unrelated colleagues share a lockout. */
export const rateBucket=(kind:string,identity:string)=>kind+':'+tokenHash(identity).slice(0,4);
export type RatePool='login'|'enroll'|'known';
/**
 * PostgreSQL time across instances; delayed requests cannot reset a newer window.
 * The identity bucket is consumed first, so attempts already blocked for one identity do not
 * drain the shared ceiling. Ceilings are split: anonymous login traffic cannot stop invitation
 * enrollment, sign-in from known devices, or step-up of an administrator with a live session.
 */
export async function rateAllowed(db:D1DB,kind:string,identity:string,pool:RatePool='login',limit=5){
 if(!await consumeRate(db,rateBucket(kind,identity),900,limit))return false;
 return consumeRate(db,'global:'+pool,60,120);
}
const credentialSQL='SELECT c.email,c.password_hash,c.totp_cipher FROM rticore_iam_credentials c JOIN rticore_members m ON m.email=c.email AND m.active=1 ';
export async function enrollmentDetails(db:D1DB,token:unknown){
 if(!validToken(token))return null;
 if(!await rateAllowed(db,'invite',token,'enroll'))return null;
 const row=await db.prepare(credentialSQL+'WHERE c.invite_hash=? AND c.invite_expires>now() AND c.enrolled_at IS NULL').bind(tokenHash(token)).first<Credential>();
 if(!row)return null;
 return {email:row.email,seed:base32(decryptSeed(row.totp_cipher,row.email))};
}
/** Returns the activated account, or null. */
export async function enrollBusiness(db:D1DB,token:unknown,password:unknown,otp:unknown):Promise<string|null>{
 if(!validToken(token)||!validPassword(password)||!await rateAllowed(db,'enroll',token,'enroll'))return null;
 const row=await db.prepare(credentialSQL+'WHERE c.invite_hash=? AND c.invite_expires>now() AND c.enrolled_at IS NULL').bind(tokenHash(token)).first<Credential>();
 if(!row)return null;
 const step=totpStep(decryptSeed(row.totp_cipher,row.email),otp);if(step===null)return null;
 const hash=await hashPassword(password);
 const done=await db.prepare("WITH changed AS (UPDATE rticore_iam_credentials SET password_hash=?,last_totp_step=?,invite_hash=NULL,invite_expires=NULL,enrolled_at=now() WHERE email=? AND invite_hash=? AND invite_expires>now() AND enrolled_at IS NULL AND EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=rticore_iam_credentials.email AND m.active=1) RETURNING email) INSERT INTO rticore_iam_audit(email,action) SELECT email,'enrolled' FROM changed RETURNING email").bind(hash,step,row.email,tokenHash(token)).first();
 return done?row.email:null;
}
export const enroll=async(db:D1DB,token:unknown,password:unknown,otp:unknown)=>await enrollBusiness(db,token,password,otp)!==null;
export type LoginResult={status:'verified';token:string;email:string}|{status:'rejected'|'rate_limited'};
const rejected:LoginResult={status:'rejected'};
export async function loginBusinessResult(db:D1DB,emailInput:unknown,password:unknown,otp:unknown,cookieHeader:string|null=null):Promise<LoginResult>{
 if(typeof emailInput!=='string'||!validPassword(password))return rejected;
 const email=emailInput.trim().toLowerCase();if(!validEmail(email))return rejected;
 // A known device has its own small budget; a stolen marker still faces a limit plus password and TOTP.
 const device=trustedDevice(cookieHeader,email);
 if(!(device?await rateAllowed(db,'login-device',email+':'+device,'known',10):await rateAllowed(db,'login',email)))return {status:'rate_limited'};
 const row=await db.prepare(credentialSQL+'WHERE c.email=? AND c.enrolled_at IS NOT NULL').bind(email).first<Credential>();
 const verified=await verifyPassword(password,row?.password_hash||null);
 if(!row||!verified)return rejected;
 const step=totpStep(decryptSeed(row.totp_cipher,email),otp);if(step===null)return rejected;
 const token=newToken();
 const result=await db.prepare("WITH changed AS (UPDATE rticore_iam_credentials SET last_totp_step=? WHERE email=? AND last_totp_step<? AND password_hash=? AND totp_cipher=? AND enrolled_at IS NOT NULL AND EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=rticore_iam_credentials.email AND m.active=1) RETURNING email), inserted AS (INSERT INTO rticore_iam_sessions(token_hash,email,expires_at) SELECT ?,email,now()+interval '8 hours' FROM changed RETURNING email) INSERT INTO rticore_iam_audit(email,action) SELECT email,'login' FROM inserted RETURNING email").bind(step,email,step,row.password_hash,row.totp_cipher,tokenHash(token)).first();
 return result?{status:'verified',token,email}:rejected;
}
export async function loginBusiness(db:D1DB,emailInput:unknown,password:unknown,otp:unknown,cookieHeader:string|null=null){
 const result=await loginBusinessResult(db,emailInput,password,otp,cookieHeader);
 return result.status==='verified'?result.token:null;
}
export async function verifyBusinessSession(db:D1DB,request:Request){
 const t=readSessionCookie(request.headers.get('cookie'));if(!t)return null;
 const row=await db.prepare("UPDATE rticore_iam_sessions s SET last_seen=now() FROM rticore_members m WHERE s.token_hash=? AND m.email=s.email AND m.active=1 AND s.expires_at>now() AND s.last_seen>now()-interval '30 minutes' RETURNING s.email").bind(tokenHash(t)).first<{email:string}>();
 return row?.email||null;
}
export async function logoutBusiness(db:D1DB,request:Request){
 const t=readSessionCookie(request.headers.get('cookie'));if(!t)return;
 await db.prepare("WITH deleted AS (DELETE FROM rticore_iam_sessions WHERE token_hash=? RETURNING email) INSERT INTO rticore_iam_audit(email,action) SELECT email,'logout' FROM deleted").bind(tokenHash(t)).run();
}
