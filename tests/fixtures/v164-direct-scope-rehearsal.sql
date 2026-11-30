-- Isolated V161/V164 rehearsal ONLY. Not a production migration.
-- Verify branch identity outside SQL; requires existing V161 synthetic pilot.
BEGIN;
DO $v164$
DECLARE r record; n int:=0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='rticore_finance_cash_forecasts' AND policyname='v161_entity_scope') OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='rticore_admin_options' AND policyname='v161_tenant_scope') THEN RAISE EXCEPTION 'Expected isolated V161 rehearsal markers missing'; END IF;
 FOR r IN SELECT c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id' AND a.attnum>0 AND NOT a.attisdropped AND a.attnotnull AND a.atttypid='text'::regtype JOIN pg_attribute b ON b.attrelid=c.oid AND b.attname='legal_entity_id' AND b.attnum>0 AND NOT b.attisdropped AND b.attnotnull AND b.atttypid='text'::regtype WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') ORDER BY c.relname LOOP
  n:=n+1;
  IF r.relname='rticore_finance_cash_forecasts' THEN
   IF NOT r.relrowsecurity OR NOT r.relforcerowsecurity OR (SELECT count(*) FROM pg_policy p WHERE p.polrelid=r.oid)<>1 THEN RAISE EXCEPTION 'Unexpected existing forecast policy'; END IF;
   CONTINUE;
  END IF;
  IF r.relrowsecurity OR r.relforcerowsecurity OR EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=r.oid) THEN RAISE EXCEPTION 'Unexpected policy on %',r.relname; END IF;
  EXECUTE format('CREATE POLICY v164_direct_scope ON public.%I FOR ALL TO rticore_app USING (tenant_id=nullif(current_setting(''rticore.tenant_id'',true),'''') AND legal_entity_id=nullif(current_setting(''rticore.legal_entity_id'',true),'''')) WITH CHECK (tenant_id=nullif(current_setting(''rticore.tenant_id'',true),'''') AND legal_entity_id=nullif(current_setting(''rticore.legal_entity_id'',true),''''))',r.relname);
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',r.relname);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',r.relname);
 END LOOP;
 IF n<>80 THEN RAISE EXCEPTION 'Direct scope inventory changed: %',n; END IF;
END $v164$;
COMMIT;
