-- AL-11/12: run after v161-business-rls-rehearsal-setup.sql as rticore_app
-- on the verified isolated branch only. psql -v ON_ERROR_STOP=1 -f <this-file>
BEGIN;
DO $v161$
DECLARE ids text[]; n integer;
BEGIN
 IF current_user <> 'rticore_app' OR session_user <> 'rticore_app' THEN RAISE EXCEPTION 'runtime login required'; END IF;
 PERFORM set_config('rticore.tenant_id','',true); PERFORM set_config('rticore.legal_entity_id','',true);
 IF EXISTS(SELECT 1 FROM public.rticore_admin_options) OR EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts) THEN RAISE EXCEPTION 'missing context leaked rows'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_admin_options;
 IF ids IS DISTINCT FROM ARRAY['v161-oa'] THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
 IF EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts) THEN RAISE EXCEPTION 'missing entity context leaked rows'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-ca'] THEN RAISE EXCEPTION 'entity A isolation failed'; END IF;
 UPDATE public.rticore_finance_cash_forecasts SET generated_by='v161-denied' WHERE id='v161-cb'; GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'cross entity update allowed'; END IF;
 DELETE FROM public.rticore_finance_cash_forecasts WHERE id='v161-cc'; GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'cross tenant delete allowed'; END IF;
 BEGIN
 INSERT INTO public.rticore_finance_cash_forecasts(id,tenant_id,legal_entity_id,horizon_kind,bucket_label,bucket_start,bucket_end,opening_cash_cents,projected_closing_cents,generated_by) VALUES ('v161-denied','v161-ta','v161-eb','weekly_13w','v161-denied','2026-11-30','2026-12-06',100,100,'v161-test');
 RAISE EXCEPTION 'cross entity insert allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-cb'] THEN RAISE EXCEPTION 'entity B isolation failed'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-tb',true); PERFORM set_config('rticore.legal_entity_id','v161-ec',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-cc'] THEN RAISE EXCEPTION 'tenant B isolation failed'; END IF;
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_admin_options;
 IF ids IS DISTINCT FROM ARRAY['v161-ob'] THEN RAISE EXCEPTION 'tenant B options failed'; END IF;
 PERFORM set_config('rticore.tenant_id','',true); PERFORM set_config('rticore.legal_entity_id','',true);
 IF EXISTS(SELECT 1 FROM public.rticore_admin_options) OR EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts) THEN RAISE EXCEPTION 'reset scope leaked rows'; END IF;
END $v161$;
ROLLBACK;
