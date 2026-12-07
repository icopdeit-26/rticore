import {createHash} from 'node:crypto';
import {validEmail,validToken} from './business-iam-crypto';

type Config={key:string;from:string;origin:string};
export function inviteMailConfig(env:Record<string,string|undefined>=process.env):Config|null{
 if(env.RTICORE_IAM_INVITE_EMAIL_ENABLED!=='true')return null;
 const key=env.RTICORE_IAM_MAIL_API_KEY||'',from=env.RTICORE_IAM_MAIL_FROM||'';
 if(!/^re_[A-Za-z0-9_-]{10,200}$/.test(key)||!validEmail(from)||/[\r\n,<>]/.test(from))return null;
 try{const origin=new URL(env.RTICORE_PUBLIC_ORIGIN||'');
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)return null;
  return {key,from,origin:origin.origin};
 }catch{return null;}
}
// Return only configuration state; never return secret or sender values.
export function inviteMailReadiness(env:Record<string,string|undefined>=process.env){
 const enabled=env.RTICORE_IAM_INVITE_EMAIL_ENABLED==='true';
 const key=env.RTICORE_IAM_MAIL_API_KEY||'',from=env.RTICORE_IAM_MAIL_FROM||'';
 let originValid=false;
 try{const url=new URL(env.RTICORE_PUBLIC_ORIGIN||'');
  originValid=url.protocol==='https:'&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash;
 }catch{/* Invalid or missing origin */}
 return {enabled,key_format_valid:/^re_[A-Za-z0-9_-]{10,200}$/.test(key),sender_format_valid:validEmail(from)&&!/[\r\n,<>]/.test(from),origin_valid:originValid,configured:inviteMailConfig(env)!==null,provider_verified:false,inbox_verified:false};
}
export async function deliverInvitation(config:Config,email:string,token:string,send:typeof fetch=fetch):Promise<'accepted'|'unconfirmed'>{
 if(!validEmail(email)||/[\r\n,<>]/.test(email)||!validToken(token))return 'unconfirmed';
 // Email carries only the short-lived activation token, never password, MFA seed or TOTP.
 const text=['Anda menerima undangan aktivasi akun RTICORE.','Buka '+config.origin+'/login dan pilih Aktivasi akun pertama kali.','Token aktivasi: '+token,'Token sekali pakai berlaku 30 menit sejak dibuat. Buat password sendiri dan daftarkan aplikasi autentikator.','Jika Anda tidak mengharapkan undangan ini, abaikan dan hubungi administrator.'].join('\n\n');
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  const response=await send('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:controller.signal,headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json','Idempotency-Key':'rticore-invite-'+createHash('sha256').update(token).digest('hex')},body:JSON.stringify({from:config.from,to:[email],subject:'Undangan aktivasi akun RTICORE',text})});
  if(!response.ok)return 'unconfirmed';
  const body=await response.json();
  return typeof body.id==='string'&&body.id.length>0?'accepted':'unconfirmed';
 }catch{return 'unconfirmed';}finally{clearTimeout(timer);}
}
