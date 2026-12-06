-- Catalog-only RLS remediation inventory. No policy or grant changes.
-- A tenant column does not prove legal-entity scope; foreign keys are review candidates only.
SELECT c.relname AS table_name,
 ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','source_tenant_id','legal_entity_id','business_unit_id','department_id') ORDER BY a.attname) AS scope_columns,
 CASE WHEN EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname='source_tenant_id') THEN 'source_entity_review'
 WHEN EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname='legal_entity_id') THEN 'direct_entity_review'
 ELSE 'tenant_or_parent_review' END AS scope_candidate,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('constraint',k.conname,'parent',k.confrelid::regclass::text,'definition',pg_get_constraintdef(k.oid),'validated',k.convalidated) ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='f'),'[]'::jsonb) AS foreign_keys,
 has_table_privilege('rticore_app',c.oid,'INSERT') AS app_insert,
 has_table_privilege('rticore_app',c.oid,'UPDATE') AS app_update,
 has_table_privilege('rticore_app',c.oid,'DELETE') AS app_delete
FROM pg_class c
WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
 AND NOT c.relrowsecurity AND has_table_privilege('rticore_app',c.oid,'SELECT')
 AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('tenant_id','source_tenant_id','legal_entity_id'))
ORDER BY c.relname;
