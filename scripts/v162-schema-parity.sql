-- V16.2: read-only canonical public catalog fingerprints. No business rows.
-- Export using psql -X -v ON_ERROR_STOP=1 -At -f scripts/v162-schema-parity.sql
-- Compare the two sorted outputs byte for byte; a difference is a release hold.
-- Run as the same independently verified catalog role on both isolated targets.
WITH objects AS (
 SELECT 'table_columns' AS kind,c.relname::text AS key,
  jsonb_agg(jsonb_build_array(a.attname::text,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity::text,a.attgenerated::text,coalesce(pg_get_expr(d.adbin,d.adrelid),'')) ORDER BY a.attnum)::text AS definition
 FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
 LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') GROUP BY c.relname
 UNION ALL SELECT 'routine',p.proname::text||'('||pg_get_function_identity_arguments(p.oid)||')',pg_get_functiondef(p.oid)
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p','w')
 UNION ALL SELECT 'constraint',c.relname::text||'.'||x.conname::text,jsonb_build_array(pg_get_constraintdef(x.oid),x.convalidated)::text
 FROM pg_constraint x JOIN pg_class c ON c.oid=x.conrelid WHERE c.relnamespace='public'::regnamespace
 UNION ALL SELECT 'trigger',c.relname::text||'.'||t.tgname::text,jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled::text)::text
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal
 UNION ALL SELECT 'index',tablename::text||'.'||indexname::text,indexdef FROM pg_indexes WHERE schemaname='public'
)
SELECT kind,key,encode(sha256(convert_to(definition,'UTF8')),'hex') AS digest FROM objects ORDER BY kind COLLATE "C",key COLLATE "C";
