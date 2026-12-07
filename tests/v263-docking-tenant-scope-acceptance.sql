-- Disposable CI only: candidate tenant-global configuration READ isolation.
-- Dedicated synthetic roles; runtime identity/role binding is not certified by this test.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'cams_docking_ci' OR current_user<>'cams_ci' OR session_user<>'cams_ci' THEN RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED'; END IF;
END $guard$;
INSERT INTO public.rticore_finance_docking_connections(id,tenant_id,rticore_endpoint,webhook_secret_sha256,subscribed_events_json,configured_by)
VALUES ('v263-dock-a','defendit360','https://synthetic-a.example.invalid',repeat('a',64),'[]','ci'),
 ('v263-dock-b','v263-other-tenant','https://synthetic-b.example.invalid',repeat('b',64),'[]','ci');
CREATE ROLE v263_dock_admin NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE v263_dock_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v263_dock_admin,v263_dock_reader;
GRANT SELECT ON public.rticore_finance_docking_connections TO v263_dock_admin,v263_dock_reader;
ALTER TABLE public.rticore_finance_docking_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_docking_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY v263_dock_global_read ON public.rticore_finance_docking_connections FOR SELECT TO v263_dock_admin
 USING (tenant_id=nullif(current_setting('rticore.tenant_id',true),''));
SET LOCAL ROLE v263_dock_admin;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections) THEN RAISE EXCEPTION 'UNSCOPED_DOCKING_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 IF (SELECT count(*) FROM public.rticore_finance_docking_connections WHERE id LIKE 'v263-dock-%')<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections WHERE id='v263-dock-a') THEN RAISE EXCEPTION 'DOCKING_TENANT_SCOPE_FAILURE'; END IF;
 IF EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections WHERE id='v263-dock-b') THEN RAISE EXCEPTION 'CROSS_TENANT_DOCKING_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','v263-other-tenant',true);
 IF EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections WHERE id='v263-dock-a') OR NOT EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections WHERE id='v263-dock-b') THEN RAISE EXCEPTION 'DOCKING_SCOPE_SWITCH_FAILURE'; END IF;
 BEGIN
 UPDATE public.rticore_finance_docking_connections SET connection_status='disconnected' WHERE id='v263-dock-b';
 RAISE EXCEPTION 'READ_ROLE_MUTATION_PERMITTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
SET LOCAL ROLE v263_dock_reader;
DO $test$
BEGIN
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 IF EXISTS(SELECT 1 FROM public.rticore_finance_docking_connections) THEN RAISE EXCEPTION 'UNAUTHORIZED_DOCKING_ROLE_READ'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
