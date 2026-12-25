import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto';
import type {D1DB} from './boq-auth';
import {consumeRate,rateAllowed,rateBucket} from './business-iam';
import {base32,decryptSeed,encryptSeed,hashPassword,iamKey,readSessionCookie,tokenHash,totpStep,validEmail,validPassword,verifyPassword} from './business-iam-crypto';

/**
 * Self-service account recovery without email.
 *
 * A saved recovery code never signs anyone in. It replaces exactly one lost factor and always
 * needs the factor that is left:
 *   forgotten password     = recovery code + authenticator code
 *   lost authenticator     = recovery code + password, then proof of the new authenticator
 * Both lost: an administrator issues a new invitation, as before.
 * Every success uses up the code, ends all sessions of the account and is written to the audit.
 */
export const RECOVERY_CODE_COUNT=8;
const TICKET_SECONDS=600,FACTOR_WINDOW_SECONDS=86400,FACTOR_ATTEMPTS=10;
export const recoveryEnabled=(env:Record<string,string|undefined>=process.env)=>env.RTICORE_IAM_RECOVERY_ENABLED==='1';
export type RecoveryFailure={status:'rejected'|'rate_limited'};
const rejected:RecoveryFailure={status:'rejected'},limited:RecoveryFailure={status:'rate_limited'};

const subkey=(purpose:string,key:Buffer)=>createHmac('sha256',key).update('RTICORE-IAM-RECOVERY-'+purpose+'-v1').digest();
/** 80 random bits, so a keyed hash is enough: there is nothing to guess offline. */
const newCode=()=>base32(randomBytes(10));
export const formatRecoveryCode=(code:string)=>code.replace(/(.{4})(?=.)/g,'$1-');
export function normalizeRecoveryCode(input:unknown):string|null{
 if(typeof input!=='string'||input.length>64)return null;
 const code=input.toUpperCase().replace(/[\s-]/g,'');
 return /^[A-Z2-7]{16}$/.test(code)?code:null;
}
export const recoveryCodeHash=(email:string,code:string,key=iamKey())=>createHmac('sha256',subkey('CODE',key)).update(JSON.stringify([email,code])).digest('hex');
function newCodes(email:string){const codes=Array.from({length:RECOVERY_CODE_COUNT},newCode);return {codes:codes.map(formatRecoveryCode),hashes:codes.map(c=>recoveryCodeHash(email,c)).join(',')};}

type Account={email:string;password_hash:string;totp_cipher:string};
const accountFrom=' FROM rticore_iam_credentials c JOIN rticore_members m ON m.email=c.email AND m.active=1 ';
const liveMember='EXISTS(SELECT 1 FROM rticore_members m WHERE m.email=c.email AND m.active=1)';
const codeStillUnused='EXISTS(SELECT 1 FROM rticore_iam_recovery_codes r WHERE r.email=c.email AND r.code_hash=?)';

/** First codes, issued once right after activation. Never replaces codes that already exist. */
export async function issueInitialRecoveryCodes(db:D1DB,email:string):Promise<string[]|null>{
 const {codes,hashes}=newCodes(email);
 const row=await db.prepare("WITH target AS (SELECT c.email FROM rticore_iam_credentials c WHERE c.email=? AND c.enrolled_at>now()-interval '2 minutes' AND "+liveMember+" AND NOT EXISTS(SELECT 1 FROM rticore_iam_recovery_codes r WHERE r.email=c.email)), inserted AS (INSERT INTO rticore_iam_recovery_codes(email,code_hash) SELECT target.email,h FROM target,unnest(string_to_array(?,',')) h RETURNING email) INSERT INTO rticore_iam_audit(email,action) SELECT DISTINCT email,'recovery_codes' FROM inserted RETURNING email").bind(email,hashes).first();
 return row?codes:null;
}
const sessionSQL="SELECT s.email FROM rticore_iam_sessions s JOIN rticore_members m ON m.email=s.email AND m.active=1 WHERE s.token_hash=? AND s.expires_at>now() AND s.last_seen>now()-interval '30 minutes'";
export async function recoveryStatus(db:D1DB,request:Request):Promise<{remaining:number;issuedAt:string|null}|null>{
 const token=readSessionCookie(request.headers.get('cookie'));if(!token)return null;
 const row=await db.prepare('WITH live AS ('+sessionSQL+') SELECT count(r.code_hash)::int AS remaining,max(r.created_at)::text AS issued_at FROM live LEFT JOIN rticore_iam_recovery_codes r ON r.email=live.email GROUP BY live.email').bind(tokenHash(token)).first<{remaining:number;issued_at:string|null}>();
 return row?{remaining:Number(row.remaining),issuedAt:row.issued_at}:null;
}
/** Signed-in replacement of all codes. Password and a fresh authenticator code are asked again. */
export async function replaceRecoveryCodes(db:D1DB,request:Request,password:unknown,otp:unknown):Promise<{status:'issued';codes:string[]}|RecoveryFailure>{
 const token=readSessionCookie(request.headers.get('cookie'));if(!token||!validPassword(password))return rejected;
 const session=await db.prepare(sessionSQL).bind(tokenHash(token)).first<{email:string}>();if(!session)return rejected;
 const email=session.email;
 if(!await rateAllowed(db,'recovery-codes',email,'known'))return limited;
 const row=await db.prepare('SELECT c.email,c.password_hash,c.totp_cipher'+accountFrom+'WHERE c.email=? AND c.enrolled_at IS NOT NULL').bind(email).first<Account>();
 if(!row||!await verifyPassword(password,row.password_hash))return rejected;
 const step=totpStep(decryptSeed(row.totp_cipher,email),otp);if(step===null)return rejected;
 const {codes,hashes}=newCodes(email);
 const done=await db.prepare('WITH changed AS (UPDATE rticore_iam_credentials c SET last_totp_step=? WHERE c.email=? AND c.last_totp_step<? AND c.password_hash=? AND c.totp_cipher=? AND c.enrolled_at IS NOT NULL AND EXISTS('+sessionSQL+" AND s.email=c.email) RETURNING c.email), removed AS (DELETE FROM rticore_iam_recovery_codes WHERE email IN (SELECT email FROM changed)), inserted AS (INSERT INTO rticore_iam_recovery_codes(email,code_hash) SELECT changed.email,h FROM changed,unnest(string_to_array(?,',')) h RETURNING email) INSERT INTO rticore_iam_audit(email,action) SELECT DISTINCT email,'recovery_codes' FROM inserted RETURNING email").bind(step,email,step,row.password_hash,row.totp_cipher,tokenHash(token),hashes).first();
 return done?{status:'issued',codes}:rejected;
}

type Claim={account:Account;codeHash:string};
/**
 * The code is checked before anything else. Without a valid code there is no password or OTP answer
 * to learn, and no per-account counter to exhaust, so strangers cannot block a person's recovery.
 */
async function claimCode(db:D1DB,emailInput:unknown,codeInput:unknown):Promise<Claim|RecoveryFailure>{
 const email=typeof emailInput==='string'?emailInput.trim().toLowerCase():'',code=normalizeRecoveryCode(codeInput);
 if(!validEmail(email)||!code)return rejected;
 return claimHash(db,email,recoveryCodeHash(email,code));
}
async function claimHash(db:D1DB,email:string,codeHash:string):Promise<Claim|RecoveryFailure>{
 if(!await consumeRate(db,'global:recover',60,120))return limited;
 const account=await db.prepare('SELECT c.email,c.password_hash,c.totp_cipher'+accountFrom+'JOIN rticore_iam_recovery_codes r ON r.email=c.email AND r.code_hash=? WHERE c.email=? AND c.enrolled_at IS NOT NULL').bind(codeHash,email).first<Account>();
 if(!account)return rejected;
 // Someone holding a stolen code still gets very few guesses at the other factor.
 if(!await consumeRate(db,rateBucket('recover-factor',email),FACTOR_WINDOW_SECONDS,FACTOR_ATTEMPTS))return limited;
 return {account,codeHash};
}
/** One statement: change the credential, use up the code, end every session, write the audit. */
const finishSQL=(assignments:string,extra:string,action:string)=>'WITH changed AS (UPDATE rticore_iam_credentials c SET '+assignments+' WHERE c.email=? AND c.password_hash=? AND c.totp_cipher=? AND c.enrolled_at IS NOT NULL '+extra+'AND '+liveMember+' AND '+codeStillUnused+' RETURNING c.email), used AS (DELETE FROM rticore_iam_recovery_codes WHERE code_hash=? AND email IN (SELECT email FROM changed)), ended AS (DELETE FROM rticore_iam_sessions WHERE email IN (SELECT email FROM changed)) INSERT INTO rticore_iam_audit(email,action) SELECT email,\''+action+"' FROM changed RETURNING email";

export async function recoverPassword(db:D1DB,email:unknown,code:unknown,otp:unknown,password:unknown):Promise<{status:'recovered'}|RecoveryFailure>{
 if(!validPassword(password))return rejected;
 const claim=await claimCode(db,email,code);if('status' in claim)return claim;
 const {account,codeHash}=claim,step=totpStep(decryptSeed(account.totp_cipher,account.email),otp);if(step===null)return rejected;
 const done=await db.prepare(finishSQL('password_hash=?,last_totp_step=?','AND c.last_totp_step<? ','password_recovered')).bind(await hashPassword(password),step,account.email,account.password_hash,account.totp_cipher,step,codeHash,codeHash).first();
 return done?{status:'recovered'}:rejected;
}

/**
 * The new authenticator is held in a sealed, short-lived ticket instead of the database, so an
 * abandoned attempt changes nothing and leaves the recovery code unused.
 */
type Ticket={e:string;s:string;c:string;v:string;x:number};
const credentialVersion=(a:Account)=>tokenHash(a.password_hash+'|'+a.totp_cipher);
export function sealTicket(ticket:Ticket,key=iamKey()):string{
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',subkey('TICKET',key),iv);
 return Buffer.concat([iv,c.update(JSON.stringify(ticket),'utf8'),c.final(),c.getAuthTag()]).toString('base64url');
}
export function openTicket(value:unknown,now=Date.now(),key=iamKey()):Ticket|null{
 if(typeof value!=='string'||value.length>1400||!/^[A-Za-z0-9_-]{60,}$/.test(value))return null;
 try{
  const raw=Buffer.from(value,'base64url'),d=createDecipheriv('aes-256-gcm',subkey('TICKET',key),raw.subarray(0,12));
  d.setAuthTag(raw.subarray(raw.length-16));
  const t=JSON.parse(Buffer.concat([d.update(raw.subarray(12,raw.length-16)),d.final()]).toString('utf8')) as Ticket;
  return t.x>Math.floor(now/1000)?t:null;
 }catch{return null;}
}
export async function startAuthenticatorRecovery(db:D1DB,email:unknown,code:unknown,password:unknown):Promise<{status:'started';email:string;seed:string;ticket:string}|RecoveryFailure>{
 if(!validPassword(password))return rejected;
 const claim=await claimCode(db,email,code);if('status' in claim)return claim;
 const {account,codeHash}=claim;if(!await verifyPassword(password,account.password_hash))return rejected;
 const seed=randomBytes(20);
 return {status:'started',email:account.email,seed:base32(seed),ticket:sealTicket({e:account.email,s:seed.toString('base64'),c:codeHash,v:credentialVersion(account),x:Math.floor(Date.now()/1000)+TICKET_SECONDS})};
}
export async function finishAuthenticatorRecovery(db:D1DB,ticketInput:unknown,otp:unknown):Promise<{status:'recovered'}|RecoveryFailure>{
 const ticket=openTicket(ticketInput);if(!ticket)return rejected;
 const claim=await claimHash(db,ticket.e,ticket.c);if('status' in claim)return claim;
 const {account,codeHash}=claim;if(credentialVersion(account)!==ticket.v)return rejected;
 const seed=Buffer.from(ticket.s,'base64'),step=totpStep(seed,otp);if(step===null)return rejected;
 const done=await db.prepare(finishSQL('totp_cipher=?,last_totp_step=?','','mfa_recovered')).bind(encryptSeed(seed,account.email),step,account.email,account.password_hash,account.totp_cipher,codeHash,codeHash).first();
 return done?{status:'recovered'}:rejected;
}
