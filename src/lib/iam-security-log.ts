import {createHmac} from 'node:crypto';
import {iamKey} from './business-iam-crypto';

/**
 * Failed-authentication telemetry for the hosting runtime log.
 * Successful logins, logouts and credential changes stay in rticore_iam_audit; its CHECK
 * constraint does not accept failures, so they are reported here without a schema change.
 * The subject is a keyed pseudonym: repeated attempts on one account correlate, while no
 * address, password, OTP, token or network identifier is written.
 */
export type IamSecurityEvent='login_rejected'|'login_rate_limited'|'enroll_rejected'|'recovery_rejected'|'recovery_rate_limited'|'admin_step_up_rejected'|'admin_step_up_rate_limited';
export const iamSubject=(identity:string,key=iamKey())=>createHmac('sha256',key).update('RTICORE-IAM-LOG-v1:'+identity).digest('hex').slice(0,16);
const WINDOW_MS=60_000,MAX_SUBJECTS=500;
const recent=new Map<string,{until:number;suppressed:number}>();

export function recordIamSecurityEvent(event:IamSecurityEvent,identity:string,now=Date.now(),write:(line:string)=>void=line=>console.warn(line)){
 let subject='unavailable';try{subject=iamSubject(identity);}catch{/* Key problems are reported by the login route itself. */}
 // A flood must not fill shared-hosting disk: one line per event, subject and minute.
 const id=event+':'+subject,seen=recent.get(id);
 if(seen&&seen.until>now){seen.suppressed++;return;}
 if(!seen&&recent.size>=MAX_SUBJECTS){for(const [key,value] of recent)if(value.until<=now)recent.delete(key);if(recent.size>=MAX_SUBJECTS)return;}
 recent.set(id,{until:now+WINDOW_MS,suppressed:0});
 write('[native-iam] security-event '+JSON.stringify({event,subject,repeated:seen?.suppressed||0}));
}
