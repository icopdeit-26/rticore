-- V23.1 isolated synthetic RLS acceptance only. Never run against production.
-- Verify branch identity outside SQL; requires V161 fixtures and actual rticore_app login.
-- The subtransaction rolls back all successful synthetic writes before returning.
DO $v231$
DECLARE n integer;
BEGIN
 IF current_user <> 'rticore_app' OR session_user <> 'rticore_app' THEN RAISE EXCEPTION 'runtime login required'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);
 PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 IF NOT EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v161-ca') THEN RAISE EXCEPTION 'V161 fixture missing'; END IF;
 IF EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v231-cash-rollback-fixture') THEN RAISE EXCEPTION 'fixture ID already exists'; END IF;
 BEGIN
  INSERT INTO public.rticore_finance_cash_forecasts(id,tenant_id,legal_entity_id,horizon_kind,bucket_label,bucket_start,bucket_end,opening_cash_cents,projected_closing_cents,generated_by) VALUES ('v231-cash-rollback-fixture','v161-ta','v161-ea','weekly_13w','v231-test','2026-12-07','2026-12-13',125,125,'v231-synthetic');
  IF NOT EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v231-cash-rollback-fixture' AND opening_cash_cents=125) THEN RAISE EXCEPTION 'same scope insert not visible'; END IF;
  UPDATE public.rticore_finance_cash_forecasts SET generated_by='v231-synthetic-reviewed' WHERE id='v231-cash-rollback-fixture';
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>1 THEN RAISE EXCEPTION 'same scope update failed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v231-cash-rollback-fixture' AND generated_by='v231-synthetic-reviewed') THEN RAISE EXCEPTION 'same scope update not visible'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
  IF EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v231-cash-rollback-fixture') THEN RAISE EXCEPTION 'cross entity visibility'; END IF;
  RAISE EXCEPTION USING ERRCODE='P2301',MESSAGE='intentional synthetic rollback';
 EXCEPTION WHEN SQLSTATE 'P2301' THEN NULL;
 END;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);
 PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 IF EXISTS(SELECT 1 FROM public.rticore_finance_cash_forecasts WHERE id='v231-cash-rollback-fixture') THEN RAISE EXCEPTION 'synthetic insert persisted'; END IF;
END $v231$;
