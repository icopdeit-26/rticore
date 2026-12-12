import type {D1DB} from './boq-auth';

export type PostalArea={
 region_code:string;postal_code:string;province_code:string;province_name:string;
 regency_code:string;regency_name:string;district_code:string;district_name:string;
 village_name:string;village_kind:'Desa'|'Kelurahan'
};
export const POSTAL_FIELDS=[
 'hq_postal','hq_province','hq_province_code','hq_regency','hq_regency_code',
 'hq_district','hq_district_code','hq_village','hq_village_code','hq_village_kind'
] as const;
export const postalRegex=/^[0-9]{5}$/;
export const fieldPatch=(area:PostalArea)=>({
 hq_postal:area.postal_code,hq_province:area.province_name,hq_province_code:area.province_code,
 hq_regency:area.regency_name,hq_regency_code:area.regency_code,
 hq_district:area.district_name,hq_district_code:area.district_code,
 hq_village:area.village_name,hq_village_code:area.region_code,hq_village_kind:area.village_kind
});
export async function assertPostalReferenceReady(db:D1DB){
 const meta=await db.prepare("SELECT source_version FROM rticore_postal_import_state WHERE singleton=1 AND status='ready' AND row_count>=80000 AND province_count=38 AND postal_count>0").first<{source_version:string}>();
 if(!meta)throw new Error('Referensi wilayah nasional belum siap. Hubungi Administrator.');
 return meta.source_version;
}
export type PostalReferenceScope='national'|'regional'|'limited';
const regionalProvinceCodes=new Set('11 12 13 14 15 16 17 18 19 21 31 32 33 34 35 36 51 52 53 61 62 63 64 65 71 72 73 74 75 76 81 82'.split(' '));
const regionalReadySQL="SELECT source_version FROM rticore_postal_regional_state WHERE singleton=1 AND status='regional_ready' AND row_count=76365 AND province_count=32 AND postal_count=9790 AND source_version='33d362f827030606ab15a4f29a42c22c2eba3c7b:regional32'";
export function postalErrorCode(error:unknown):string{
 const origin=error&&typeof error==='object'&&'cause' in error&&error.cause?error.cause:error;
 const code=origin&&typeof origin==='object'&&'code' in origin?String(origin.code):'';
 return /^[0-9A-Z]{5}$/.test(code)?code:'POSTAL_UNAVAILABLE';
}
export async function diagnosePostalReference(db:D1DB){
 const checks:{stage:string;status:'pass'|'empty'|'error';code?:string}[]=[];
 const probe=async(stage:string,run:()=>Promise<unknown>)=>{
  try{const value=await run();checks.push({stage,status:value?'pass':'empty'});}
  catch(error){checks.push({stage,status:'error',code:postalErrorCode(error)});}
 };
 await probe('national_ready',()=>db.prepare("SELECT source_version FROM rticore_postal_import_state WHERE singleton=1 AND status='ready' AND row_count>=80000 AND province_count=38 AND postal_count>0").first());
 await probe('limited_reference',()=>db.prepare('SELECT 1 AS present FROM rticore_postal_verified_subset LIMIT 1').first());
 await probe('suggestions_40111',async()=> (await searchPostalSuggestions(db,'40111')).length>0);
 await probe('lookup_40111',async()=> (await findPostalAreasByCode(db,'40111')).length>0);
 return checks;
}

const verifiedColumns='region_code,postal_code,province_code,province_name,regency_code,regency_name,district_code,district_name,village_name,village_kind';
export async function getPostalReferenceScope(db:D1DB):Promise<PostalReferenceScope>{
 const meta=await db.prepare("SELECT source_version FROM rticore_postal_import_state WHERE singleton=1 AND status='ready' AND row_count>=80000 AND province_count=38 AND postal_count>0").first<{source_version:string}>();
 if(meta)return 'national';
 // Older deployments may not have the separate regional marker table.
 try{if(await db.prepare(regionalReadySQL).first())return 'regional';}catch{/* no regional readiness claim */}
 // A limited verified reference is deliberately separate from the national readiness marker.
 try{
  const row=await db.prepare('SELECT 1 AS present FROM rticore_postal_verified_subset LIMIT 1').first<{present:number}>();
  if(row)return 'limited';
 }catch(error){throw new Error('Referensi wilayah nasional belum siap. Hubungi Administrator.',{cause:error});}
 throw new Error('Referensi wilayah nasional belum siap. Hubungi Administrator.');
}
async function hasCompactPostalReference(db:D1DB):Promise<boolean>{
 const row=await db.prepare('SELECT 1 AS present FROM rticore_postal_lookup LIMIT 1').first<{present:number}>();
 return !!row;
}
/**
 * Unified postal lookup. UAT retains its normalized village table; production
 * uses one JSON-array record per postal code to stay below D1 Free daily write
 * limits. Both paths return the exact same canonical PostalArea shape.
 */
export async function findPostalAreasByCode(db:D1DB,postal:string):Promise<PostalArea[]>{
 if(!postalRegex.test(postal))throw new Error('Kode pos harus terdiri dari 5 angka.');
 const scope=await getPostalReferenceScope(db);
 if(scope==='limited'){
  const rows=await db.prepare('SELECT '+verifiedColumns+' FROM rticore_postal_verified_subset WHERE postal_code=? ORDER BY region_code LIMIT 501').bind(postal).all<PostalArea>();
  if(rows.results.length>500)throw new Error('Terlalu banyak wilayah untuk satu kode pos.');
  return rows.results;
 }
 if(await hasCompactPostalReference(db)){
  const row=await db.prepare('SELECT areas_json,village_count FROM rticore_postal_lookup WHERE postal_code=?')
   .bind(postal).first<{areas_json:string;village_count:number}>();
  if(!row)return [];
  const parsed:unknown=JSON.parse(row.areas_json);
  if(!Array.isArray(parsed)||parsed.length!==row.village_count||parsed.length>500||
     parsed.some((area:unknown)=>!area||typeof area!=='object'||
      (area as PostalArea).postal_code!==postal||
      typeof (area as PostalArea).region_code!=='string'||
      typeof (area as PostalArea).province_name!=='string'||
      typeof (area as PostalArea).village_name!=='string')){
   throw new Error('Referensi wilayah pada kode pos ini tidak konsisten. Hubungi Administrator.');
  }
  if(scope==='regional'&&(parsed as PostalArea[]).some(a=>!regionalProvinceCodes.has(a.province_code)))throw new Error('Referensi regional tidak konsisten. Hubungi Administrator.');
  return parsed as PostalArea[];
 }
 const rows=await db.prepare(
  'SELECT region_code,postal_code,province_code,province_name,regency_code,regency_name,district_code,district_name,village_name,village_kind FROM rticore_postal_areas WHERE postal_code=? ORDER BY province_name,regency_name,district_name,village_name LIMIT 501'
 ).bind(postal).all<PostalArea>();
 if(rows.results.length>500)throw new Error('Terlalu banyak wilayah untuk satu kode pos.');
 if(scope==='regional'&&rows.results.some(a=>!regionalProvinceCodes.has(a.province_code)))throw new Error('Referensi regional tidak konsisten. Hubungi Administrator.');
 return rows.results;
}
/** Server-side integrity gate. Never trust the region names/codes submitted by a browser. */
export async function canonicalPostalFields(db:D1DB,fields:Record<string,string>){
 const postal=fields.hq_postal||'',village=fields.hq_village_code||'';
 if(!postal&&!village)return fields; // Legacy customers may not yet have a postal address.
 if(!postalRegex.test(postal)||!village)throw new Error('Pilih kode pos 5 digit dan desa/kelurahan dari database.');
 const areas=await findPostalAreasByCode(db,postal);
 const area=areas.find(a=>a.region_code===village);
 if(!area)throw new Error('Kombinasi kode pos dan wilayah tidak terdaftar; periksa pilihan alamat.');
 for(const [key,value] of Object.entries(fieldPatch(area))){
  if(fields[key]&&fields[key]!==value)throw new Error('Alamat wilayah berubah atau tidak konsisten. Pilih kembali desa/kelurahan.');
 }
 return {...fields,...fieldPatch(area)};
}

/** Search existing verified national master data without any client-side hardcoded postcode list. */
export type PostalSuggestion={postal_code:string;description:string};
export function validPostalSearchQuery(raw:string):boolean{
 const query=raw.trim().replace(/\s+/g,' ');
 return query.length<=50 && !/[%_\\]/.test(query) &&
  (/^[0-9]+$/.test(query)?query.length>=2:/[\p{L}]{3}/u.test(query));
}
export async function searchPostalSuggestions(db:D1DB,raw:string):Promise<PostalSuggestion[]>{
 const query=raw.trim().replace(/\s+/g,' ');
 if(!validPostalSearchQuery(query))throw new Error('Cari minimal 2 angka atau 3 huruf wilayah (maksimal 50 karakter).');
 const scope=await getPostalReferenceScope(db);
 const digits=/^[0-9]+$/.test(query);
 const compact=scope!=='limited'&&await hasCompactPostalReference(db);
 const suggestions=new Map<string,PostalSuggestion>();
 const matches=(area:PostalArea)=>[area.village_name,area.district_name,area.regency_name,area.province_name]
  .some(value=>value.toLocaleLowerCase('id-ID').includes(query.toLocaleLowerCase('id-ID')));
 const description=(area:PostalArea)=>[area.village_kind+' '+area.village_name,area.district_name,area.regency_name,area.province_name].join(' · ');
 if(compact){
  const sql=digits
   ?'SELECT postal_code,areas_json FROM rticore_postal_lookup WHERE postal_code LIKE ? ORDER BY postal_code LIMIT 60'
   :'SELECT postal_code,areas_json FROM rticore_postal_lookup WHERE LOWER(areas_json) LIKE LOWER(?) ORDER BY postal_code LIMIT 60';
  const rows=await db.prepare(sql).bind(digits?query+'%':'%'+query+'%')
   .all<{postal_code:string;areas_json:string}>();
  for(const row of rows.results){
   const areas:unknown=JSON.parse(row.areas_json);
   if(!Array.isArray(areas)||areas.length===0||
      areas.some(a=>!a||typeof a!=='object'||(a as PostalArea).postal_code!==row.postal_code))
    throw new Error('Master kode pos tidak konsisten.');
   if(scope==='regional'&&(areas as PostalArea[]).some(a=>!regionalProvinceCodes.has(a.province_code)))throw new Error('Referensi regional tidak konsisten.');
   const match=digits?(areas as PostalArea[])[0]:(areas as PostalArea[]).find(matches);
   if(match)suggestions.set(row.postal_code,{postal_code:row.postal_code,description:description(match)});
   if(suggestions.size>=25)break;
  }
 }else{
  const table=scope==='limited'?'rticore_postal_verified_subset':'rticore_postal_areas';
  const sql=digits
   ?'SELECT postal_code,province_code,province_name,regency_name,district_name,village_name,village_kind FROM '+table+' WHERE postal_code LIKE ? ORDER BY postal_code LIMIT 150'
   :'SELECT postal_code,province_code,province_name,regency_name,district_name,village_name,village_kind FROM '+table+' WHERE LOWER(province_name) LIKE LOWER(?) OR LOWER(regency_name) LIKE LOWER(?) OR LOWER(district_name) LIKE LOWER(?) OR LOWER(village_name) LIKE LOWER(?) ORDER BY postal_code LIMIT 150';
  const args=digits?[query+'%']:Array(4).fill('%'+query+'%');
  const rows=await db.prepare(sql).bind(...args).all<Pick<PostalArea,'postal_code'|'province_code'|'province_name'|'regency_name'|'district_name'|'village_name'|'village_kind'>>();
  for(const row of rows.results){
   if(scope==='regional'&&!regionalProvinceCodes.has(row.province_code))throw new Error('Referensi regional tidak konsisten.');
   if(!suggestions.has(row.postal_code))
    suggestions.set(row.postal_code,{postal_code:row.postal_code,description:description(row as PostalArea)});
   if(suggestions.size>=25)break;
  }
 }
 return [...suggestions.values()];
}
