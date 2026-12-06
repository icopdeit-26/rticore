-- Read-only catalog audit. Candidate role rticore_app; actual Hostinger login must be verified separately.
-- No policy expression or customer rows emitted. Command coverage is not a proof of tenant isolation.
-- A missing permissive command may intentionally deny access; review before any change.
WITH scoped AS (
 SELECT c.oid,c.relname AS table_name,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND a.attnum>0 AND NOT a.attisdropped) AS tenant_scoped,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='legal_entity_id' AND a.attnum>0 AND NOT a.attisdropped) AS entity_scoped
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND (left(c.relname,8)='rticore_' OR left(c.relname,5)='cams_')
), coverage AS (
 SELECT s.*, has_table_privilege('rticore_app',s.oid,'SELECT') AS runtime_select,
 has_table_privilege('rticore_app',s.oid,'INSERT') AS runtime_insert,
 has_table_privilege('rticore_app',s.oid,'UPDATE') AS runtime_update,
 has_table_privilege('rticore_app',s.oid,'DELETE') AS runtime_delete,
 ARRAY(SELECT DISTINCT p.polcmd::text FROM pg_policy p WHERE p.polrelid=s.oid AND p.polpermissive AND EXISTS(SELECT 1 FROM unnest(p.polroles) r(role_oid) WHERE CASE WHEN r.role_oid=0 THEN true ELSE pg_has_role('rticore_app',r.role_oid,'USAGE') END) ORDER BY 1) AS permissive_commands
 FROM scoped s
)
SELECT table_name,tenant_scoped,entity_scoped,rls,force_rls,runtime_select,runtime_insert,runtime_update,runtime_delete,permissive_commands,
 CASE WHEN NOT rls THEN 'RLS_DISABLED' WHEN NOT force_rls THEN 'FORCE_DISABLED' WHEN (runtime_select AND NOT (permissive_commands && ARRAY['*','r'])) OR (runtime_insert AND NOT (permissive_commands && ARRAY['*','a'])) OR (runtime_update AND NOT (permissive_commands && ARRAY['*','w'])) OR (runtime_delete AND NOT (permissive_commands && ARRAY['*','d'])) THEN 'COMMAND_POLICY_REVIEW' ELSE 'POLICY_SEMANTICS_AND_UAT_REQUIRED' END AS disposition
FROM coverage WHERE tenant_scoped OR entity_scoped ORDER BY entity_scoped DESC,table_name;
