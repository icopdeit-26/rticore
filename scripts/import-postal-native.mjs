// Native PostgreSQL import. Production requires an explicitly approved, separately configured promotion.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {auditNationalIdentityCoverage,assertNationalIdentityCoverage} from './postal-national-identity-review.mjs';
export const version='33d362f827030606ab15a4f29a42c22c2eba3c7b';
export const verifiedSourceSHA256='5e43dfa7dccf0b183c1c1b7a84d70cbd2462024f159b2f460a794bd2114ce44f';
export const source='https://raw.githubusercontent.com/mrayhanfadil/kodepos-id/'+version+'/kodepos_parsed.csv';
export function parsePostalCSV(csv){
// RFC4180-style parser: quoted commas, escaped quotes and embedded newlines.
const records=[];let row=[],cell='',quoted=false;
const text=csv.replace(/^\uFEFF/,'');
for(let i=0;i<text.length;i++){
 const char=text[i];
 if(char==='"'){
  if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;
 }else if(!quoted&&(char===','||char==='\n')){
  row.push(cell.replace(/\r$/,''));cell='';
  if(char==='\n'){records.push(row);row=[];}
 }else cell+=char;
}
if(quoted)throw Error('CSV referensi tidak lengkap');
if(cell||row.length){row.push(cell.replace(/\r$/,''));records.push(row);}
const headers=records.shift();
const mapped=new Map();
for(const record of records){
 if(record.length!==headers.length)continue;
 const r=Object.fromEntries(headers.map((key,i)=>[key,record[i].trim()]));
 if(!/^\d{5}$/.test(r.kode_pos)||!r.kode_wilayah||!r.desa)continue;
 let province=r.prov_code,regency=province+'.'+r.kab_code,district=regency+'.'+r.kec_code,code=r.kode_wilayah;
 if(province.length!==2||regency.length!==5||district.length!==8)continue;
 // Same source correction used by import-indonesia-postal.py.
 if(r.provinsi==='Papua Barat Daya'){
  if(province!=='92')throw Error('Kode sumber Papua Barat Daya berubah');
  province='96';regency='PBD-'+r.kab_code;district=regency+'-'+r.kec_code;code='PBD:'+code;
 }
 if(mapped.has(code))throw Error('Kode wilayah duplikat: '+code);
 mapped.set(code,[code,r.kode_pos,province,r.provinsi,regency,r.dt2+' '+r.kabupaten,district,r.kecamatan,r.desa,r.is_kelurahan==='1'?'Kelurahan':'Desa',version]);
}
const rows=[...mapped.values()];
const provinces=[...new Set(rows.map(r=>r[2]))].sort();
const expected='11 12 13 14 15 16 17 18 19 21 31 32 33 34 35 36 51 52 53 61 62 63 64 65 71 72 73 74 75 76 81 82 91 92 93 94 95 96'.split(' ');
if(rows.length<80000||JSON.stringify(provinces)!==JSON.stringify(expected))throw Error('Cakupan referensi tidak lengkap; impor dibatalkan');
const matches=rows.filter(r=>r[1]==='42117');
if(!matches.length)throw Error('Kode pos regresi 42117 tidak ada di sumber; impor dibatalkan');

return rows;
}
// Coverage alone does not establish canonical administrative codes.
export function assertCanonicalProductionCodes(rows){
 const invalid=rows.filter(r=>!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(r[0])||
  r[0].slice(0,2)!==r[2]||r[0].slice(0,5)!==r[4]||r[0].slice(0,8)!==r[6]);
 if(invalid.length)throw Error('Production postal reference contains '+invalid.length+' noncanonical region codes; approved reconciliation required');
}
// The reconciliation artifact must be independently approved; candidate reports are not accepted.
export function applyApprovedCrosswalk(rows, bytes, approvedSHA256){
 const hash=createHash('sha256').update(bytes).digest('hex');
 if(!/^[a-f0-9]{64}$/.test(approvedSHA256||'')||hash!==approvedSHA256)throw Error('Approved crosswalk checksum mismatch');
 const doc=JSON.parse(bytes.toString('utf8'));
 if(doc.status!=='approved'||doc.source_version!==version||!Array.isArray(doc.mappings)||typeof doc.approval_ref!=='string'||!doc.approval_ref.trim())throw Error('Invalid approved crosswalk document');
 const pending=rows.filter(r=>r[0].startsWith('PBD:'));
 // A source conflict may be quarantined only by explicit, checksum-bound approval.
 const exclusions=doc.exclusions??[];
 if(!Array.isArray(exclusions)||exclusions.length>1||doc.mappings.length+exclusions.length!==pending.length)throw Error('Crosswalk coverage mismatch');
 const excluded=new Set();
 for(const e of exclusions){
  if(!e||e.old!=='PBD:92.05.13.2009'||e.retain_old!=='PBD:92.05.06.2011'||e.source_postal!=='98485'||e.retain_postal!=='98486'||e.code!=='96.03.06.2003'||typeof e.reason!=='string'||!e.reason.trim()||!Array.isArray(e.evidence_refs)||e.evidence_refs.length<2||e.evidence_refs.some(v=>typeof v!=='string'||!v.startsWith('https://')))throw Error('Unapproved or unsupported source exclusion');
  const original=pending.find(r=>r[0]===e.old),retained=pending.find(r=>r[0]===e.retain_old);
  const replacement=doc.mappings.find(m=>m.old===e.retain_old);
  if(!original||!retained||original[1]!==e.source_postal||retained[1]!==e.retain_postal||original[5]!==retained[5]||original[8]!==retained[8]||original[7]!=='Misool Selatan'||retained[7]!=='Misool Timur'||replacement?.code!==e.code||doc.mappings.some(m=>m.old===e.old))throw Error('Source exclusion evidence does not match input');
  excluded.add(e.old);
 }
 const entries=new Map();
 for(const m of doc.mappings){
  if(!m||typeof m.old!=='string'||entries.has(m.old)||!/^96\.\d{2}\.\d{2}\.[12]\d{3}$/.test(m.code||'')||
   !['regency_name','district_name','village_name','evidence_ref'].every(k=>typeof m[k]==='string'&&m[k].trim()))throw Error('Invalid or duplicate crosswalk mapping');
  entries.set(m.old,m);
 }
 const releaseVersion=version+':'+hash;
 const mapped=rows.filter(r=>!excluded.has(r[0])).map(r=>{
  const out=[...r];out[10]=releaseVersion;
  if(!r[0].startsWith('PBD:'))return out;
  const m=entries.get(r[0]);
  if(!m||m.code[9]!== (r[9]==='Kelurahan'?'1':'2'))throw Error('Missing or inconsistent crosswalk mapping');
  out[0]=m.code;out[4]=m.code.slice(0,5);out[5]=m.regency_name;out[6]=m.code.slice(0,8);out[7]=m.district_name;out[8]=m.village_name;
  entries.delete(r[0]);return out;
 });
 if(entries.size||new Set(mapped.map(r=>r[0])).size!==mapped.length)throw Error('Unused or duplicate target region codes');
 assertCanonicalProductionCodes(mapped);
 return {rows:mapped,releaseVersion,hash,excluded:[...excluded]};
}
export function resolveImportTarget(scope, checksum, env=process.env){
 if(!['staging','production'].includes(scope))throw Error('Invalid import scope');
 const production=scope==='production';
 const prefix=production?'RTICORE_POSTAL_PRODUCTION':'RTICORE_POSTAL_STAGING';
 const url=production?env.RTICORE_POSTAL_PRODUCTION_DATABASE_URL:env.RTICORE_STAGING_DATABASE_URL;
 const expectedHost=env[prefix+'_EXPECTED_HOST'];
 const expectedDb=production?env.RTICORE_POSTAL_PRODUCTION_EXPECTED_DATABASE:env.RTICORE_STAGING_EXPECTED_DATABASE;
 if(!url||!expectedHost||!expectedDb||env.RTICORE_POSTAL_SOURCE_SHA256!==checksum||env.RTICORE_POSTAL_IMPORT_SCOPE!==scope)throw Error('Explicit target and verified dataset checksum required');
 if(production&&(!env.RTICORE_POSTAL_PRODUCTION_APPROVAL_REF?.trim()||env.RTICORE_POSTAL_PRODUCTION_APPROVED_SHA256!==checksum))throw Error('Production source approval and change record required');
 const u=new URL(url);
 if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!==expectedHost||decodeURIComponent(u.pathname.slice(1))!==expectedDb||u.searchParams.getAll('sslmode').length!==1||u.searchParams.get('sslmode')!=='verify-full'||[...u.searchParams.keys()].some(k=>k!=='sslmode')||u.hash||env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('Import target mismatch or TLS verification missing');
 u.search='';
 return {connectionString:u.toString(),expectedDb};
}
export const regional32Provinces='11 12 13 14 15 16 17 18 19 21 31 32 33 34 35 36 51 52 53 61 62 63 64 65 71 72 73 74 75 76 81 82'.split(' ');
export function selectRegional32(rows){
 const selected=rows.filter(r=>regional32Provinces.includes(r[2])).map(r=>{const out=[...r];out[10]=version+':regional32';return out;});
 assertCanonicalProductionCodes(selected);
 const provinces=[...new Set(selected.map(r=>r[2]))].sort();
 if(selected.length!==76365||new Set(selected.map(r=>r[0])).size!==76365||new Set(selected.map(r=>r[1])).size!==9790||JSON.stringify(provinces)!==JSON.stringify(regional32Provinces)||selected.some(r=>r[0][9]!== (r[9]==='Kelurahan'?'1':'2')))throw Error('Regional32 coverage mismatch');
 return selected;
}
// PostgreSQL may return ROLLBACK in response to COMMIT on a failed transaction.
 // Never issue a successful import receipt without an explicit COMMIT tag.
export async function confirmPostalTransaction(db,command){
 if(!['BEGIN','COMMIT'].includes(command))throw Error('Unsupported postal transaction boundary');
 const result=await db.query(command);
 if(result?.command!==command)throw Error('Unconfirmed postal transaction '+command+'; reconcile target before retry');
}
export async function main(){
 const args=process.argv.slice(2);
 if(args.length>1||args.some(a=>!['--apply-staging','--apply-production','--validate-crosswalk','--apply-staging-crosswalk','--apply-staging-regional','--apply-production-regional','--validate-regional'].includes(a)))throw Error('Unknown or conflicting option');
 const regional=args.some(a=>a.endsWith('-regional'));
 const scope=args.some(a=>a==='--apply-production'||a==='--apply-production-regional')?'production':args.some(a=>a==='--apply-staging'||a==='--apply-staging-crosswalk'||a==='--apply-staging-regional')?'staging':null;
 const validateCrosswalk=args.includes('--validate-crosswalk');
 const useCrosswalk=!regional&&(scope==='production'||validateCrosswalk||args.includes('--apply-staging-crosswalk'));
 const response=await fetch(source,{signal:AbortSignal.timeout(120000),redirect:'error'});
 if(!response.ok)throw Error('Source HTTP '+response.status);
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length>20000000)throw Error('Unexpected dataset size');
 const checksum=createHash('sha256').update(bytes).digest('hex');
 if(checksum!==verifiedSourceSHA256)throw Error('Pinned postal dataset SHA-256 mismatch');
 let rows=parsePostalCSV(bytes.toString('utf8'));
 let releaseVersion=version;
 let crosswalkHash=null;
 let counts={rows:rows.length,provinces:new Set(rows.map(r=>r[2])).size,postalCodes:new Set(rows.map(r=>r[1])).size};
 let excluded=[];
 if(counts.rows!==83712||counts.postalCodes!==10668)throw Error('Pinned postal dataset coverage mismatch');
 if(!rows.some(r=>r[1]==='40111'&&r[8].toLowerCase()==='braga'))throw Error('40111 regression missing');
 console.log(JSON.stringify({source,checksum,...counts,mode:scope||'validate-only'}));
 if(regional){rows=selectRegional32(rows);releaseVersion=version+':regional32';counts={rows:rows.length,provinces:32,postalCodes:new Set(rows.map(r=>r[1])).size};console.log(JSON.stringify({result:'regional32-validated',...counts,releaseVersion,scope:'regional',approval:'source-approval-required'}));}
 if(!scope&&!useCrosswalk)return;
 if(useCrosswalk){
  const crosswalkBytes=await readFile(new URL('../docs/data/postal-pbd-approved-crosswalk.json',import.meta.url));
  if(crosswalkBytes.length>2000000)throw Error('Crosswalk exceeds size limit');
  const reconciled=applyApprovedCrosswalk(rows,crosswalkBytes,scope==='production'?process.env.RTICORE_POSTAL_PRODUCTION_APPROVED_CROSSWALK_SHA256:process.env.RTICORE_POSTAL_REHEARSAL_CROSSWALK_SHA256);
  rows=reconciled.rows;releaseVersion=reconciled.releaseVersion;crosswalkHash=reconciled.hash;excluded=reconciled.excluded;
  counts={rows:rows.length,provinces:new Set(rows.map(r=>r[2])).size,postalCodes:new Set(rows.map(r=>r[1])).size};
  if(counts.rows!==83712-excluded.length||counts.provinces!==38||counts.postalCodes!==10668)throw Error('Reconciled national coverage mismatch');
  console.log(JSON.stringify({result:'crosswalk-validated',...counts,crosswalkHash,releaseVersion,excluded}));
 }
 // Existing PBD-only reconciliation cannot certify the whole national identity set.
 if(scope==='production'&&!regional)assertNationalIdentityCoverage(await auditNationalIdentityCoverage(rows));
 if(scope==='production'&&regional&&process.env.RTICORE_POSTAL_PRODUCTION_APPROVED_COVERAGE!=='regional32')throw Error('Explicit regional32 production approval required');
 if(validateCrosswalk)return;
 const {connectionString,expectedDb}=resolveImportTarget(scope,checksum);
 const {Client}=await import('pg');
 const db=new Client({connectionString,ssl:{rejectUnauthorized:true}});
 const cols=['region_code','postal_code','province_code','province_name','regency_code','regency_name','district_code','district_name','village_name','village_kind','source_version'];
 await db.connect();
 try{
  await confirmPostalTransaction(db,'BEGIN');
  await db.query('SET LOCAL search_path = pg_catalog, public');
  await db.query("SET LOCAL statement_timeout='120s'");
  await db.query("SET LOCAL lock_timeout='5s'");
  const identity=await db.query('SELECT current_database() AS name');
  if(identity.rows[0].name!==expectedDb)throw Error('Connected database mismatch');
  await db.query('LOCK TABLE rticore_postal_areas,rticore_postal_lookup,rticore_postal_import_state IN SHARE ROW EXCLUSIVE MODE');
  const before=await db.query('SELECT (SELECT count(*) FROM rticore_postal_areas) AS a,(SELECT count(*) FROM rticore_postal_lookup) AS l,(SELECT count(*) FROM rticore_postal_import_state) AS s');
  if(Object.values(before.rows[0]).some(v=>Number(v)!==0))throw Error('Nonempty master: no overwrite; reviewed refresh procedure required');
  if(regional){
   // Separate marker; never weaken the existing national readiness constraints.
   await db.query("CREATE TABLE public.rticore_postal_regional_state(singleton integer PRIMARY KEY CHECK(singleton=1),status text NOT NULL CHECK(status='regional_ready'),source_version text NOT NULL CHECK(source_version='33d362f827030606ab15a4f29a42c22c2eba3c7b:regional32'),row_count integer NOT NULL CHECK(row_count=76365),province_count integer NOT NULL CHECK(province_count=32),postal_count integer NOT NULL CHECK(postal_count=9790),verified_at text NOT NULL)");
   await db.query('LOCK TABLE public.rticore_postal_regional_state IN SHARE ROW EXCLUSIVE MODE');
   if((await db.query('SELECT 1 FROM public.rticore_postal_regional_state LIMIT 1')).rows.length)throw Error('Regional master already initialized');
   if(scope==='production')await db.query('GRANT SELECT ON public.rticore_postal_regional_state TO rticore_app');
  }
  for(let i=0;i<rows.length;i+=500){
   const chunk=rows.slice(i,i+500);
   const placeholders=chunk.map((r,j)=>'('+r.map((_,k)=>'$'+(j*cols.length+k+1)).join(',')+')').join(',');
   await db.query('INSERT INTO rticore_postal_areas('+cols.join(',')+') VALUES '+placeholders,chunk.flat());
  }
  const fields=cols.slice(0,10).map(c=>"'"+c+"',"+c).join(',');
  await db.query('INSERT INTO rticore_postal_lookup(postal_code,areas_json,village_count,source_version) SELECT postal_code,json_agg(json_build_object('+fields+') ORDER BY region_code)::text,count(*),$1 FROM rticore_postal_areas GROUP BY postal_code',[releaseVersion]);
  const verified=await db.query('SELECT count(*) AS rows,count(DISTINCT province_code) AS provinces,count(DISTINCT postal_code) AS postal_codes FROM rticore_postal_areas');
  const v=verified.rows[0];
  const compact=(await db.query('SELECT count(*) AS codes,coalesce(sum(village_count),0) AS rows FROM rticore_postal_lookup')).rows[0];
  if(Number(v.rows)!==counts.rows||Number(v.provinces)!==counts.provinces||Number(v.postal_codes)!==counts.postalCodes||Number(compact.codes)!==counts.postalCodes||Number(compact.rows)!==counts.rows)throw Error('Imported coverage mismatch');
  if(regional)await db.query("INSERT INTO public.rticore_postal_regional_state(singleton,status,source_version,row_count,province_count,postal_count,verified_at) VALUES(1,'regional_ready',$1,$2,$3,$4,CURRENT_TIMESTAMP::text)",[releaseVersion,counts.rows,counts.provinces,counts.postalCodes]);
  else await db.query("INSERT INTO rticore_postal_import_state(singleton,status,source_version,row_count,province_count,postal_count,verified_at) VALUES(1,'ready',$1,$2,$3,$4,CURRENT_TIMESTAMP::text)",[releaseVersion,counts.rows,counts.provinces,counts.postalCodes]);
  await confirmPostalTransaction(db,'COMMIT');
  console.log(JSON.stringify({result:scope+'-import-committed',...counts,checksum,crosswalkHash,releaseVersion,excluded}));
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{await db.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error('Postal import failed closed; inspect privately. No success receipt issued.');process.exitCode=1;});
