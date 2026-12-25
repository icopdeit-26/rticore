import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {encode} from 'uqr';import {otpauthUri} from '../src/lib/otpauth-uri.ts';
const seed='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
test('authenticator key URI follows the interoperable format and refuses ambiguous input',()=>{
 const uri=otpauthUri('RTICORE FlexGuard','a+b@example.invalid',seed);
 assert.equal(uri,'otpauth://totp/RTICORE%20FlexGuard:a%2Bb%40example.invalid?secret='+seed+'&issuer=RTICORE%20FlexGuard&algorithm=SHA1&digits=6&period=30');
 for(const bad of ['','abc','lowercaseaaaaaaaa',seed+'=','0189'.repeat(8)])assert.throws(()=>otpauthUri('RTICORE','a@b.co',bad));
 assert.throws(()=>otpauthUri('RTI:CORE','a@b.co',seed));assert.throws(()=>otpauthUri('RTICORE','a\r\nb',seed));
});
test('QR stays within a scannable version and keeps the four-module quiet zone',()=>{
 const longest='a'.repeat(242)+'@example.co',{data,size}=encode(otpauthUri('RTICORE',longest,seed),{ecc:'M',border:4});
 assert.ok(size<=17+4*20+8);assert.equal(data.length,size);
 for(let i=0;i<4;i++)assert.ok(data[i].every(v=>!v)&&data.every(row=>!row[i]));
});
test('activation screens render the QR locally and retain the manual key',()=>{
 const qr=readFileSync('src/components/auth/AuthenticatorQr.tsx','utf8');
 assert.doesNotMatch(qr,/fetch\(|https?:|<img|dangerouslySetInnerHTML|localStorage|sessionStorage|console\./);
 for(const file of ['src/components/auth/BusinessLoginPanel.tsx','src/app/portal/flexguard/login/page.tsx']){
  const page=readFileSync(file,'utf8');assert.match(page,/<AuthenticatorQr /);assert.match(page,/\{seed\}<\/code>/);
 }
});
