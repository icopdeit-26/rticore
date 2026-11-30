-- V14 AI-04/05/06: read-only catalog inventory. Run separately on each approved
-- database and compare by object_kind + object_key. Never use this as a release receipt.
-- Only catalog metadata is read; no customer rows, credentials, or DDL.
WITH tables AS (
 SELECT c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relowner
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p')
), objects AS (
 SELECT 'table'::text AS object_kind,t.relname::text AS object_key,
 jsonb_build_object('rls',t.relrowsecurity,'force_rls',t.relforcerowsecurity,
 'runtime_owns',pg_get_userbyid(t.relowner)='rticore_app',
 'runtime_select',has_table_privilege('rticore_app',t.oid,'SELECT'),
 'runtime_insert',has_table_privilege('rticore_app',t.oid,'INSERT'),
 'runtime_update',has_table_privilege('rticore_app',t.oid,'UPDATE'),
 'runtime_delete',has_table_privilege('rticore_app',t.oid,'DELETE'),
 'tenant_column',EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attname='tenant_id' AND NOT a.attisdropped),
 'entity_column',EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attname='legal_entity_id' AND NOT a.attisdropped),
 'policy_count',(SELECT count(*) FROM pg_policy p WHERE p.polrelid=t.oid)) AS metadata
 FROM tables t
 UNION ALL
 SELECT 'routine',p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
 jsonb_build_object('security_definer',p.prosecdef,'kind',p.prokind,'volatility',p.provolatile,
 'runtime_execute',has_function_privilege('rticore_app',p.oid,'EXECUTE'))
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public'
 UNION ALL
 SELECT 'runtime_role',rolname::text,jsonb_build_object('superuser',rolsuper,'bypass_rls',rolbypassrls,'create_role',rolcreaterole,'create_db',rolcreatedb)
 FROM pg_roles WHERE rolname='rticore_app'
)
SELECT object_kind,object_key,metadata FROM objects ORDER BY object_kind,object_key;
