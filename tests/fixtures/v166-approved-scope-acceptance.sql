-- Isolated synthetic acceptance; runtime connection as rticore_app.
BEGIN;
DO $v166$
DECLARE r record; n int:=0; visible bigint; ids text[]; denied boolean;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Actual runtime role required'; END IF;
 PERFORM set_config('rticore.tenant_id','',true);PERFORM set_config('rticore.legal_entity_id','',true);
 FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relrowsecurity AND c.relforcerowsecurity LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO visible;
  IF visible<>0 THEN RAISE EXCEPTION 'No scope leak %',r.relname; END IF;n:=n+1;
 END LOOP;
 IF n<>94 THEN RAISE EXCEPTION 'Expected 94 RLS tables'; END IF;
 BEGIN
  PERFORM set_config('rticore.tenant_id','v161-ta',true);PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  INSERT INTO rticore_sales_accounts(id,tenant_id,legal_name,customer_number,created_by) VALUES('v166-c','v161-ta','Synthetic V166','v166-c','qa@example.invalid');
  INSERT INTO rticore_sales_opportunities(id,tenant_id,company_id,title,estimated_value_idr,created_by) VALUES
   ('v166-oa','v161-ta','v166-c','Synthetic A',100,'qa@example.invalid'),('v166-ob','v161-ta','v166-c','Synthetic B',100,'qa@example.invalid'),('v166-op','v161-ta','v166-c','Synthetic pending',100,'qa@example.invalid');
  INSERT INTO rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,requested_by) VALUES('v161-ta','v166-oa','v161-ea','qa@example.invalid'),('v161-ta','v166-op','v161-ea','qa@example.invalid');
  UPDATE rticore_erp_opportunity_scopes SET status='approved',reviewed_by='checker@example.invalid',version=version+1 WHERE opportunity_id='v166-oa' AND tenant_id='v161-ta';
  INSERT INTO rticore_sales_bids(tenant_id,opportunity_id,channel,proposed_by) VALUES('v161-ta','v166-oa','rfp','qa@example.invalid');
  INSERT INTO rticore_sales_forecasts(tenant_id,opportunity_id,expected_close_date,category,reason,updated_by) VALUES('v161-ta','v166-oa','2026-12-01','pipeline','Synthetic forecast','qa@example.invalid');
  INSERT INTO rticore_sales_requirements(id,tenant_id,opportunity_id,kind,title,created_by) VALUES('v166-ra','v161-ta','v166-oa','rfp','Synthetic requirement','qa@example.invalid');
  INSERT INTO rticore_tender_deadlines(id,tenant_id,opportunity_id,milestone,due_at,created_by) VALUES('v166-da','v161-ta','v166-oa','submission','2026-12-01','qa@example.invalid');
  denied:=false;
  BEGIN INSERT INTO rticore_sales_bids(tenant_id,opportunity_id,channel,proposed_by) VALUES('v161-ta','v166-op','rfp','qa@example.invalid');EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
  IF NOT denied THEN RAISE EXCEPTION 'Pending scope accepted'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
  INSERT INTO rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,requested_by) VALUES('v161-ta','v166-ob','v161-eb','qa@example.invalid');
  UPDATE rticore_erp_opportunity_scopes SET status='approved',reviewed_by='checker@example.invalid',version=version+1 WHERE opportunity_id='v166-ob' AND tenant_id='v161-ta';
  INSERT INTO rticore_sales_bids(tenant_id,opportunity_id,channel,proposed_by) VALUES('v161-ta','v166-ob','rfp','qa@example.invalid');
  INSERT INTO rticore_sales_forecasts(tenant_id,opportunity_id,expected_close_date,category,reason,updated_by) VALUES('v161-ta','v166-ob','2026-12-01','pipeline','Synthetic forecast','qa@example.invalid');
  SELECT array_agg(opportunity_id ORDER BY opportunity_id) INTO ids FROM rticore_sales_bids WHERE opportunity_id LIKE 'v166-%';
  IF ids IS DISTINCT FROM ARRAY['v166-ob'] THEN RAISE EXCEPTION 'Bid B scope'; END IF;
  SELECT array_agg(opportunity_id ORDER BY opportunity_id) INTO ids FROM rticore_sales_forecasts WHERE opportunity_id LIKE 'v166-%';
  IF ids IS DISTINCT FROM ARRAY['v166-ob'] THEN RAISE EXCEPTION 'Forecast B scope'; END IF;
  denied:=false;
  BEGIN INSERT INTO rticore_sales_requirements(id,tenant_id,opportunity_id,kind,title,created_by) VALUES('v166-denied','v161-ta','v166-oa','rfp','Denied','qa@example.invalid');EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
  IF NOT denied THEN RAISE EXCEPTION 'Cross entity requirement accepted'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  SELECT array_agg(opportunity_id ORDER BY opportunity_id) INTO ids FROM rticore_sales_bids WHERE opportunity_id LIKE 'v166-%';
  IF ids IS DISTINCT FROM ARRAY['v166-oa'] THEN RAISE EXCEPTION 'Bid A scope'; END IF;
  SELECT array_agg(opportunity_id ORDER BY opportunity_id) INTO ids FROM rticore_sales_forecasts WHERE opportunity_id LIKE 'v166-%';
  IF ids IS DISTINCT FROM ARRAY['v166-oa'] THEN RAISE EXCEPTION 'Forecast A scope'; END IF;
  RAISE SQLSTATE 'P1660' USING MESSAGE='V166 synthetic rollback';
 EXCEPTION WHEN SQLSTATE 'P1660' THEN IF SQLERRM<>'V166 synthetic rollback' THEN RAISE; END IF;
 END;
END $v166$;
ROLLBACK;
