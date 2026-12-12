const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');

const source=fs.readFileSync('src/lib/indonesia-postal.ts','utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const mod={exports:{}};
new Function('module','exports',code)(mod,mod.exports);
const {canonicalPostalFields,fieldPatch,postalRegex,findPostalAreasByCode}=mod.exports;
const area={
 region_code:'32.73.19.1001',postal_code:'40111',province_code:'32',province_name:'Jawa Barat',
 regency_code:'32.73',regency_name:'Kota Bandung',district_code:'32.73.19',
 district_name:'Sumur Bandung',village_name:'Braga',village_kind:'Kelurahan'
};
function referenceDb(mode='normalized'){
 return {prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>({source_version:'uat'})};
  if(sql.includes('SELECT 1 AS present FROM rticore_postal_lookup'))return {first:async()=>mode==='compact'?{present:1}:null};
  if(sql.includes('FROM rticore_postal_lookup WHERE postal_code=?'))
   return {bind(postal){return {first:async()=>postal==='40111'?{areas_json:JSON.stringify([area]),village_count:1}:null}}};
  if(sql.includes('FROM rticore_postal_areas WHERE postal_code=?'))
   return {bind(postal){return {all:async()=>({results:postal==='40111'?[area]:[]})}}};
  throw Error('Unexpected D1 SQL: '+sql);
 }};
}

test('postal code must be five numeric digits, retaining leading zeroes',()=>{
 for(const code of ['40111','00123'])assert.equal(postalRegex.test(code),true);
 for(const code of ['4011','401111','12x45','401 1',''])assert.equal(postalRegex.test(code),false);
});
for(const mode of ['normalized','compact']){
 test(mode+': selected administrative hierarchy persists canonically',async()=>{
  const result=await canonicalPostalFields(referenceDb(mode),{hq_postal:'40111',hq_village_code:area.region_code});
  assert.deepEqual(result,fieldPatch(area));
 });
 test(mode+': stale postcode+village pairs rejected',async()=>{
  await assert.rejects(()=>canonicalPostalFields(referenceDb(mode),{hq_postal:'40112',hq_village_code:area.region_code}),/tidak terdaftar/);
 });
 test(mode+': forged province is rejected',async()=>{
  await assert.rejects(()=>canonicalPostalFields(referenceDb(mode),{hq_postal:'40111',hq_village_code:area.region_code,hq_province:'DKI Jakarta'}),/tidak konsisten/);
 });
 test(mode+': postcode not found returns empty, never fabricated',async()=>{
  assert.deepEqual(await findPostalAreasByCode(referenceDb(mode),'12345'),[]);
 });
}
test('postal requires actual verified village selection',async()=>{
 await assert.rejects(()=>canonicalPostalFields(referenceDb('compact'),{hq_postal:'40111'}),/Pilih kode pos/);
 await assert.rejects(()=>canonicalPostalFields(referenceDb('compact'),{hq_postal:'4011',hq_village_code:area.region_code}),/Pilih kode pos/);
});
test('legacy customer without postal reference is still editable',async()=>{
 assert.deepEqual(await canonicalPostalFields(referenceDb('compact'),{hq_address:'Jl. Merdeka'}),{hq_address:'Jl. Merdeka'});
});
test('unverified reference fails closed before any query for address',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};
  throw Error('Should not reach postal table while unverified');
 }};
 await assert.rejects(()=>canonicalPostalFields(db,{hq_postal:'40111',hq_village_code:area.region_code}),/belum siap/);
});
test('corrupt compact postal JSON cannot certify customer address',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>({source_version:'uat'})};
  if(sql.includes('SELECT 1 AS present'))return {first:async()=>({present:1})};
  if(sql.includes('FROM rticore_postal_lookup'))return {bind(){return {first:async()=>({areas_json:JSON.stringify([{...area,postal_code:'99999'}]),village_count:1})}}};
  throw Error('Unexpected query '+sql);
 }};
 await assert.rejects(()=>findPostalAreasByCode(db,'40111'),/tidak konsisten/);
});

test('suggestion input accepts postcode prefixes or searchable administrative names safely',()=>{
 const {validPostalSearchQuery}=mod.exports;
 for(const q of ['00','40111','Braga','Jakarta Timur'])assert.equal(validPostalSearchQuery(q),true,q);
 for(const q of ['1','Ja','%x','_xx','a'.repeat(51)])assert.equal(validPostalSearchQuery(q),false,q);
});
for(const mode of ['normalized','compact']){
 test(mode+': autocomplete returns unique canonical postal options by postcode and wilayah',async()=>{
  const db={prepare(sql){
   if(sql.includes('rticore_postal_import_state'))return {first:async()=>({source_version:'uat'})};
   if(sql.includes('SELECT 1 AS present FROM rticore_postal_lookup'))return {first:async()=>mode==='compact'?{present:1}:null};
   if(sql.includes('FROM rticore_postal_lookup')){
    return {bind(param){return {all:async()=>({results:param==='401%'||param==='%Braga%'?
     [{postal_code:'40111',areas_json:JSON.stringify([area])}]:[]})}}};
   }
   if(sql.includes('FROM rticore_postal_areas')){
    return {bind(...params){return {all:async()=>({results:params[0]==='401%'||params[0]==='%Braga%'?
     [area,{...area,region_code:'other'}]:[]})}}};
   }
   throw Error('Unexpected D1 SQL: '+sql);
  }};
  const {searchPostalSuggestions}=mod.exports;
  for(const q of ['401','Braga']){
   const options=await searchPostalSuggestions(db,q);
   assert.deepEqual(options,[{postal_code:'40111',description:'Kelurahan Braga · Sumur Bandung · Kota Bandung · Jawa Barat'}]);
  }
 });
}
test('postcode suggestion search fails closed when reference not ready',async()=>{
 const {searchPostalSuggestions}=mod.exports;
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};
  throw Error('Should not search unverified reference');
 }};
 await assert.rejects(()=>searchPostalSuggestions(db,'Braga'),/belum siap/);
});
test('postal customer UI exposes searchable picker while retaining village validation',()=>{
 const ui=fs.readFileSync('src/components/sales/PostalAddressFields.tsx','utf8');
 assert.match(ui,/Pilih kode pos terstandar/);
 assert.ok(ui.includes('/api/reference/postal?q='));
 assert.match(ui,/hq_postal:option.postal_code/);
 assert.match(ui,/villageSelect/);
});


for(const mode of ['normalized','compact']){
 test(mode+': PostgreSQL name search is case insensitive',async()=>{
  const db={prepare(sql){
   if(sql.includes('rticore_postal_import_state'))return {first:async()=>({source_version:'uat'})};
   if(sql.includes('SELECT 1 AS present'))return {first:async()=>mode==='compact'?{present:1}:null};
   assert.match(sql,/LOWER\((?:areas_json|province_name)\) LIKE LOWER\(\?\)/);
   return {bind(...args){assert.equal(args[0],'%braga%');return {all:async()=>({results:mode==='compact'?[{postal_code:'40111',areas_json:JSON.stringify([area])}]:[area]})}}};
  }};
  assert.deepEqual(await mod.exports.searchPostalSuggestions(db,'braga'),[{postal_code:'40111',description:'Kelurahan Braga · Sumur Bandung · Kota Bandung · Jawa Barat'}]);
 });
}
test('compact search ignores JSON property-name matches without matching wilayah',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>({source_version:'uat'})};
  if(sql.includes('SELECT 1 AS present'))return {first:async()=>({present:1})};
  return {bind(){return {all:async()=>({results:[{postal_code:'40111',areas_json:JSON.stringify([area])}]})}}};
 }};
 assert.deepEqual(await mod.exports.searchPostalSuggestions(db,'region'),[]);
});

test('limited verified reference can look up and save only corroborated pairs',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};
  if(sql.includes('SELECT 1 AS present FROM rticore_postal_verified_subset'))return {first:async()=>({present:1})};
  if(sql.includes('rticore_postal_verified_subset'))return {bind(q){return {all:async()=>({results:['40111','401%','%Braga%'].includes(q)?[area]:[]})}}};
  throw Error('Unexpected query '+sql);
 }};
 assert.equal(await mod.exports.getPostalReferenceScope(db),'limited');
 assert.deepEqual(await findPostalAreasByCode(db,'40111'),[area]);
 assert.deepEqual(await canonicalPostalFields(db,{hq_postal:'40111',hq_village_code:area.region_code}),fieldPatch(area));
 assert.deepEqual(await mod.exports.searchPostalSuggestions(db,'Braga'),[{postal_code:'40111',description:'Kelurahan Braga · Sumur Bandung · Kota Bandung · Jawa Barat'}]);
 await assert.rejects(()=>canonicalPostalFields(db,{hq_postal:'99999',hq_village_code:area.region_code}),/tidak terdaftar/);
 await assert.rejects(()=>canonicalPostalFields(db,{hq_postal:'40111',hq_village_code:area.region_code,hq_province:'DKI Jakarta'}),/tidak konsisten/);
});
test('national master takes precedence over limited reference',async()=>{
 assert.equal(await mod.exports.getPostalReferenceScope(referenceDb()),'national');
});

test('runtime diagnostics report limited reference and exact postcode results independently',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};
  if(sql.includes('SELECT 1 AS present FROM rticore_postal_verified_subset'))return {first:async()=>({present:1})};
  if(sql.includes('rticore_postal_verified_subset'))return {bind(){return {all:async()=>({results:[area]})}}};
  throw Error('Unexpected SQL');
 }};
 assert.deepEqual(await mod.exports.diagnosePostalReference(db),[
  {stage:'national_ready',status:'empty'},
  {stage:'limited_reference',status:'pass'},
  {stage:'suggestions_40111',status:'pass'},
  {stage:'lookup_40111',status:'pass'}
 ]);
});
test('runtime diagnostics identify missing relation and do not leak underlying error text',async()=>{
 const db={prepare(sql){
  if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};
  return {first:async()=>{throw Object.assign(new Error('private connection details'),{code:'42P01'});}};
 }};
 const checks=await mod.exports.diagnosePostalReference(db);
 assert.equal(checks[1].code,'42P01');
 assert.equal(checks[2].code,'42P01');
 assert.equal(checks[3].code,'42P01');
 assert.ok(!JSON.stringify(checks).includes('private connection details'));
 assert.equal(mod.exports.postalErrorCode({code:'secret value'}),'POSTAL_UNAVAILABLE');
});
test('runtime diagnostic route requires actual admin and does not expose connection string',()=>{
 const route=fs.readFileSync('src/app/api/reference/postal/route.ts','utf8');
 assert.match(route,/assignedRole!=='admin'/);
 assert.match(route,/rolePreview/);
 assert.match(route,/new URL\(process.env.DATABASE_URL\|\|''\).hostname/);
});

test('regional reference is disclosed, preserves canonical lookup and refuses Papua contamination',async()=>{const db={prepare(sql){if(sql.includes('rticore_postal_import_state'))return {first:async()=>null};if(sql.includes('rticore_postal_regional_state'))return {first:async()=>({source_version:'regional32'})};if(sql.includes('SELECT 1 AS present FROM rticore_postal_lookup'))return {first:async()=>({present:1})};if(sql.includes('FROM rticore_postal_lookup WHERE postal_code=?'))return {bind(postal){return {first:async()=>postal==='40111'?{areas_json:JSON.stringify([area]),village_count:1}:postal==='99999'?{areas_json:JSON.stringify([{...area,postal_code:postal,province_code:'91'}]),village_count:1}:null}}};throw Error('Unexpected SQL '+sql);}};assert.equal(await mod.exports.getPostalReferenceScope(db),'regional');assert.deepEqual(await canonicalPostalFields(db,{hq_postal:'40111',hq_village_code:area.region_code}),fieldPatch(area));assert.deepEqual(await findPostalAreasByCode(db,'98486'),[]);await assert.rejects(()=>findPostalAreasByCode(db,'99999'),/regional tidak konsisten/);await assert.rejects(()=>mod.exports.assertPostalReferenceReady(db),/belum siap/);});
