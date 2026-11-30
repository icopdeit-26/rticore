-- AL-11/12: owner-only rehearsal, NOT a production migration.
-- Run solely on a disposable, independently identified isolated Neon branch.
-- Requires empty business targets; synthetic data only. Do not expose the branch.
BEGIN;
DO $v161$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_admin_options) OR EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts) OR EXISTS(SELECT 1 FROM public.rticore_erp_org_units) THEN RAISE EXCEPTION 'Rehearsal requires empty target tables'; END IF;
 IF EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename IN ('rticore_admin_options','rticore_finance_cash_forecasts')) THEN RAISE EXCEPTION 'Unexpected existing policy'; END IF;
 INSERT INTO public.rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES ('v161-ea','v161-ta','v161-ea','Synthetic entity A','legal_entity','v161-test'),('v161-eb','v161-ta','v161-eb','Synthetic entity B','legal_entity','v161-test'),('v161-ec','v161-tb','v161-ec','Synthetic entity C','legal_entity','v161-test');
 INSERT INTO public.rticore_admin_options(id,tenant_id,group_key,option_value,option_label,updated_by) VALUES ('v161-oa','v161-ta','v161-test','option-a','Synthetic A','v161-test'),('v161-ob','v161-tb','v161-test','option-b','Synthetic B','v161-test');
 INSERT INTO public.rticore_finance_cash_forecasts(id,tenant_id,legal_entity_id,horizon_kind,bucket_label,bucket_start,bucket_end,opening_cash_cents,projected_closing_cents,generated_by) VALUES ('v161-ca','v161-ta','v161-ea','weekly_13w','v161-test','2026-11-30','2026-12-06',100,100,'v161-test'),('v161-cb','v161-ta','v161-eb','weekly_13w','v161-test','2026-11-30','2026-12-06',100,100,'v161-test'),('v161-cc','v161-tb','v161-ec','weekly_13w','v161-test','2026-11-30','2026-12-06',100,100,'v161-test');
 ALTER TABLE public.rticore_admin_options ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.rticore_admin_options FORCE ROW LEVEL SECURITY;
 CREATE POLICY v161_tenant_scope ON public.rticore_admin_options FOR ALL TO rticore_app USING(tenant_id=nullif(current_setting('rticore.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('rticore.tenant_id',true),''));
 ALTER TABLE public.rticore_finance_cash_forecasts ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.rticore_finance_cash_forecasts FORCE ROW LEVEL SECURITY;
 CREATE POLICY v161_entity_scope ON public.rticore_finance_cash_forecasts FOR ALL TO rticore_app USING(tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''));
END $v161$;
COMMIT;
-- GUCs are trusted application assertions, not independent identities.
-- Do not promote without same-connection membership checks, worker coverage,
-- policy/trigger interaction, pool reuse and authenticated application UAT.
