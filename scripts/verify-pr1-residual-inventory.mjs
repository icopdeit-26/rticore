import {readFileSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';
const git=(args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024});
const m=JSON.parse(readFileSync('docs/release/pr1-residual-inventory.json','utf8'));
assert.equal(m.files.length,155);
assert.equal(m.source,'d9219ab257843cb21f2714b6937a8b1263a7fbae');
assert.equal(new Set(m.files.map(x=>x.path)).size,m.files.length);
const valid=/^[a-f0-9]{40}$/;
assert.match(m.source,valid); assert.match(m.baseline,valid);
const head=git(['rev-parse','HEAD']).trim();
const parseTree=raw=>new Map(raw.split('\0').filter(Boolean).map(entry=>{
 const i=entry.indexOf('\t');
 const [mode,type,sha]=entry.slice(0,i).split(' ');
 return [entry.slice(i+1),{mode,type,sha}];
}));
const tracked=parseTree(git(['ls-tree','-r','-z','--full-tree','HEAD']));
let sourceTree=null;
const args=process.argv.slice(2);
if(args.length){
 assert.equal(args.length,2,'Use --source-tree <checkout>');
 assert.equal(args[0],'--source-tree');
 assert.ok(args[1],'Source checkout required');
 assert.equal(git(['-C',args[1],'rev-parse','HEAD']).trim(),m.source,'PR1 checkout SHA mismatch');
 sourceTree=parseTree(git(['-C',args[1],'ls-tree','-r','-z','--full-tree','HEAD']));
}
const retired=['migrations/0053_enterprise_service_catalog_pricing.sql','migrations/0054_flexguard_enterprise_suite.sql','migrations/0055_enterprise_cyber_grc_cti_bi_ops.sql','migrations/0056_vapt_dfir_soc_sla_enterprise.sql'];
for(const path of retired)assert.ok(!tracked.has(path),'Legacy migration must not be restored: '+path);
// Known native counterparts are traceability links, not semantic closure.
const counterparts={
 "migrations/0053_enterprise_service_catalog_pricing.sql":["deployment/hostinger/migrations/0067_enterprise_service_catalog.sql","deployment/hostinger/migrations/0068_catalog_pricing_workflow.sql","deployment/hostinger/migrations/0069_catalog_boq_binding.sql","deployment/hostinger/migrations/0072_native_feature_governance.sql","deployment/hostinger/migrations/0089_native_pricing_mandays_emergency.sql","deployment/hostinger/migrations/0090_native_pricing_fixed_tm.sql","deployment/hostinger/migrations/0091_native_pricing_recurring.sql","deployment/hostinger/migrations/0092_native_pricing_tier_volume.sql","deployment/hostinger/migrations/0093_native_pricing_bundle_value.sql"],
 "migrations/0054_flexguard_enterprise_suite.sql":["deployment/hostinger/migrations/0057_flexguard_native_enterprise.sql","deployment/hostinger/migrations/0063_flexguard_product_terms.sql","deployment/hostinger/migrations/0064_flexguard_product_commands.sql","deployment/hostinger/migrations/0065_flexguard_contract_binding.sql","deployment/hostinger/migrations/0066_flexguard_psa_bridge.sql","deployment/hostinger/migrations/0082_native_flexguard_service_request.sql","deployment/hostinger/migrations/0083_native_flexguard_portal.sql","deployment/hostinger/migrations/0085_native_fg_portal_acceptance_binding.sql","deployment/hostinger/migrations/0088_flexguard_expiry_recovery_evidence.sql"],
 "migrations/0055_enterprise_cyber_grc_cti_bi_ops.sql":["deployment/hostinger/migrations/0073_native_operations_queue.sql","deployment/hostinger/migrations/0074_native_job_recovery.sql","deployment/hostinger/migrations/0081_native_cti_grc_registers.sql","deployment/hostinger/migrations/0084_native_backup_drill.sql","deployment/hostinger/migrations/0086_native_technical_team_scope.sql","deployment/hostinger/migrations/0087_native_cti_grc_lifecycle.sql"],
 "migrations/0056_vapt_dfir_soc_sla_enterprise.sql":["deployment/hostinger/migrations/0077_native_dfir_custody.sql","deployment/hostinger/migrations/0078_native_soc_sla.sql","deployment/hostinger/migrations/0079_native_vapt_engagement.sql","deployment/hostinger/migrations/0080_native_vapt_findings.sql","deployment/hostinger/migrations/0086_native_technical_team_scope.sql"],

 '.github/workflows/hostinger-candidate-ci.yml':[".github/workflows/hostinger-node22-build.yml",".github/workflows/business-hosting-release-contract-ci.yml",".github/workflows/native-schema-inventory-ci.yml"],
 'deployment/hostinger/rticore-worker.service':["deployment/hostinger/BUSINESS-HOSTING.md","scripts/native-operations-worker.mjs","scripts/run-native-sales-cron.mjs","scripts/business-iam-cleanup.mjs"],
 'deployment/hostinger/rticore.service':["deployment/hostinger/BUSINESS-HOSTING.md","scripts/start-hostinger.mjs"],
 'scripts/hostinger-worker.mjs':["scripts/native-operations-worker.mjs","scripts/run-native-sales-cron.mjs"],
 'src/lib/flexguard-enterprise.ts':["src/app/api/erp/flexguard-enterprise/route.ts","deployment/hostinger/migrations/0057_flexguard_native_enterprise.sql","deployment/hostinger/migrations/0066_flexguard_psa_bridge.sql"],
 'tests/enterprise-pricing-catalog.test.cjs':["tests/enterprise-pricing-core.test.cjs","tests/native-commercial-residual.test.cjs"],
 'tests/enterprise-v4-batch19-20.test.cjs':["tests/native-commercial-residual.test.cjs","tests/native-operations-center.test.mjs","tests/native-cti-grc-acceptance.sql"],
 'tests/flexguard-enterprise-uat.test.cjs':["tests/flexguard-product-terms-acceptance.sql","tests/native-commercial-residual.test.cjs"],
 'tests/hostinger-postgres-server.test.cjs':["tests/rticore-postgres-atomic-live.test.cjs","tests/postgres-canonical-triggers-live.test.cjs","tests/finance-entity-constraints-live.test.cjs","tests/native-operations-queue-acceptance.sql","tests/native-sales-cron.test.mjs"],
 'tests/hostinger-production-safety.test.cjs':["tests/native-hostinger-boundary.test.mjs","tests/hostinger-config.test.mjs","tests/wave07-finance-access.test.mjs"],
 'tests/rticore-enterprise-uat-v4.test.cjs':["tests/rticore-erp-uat-catalog.test.cjs","tests/rti-finance-uat-520.test.cjs","scripts/native-uat-review-register.mjs"],
 'src/app/api/erp/cyber-delivery/route.ts':['src/app/api/erp/cyber-operations/route.ts','src/app/api/erp/technical-registers/route.ts'],
 'src/app/api/erp/cyber-grc-cti/route.ts':['src/app/api/erp/cyber-operations/route.ts','src/app/api/erp/technical-registers/route.ts'],
 'src/app/erp/cyber-delivery/page.tsx':['src/app/erp/cyber-operations/page.tsx','src/app/erp/technical-registers/page.tsx'],
 'src/app/erp/cyber-grc-cti/page.tsx':['src/app/erp/cyber-operations/page.tsx','src/app/erp/technical-registers/page.tsx'],
 'src/app/erp/executive-command/page.tsx':['src/app/erp/operations-center/page.tsx','src/app/erp/operations-center/ExecutiveSummary.tsx','src/app/api/erp/executive-command/route.ts'],
 'src/app/erp/pricing-simulator/page.tsx':['src/app/erp/service-catalog/page.tsx','src/app/erp/service-catalog/PricingEvidence.tsx','src/app/api/erp/pricing-engine/route.ts'],
 'scripts/hostinger-job-engine.mjs':['scripts/native-operations-worker.mjs'],
 'scripts/hostinger-worker-telemetry.mjs':['src/app/api/erp/executive-command/route.ts','src/app/erp/operations-center/ExecutiveSummary.tsx','scripts/native-operations-worker.mjs'],
 'scripts/hostinger-sales-alerts.mjs':['automation/sales-cron/native-postgres.mjs','scripts/run-native-sales-cron.mjs','tests/native-sales-cron.test.mjs'],
 'scripts/hostinger-backup-restore-drill.mjs':['scripts/ci-native-migration-rehearsal.sh','src/app/api/erp/backup-drills/route.ts','src/app/erp/operations-center/BackupDrills.tsx'],
};
for(const [source,targets] of Object.entries(counterparts)){
 assert.ok(m.files.some(f=>f.path===source),'Unknown mapped source: '+source);
 for(const target of targets)assert.equal(tracked.get(target)?.type,'blob','Missing mapped counterpart: '+target);
}
// Produce a quantitative per-file source/target review aid, never a sign-off.
function diffStat(path,current){
 if(!sourceTree||!current)return null;
 const result=spawnSync('git',['diff','--no-index','--numstat','--no-renames','--',resolve(args[1],path),resolve(path)],{encoding:'utf8',maxBuffer:1024*1024});
 assert.ok(!result.error&&(result.status===0||result.status===1),'Source/target diff failed: '+path);
 if(!result.stdout.trim())return {added:0,deleted:0};
 const [added,deleted]=result.stdout.trim().split('\t');
 return {added:added==='-'?null:Number(added),deleted:deleted==='-'?null:Number(deleted)};
}
const files=m.files.map(f=>{
 assert.match(f.source,valid);
 if(sourceTree){assert.equal(sourceTree.get(f.path)?.type,'blob','Source file missing: '+f.path);assert.equal(sourceTree.get(f.path)?.sha,f.source,'Original source blob mismatch: '+f.path);}
 if(f.target!==null) assert.match(f.target,valid);
 assert.equal(f.disposition,f.source===f.target?'identical':f.target===null?(f.path.startsWith('docs/')?'historical-reference':'native-port-review'):'semantic-review');
 const current=tracked.get(f.path);
 const sha=current?.type==='blob'?current.sha:null;
 if(f.disposition==='identical')assert.equal(sha,f.source,'Previously identical file drift: '+f.path);
 const status=sha===f.source?'source-identical':retired.includes(f.path)?'legacy-migration-excluded':f.disposition==='historical-reference'&&sha===null?'historical-reference':sha===null?'native-port-review-required':'semantic-review-required';
 const targetPaths=[...new Set([...(sha?[f.path]:[]),...(counterparts[f.path]||[])])];
 return {path:f.path,source_sha:f.source,source_blob_verified:sourceTree!==null,baseline_sha:f.target,current_sha:sha,status,changed_since_baseline:sha!==f.target,target_candidates:targetPaths.map(path=>({path,sha:tracked.get(path).sha})),diff_stat:diffStat(f.path,sha),independent_review_required:!['source-identical','historical-reference'].includes(status),mapping_status:sha===f.source?'identical':targetPaths.length?'candidate-not-certified':'unmapped-or-excluded'};
});
const migrations=nativeMigrationManifest();
assert.equal(new Set(migrations.map(x=>x.path)).size,migrations.length,'Duplicate native migration path');
for(const migration of migrations)assert.equal(tracked.get(migration.path)?.type,'blob','Untracked native migration: '+migration.path);
const migrationPaths=new Set(migrations.map(x=>x.path));
for(const source of retired){
 assert.ok(counterparts[source]?.length,'Missing native replacement mapping: '+source);
 for(const target of counterparts[source])assert.ok(migrationPaths.has(target),'Legacy replacement not in reviewed native manifest: '+target);
}
const counts=Object.fromEntries([...new Set(files.map(f=>f.status))].map(s=>[s,files.filter(f=>f.status===s).length]));
console.log(JSON.stringify({scope:'current-head source inventory; not semantic or functional certification',source_sha:m.source,inventory_baseline_sha:m.baseline,head_sha:head,source_tree_verified:sourceTree!==null,inventory:files.length,counts,native_migration_paths:migrations,unresolved:files.filter(f=>f.independent_review_required).length,certified:false,files},null,2));
