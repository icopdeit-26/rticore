-- Read-only inventory of tables without FORCE RLS, including candidate FK paths.
WITH t AS (SELECT c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND a.attnum>0 AND NOT a.attisdropped) AS tenant,
 EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='legal_entity_id' AND a.attnum>0 AND NOT a.attisdropped) AS entity
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p'))
SELECT t.relname AS name,t.tenant,t.entity,coalesce((SELECT jsonb_agg(jsonb_build_object('parent',p.relname,'parent_entity',p.entity,'fk',pg_get_constraintdef(f.oid)) ORDER BY f.conname) FROM pg_constraint f JOIN t p ON p.oid=f.confrelid WHERE f.conrelid=t.oid AND f.contype='f'),'[]'::jsonb) AS parents FROM t WHERE NOT t.relforcerowsecurity ORDER BY t.relname;
