// Native PostgreSQL import. Production requires an explicitly approved, separately configured promotion.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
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
export async function main(){
 const args=process.argv.slice(2);
 if(args.length>1||args.some(a=>!['--apply-staging','--apply-production'].includes(a)))throw Error('Unknown or conflicting option');
 const scope=args.includes('--apply-production')?'production':args.includes('--apply-staging')?'staging':null;
 const response=await fetch(source,{signal:AbortSignal.timeout(120000),redirect:'error'});
 if(!response.ok)throw Error('Source HTTP '+response.status);
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length>20000000)throw Error('Unexpected dataset size');
 const checksum=createHash('sha256').update(bytes).digest('hex');
 if(checksum!==verifiedSourceSHA256)throw Error('Pinned postal dataset SHA-256 mismatch');
 const rows=parsePostalCSV(bytes.toString('utf8'));
 const counts={rows:rows.length,provinces:new Set(rows.map(r=>r[2])).size,postalCodes:new Set(rows.map(r=>r[1])).size};
 if(counts.rows!==83712||counts.postalCodes!==10668)throw Error('Pinned postal dataset coverage mismatch');
 if(!rows.some(r=>r[1]==='40111'&&r[8].toLowerCase()==='braga'))throw Error('40111 regression missing');
 console.log(JSON.stringify({source,checksum,...counts,mode:scope||'validate-only'}));
 if(!scope)return;
 if(scope==='production')assertCanonicalProductionCodes(rows);
 const {connectionString,expectedDb}=resolveImportTarget(scope,checksum);
 const {Client}=await import('pg');
 const db=new Client({connectionString,ssl:{rejectUnauthorized:true}});
 const cols=['region_code','postal_code','province_code','province_name','regency_code','regency_name','district_code','district_name','village_name','village_kind','source_version'];
 await db.connect();
 try{
  await db.query('BEGIN');
  await db.query("SET LOCAL statement_timeout='120s'");
  await db.query("SET LOCAL lock_timeout='5s'");
  const identity=await db.query('SELECT current_database() AS name');
  if(identity.rows[0].name!==expectedDb)throw Error('Connected database mismatch');
  await db.query('LOCK TABLE rticore_postal_areas,rticore_postal_lookup,rticore_postal_import_state IN SHARE ROW EXCLUSIVE MODE');
  const before=await db.query('SELECT (SELECT count(*) FROM rticore_postal_areas) AS a,(SELECT count(*) FROM rticore_postal_lookup) AS l,(SELECT count(*) FROM rticore_postal_import_state) AS s');
  if(Object.values(before.rows[0]).some(v=>Number(v)!==0))throw Error('Nonempty master: no overwrite; reviewed refresh procedure required');
  for(let i=0;i<rows.length;i+=500){
   const chunk=rows.slice(i,i+500);
   const placeholders=chunk.map((r,j)=>'('+r.map((_,k)=>'$'+(j*cols.length+k+1)).join(',')+')').join(',');
   await db.query('INSERT INTO rticore_postal_areas('+cols.join(',')+') VALUES '+placeholders,chunk.flat());
  }
  const fields=cols.slice(0,10).map(c=>"'"+c+"',"+c).join(',');
  await db.query('INSERT INTO rticore_postal_lookup(postal_code,areas_json,village_count,source_version) SELECT postal_code,json_agg(json_build_object('+fields+') ORDER BY region_code)::text,count(*),$1 FROM rticore_postal_areas GROUP BY postal_code',[version]);
  const verified=await db.query('SELECT count(*) AS rows,count(DISTINCT province_code) AS provinces,count(DISTINCT postal_code) AS postal_codes FROM rticore_postal_areas');
  const v=verified.rows[0];
  const compact=(await db.query('SELECT count(*) AS codes,coalesce(sum(village_count),0) AS rows FROM rticore_postal_lookup')).rows[0];
  if(Number(v.rows)!==counts.rows||Number(v.provinces)!==38||Number(v.postal_codes)!==counts.postalCodes||Number(compact.codes)!==counts.postalCodes||Number(compact.rows)!==counts.rows)throw Error('Imported coverage mismatch');
  await db.query("INSERT INTO rticore_postal_import_state(singleton,status,source_version,row_count,province_count,postal_count,verified_at) VALUES(1,'ready',$1,$2,$3,$4,CURRENT_TIMESTAMP::text)",[version,counts.rows,counts.provinces,counts.postalCodes]);
  await db.query('COMMIT');
  console.log(JSON.stringify({result:scope+'-import-committed',...counts,checksum}));
 }catch(e){await db.query('ROLLBACK');throw e;}finally{await db.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error('Postal import failed closed; inspect privately. No success receipt issued.');process.exitCode=1;});
