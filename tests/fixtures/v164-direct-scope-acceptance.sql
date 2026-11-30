-- Isolated rehearsal; connect directly as rticore_app, psql ON_ERROR_STOP=1.
BEGIN;
DO $v164$
DECLARE r record; n int:=0; visible bigint; ids text[]; changed int;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Actual runtime role required'; END IF;
 PERFORM set_config('rticore.tenant_id','',true); PERFORM set_config('rticore.legal_entity_id','',true);
 FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relrowsecurity AND c.relforcerowsecurity ORDER BY c.relname LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO visible;
  IF visible<>0 THEN RAISE EXCEPTION 'No-scope leak: %',r.relname; END IF;
  n:=n+1;
 END LOOP;
 IF n<>81 THEN RAISE EXCEPTION 'Expected 81 force RLS tables'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-ca'] THEN RAISE EXCEPTION 'Entity A isolation regression'; END IF;
 UPDATE public.rticore_finance_cash_forecasts SET generated_by='v164-denied' WHERE id='v161-cb';GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>0 THEN RAISE EXCEPTION 'Cross-entity update'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-cb'] THEN RAISE EXCEPTION 'Entity B isolation regression'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-tb',true);PERFORM set_config('rticore.legal_entity_id','v161-ec',true);
 SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
 IF ids IS DISTINCT FROM ARRAY['v161-cc'] THEN RAISE EXCEPTION 'Tenant B isolation regression'; END IF;
END $v164$;
ROLLBACK;
