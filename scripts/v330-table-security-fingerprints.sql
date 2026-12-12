-- Catalog-only security fingerprints; never return policy expressions or business data.
-- Every table has a row, including tables without policies. A missing runtime role
-- yields NULL privileges rather than an incorrectly reassuring false.
WITH security_defs AS (
 SELECT jsonb_build_array(c.relname)::text AS identity,
 jsonb_build_array(c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner),
   to_regrole('rticore_app') IS NOT NULL,
   pg_has_role(to_regrole('rticore_app')::oid,c.relowner,'MEMBER'),
   has_table_privilege(to_regrole('rticore_app')::oid,c.oid,'SELECT'),
   has_table_privilege(to_regrole('rticore_app')::oid,c.oid,'INSERT'),
   has_table_privilege(to_regrole('rticore_app')::oid,c.oid,'UPDATE'),
   has_table_privilege(to_regrole('rticore_app')::oid,c.oid,'DELETE'),
   has_table_privilege(to_regrole('rticore_app')::oid,c.oid,'TRUNCATE'),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polpermissive,
     ARRAY(SELECT CASE WHEN x.role_oid=0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.role_oid) END
       FROM unnest(p.polroles) AS x(role_oid) ORDER BY 1),
     pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname)
     FROM pg_policy p WHERE p.polrelid=c.oid),'[]'::jsonb)
 )::text AS definition
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
)
SELECT 'table_security' AS kind,encode(sha256(convert_to(identity,'UTF8')),'hex') AS identity_hash,
 encode(sha256(convert_to(definition,'UTF8')),'hex') AS fingerprint
FROM security_defs ORDER BY identity_hash;
