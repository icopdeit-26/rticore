-- V16 AL-11/12: executable acceptance for the V14 synthetic pilot only.
-- Run only on the independently verified isolated Neon pilot branch, as rticore_app.
-- psql -v ON_ERROR_STOP=1 -f tests/fixtures/v16-rls-pilot-acceptance.sql
-- No production business tables or credentials. Any unexpected write fails atomically.
BEGIN;
DO $pilot$
DECLARE
  ids text[];
  affected integer;
BEGIN
  IF current_user <> 'rticore_app' OR session_user <> 'rticore_app' THEN
    RAISE EXCEPTION 'RLS pilot requires direct runtime login';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='rticore_v14_rls_pilot' AND c.relname='entity_rows'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'Pilot fixture RLS or FORCE RLS missing'; END IF;
  PERFORM set_config('rticore.tenant_id','',true);
  PERFORM set_config('rticore.legal_entity_id','',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM rticore_v14_rls_pilot.entity_rows;
  IF ids IS NOT NULL THEN RAISE EXCEPTION 'Missing scope exposed rows'; END IF;
  PERFORM set_config('rticore.tenant_id','tenant-a',true);
  PERFORM set_config('rticore.legal_entity_id','entity-a',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM rticore_v14_rls_pilot.entity_rows;
  IF ids IS DISTINCT FROM ARRAY['a1'] THEN RAISE EXCEPTION 'Scope A mismatch'; END IF;
  UPDATE rticore_v14_rls_pilot.entity_rows SET payload='negative-test' WHERE id='b1';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'Cross-entity update allowed'; END IF;
  BEGIN
    INSERT INTO rticore_v14_rls_pilot.entity_rows VALUES ('v16-denied','tenant-a','entity-b','synthetic');
    RAISE EXCEPTION 'Cross-entity insert allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('rticore.legal_entity_id','entity-b',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM rticore_v14_rls_pilot.entity_rows;
  IF ids IS DISTINCT FROM ARRAY['b1'] THEN RAISE EXCEPTION 'Scope B mismatch'; END IF;
  PERFORM set_config('rticore.tenant_id','tenant-b',true);
  PERFORM set_config('rticore.legal_entity_id','entity-a',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM rticore_v14_rls_pilot.entity_rows;
  IF ids IS DISTINCT FROM ARRAY['c1'] THEN RAISE EXCEPTION 'Cross-tenant scope mismatch'; END IF;
  PERFORM set_config('rticore.tenant_id','',true);
  PERFORM set_config('rticore.legal_entity_id','',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM rticore_v14_rls_pilot.entity_rows;
  IF ids IS NOT NULL THEN RAISE EXCEPTION 'Reset scope exposed rows'; END IF;
END
$pilot$;
ROLLBACK;
