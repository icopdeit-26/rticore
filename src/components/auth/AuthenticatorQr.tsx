'use client';
import {useMemo} from 'react';
import {encode} from 'uqr';
import {otpauthUri} from '@/lib/otpauth-uri';

/**
 * Authenticator enrollment QR. Rendered in this browser only: the TOTP seed is never sent to an
 * image service, stored, or placed in a URL. The manual key stays available for devices without a camera.
 */
export function AuthenticatorQr({email,seed,issuer='RTICORE'}:{email:string;seed:string;issuer?:string}){
 const qr=useMemo(()=>{
  try{
   const {data,size}=encode(otpauthUri(issuer,email,seed),{ecc:'M',border:4});
   let path='';
   for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(data[y][x])path+='M'+x+' '+y+'h1v1h-1z';
   return {path,size};
  }catch{return null;}
 },[email,seed,issuer]);
 if(!qr)return <p role="status">QR code tidak dapat dibuat. Gunakan kunci manual di bawah.</p>;
 return <svg role="img" aria-label={'QR code aktivasi autentikator '+issuer+' untuk '+email} viewBox={'0 0 '+qr.size+' '+qr.size} width="208" height="208" shapeRendering="crispEdges" className="mx-auto my-2 block h-52 w-52 rounded-lg border border-slate-200 bg-white">
  <rect width={qr.size} height={qr.size} fill="#ffffff"/><path d={qr.path} fill="#000000"/>
 </svg>;
}
