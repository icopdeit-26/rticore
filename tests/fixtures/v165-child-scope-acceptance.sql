-- Isolated V165 rehearsal only. Actual runtime role, not SET ROLE.
BEGIN;
DO $v165$
DECLARE r record; n int:=0; visible bigint; denied boolean;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Actual runtime required'; END IF;
 PERFORM set_config('rticore.tenant_id','',true);PERFORM set_config('rticore.legal_entity_id','',true);
 FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relrowsecurity AND c.relforcerowsecurity LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',r.relname) INTO visible;
  IF visible<>0 THEN RAISE EXCEPTION 'No scope leak %',r.relname; END IF;n:=n+1;
 END LOOP;
 IF n<>86 THEN RAISE EXCEPTION 'Expected 86 RLS tables'; END IF;
 FOR r IN SELECT unnest(ARRAY['rticore_schema_file_manifest','rticore_schema_migrations','rticore_postal_areas','rticore_postal_import_state','rticore_postal_lookup']) AS name LOOP
  EXECUTE format('SELECT count(*) FROM public.%I',r.name);
  IF has_table_privilege(current_user,'public.'||r.name,'INSERT') OR has_table_privilege(current_user,'public.'||r.name,'UPDATE') OR has_table_privilege(current_user,'public.'||r.name,'DELETE') THEN RAISE EXCEPTION 'Excessive DML on %',r.name; END IF;
  denied:=false;
  BEGIN EXECUTE format('DELETE FROM public.%I WHERE false',r.name); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  IF NOT denied THEN RAISE EXCEPTION 'Unexpected DELETE privilege %',r.name; END IF;
 END LOOP;
END $v165$;
ROLLBACK;
