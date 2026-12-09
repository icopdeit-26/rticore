-- Candidate personal report RLS. Disposable CI only; never deploy these policies.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'cams_docking_ci' OR current_user<>'cams_ci' OR session_user<>'cams_ci' THEN RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED'; END IF;
END $guard$;
INSERT INTO public.rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,rowid) VALUES
 ('v285-report-a','v285-tenant-a','Synthetic A','v285-owner-a@example.invalid','{}',-28501),
 ('v285-report-b','v285-tenant-a','Synthetic B','v285-owner-b@example.invalid','{}',-28502),
 ('v285-report-c','v285-tenant-b','Synthetic C','v285-owner-a@example.invalid','{}',-28503);
CREATE ROLE v285_report_probe NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v285_report_probe;
GRANT SELECT,INSERT,UPDATE ON public.rticore_report_definitions TO v285_report_probe;
ALTER TABLE public.rticore_report_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_report_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY v285_report_owner_scope ON public.rticore_report_definitions FOR ALL TO v285_report_probe
 USING (tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND owner_email=nullif(current_setting('rticore.report_owner_email',true),''))
 WITH CHECK (tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND owner_email=nullif(current_setting('rticore.report_owner_email',true),''));
SET LOCAL ROLE v285_report_probe;
DO $test$
DECLARE n bigint;
BEGIN
 PERFORM set_config('rticore.tenant_id','',true);
 PERFORM set_config('rticore.report_owner_email','',true);
 IF NOT row_security_active('public.rticore_report_definitions'::regclass) OR EXISTS(SELECT 1 FROM public.rticore_report_definitions) THEN RAISE EXCEPTION 'UNSCOPED_REPORT_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','v285-tenant-a',true);
 IF EXISTS(SELECT 1 FROM public.rticore_report_definitions) THEN RAISE EXCEPTION 'TENANT_ONLY_REPORT_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','',true);
 PERFORM set_config('rticore.report_owner_email','v285-owner-a@example.invalid',true);
 IF EXISTS(SELECT 1 FROM public.rticore_report_definitions) THEN RAISE EXCEPTION 'OWNER_ONLY_REPORT_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','v285-tenant-a',true);
 IF (SELECT count(*) FROM public.rticore_report_definitions)<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_report_definitions WHERE id='v285-report-a') THEN RAISE EXCEPTION 'REPORT_SCOPE_READ'; END IF;
 INSERT INTO public.rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,rowid) VALUES('v285-report-new','v285-tenant-a','Synthetic new','v285-owner-a@example.invalid','{}',-28504);
 IF NOT EXISTS(SELECT 1 FROM public.rticore_report_definitions WHERE id='v285-report-new') THEN RAISE EXCEPTION 'OWN_REPORT_INSERT_MISSING'; END IF;
 BEGIN
  INSERT INTO public.rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,rowid) VALUES('v285-report-deny-owner','v285-tenant-a','Denied','v285-owner-b@example.invalid','{}',-28505);
  RAISE EXCEPTION 'CROSS_OWNER_INSERT_ACCEPTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  INSERT INTO public.rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,rowid) VALUES('v285-report-deny-tenant','v285-tenant-b','Denied','v285-owner-a@example.invalid','{}',-28506);
  RAISE EXCEPTION 'CROSS_TENANT_INSERT_ACCEPTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.rticore_report_definitions SET title='Updated',version=2 WHERE id='v285-report-a';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_report_definitions WHERE id='v285-report-a' AND version=2 AND title='Updated') THEN RAISE EXCEPTION 'OWN_REPORT_UPDATE_FAILED'; END IF;
 UPDATE public.rticore_report_definitions SET title='Denied' WHERE id IN ('v285-report-b','v285-report-c');
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'CROSS_SCOPE_UPDATE_ACCEPTED'; END IF;
 BEGIN
  UPDATE public.rticore_report_definitions SET owner_email='v285-owner-b@example.invalid' WHERE id='v285-report-a';
  RAISE EXCEPTION 'OWNER_REASSIGN_ACCEPTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  UPDATE public.rticore_report_definitions SET tenant_id='v285-tenant-b' WHERE id='v285-report-a';
  RAISE EXCEPTION 'TENANT_REASSIGN_ACCEPTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_table_privilege(current_user,'public.rticore_report_definitions','DELETE') THEN RAISE EXCEPTION 'REPORT_DELETE_GRANTED'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
