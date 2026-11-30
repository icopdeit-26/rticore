-- Isolated rehearsal runtime connection only.
BEGIN;
DO $$ DECLARE r record; n int:=0; v bigint; BEGIN IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'runtime required'; END IF; PERFORM set_config('rticore.tenant_id','',true); PERFORM set_config('rticore.legal_entity_id','',true); FOR r IN SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND relrowsecurity AND relforcerowsecurity LOOP EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO v; IF v<>0 THEN RAISE EXCEPTION 'Leak %',r.relname; END IF; n:=n+1; END LOOP; IF n<>106 THEN RAISE EXCEPTION 'Inventory changed %',n; END IF; END $$;
ROLLBACK;
