const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const file='src/lib/release-readiness.ts';
const compiled=ts.transpileModule(read(file),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exp={};
vm.runInNewContext(compiled,{exports:exp,require:n=>{throw Error('Unexpected dependency '+n)}},{filename:file});
const {evaluateSchemaReadiness,CANONICAL_MANIFEST_PATHS}=exp;
const ledger=()=>Array.from({length:21},(_,i)=>({version:i+13}));
const manifest=()=>CANONICAL_MANIFEST_PATHS.map(path=>({path}));

test('full canonical ledger/manifest is reconciled, never a production PASS',()=>{
 const x=evaluateSchemaReadiness(ledger(),manifest());
 assert.equal(x.status,'reconciled');
 assert.equal(x.latest_applied_version,33);
 assert.equal(x.required_through_version,33);
 assert.equal(x.missing_versions.length,0);
 assert.equal(x.missing_manifest_paths.length,0);
 assert.match(x.evidence_scope,/independent evidence/);
});

test('production baseline through 0012 is incomplete, no false green',()=>{
 const x=evaluateSchemaReadiness(Array.from({length:10},(_,i)=>({version:i+3})),[]);
 assert.equal(x.status,'incomplete');
 assert.ok(x.missing_versions.includes(27));
 assert.ok(x.missing_versions.includes(28));
 assert.ok(x.missing_manifest_paths.includes('migrations/0028_ai_mistral_provider.sql'));
});

test('noncanonical migration 0025 path collision and orphan manifest are visible',()=>{
 const x=evaluateSchemaReadiness(ledger().filter(v=>v.version!==25),[
   ...manifest(),{path:'migrations/0025_ai_mistral.sql'}
 ]);
 assert.equal(x.status,'incomplete');
 assert.ok(x.missing_versions.includes(25));
 assert.ok(x.conflicting_manifest_paths.includes('migrations/0025_ai_mistral.sql'));
 assert.ok(x.manifest_without_ledger.includes('migrations/0025_vendor_resource_feasibility.sql'));
});

test('string ledger versions from D1 are treated as numbers but cannot spoof non-integers',()=>{
 const rows=ledger().map(v=>({version:String(v.version)}));
 assert.equal(evaluateSchemaReadiness(rows,manifest()).status,'reconciled');
 rows[20].version='33abc';
 assert.ok(evaluateSchemaReadiness(rows,manifest()).missing_versions.includes(33));
});

test('Admin health API uses server-side evaluated evidence and never certifies production',()=>{
 const route=read('src/app/api/admin/system/route.ts');
 const ui=read('src/components/admin/SystemSettings.tsx');
 assert.match(route,/await authorizeBoQ\(req\)/);
 assert.match(route,/evaluateSchemaReadiness\(migrations\.results,manifest\.results\)/);
 assert.match(route,/production_gate:'HOLD'/);
 assert.match(ui,/release_readiness/);
 assert.match(route,/Bukti UAT Access asli/);
 assert.match(route,/Backup dan restore mandiri/);
});

test('Neon runtime identity includes only validated observed project, branch and endpoint identifiers',()=>{
 const row={project_id:'test-project-123',branch_id:'br-example-123',endpoint_id:'ep-example-123',password:'never-return',unexpected:'ignored'};
 const x=exp.neonRuntimeIdentity(row);
 assert.equal(x.status,'observed');
 assert.equal(x.source,'postgres_current_setting');
 assert.equal(x.project_id,row.project_id);
 assert.equal(x.branch_id,row.branch_id);
 assert.equal(x.endpoint_id,row.endpoint_id);
 assert.equal(Object.keys(x).length,5);
 for(const candidate of [null,{}, {...row,branch_id:null},{...row,endpoint_id:'postgres://user:pass@host'},{...row,project_id:'unverified host'},{...row,branch_id:'ep-example-123'}]){
  const invalid=exp.neonRuntimeIdentity(candidate);
  assert.equal(invalid.status,'unavailable');
  assert.equal(Object.keys(invalid).length,2);
 }
});
test('Platform diagnostics obtains non-secret metadata only for Admin and does not show 0/0 as tested',()=>{
 const route=read('src/app/api/platform/diagnostics/route.ts');
 const ui=read('src/app/platform/diagnostics/page.tsx');
 assert.match(route,/if\(role==='admin'\)\{[\s\S]*?current_setting\('neon.project_id', true\)/);
 assert.match(route,/\{runtime_identity:runtimeIdentity\}/);
 assert.doesNotMatch(route,/process\.env|connectionString/);
 assert.match(route,/production_gate:'HOLD'/);
 assert.match(ui,/health\.role==='admin'/);
 assert.match(ui,/health\.ai_readiness\.enabled===0\?'Belum aktif'/);
 assert.match(ui,/required_through_version/);
});
