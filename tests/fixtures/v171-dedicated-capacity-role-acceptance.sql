-- Isolated runtime connection as rticore_app; read-only catalog assertions.
BEGIN;
DO $v171$
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Actual runtime role required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rticore_capacity_guard_v171' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolinherit) THEN RAISE EXCEPTION 'Guard role not restricted'; END IF;
 IF pg_has_role('rticore_app','rticore_capacity_guard_v171','MEMBER') OR has_schema_privilege('rticore_capacity_guard_v171','public','CREATE') OR has_table_privilege('rticore_capacity_guard_v171','public.rticore_resource_allocations','UPDATE') OR has_column_privilege('rticore_capacity_guard_v171','public.rticore_resource_allocations','daily_cost_snapshot','SELECT') OR has_table_privilege('rticore_capacity_guard_v171','public.rticore_iam_credentials','SELECT') THEN RAISE EXCEPTION 'Excessive guard privileges'; END IF;
 IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('v169_allocation_capacity_guard','v169_resource_master_capacity_guard','v170_timesheet_global_guard') AND pg_get_userbyid(proowner)='rticore_capacity_guard_v171' AND prosecdef AND 'row_security=on'=ANY(proconfig) AND NOT has_function_privilege('rticore_app',oid,'EXECUTE'))<>3 THEN RAISE EXCEPTION 'Guard ownership or privilege mismatch'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND policyname='v171_capacity_read' AND cmd='SELECT' AND roles=ARRAY['rticore_capacity_guard_v171'::name])<>4 THEN RAISE EXCEPTION 'Guard SELECT policy inventory mismatch'; END IF;
END $v171$;
ROLLBACK;
