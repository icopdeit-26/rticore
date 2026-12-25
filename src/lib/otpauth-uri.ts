/** Key URI understood by Google Authenticator, Microsoft Authenticator and compatible TOTP apps. */
export function otpauthUri(issuer:string,account:string,seed:string):string{
 if(!/^[A-Z2-7]{16,128}$/.test(seed))throw Error('Invalid TOTP seed');
 if(!issuer.trim()||/[:\r\n]/.test(issuer)||!account.trim()||/[:\r\n]/.test(account))throw Error('Invalid TOTP label');
 const label=encodeURIComponent(issuer)+':'+encodeURIComponent(account);
 // encodeURIComponent, not URLSearchParams: some authenticators show "+" literally.
 return 'otpauth://totp/'+label+'?secret='+seed+'&issuer='+encodeURIComponent(issuer)+'&algorithm=SHA1&digits=6&period=30';
}
