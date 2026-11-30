-- Isolated runtime connection as rticore_app. Do not use production.
BEGIN ISOLATION LEVEL SERIALIZABLE;
DO $v169$
DECLARE denied boolean; n int; ids text[];
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Runtime role required'; END IF;
 IF has_function_privilege(current_user,'public.v169_allocation_capacity_guard()','EXECUTE') OR has_function_privilege(current_user,'public.v169_resource_master_capacity_guard()','EXECUTE') THEN RAISE EXCEPTION 'Direct guard execution granted'; END IF;
 BEGIN
  PERFORM set_config('rticore.tenant_id','v161-ta',true);PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  INSERT INTO public.rticore_sales_accounts(id,tenant_id,legal_name,customer_number,created_by) VALUES('v169-c','v161-ta','Synthetic capacity','v169-c','qa@example.invalid');
  INSERT INTO public.rticore_sales_opportunities(id,tenant_id,company_id,title,estimated_value_idr,created_by) VALUES('v169-oa','v161-ta','v169-c','Synthetic A',100,'qa@example.invalid'),('v169-ob','v161-ta','v169-c','Synthetic B',100,'qa@example.invalid');
  INSERT INTO public.rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,requested_by) VALUES('v161-ta','v169-oa','v161-ea','qa@example.invalid');
  UPDATE public.rticore_erp_opportunity_scopes SET status='approved',reviewed_by='checker@example.invalid',version=version+1 WHERE tenant_id='v161-ta' AND opportunity_id='v169-oa';
  INSERT INTO public.rticore_resource_people(id,tenant_id,email,display_name,skills,capacity_pd_month,daily_cost_idr,created_by) VALUES('v169-person','v161-ta','v169@example.invalid','Synthetic person','[]',10,100,'qa@example.invalid');
  INSERT INTO public.rticore_resource_allocations(id,tenant_id,opportunity_id,person_id,allocation_month,work_role,person_days,daily_cost_snapshot,created_by) VALUES('v169-aa','v161-ta','v169-oa','v169-person','2026-12','analyst',7,100,'qa@example.invalid');
  PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
  INSERT INTO public.rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,requested_by) VALUES('v161-ta','v169-ob','v161-eb','qa@example.invalid');
  UPDATE public.rticore_erp_opportunity_scopes SET status='approved',reviewed_by='checker@example.invalid',version=version+1 WHERE tenant_id='v161-ta' AND opportunity_id='v169-ob';
  SELECT count(*) INTO n FROM public.rticore_resource_allocations WHERE id='v169-aa';
  IF n<>0 THEN RAISE EXCEPTION 'A allocation leaked to B'; END IF;
  denied:=false;
  BEGIN INSERT INTO public.rticore_resource_allocations(id,tenant_id,opportunity_id,person_id,allocation_month,work_role,person_days,daily_cost_snapshot,created_by) VALUES('v169-denied','v161-ta','v169-ob','v169-person','2026-12','analyst',4,100,'qa@example.invalid');EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%RESOURCE_CAPACITY_CONFLICT%' THEN denied:=true;ELSE RAISE;END IF;END;
  IF NOT denied THEN RAISE EXCEPTION 'Cross entity overbooking accepted'; END IF;
  INSERT INTO public.rticore_resource_allocations(id,tenant_id,opportunity_id,person_id,allocation_month,work_role,person_days,daily_cost_snapshot,created_by) VALUES('v169-ab','v161-ta','v169-ob','v169-person','2026-12','analyst',3,100,'qa@example.invalid');
  denied:=false;
  BEGIN UPDATE public.rticore_resource_allocations SET person_days=4 WHERE id='v169-ab';EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%RESOURCE_CAPACITY_CONFLICT%' THEN denied:=true;ELSE RAISE;END IF;END;
  IF NOT denied THEN RAISE EXCEPTION 'Cross entity overbooking update accepted'; END IF;
  denied:=false;
  BEGIN UPDATE public.rticore_resource_people SET capacity_pd_month=9 WHERE id='v169-person';EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%RESOURCE_CAPACITY_CONFLICT%' THEN denied:=true;ELSE RAISE;END IF;END;
  IF NOT denied THEN RAISE EXCEPTION 'Resource capacity reduction accepted'; END IF;
  SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_resource_allocations WHERE id LIKE 'v169-%';
  IF ids IS DISTINCT FROM ARRAY['v169-ab'] THEN RAISE EXCEPTION 'B visibility failure'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_resource_allocations WHERE id LIKE 'v169-%';
  IF ids IS DISTINCT FROM ARRAY['v169-aa'] THEN RAISE EXCEPTION 'A visibility failure'; END IF;
  RAISE SQLSTATE 'P1690' USING MESSAGE='Synthetic rollback';
 EXCEPTION WHEN SQLSTATE 'P1690' THEN IF SQLERRM<>'Synthetic rollback' THEN RAISE;END IF;
 END;
END $v169$;
ROLLBACK;
BEGIN ISOLATION LEVEL READ COMMITTED;
DO $v169$ DECLARE denied boolean:=false; BEGIN IF current_user<>'rticore_app' THEN RAISE EXCEPTION 'runtime required'; END IF; IF current_setting('transaction_isolation')='serializable' THEN RAISE EXCEPTION 'Expected nonserializable test'; END IF; BEGIN PERFORM set_config('rticore.tenant_id','v161-ta',true); INSERT INTO public.rticore_resource_people(id,tenant_id,email,display_name,skills,capacity_pd_month,daily_cost_idr,created_by) VALUES('v169-isolation','v161-ta','v169-isolation@example.invalid','Synthetic person','[]',10,100,'qa@example.invalid'); BEGIN UPDATE public.rticore_resource_people SET capacity_pd_month=9 WHERE id='v169-isolation'; EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%V169_SERIALIZABLE_REQUIRED%' THEN denied:=true;ELSE RAISE;END IF;END; IF NOT denied THEN RAISE EXCEPTION 'Nonserializable write accepted';END IF; RAISE SQLSTATE 'P1691' USING MESSAGE='Synthetic rollback'; EXCEPTION WHEN SQLSTATE 'P1691' THEN IF SQLERRM<>'Synthetic rollback' THEN RAISE;END IF;END; END $v169$;
DO $$ DECLARE r record; n int:=0; v bigint; BEGIN PERFORM set_config('rticore.tenant_id','',true); PERFORM set_config('rticore.legal_entity_id','',true); FOR r IN SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND relrowsecurity AND relforcerowsecurity LOOP EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO v; IF v<>0 THEN RAISE EXCEPTION 'Leak %',r.relname;END IF;n:=n+1;END LOOP;IF n<>107 THEN RAISE EXCEPTION 'Expected 107';END IF;END $$;
ROLLBACK;
