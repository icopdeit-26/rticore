-- V24.9 read-only definition fingerprints; no customer rows or function bodies returned.
-- Compare by (kind,identity_hash), never by truncated display names or object OIDs.
-- Run with the same PostgreSQL major version and search_path on both targets.
WITH defs AS (
SELECT jsonb_build_array(c.relname)::text AS identity,'columns' AS kind,string_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))::text,E'\n' ORDER BY a.attnum) AS definition FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') GROUP BY c.relname
UNION ALL SELECT jsonb_build_array(c.relname,k.conname)::text,'constraint',jsonb_build_array(pg_get_constraintdef(k.oid),k.convalidated,k.condeferrable,k.condeferred)::text FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid WHERE c.relnamespace='public'::regnamespace
UNION ALL SELECT jsonb_build_array(c.relname,i.relname)::text,'index',jsonb_build_array(pg_get_indexdef(i.oid),x.indisvalid,x.indisready)::text FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid WHERE c.relnamespace='public'::regnamespace
UNION ALL SELECT jsonb_build_array(c.relname,t.tgname)::text,'trigger',jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled)::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal
UNION ALL SELECT jsonb_build_array(p.proname,pg_get_function_identity_arguments(p.oid))::text,'routine',pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p')
) SELECT kind,encode(sha256(convert_to(identity,'UTF8')),'hex') AS identity_hash,encode(sha256(convert_to(definition,'UTF8')),'hex') AS fingerprint FROM defs ORDER BY kind,identity_hash;
