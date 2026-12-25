// Database failures must become stable, generic answers on PostgreSQL as well as SQLite.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const load=(file,requires,globals={})=>{const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:n=>{if(!(n in requires))throw Error('unexpected import '+n);return requires[n];},Response,Request,URL,Headers,crypto,Error,...globals});return exports;};
const dbError=load('src/lib/db-error.ts',{});
const pg=(message,code)=>Object.assign(new Error(message),{code});
const guard=pg('new row for relation "rticore_sales_tx_guards" violates check constraint "rticore_sales_tx_guards_ok_check"','23514');
const unique=pg('duplicate key value violates unique constraint "rticore_boq_tenant_id_quotation_number_version_key"','23505');
const serialization=pg('could not serialize access due to concurrent update','40001');
const missing=pg('relation "rticore_boq" does not exist','42P01');
const refused=pg('connect ECONNREFUSED 10.0.0.1:5432','ECONNREFUSED');

test('conflicts and outages are classified for both engines while domain messages pass through',()=>{
 for(const e of [guard,unique,serialization,pg('deadlock detected','40P01'),Error('UNIQUE constraint failed: rticore_boq.id'),Error('CHECK constraint failed: ok=1'),Error('FLOW_CONFLICT')])assert.equal(dbError.isDatabaseConflict(e),true,e.message);
 for(const e of [missing,refused,pg('permission denied for table rticore_boq','42501'),Error('UNSCOPED_POOL_CONTAMINATED')]){assert.equal(dbError.isDatabaseConflict(e),false,e.message);assert.equal(dbError.isDatabaseError(e),true,e.message);}
 for(const m of ['Tarif PPN harus antara 0 dan 1 (contoh 0.11)','Segregation of Duties: pembuat tidak boleh menyetujui atau menolak dokumen sendiri','Nilai melebihi batas Approval Matrix; Admin independen diperlukan']){assert.equal(dbError.isDatabaseError(Error(m)),false,m);}
 for(const x of [null,undefined,'',0,{}])assert.equal(dbError.isDatabaseError(x),false);
});

const row={id:'a'.repeat(36).replace(/a/g,'1'),tenant_id:'defendit360',status:'draft',version:1,quotation_number:'Q-1',line_items_json:'[]',cost_items_json:'[]',vat_rate:0.11,project_name:'P',customer_name:'C',service_type:'VAPT',opportunity_id:'o1',payment_terms:'100',notes:null,created_by:'a@example.invalid',edit_seq:1};
function patchRoute(failure){
 const db={prepare:sql=>({bind:()=>({first:async()=>/rticore_boq WHERE/.test(sql)?row:{id:'o1',company_id:'c1',title:'P',stage:'proposal',created_by:'a@example.invalid',data_json:'{}',legal_name:'C'}})})};
 const tx=load('src/lib/sales-transactions.ts',{});
 return load('src/app/api/boq/[id]/route.ts',{'@/lib/native-session':{mutationRequestOriginAllowed:()=>true},'@/lib/system-settings':{enforceBoQApprovalPolicy:async()=>{}},'next/server':{NextResponse:Response},'@/lib/boq-auth':{privateHeaders:{},authorizeBoQ:async()=>({ok:true,identity:{db,email:'a@example.invalid',role:'admin'}})},'@/lib/boq-domain':{validateBoQ:x=>x,can:()=>true,boqReadRoles:['admin']},'@/lib/boq-workflow':{checkTransition(){}},'@/lib/sales-boq-link':{checkBoqLink:()=>null},'@/lib/sales-transactions':{atomicSales:async()=>{throw failure;},transactionError:tx.transactionError},'@/lib/db-error':dbError});
}
test('BoQ workflow hides PostgreSQL internals and reports concurrent edits as conflicts',async()=>{
 const call=async(f,body='{"action":"submit"}')=>{const r=await patchRoute(f).PATCH(new Request('https://qa.invalid/x',{method:'PATCH',body}),{params:Promise.resolve({id:'11111111-1111-1111-1111-111111111111'})});return {status:r.status,text:await r.text()};};
 for(const [e,status] of [[guard,409],[serialization,409],[unique,409],[missing,503],[refused,503]]){const r=await call(e);assert.equal(r.status,status,e.message);assert.doesNotMatch(r.text,/rticore_|constraint|relation|ECONN|10\.0\.0\.1|serialize/i);}
 const domain=await call(Error('Seluruh HPP A-E harus lengkap sebelum approval'));assert.equal(domain.status,400);assert.match(domain.text,/HPP A-E/);
 const malformed=await call(guard,'{');assert.equal(malformed.status,400);assert.match(malformed.text,/JSON tidak valid/);
});
test('retired demo APIs refuse at the handler, independently of middleware',async()=>{
 const gate=load('src/lib/retired-demo-api.ts',{'next/server':{NextResponse:Response}});
 for(const m of ['GET','POST','PATCH']){const r=gate[m]();assert.equal(r.status,503);assert.equal(r.headers.get('cache-control'),'no-store');}
 for(const name of ['tenders','opportunities','approvals','wallets']){const code=fs.readFileSync('src/app/api/'+name+'/route.ts','utf8');assert.match(code,/from '@\/lib\/retired-demo-api'/);assert.doesNotMatch(code,/appStore|req\.json/);}
});
test('no route matches engine-specific constraint wording case-sensitively',()=>{
 const files=fs.readdirSync('src/app/api',{recursive:true}).filter(f=>String(f).endsWith('route.ts'));
 for(const f of files){const code=fs.readFileSync('src/app/api/'+f,'utf8');assert.doesNotMatch(code,/(?:CHECK|UNIQUE|FOREIGN KEY) constraint[^/\n]*\/\.test/,String(f));}
});
