-- Disposable CI acceptance only; NOT a deployable migration. All DDL/fixtures roll back.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'cams_docking_ci' OR current_user <> 'cams_ci' OR session_user <> 'cams_ci' THEN
  RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED';
 END IF;
END $guard$;
CREATE ROLE v256_cams_probe NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v256_cams_probe;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.rticore_cams_finance_inbox TO v256_cams_probe;
INSERT INTO public.rticore_cams_finance_inbox(id,source_tenant_id,source_journal_id,idempotency_key,payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json)
VALUES ('v256-a','v256-source-a','v256-ja','v256-ka','synthetic','v256-entity-a','2026-11','{}','[]'),
 ('v256-b','v256-source-b','v256-jb','v256-kb','synthetic','v256-entity-a','2026-11','{}','[]'),
 ('v256-c','v256-source-a','v256-jc','v256-kc','synthetic','v256-entity-b','2026-11','{}','[]');
ALTER TABLE public.rticore_cams_finance_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_cams_finance_inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY v256_cams_scope ON public.rticore_cams_finance_inbox FOR ALL TO v256_cams_probe
 USING (nullif(current_setting('rticore.tenant_id',true),'')='defendit360'
 AND source_tenant_id=nullif(current_setting('rticore.cams_source_tenant_id',true),'')
 AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''))
 WITH CHECK (nullif(current_setting('rticore.tenant_id',true),'')='defendit360'
 AND source_tenant_id=nullif(current_setting('rticore.cams_source_tenant_id',true),'')
 AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''));
SET LOCAL ROLE v256_cams_probe;
DO $test$
DECLARE n integer;
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_cams_finance_inbox) THEN RAISE EXCEPTION 'UNSCOPED_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 PERFORM set_config('rticore.cams_source_tenant_id','v256-source-a',true);
 PERFORM set_config('rticore.legal_entity_id','v256-entity-a',true);
 IF (SELECT count(*) FROM public.rticore_cams_finance_inbox)<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_cams_finance_inbox WHERE id='v256-a') THEN RAISE EXCEPTION 'SCOPE_READ_FAILURE'; END IF;
 BEGIN
 INSERT INTO public.rticore_cams_finance_inbox(id,source_tenant_id,source_journal_id,idempotency_key,payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json)
 VALUES ('v256-denied','v256-source-b','v256-jd','v256-kd','synthetic','v256-entity-a','2026-11','{}','[]');
 RAISE EXCEPTION 'CROSS_SOURCE_INSERT_PERMITTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
 INSERT INTO public.rticore_cams_finance_inbox(id,source_tenant_id,source_journal_id,idempotency_key,payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json)
 VALUES ('v256-denied','v256-source-a','v256-jd','v256-kd','synthetic','v256-entity-b','2026-11','{}','[]');
 RAISE EXCEPTION 'CROSS_ENTITY_INSERT_PERMITTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO public.rticore_cams_finance_inbox(id,source_tenant_id,source_journal_id,idempotency_key,payload_hash,legal_entity_id,period_code,payload_json,mapped_lines_json)
 VALUES ('v256-ok','v256-source-a','v256-jok','v256-kok','synthetic','v256-entity-a','2026-11','{}','[]');
 BEGIN
 UPDATE public.rticore_cams_finance_inbox SET payload_hash='changed' WHERE id='v256-a';
 RAISE EXCEPTION 'MUTATION_PERMITTED';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'CAMS_FINANCE_INBOX_IMMUTABLE' THEN RAISE; END IF; END;
 DELETE FROM public.rticore_cams_finance_inbox WHERE id='v256-b';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'CROSS_SOURCE_DELETE_PERMITTED'; END IF;
 PERFORM set_config('rticore.tenant_id','wrong-tenant',true);
 IF EXISTS(SELECT 1 FROM public.rticore_cams_finance_inbox) THEN RAISE EXCEPTION 'WRONG_TENANT_READ'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
