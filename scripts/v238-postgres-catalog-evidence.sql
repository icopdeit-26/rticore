-- V23.8: deterministic, read-only catalog evidence; run separately on each approved branch.
-- No customer data, credentials, function bodies or policy expressions are emitted.
-- psql -X -A -t -v ON_ERROR_STOP=1 -f scripts/v238-postgres-catalog-evidence.sql
WITH tables AS (
 SELECT c.relname AS name,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND a.attnum>0 AND NOT a.attisdropped) AS tenant_scoped,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='legal_entity_id' AND a.attnum>0 AND NOT a.attisdropped) AS entity_scoped
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
), routines AS (
 SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature,
 p.prosecdef AS security_definer
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
), sequences AS (
 SELECT relname AS name FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='S'
), policies AS (
 SELECT tablename AS table_name,policyname AS name,cmd AS command FROM pg_policies WHERE schemaname='public'
), foreign_keys AS (
 SELECT c.relname AS table_name,k.conname AS name,k.convalidated AS validated
 FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
 WHERE k.contype='f' AND c.relnamespace='public'::regnamespace
)
SELECT jsonb_build_object(
 'format','rticore-catalog-evidence-v1',
 'database',current_database(),
 'postgres_version',current_setting('server_version'),
 'native_ledger_present',to_regclass('rticore_migration_control.applied') IS NOT NULL,
 'native_target_present',to_regclass('rticore_migration_control.target') IS NOT NULL,
 'tables',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY name) FROM tables t),'[]'::jsonb),
 'routines',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY signature) FROM routines r),'[]'::jsonb),
 'sequences',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY name) FROM sequences s),'[]'::jsonb),
 'policies',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY table_name,name) FROM policies p),'[]'::jsonb),
 'foreign_keys',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY table_name,name) FROM foreign_keys f),'[]'::jsonb)
) AS evidence;
