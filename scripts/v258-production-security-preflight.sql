-- Read-only production certification preflight; no data or DDL mutation.
BEGIN READ ONLY;
SELECT current_database() AS database_name,
 to_regclass('rticore_migration_control.applied') IS NOT NULL AS native_ledger_present,
 EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
 WHERE t.tgrelid=to_regclass('public.rticore_finance_role_assignments')
 AND t.tgname='rticore_fin_role_review' AND t.tgenabled IN ('O','A')
 AND position('to_jsonb(NEW)' in p.prosrc)>0) AS finance_immutability_guard,
 (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND relforcerowsecurity) AS force_rls_tables;
SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,
 has_table_privilege('rticore_app',c.oid,'SELECT') AS app_select
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
 AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','source_tenant_id','legal_entity_id'))
 ORDER BY c.relname;
ROLLBACK;
