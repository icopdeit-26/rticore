// Synthetic CI-only cutover checkpoint: no production connection or DDL in this module.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {checkNativeCompletion} from './hostinger-native-completion.mjs';
export const MISSING_TABLES=[
  "rticore_feature_change_requests",
  "rticore_native_backup_drill",
  "rticore_native_cti_case",
  "rticore_native_cti_grc_lifecycle",
  "rticore_native_cti_ioc",
  "rticore_native_dfir_custody",
  "rticore_native_fg_portal_account",
  "rticore_native_fg_portal_audit",
  "rticore_native_fg_portal_binding",
  "rticore_native_fg_portal_credential",
  "rticore_native_fg_portal_grant",
  "rticore_native_fg_portal_rate",
  "rticore_native_fg_portal_session",
  "rticore_native_fg_portal_submission",
  "rticore_native_fg_service_event",
  "rticore_native_fg_service_request",
  "rticore_native_grc_control",
  "rticore_native_grc_control_test",
  "rticore_native_grc_engagement",
  "rticore_native_grc_risk",
  "rticore_native_job_recovery",
  "rticore_native_jobs",
  "rticore_native_soc_sla",
  "rticore_native_vapt_engagement",
  "rticore_native_vapt_finding",
  "rticore_native_vapt_finding_event"
];
const stableBusinessFields={
 rticore_sales_accounts:['id','tenant_id','legal_name','customer_number'],
 rticore_sales_opportunities:['id','tenant_id','company_id','stage','estimated_value_idr'],
 rticore_boq:['id','tenant_id','opportunity_id','quotation_number','status'],
 rticore_sales_releases:['id','tenant_id','opportunity_id','status','boq_id','proposal_sha256'],
 rticore_delivery_projects:['id','tenant_id','opportunity_id','customer_id','contract_cents','status'],
 rticore_service_contracts:['id','tenant_id','project_id','customer_id','model','status'],
 rticore_billing_invoices:['id','tenant_id','project_id','number','amount_cents','vat_cents','status'],
 rticore_billing_payments:['id','tenant_id','invoice_id','amount_cents','status'],
 rticore_document_library:['id','tenant_id','opportunity_id','sha256','byte_length']
};
const pricingMethods=['target_margin','cost_plus','mandays_based','emergency_service','fixed_price','time_and_material','subscription','retainer','tiered','volume_discount','bundle','value_based'];
const pricingCheck=methods=>"CHECK ((pricing_method = ANY (ARRAY["+methods.map(m=>"'"+m+"'::text").join(", ")+"])))";
export async function cutoverCheckpoint(client,phase){
 assert.ok(['before','after'].includes(phase));
 const id=(await client.query("SELECT current_database() AS db,current_user AS role,session_user AS login,current_setting('server_version_num')::int AS version")).rows[0];
 assert.equal(process.env.CI,'true');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(id.db,'rticore_full_ledger_ci');assert.equal(id.role,'cams_ci');assert.equal(id.login,'cams_ci');
 const tableRows=(await client.query("SELECT name,to_regclass('public.'||name) IS NOT NULL AS present FROM unnest($1::text[]) n(name) ORDER BY name",[MISSING_TABLES])).rows;
 assert.equal(tableRows.length,MISSING_TABLES.length);assert.ok(tableRows.every(r=>r.present===(phase==='after')),'expected 26 observed missing tables to transition together');
 const pricing=(await client.query("SELECT pg_get_constraintdef(oid) AS definition,convalidated AS validated FROM pg_constraint WHERE conrelid=to_regclass('public.rticore_catalog_pricing_snapshots') AND conname='rticore_catalog_pricing_snapshots_pricing_method_check'")).rows;
 const methods=phase==='before'?pricingMethods.slice(0,2):pricingMethods;
 assert.deepEqual(pricing,[{definition:pricingCheck(methods),validated:true}]);
 const business={};
 for(const [table,fields] of Object.entries(stableBusinessFields)){
  const result=await client.query('SELECT '+fields.join(',')+' FROM public.'+table+' ORDER BY tenant_id,id');
  assert.ok(result.rows.length>0,'synthetic business fixture required: '+table);
  business[table]={rows:result.rows.length,sha256:createHash('sha256').update(JSON.stringify(result.rows)).digest('hex')};
 }
 if(phase==='after')assert.equal((await checkNativeCompletion(client)).applied_ledger_verified,false);
 return {phase,postgres_major:Math.floor(id.version/10000),present_tables:tableRows.filter(r=>r.present).length,pricing_methods:methods.length,business};
}
export function verifyCutoverCheckpoint(before,after){
 assert.equal(before.phase,'before');assert.equal(after.phase,'after');assert.equal(before.postgres_major,after.postgres_major);
 assert.equal(before.present_tables,0);assert.equal(after.present_tables,26);assert.equal(before.pricing_methods,2);assert.equal(after.pricing_methods,12);
 assert.deepEqual(after.business,before.business,'historical synthetic business fields changed during migration');
 return {scope:'synthetic_ordered_upgrade_checkpoint',production_applied:false,production_certified:false,table_transition:'0/26 to 26/26',pricing_transition:'2/12 to 12/12',business_fields_preserved:true,before,after};
}
