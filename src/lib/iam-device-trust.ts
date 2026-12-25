import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {iamKey} from './business-iam-crypto';

/**
 * Known-device marker for login throttling (OWASP "Device Cookies").
 *
 * It is NOT authentication: password and TOTP are always required. It only selects which
 * rate-limit bucket an attempt consumes, so anonymous guesses can no longer exhaust the
 * budget of a person signing in from a browser that already completed a full MFA login.
 * The marker carries no email; the HMAC binds it to one account.
 */
export const DEVICE_COOKIE='__Host-rticore_device';
export const DEVICE_TTL_SECONDS=90*24*3600;
const deviceKey=(key:Buffer)=>createHmac('sha256',key).update('RTICORE-IAM-DEVICE-KEY-v1').digest();
const mac=(email:string,nonce:string,expires:string,key:Buffer)=>
 createHmac('sha256',deviceKey(key)).update(JSON.stringify(['RTICORE-IAM-DEVICE-v1',email,nonce,expires])).digest('base64url');

export function issueDeviceMarker(email:string,now=Date.now(),key=iamKey()):string{
 const nonce=randomBytes(16).toString('base64url'),expires=String(Math.floor(now/1000)+DEVICE_TTL_SECONDS);
 return nonce+'.'+expires+'.'+mac(email,nonce,expires,key);
}
/** Returns the device nonce only for an intact, unexpired marker issued to this same account. */
export function trustedDevice(cookieHeader:string|null,email:string,now=Date.now(),key=iamKey()):string|null{
 const entries=(cookieHeader||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(DEVICE_COOKIE+'='));
 if(entries.length!==1)return null;
 const match=/^([A-Za-z0-9_-]{22})\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(entries[0].slice(DEVICE_COOKIE.length+1));
 if(!match)return null;
 const [,nonce,expires,signature]=match,seconds=Math.floor(now/1000);
 if(Number(expires)<=seconds||Number(expires)>seconds+DEVICE_TTL_SECONDS)return null;
 const expected=mac(email,nonce,expires,key);
 return timingSafeEqual(Buffer.from(signature),Buffer.from(expected))?nonce:null;
}
