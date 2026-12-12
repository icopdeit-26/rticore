const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const middleware=fs.readFileSync('src/middleware.ts','utf8');
const source=fs.readFileSync('src/app/api/reference/postal/route.ts','utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const libJs=ts.transpileModule(fs.readFileSync('src/lib/indonesia-postal.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const lib={exports:{}};
new Function('module','exports',libJs)(lib,lib.exports);
const area={
 region_code:'32.73.19.1001',postal_code:'40111',province_code:'32',province_name:'Jawa Barat',
 regency_code:'32.73',regency_name:'Kota Bandung',district_code:'32.73.19',
 district_name:'Sumur Bandung',village_name:'Braga',village_kind:'Kelurahan'
};
function route(role='sales',options={}){
 const calls=[];
 const auth={
  authorizeBoQ:async()=>options.unauthenticated?
   {ok:false,response:Response.json({success:false},{status:401})}:
   {ok:true,identity:{role,assignedRole:options.assignedRole||role,rolePreview:!!options.rolePreview,email:'test@uat.invalid',db:{}}},
  privateHeaders:{'Cache-Control':'private, no-store'}
 };
 const postal={
  postalErrorCode:lib.exports.postalErrorCode,
  diagnosePostalReference:async()=>{calls.push('diagnostics');return [{stage:'limited_reference',status:'pass'}];},
  getPostalReferenceScope:async ()=>{
   if(options.ready===false)throw options.error||Error('Not ready');
   return options.scope||'national';
  },
  postalRegex:/^[0-9]{5}$/,
  validPostalSearchQuery:q=>/^[0-9]{2,5}$/.test(q)||/^[a-zA-Z ]{3,50}$/.test(q),
  searchPostalSuggestions:async (_db,q)=>{
   if(options.ready===false)throw Error('Not ready');
   calls.push('q:'+q);
   return options.match===false?[]:[{postal_code:'40111',description:'Braga · Sumur Bandung · Kota Bandung'}];
  },
  findPostalAreasByCode:async (_db,code)=>{
   if(options.ready===false)throw Error('Not ready');
   calls.push(code);
   if(options.match===false)return [];
   if(options.overLimit)return Array.from({length:501},(_,i)=>({...area,region_code:'X'+i}));
   return [area];
  }
 };
 const mod={exports:{}};
 new Function('require','module','exports',js)(name=>{
  if(name==='@/lib/boq-auth')return auth;
  if(name==='@/lib/indonesia-postal')return postal;
  throw Error('Unexpected route import '+name);
 },mod,mod.exports);
 return {GET:mod.exports.GET,calls};
}
const request=postal=>new Request('https://rticore-uat.invalid/api/reference/postal?postal='+postal);
test('middleware allows only the authenticated reference endpoint',()=>{
 assert.ok(middleware.includes("'/api/reference/postal'"));
});
test('must authenticate before reading any postal record',async()=>{
 const r=route('sales',{unauthenticated:true});
 assert.equal((await r.GET(request('40111'))).status,401);
 assert.deepEqual(r.calls,[]);
});
test('viewer denied',async()=>{
 const r=route('viewer');
 assert.equal((await r.GET(request('40111'))).status,403);
 assert.deepEqual(r.calls,[]);
});
test('invalid 5-digit postal rejected before D1',async()=>{
 for(const p of ['123','abcde','123456']){
  const r=route('sales');assert.equal((await r.GET(request(p))).status,422);assert.deepEqual(r.calls,[]);
 }
});
test('unverified reference returns 503',async()=>{
 const r=route('admin',{ready:false});const out=await r.GET(request('40111'));
 assert.equal(out.status,503);const data=await out.json();assert.equal(data.code,'POSTAL_UNAVAILABLE');assert.match(data.message,/tidak dapat dibaca/);
 assert.deepEqual(r.calls,[]);
});
test('verified result served through authorized postal helper',async()=>{
 const r=route('sales'),out=await r.GET(request('40111'));const data=await out.json();
 assert.equal(out.status,200);assert.equal(data.success,true);assert.deepEqual(r.calls,['40111']);
 assert.equal(data.areas[0].village_name,'Braga');assert.equal(data.scope,'national');
});
test('unknown postcode returns empty array',async()=>{
 const r=route('sales',{match:false}),out=await r.GET(request('12345'));assert.equal(out.status,200);
 assert.deepEqual((await out.json()).areas,[]);
});
test('over-limit postcode is not returned',async()=>{
 const r=route('sales',{overLimit:true}),out=await r.GET(request('40111'));assert.equal(out.status,409);
});

const suggest=q=>new Request('https://rticore-uat.invalid/api/reference/postal?q='+encodeURIComponent(q));
test('postcode search is authenticated and restricted to permitted roles',async()=>{
 const unauth=route('sales',{unauthenticated:true});
 assert.equal((await unauth.GET(suggest('Braga'))).status,401);assert.deepEqual(unauth.calls,[]);
 const denied=route('viewer');
 assert.equal((await denied.GET(suggest('Braga'))).status,403);assert.deepEqual(denied.calls,[]);
});
test('autocomplete validates search terms before accessing D1',async()=>{
 for(const q of ['J','1','%']){
  const r=route('sales');
  assert.equal((await r.GET(suggest(q))).status,422);
  assert.deepEqual(r.calls,[]);
 }
});
test('autocomplete suggests only authenticated codes from master data',async()=>{
 const r=route('sales'),resp=await r.GET(suggest('Braga'));
 assert.equal(resp.status,200);
 const data=await resp.json();assert.equal(data.success,true);
 assert.deepEqual(data.suggestions,[{postal_code:'40111',description:'Braga · Sumur Bandung · Kota Bandung'}]);assert.equal(data.scope,'national');
 assert.deepEqual(r.calls,['q:Braga']);
});
test('autocomplete does not claim ready when national reference is unavailable',async()=>{
 const r=route('sales',{ready:false});
 assert.equal((await r.GET(suggest('Braga'))).status,503);
});

test('limited reference explicitly discloses coverage for lookup and autocomplete',async()=>{
 const r=route('admin',{scope:'limited'});
 const lookup=await r.GET(request('40111'));assert.equal(lookup.status,200);
 const data=await lookup.json();assert.equal(data.scope,'limited');assert.equal(data.areas[0].region_code,area.region_code);
 const search=await r.GET(suggest('Braga'));assert.equal(search.status,200);
 const suggestions=await search.json();assert.equal(suggestions.scope,'limited');assert.equal(suggestions.suggestions[0].postal_code,'40111');
 assert.deepEqual(r.calls,['40111','q:Braga']);
});
test('limited reference cannot fabricate an unknown postcode',async()=>{
 const r=route('admin',{scope:'limited',match:false});
 const lookup=await r.GET(request('99999'));assert.equal(lookup.status,200);
 const data=await lookup.json();assert.equal(data.scope,'limited');assert.deepEqual(data.areas,[]);
 const search=await r.GET(suggest('99999'));assert.equal(search.status,200);
 const suggestions=await search.json();assert.equal(suggestions.scope,'limited');assert.deepEqual(suggestions.suggestions,[]);
});
test('limited reference preserves authentication and authorization gates',async()=>{
 for(const r of [route('admin',{scope:'limited',unauthenticated:true}),route('viewer',{scope:'limited'})]){
  const lookup=await r.GET(request('40111'));assert.ok([401,403].includes(lookup.status));
  const search=await r.GET(suggest('Braga'));assert.equal(search.status,lookup.status);assert.deepEqual(r.calls,[]);
 }
});

test('diagnostics require active actual admin without role preview',async()=>{
 const req=new Request('https://rticore-uat.invalid/api/reference/postal?diagnostics=1');
 for(const [role,opts,status] of [['admin',{unauthenticated:true},401],['sales',{},403],['admin',{assignedRole:'sales'},403],['admin',{rolePreview:true},403]]){
  const r=route(role,opts);assert.equal((await r.GET(req)).status,status);assert.deepEqual(r.calls,[]);
 }
 const r=route('admin');const response=await r.GET(req);
 assert.equal(response.status,200);const data=await response.json();
 assert.equal(data.success,true);assert.deepEqual(data.checks,[{stage:'limited_reference',status:'pass'}]);assert.deepEqual(r.calls,['diagnostics']);
});
test('postal errors preserve HTTP 503 and safe code without leaking raw details',async()=>{
 const error=Object.assign(Error('secret private database details'),{code:'42P01'});
 for(const req of [request('40111'),suggest('Braga')]){
  const r=route('admin',{ready:false,error});const response=await r.GET(req);
  assert.equal(response.status,503);const data=await response.json();
  assert.equal(data.success,false);assert.equal(data.code,'42P01');assert.ok(!JSON.stringify(data).includes('secret private database details'));
 }
});

test('regional response distinguishes incomplete coverage without bypassing authorization',async()=>{const r=route('sales',{scope:'regional',match:false});const d=await (await r.GET(request('98486'))).json();assert.equal(d.scope,'regional');assert.deepEqual(d.areas,[]);assert.match(d.message,/32 provinsi/);const s=await (await r.GET(suggest('Papua'))).json();assert.equal(s.scope,'regional');assert.deepEqual(s.suggestions,[]);});
