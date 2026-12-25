import {randomBytes,randomUUID} from 'node:crypto';
import type {D1DB} from './boq-auth';
import {rateAllowed} from './business-iam';
import {decryptSeed,encryptSeed,newToken,tokenHash,totpStep,validPassword,verifyPassword,readSessionCookie} from './business-iam-crypto';
import {TENANT} from './sales-workflow';

export const adminIamActions=['invite','cancel','sessions','reset'] as const;
export type AdminIamAction=typeof adminIamActions[number];
export type AdminIamStepUpResult='verified'|'invalid_credentials'|'invalid_otp'|'stale_otp_or_credentials'|'rate_limited';
export async function adminIamStepUpResult(db:D1DB,actor:string,password:unknown,otp:unknown):Promise<AdminIamStepUpResult>{
 if(!validPassword(password)||typeof otp!=='string'||!/^\d{6}$/.test(otp))return 'invalid_credentials';
 if(!await rateAllowed(db,'admin-iam',actor,'known'))return 'rate_limited';
 const c=await db.prepare("SELECT c.password_hash,c.totp_cipher FROM rticore_iam_credentials c JOIN rticore_members m ON m.email=c.email WHERE c.email=? AND c.enrolled_at IS NOT NULL AND m.active=1 AND m.role='admin'").bind(actor).first<{password_hash:string;totp_cipher:string}>();
 if(!c||!await verifyPassword(password,c.password_hash))return 'invalid_credentials';
 // Only a verified administrator password may receive OTP-specific guidance.
 const step=totpStep(decryptSeed(c.totp_cipher,actor),otp);if(step===null)return 'invalid_otp';
 const consumed=await db.prepare("UPDATE rticore_iam_credentials SET last_totp_step=? WHERE email=? AND last_totp_step<? AND password_hash=? AND totp_cipher=? AND enrolled_at IS NOT NULL AND EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=rticore_iam_credentials.email AND m.active=1 AND m.role='admin') RETURNING email").bind(step,actor,step,c.password_hash,c.totp_cipher).first();
 return consumed?'verified':'stale_otp_or_credentials';
}
export async function adminIamStepUp(db:D1DB,actor:string,password:unknown,otp:unknown){
 return await adminIamStepUpResult(db,actor,password,otp)==='verified';
}
export async function adminIamStatus(db:D1DB){
 return (await db.prepare("SELECT m.email,CASE WHEN c.enrolled_at IS NOT NULL THEN 'enrolled' WHEN c.invite_expires>now() THEN 'pending' WHEN c.invite_expires IS NOT NULL THEN 'expired' ELSE 'none' END AS status,CASE WHEN c.enrolled_at IS NULL THEN c.invite_expires::text ELSE NULL END AS expires_at FROM rticore_members m LEFT JOIN rticore_iam_credentials c ON c.email=m.email ORDER BY m.email").all()).results;
}
export async function adminIamMutation(db:D1DB,request:Request,actor:string,target:string,action:AdminIamAction){
 const session=readSessionCookie(request.headers.get('cookie'));
 if(!session||actor===target)return null;
 // Recheck live actor session, membership and target state in the same atomic statement as the audit.
 const prefix="WITH authorized AS (SELECT m.email FROM rticore_members m JOIN rticore_iam_sessions s ON s.email=m.email WHERE m.email=? AND m.role='admin' AND m.active=1 AND s.token_hash=? AND s.expires_at>now() AND s.last_seen>now()-interval '30 minutes'), changed AS (";
 const base=[actor,tokenHash(session)];
 const audit="), event AS (INSERT INTO rticore_iam_audit(email,action) SELECT email,? FROM changed GROUP BY email RETURNING email) INSERT INTO rticore_audit_log(id,tenant_id,action,actor_email,summary) SELECT ?,?,?,?,email FROM event RETURNING id";
 let sql:string,args:(string|number|null)[],token:string|undefined;
 if(action==='invite'){
  token=newToken();
  sql="INSERT INTO rticore_iam_credentials(email,totp_cipher,invite_hash,invite_expires) SELECT m.email,?,?,now()+interval '30 minutes' FROM rticore_members m,authorized WHERE m.email=? AND m.active=1 ON CONFLICT(email) DO UPDATE SET totp_cipher=excluded.totp_cipher,invite_hash=excluded.invite_hash,invite_expires=excluded.invite_expires WHERE rticore_iam_credentials.enrolled_at IS NULL RETURNING email";
  args=[encryptSeed(randomBytes(20),target),tokenHash(token),target];
 }else if(action==='cancel'){
  sql="DELETE FROM rticore_iam_credentials WHERE email=? AND enrolled_at IS NULL AND EXISTS(SELECT 1 FROM authorized) RETURNING email";args=[target];
 }else if(action==='sessions'){
  sql="DELETE FROM rticore_iam_sessions WHERE email=? AND EXISTS(SELECT 1 FROM authorized) AND EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=rticore_iam_sessions.email AND m.role<>'admin') RETURNING email";args=[target];
 }else{
  // Existing administrator recovery remains an independently controlled operator procedure.
  sql="DELETE FROM rticore_iam_credentials WHERE email=? AND enrolled_at IS NOT NULL AND EXISTS(SELECT 1 FROM authorized) AND EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=rticore_iam_credentials.email AND m.role<>'admin') RETURNING email";args=[target];
 }
 const changed=await db.prepare(prefix+sql+audit).bind(...base,...args,action==='invite'?'invite':'revoke',randomUUID(),TENANT,'IAM_ADMIN_'+action.toUpperCase(),actor).first();
 return changed?{token}:null;
}
