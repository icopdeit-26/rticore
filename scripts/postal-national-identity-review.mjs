// Compare the national administrative identities without certifying postal assignments.
// The pinned comparison is an MIT-licensed third-party transcription, not official approval.
import {createHash} from 'node:crypto';
export const referenceBlob='182a51a9cf48935bedc1adca6d110d5659453cc1';
export const referenceURL='https://raw.githubusercontent.com/cahyadsn/wilayah/refs/heads/master/db/wilayah.sql';
export function parseAdministrativeReference(bytes,{expectedBlob=referenceBlob,expectedCount=83762}={}){
 const actual=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
 if(actual!==expectedBlob)throw Error('Administrative reference blob checksum mismatch');
 const entries=new Map();
 for(const m of bytes.toString('utf8').matchAll(/\('(\d{2}(?:\.\d{2}){0,2}(?:\.\d{4})?)','((?:[^']|'')*)'\)/g)){
  if(entries.has(m[1]))throw Error('Duplicate administrative reference code');
  entries.set(m[1],m[2].replaceAll("''","'"));
 }
 const rows=new Map();
 for(const [code,name] of entries){
  if(code.length!==13)continue;
  const type=code[9]==='1'?'Kelurahan':code[9]==='2'?'Desa':code[9]==='3'?'Desa Adat':null;
  const province=entries.get(code.slice(0,2)),regency=entries.get(code.slice(0,5)),district=entries.get(code.slice(0,8));
  if(!type||!province||!regency||!district||!name)throw Error('Invalid reference hierarchy');
  rows.set(code,{name,province,regency,district,type});
 }
 if(rows.size!==expectedCount)throw Error('Administrative reference coverage mismatch');
 return rows;
}
export function compareAdministrativeIdentities(rows,reference){
 const candidate=new Map();
 for(const row of rows){
  if(candidate.has(row[0]))throw Error('Duplicate postal region code');
  candidate.set(row[0],row);
 }
 const referenceOnly=[],candidateOnly=[],typeMismatches=[];
 for(const [code,entry] of reference){
  const row=candidate.get(code);
  if(!row)referenceOnly.push(code);
  else if(row[9]!==entry.type)typeMismatches.push(code);
 }
 for(const code of candidate.keys())if(!reference.has(code))candidateOnly.push(code);
 return {referenceCount:reference.size,candidateCount:candidate.size,matched:reference.size-referenceOnly.length,referenceOnly:referenceOnly.sort(),candidateOnly:candidateOnly.sort(),typeMismatches:typeMismatches.sort()};
}
export function assertNationalIdentityCoverage(report){
 if(report.referenceOnly.length||report.candidateOnly.length||report.typeMismatches.length||report.referenceCount!==report.candidateCount)throw Error('National administrative identities unresolved; production activation held');
}
export async function auditNationalIdentityCoverage(rows){
 const response=await fetch(referenceURL,{signal:AbortSignal.timeout(120000),redirect:'error'});
 if(!response.ok)throw Error('Administrative reference HTTP '+response.status);
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length>10000000)throw Error('Administrative reference size exceeds limit');
 const report=compareAdministrativeIdentities(rows,parseAdministrativeReference(bytes));
 console.log(JSON.stringify({result:'national-identity-review',referenceBlob,referenceCount:report.referenceCount,candidateCount:report.candidateCount,matched:report.matched,referenceOnly:report.referenceOnly.length,candidateOnly:report.candidateOnly.length,typeMismatches:report.typeMismatches.length,approval:'not-certified'}));
 return report;
}
