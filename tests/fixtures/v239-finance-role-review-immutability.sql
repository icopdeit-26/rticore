-- V23.9: post-migration regression, independently verified isolated staging only.
-- Requires native 0056 already applied. No permanent changes or receipt writes.
DO $test$
DECLARE stmt text; blocked integer := 0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rticore_migration_control.target WHERE singleton AND scope='isolated_staging') THEN RAISE EXCEPTION 'WRONG_STAGING_TARGET'; END IF;
 IF NOT EXISTS(SELECT 1 FROM rticore_migration_control.applied WHERE path='sql/native-postgres/0056_finance_role_review_immutability.sql') THEN RAISE EXCEPTION 'MIGRATION_0056_NOT_RECORDED'; END IF;
 BEGIN
  CREATE TEMP TABLE v239_review_test (LIKE public.rticore_finance_role_assignments INCLUDING DEFAULTS);
  CREATE TRIGGER v239_review_guard BEFORE UPDATE ON v239_review_test FOR EACH ROW EXECUTE FUNCTION public.rticore_fin_role_review_fn();
  INSERT INTO v239_review_test(id,tenant_id,email,finance_role,legal_entity_id,requested_by) VALUES('test','tenant-a','subject@example.invalid','maker','entity-a','maker@example.invalid');
  FOREACH stmt IN ARRAY ARRAY[
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by=NULL',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by=''  ''',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by='' MAKER@example.invalid ''',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by='' SUBJECT@example.invalid ''',
   'UPDATE v239_review_test SET version=3,status=''approved'',reviewed_by=''checker@example.invalid''',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by=''checker@example.invalid'',approval_limit_cents=999',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by=''checker@example.invalid'',can_post=1',
   'UPDATE v239_review_test SET version=2,status=''approved'',reviewed_by=''checker@example.invalid'',business_unit_id=''other''',
   'UPDATE v239_review_test SET version=2,status=''pending'',reviewed_by=''checker@example.invalid'''
  ] LOOP
   BEGIN
    EXECUTE stmt;
    RAISE EXCEPTION 'EXPECTED_REJECTION_MISSING';
   EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF;
    blocked := blocked+1;
   END;
  END LOOP;
  UPDATE v239_review_test SET version=2,status='approved',reviewed_by='checker@example.invalid',review_notes='synthetic approval';
  IF NOT EXISTS(SELECT 1 FROM v239_review_test WHERE status='approved' AND version=2) THEN RAISE EXCEPTION 'APPROVAL_FAILED'; END IF;
  UPDATE v239_review_test SET version=3,status='revoked',reviewed_by='reviewer@example.invalid';
  IF NOT EXISTS(SELECT 1 FROM v239_review_test WHERE status='revoked' AND version=3) THEN RAISE EXCEPTION 'REVOCATION_FAILED'; END IF;
  IF blocked<>9 THEN RAISE EXCEPTION 'REJECTION_COUNT_MISMATCH'; END IF;
  RAISE EXCEPTION USING ERRCODE='ZX239', MESSAGE='V239_TEST_ROLLBACK';
 EXCEPTION WHEN SQLSTATE 'ZX239' THEN
  IF SQLERRM<>'V239_TEST_ROLLBACK' THEN RAISE; END IF;
 END;
 IF to_regclass('pg_temp.v239_review_test') IS NOT NULL THEN RAISE EXCEPTION 'ROLLBACK_VERIFICATION_FAILED'; END IF;
END $test$;
