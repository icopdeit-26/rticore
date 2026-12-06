-- V25.2: catalog-only scope and effective application privilege inventory.
-- No DDL or application rows. Run separately on independently verified branches.
-- Fail if rticore_app is absent; do not interpret column naming as complete tenancy coverage.
WITH scope_tables AS (
 SELECT c.oid,c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname='tenant_id') AS direct_tenant,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname='source_tenant_id') AS source_tenant,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname='legal_entity_id') AS legal_entity
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p')
)
SELECT relname AS table_name,direct_tenant,source_tenant,legal_entity,
 relrowsecurity AS rls,relforcerowsecurity AS force_rls,
 (SELECT count(*) FROM pg_policy p WHERE p.polrelid=s.oid) AS policies,
 has_table_privilege('rticore_app',oid,'SELECT') AS app_select,
 has_table_privilege('rticore_app',oid,'INSERT') AS app_insert,
 has_table_privilege('rticore_app',oid,'UPDATE') AS app_update,
 has_table_privilege('rticore_app',oid,'DELETE') AS app_delete,
 pg_has_role('rticore_app',relowner,'MEMBER') AS app_owner_member
FROM scope_tables s WHERE direct_tenant OR source_tenant OR legal_entity ORDER BY relname;
