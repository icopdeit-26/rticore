-- Isolated runtime connection only. Negative/inventory checks, not positive lifecycle certification.
BEGIN ISOLATION LEVEL SERIALIZABLE;
DO $v170$
DECLARE r record; n int:=0; visible bigint; denied boolean:=false;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Actual runtime role required'; END IF;
 IF has_function_privilege(current_user,'public.rticore_delivery_initial_fn()','EXECUTE') OR has_function_privilege(current_user,'public.v170_timesheet_global_guard()','EXECUTE') THEN RAISE EXCEPTION 'Direct execution privilege'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND ((tgrelid='public.rticore_delivery_projects'::regclass AND tgname IN ('rticore_project_source','rticore_delivery_initial','rticore_delivery_assign_planned_pm','rticore_delivery_soc_months')) OR (tgrelid='public.rticore_project_timesheets'::regclass AND tgname IN ('rticore_timesheet_capacity','rticore_timesheet_transition','rticore_timesheet_review_capacity','rticore_timesheet_no_delete','v170_timesheet_global_guard'))))<>9 THEN RAISE EXCEPTION 'Canonical trigger inventory mismatch'; END IF;
 PERFORM set_config('rticore.tenant_id','',true);PERFORM set_config('rticore.legal_entity_id','',true);
 FOR r IN SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND relrowsecurity AND relforcerowsecurity LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO visible;
  IF visible<>0 THEN RAISE EXCEPTION 'No scope leak %',r.relname; END IF;n:=n+1;
 END LOOP;
 IF n<>108 THEN RAISE EXCEPTION 'Expected 108 RLS tables'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 BEGIN
  INSERT INTO public.rticore_delivery_projects(id,tenant_id,opportunity_id,customer_id,release_id,po_number,title,service_family,baseline_json,budget_json,contract_cents,created_by)
  VALUES('v170-invalid','v161-ta','v170-missing','v170-missing','v170-missing','SYNTHETIC','Synthetic invalid','VAPT','{}','[]',100,'qa@example.invalid');
 EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%DELIVERY_CONFLICT%' THEN denied:=true; ELSE RAISE; END IF;
 END;
 IF NOT denied THEN RAISE EXCEPTION 'Unverified source accepted'; END IF;
 denied:=false;
 BEGIN
  INSERT INTO public.rticore_project_timesheets(id,tenant_id,project_id,person_id,allocation_id,work_date,minutes,cost_snapshot_cents,billable,description,created_by)
  VALUES('v170-invalid','v161-ta','v170-missing','v170-missing','v170-missing','2026-12-01',15,100,1,'Synthetic invalid timesheet','qa@example.invalid');
 EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%TIMESHEET_CAPACITY_CONFLICT%' OR SQLERRM LIKE '%V170_TIMESHEET_SCOPE_DENIED%' THEN denied:=true; ELSE RAISE; END IF;
 END;
 IF NOT denied THEN RAISE EXCEPTION 'Unverified timesheet accepted'; END IF;
 PERFORM set_config('rticore.tenant_id','',true);PERFORM set_config('rticore.legal_entity_id','',true);
END $v170$;
ROLLBACK;
