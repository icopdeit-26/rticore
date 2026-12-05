-- V23 read-only catalog preflight. No customer rows or connection secrets.
-- Run on independently verified targets using the same catalog role.
-- A matching digest is catalog evidence only, never a release authorization.
WITH app AS (
 SELECT oid,rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole
 FROM pg_roles WHERE rolname='rticore_app'
), tables AS (
 SELECT c.oid,c.relname,c.relowner,c.relrowsecurity,c.relforcerowsecurity
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
), objects AS (
 SELECT 'runtime_role'::text AS kind,'rticore_app'::text AS key,
 coalesce((SELECT jsonb_build_array(rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole)::text FROM app),'MISSING') AS definition
 UNION ALL
 SELECT 'table_security',t.relname::text,
 jsonb_build_array(t.relrowsecurity,t.relforcerowsecurity,pg_get_userbyid(t.relowner),
 (SELECT pg_has_role(app.oid,t.relowner,'MEMBER') FROM app),
 (SELECT jsonb_agg(jsonb_build_array(privilege,has_table_privilege(app.oid,t.oid,privilege)) ORDER BY privilege COLLATE "C") FROM app CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(privilege)))::text
 FROM tables t
 UNION ALL
 SELECT 'policy',t.relname::text||'.'||p.polname::text,
 jsonb_build_array(p.polcmd::text,p.polpermissive,
 (SELECT jsonb_agg(role_name ORDER BY role_name COLLATE "C") FROM (SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r)::text END AS role_name FROM unnest(p.polroles) AS u(r)) names),
 pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))::text
 FROM pg_policy p JOIN tables t ON t.oid=p.polrelid
)
SELECT kind,key,encode(sha256(convert_to(definition,'UTF8')),'hex') AS digest
FROM objects ORDER BY kind COLLATE "C",key COLLATE "C";
