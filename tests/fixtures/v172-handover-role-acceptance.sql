-- Isolated read-only catalog acceptance. Execute using actual rticore_app.
BEGIN;
DO $v172$
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Runtime required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rticore_handover_guard_v172' AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolinherit) THEN RAISE EXCEPTION 'Unrestricted role'; END IF;
 IF pg_has_role('rticore_app','rticore_handover_guard_v172','MEMBER') OR has_schema_privilege('rticore_handover_guard_v172','public','CREATE') OR has_table_privilege('rticore_handover_guard_v172','public.rticore_delivery_tasks','UPDATE') OR has_table_privilege('rticore_handover_guard_v172','public.rticore_iam_credentials','SELECT') OR has_function_privilege('rticore_app','public.rticore_delivery_initial_fn()','EXECUTE') OR has_column_privilege('rticore_handover_guard_v172','public.rticore_delivery_tasks','status','INSERT') THEN RAISE EXCEPTION 'Excessive privilege'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.rticore_delivery_initial_fn()'::regprocedure AND pg_get_userbyid(proowner)='rticore_handover_guard_v172' AND prosecdef AND 'row_security=on'=ANY(proconfig)) THEN RAISE EXCEPTION 'Wrong ownership or RLS'; END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND policyname='v172_handover_insert' AND cmd='INSERT' AND roles=ARRAY['rticore_handover_guard_v172'::name])<>2 THEN RAISE EXCEPTION 'Wrong insert policy'; END IF;
END $v172$;
ROLLBACK;
