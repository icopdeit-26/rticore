-- V24.4: isolated rehearsal only, connect directly as rticore_app.
-- Verify branch identity externally; this fixture never touches application tables.
-- Uses synthetic temporary rows, FORCE RLS, rollback-only subtransaction.
-- Proposed GUC names are trusted application assertions, not authenticated identities.
DO $v244$
DECLARE n integer; denied integer:=0;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'WRONG_RUNTIME_ROLE'; END IF;
 BEGIN
 CREATE TEMP TABLE v244_cams_policy (id text PRIMARY KEY,source_tenant_id text NOT NULL,legal_entity_id text NOT NULL) ON COMMIT DROP;
 INSERT INTO v244_cams_policy VALUES ('a','source-a','entity-a'),('b','source-b','entity-a'),('c','source-a','entity-b');
 ALTER TABLE v244_cams_policy ENABLE ROW LEVEL SECURITY;
 ALTER TABLE v244_cams_policy FORCE ROW LEVEL SECURITY;
 CREATE POLICY v244_scope ON v244_cams_policy FOR ALL TO rticore_app
 USING(source_tenant_id=nullif(current_setting('rticore.cams_source_tenant_id',true),'') AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''))
 WITH CHECK(source_tenant_id=nullif(current_setting('rticore.cams_source_tenant_id',true),'') AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''));
 PERFORM set_config('rticore.cams_source_tenant_id','',true),set_config('rticore.legal_entity_id','',true);
 SELECT count(*) INTO n FROM v244_cams_policy; IF n<>0 THEN RAISE EXCEPTION 'UNSCOPED_READ'; END IF;
 PERFORM set_config('rticore.cams_source_tenant_id','source-a',true),set_config('rticore.legal_entity_id','entity-a',true);
 SELECT count(*) INTO n FROM v244_cams_policy; IF n<>1 THEN RAISE EXCEPTION 'SCOPE_COUNT'; END IF;
 SELECT count(*) INTO n FROM v244_cams_policy WHERE id IN ('b','c'); IF n<>0 THEN RAISE EXCEPTION 'CROSS_SCOPE_READ'; END IF;
 PERFORM 1 FROM v244_cams_policy WHERE id='a' FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'OWN_LOCK_DENIED'; END IF;
 INSERT INTO v244_cams_policy VALUES ('d','source-a','entity-a');
 BEGIN INSERT INTO v244_cams_policy VALUES ('e','source-b','entity-a'); EXCEPTION WHEN insufficient_privilege THEN denied:=denied+1; END;
 BEGIN INSERT INTO v244_cams_policy VALUES ('f','source-a','entity-b'); EXCEPTION WHEN insufficient_privilege THEN denied:=denied+1; END;
 UPDATE v244_cams_policy SET legal_entity_id='entity-a' WHERE id='c'; GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'CROSS_SCOPE_UPDATE'; END IF;
 DELETE FROM v244_cams_policy WHERE id='b'; GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'CROSS_SCOPE_DELETE'; END IF;
 IF denied<>2 THEN RAISE EXCEPTION 'INSERT_DENIAL_COUNT'; END IF;
 RAISE EXCEPTION USING ERRCODE='ZX244',MESSAGE='ROLLBACK_TEST';
 EXCEPTION WHEN SQLSTATE 'ZX244' THEN IF SQLERRM<>'ROLLBACK_TEST' THEN RAISE; END IF;
 END;
 IF to_regclass('pg_temp.v244_cams_policy') IS NOT NULL THEN RAISE EXCEPTION 'TEMP_REMAINED'; END IF;
END $v244$;
