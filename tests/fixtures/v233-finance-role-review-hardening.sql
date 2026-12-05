-- V23.3 candidate only: temporary table, no replacement of live trigger.
-- Run on verified isolated rehearsal; does not certify runtime identity.
DO $v233$
DECLARE n integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='rticore_finance_cash_forecasts' AND policyname='v161_entity_scope') THEN RAISE EXCEPTION 'isolated rehearsal required'; END IF;
 BEGIN
  CREATE TEMP TABLE v233_role_test (LIKE public.rticore_finance_role_assignments INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP;
  EXECUTE $ddl$
  CREATE FUNCTION pg_temp.v233_role_review() RETURNS trigger LANGUAGE plpgsql SET search_path TO public,pg_catalog AS $guard$
  BEGIN
   IF NEW.version IS DISTINCT FROM OLD.version+1
      OR (to_jsonb(NEW)-ARRAY['version','status','reviewed_by','review_notes','reviewed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','reviewed_by','review_notes','reviewed_at'])
      OR nullif(btrim(NEW.reviewed_by),'') IS NULL
      OR lower(btrim(NEW.reviewed_by)) IN (lower(btrim(OLD.requested_by)),lower(btrim(OLD.email)))
      OR NOT ((OLD.status='pending' AND NEW.status IN ('approved','revoked')) OR (OLD.status='approved' AND NEW.status='revoked'))
   THEN RAISE EXCEPTION 'FIN_ROLE_SOD_VIOLATION' USING ERRCODE='P0001'; END IF;
   RETURN NEW;
  END $guard$
  $ddl$;
  CREATE TRIGGER v233_review BEFORE UPDATE ON v233_role_test FOR EACH ROW EXECUTE FUNCTION pg_temp.v233_role_review();
  INSERT INTO v233_role_test(id,tenant_id,email,finance_role,legal_entity_id,approval_limit_cents,can_make,requested_by) VALUES ('v233-guard','v161-ta','v233-guard@example.invalid','accounting_officer','v161-ea',100,1,'v233-maker@example.invalid');
  BEGIN
   UPDATE v233_role_test SET status='approved',version=2,reviewed_by='v233-reviewer@example.invalid',review_notes='Synthetic mutation attempt',approval_limit_cents=10000,can_post=1 WHERE id='v233-guard';
   RAISE EXCEPTION 'permission mutation permitted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM<>'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF; END;
  BEGIN
   UPDATE v233_role_test SET status='approved',version=2,reviewed_by=' V233-maker@example.invalid ',review_notes='Synthetic self review attempt' WHERE id='v233-guard';
   RAISE EXCEPTION 'self review permitted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM<>'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF; END;
  UPDATE v233_role_test SET status='approved',version=2,reviewed_by='v233-reviewer@example.invalid',review_notes='Synthetic independent approval' WHERE id='v233-guard';
  IF NOT EXISTS(SELECT 1 FROM v233_role_test WHERE id='v233-guard' AND status='approved' AND approval_limit_cents=100 AND can_post=0) THEN RAISE EXCEPTION 'valid approval failed'; END IF;
  UPDATE v233_role_test SET status='revoked',version=3,reviewed_by='v233-reviewer@example.invalid',review_notes='Synthetic independent revocation' WHERE id='v233-guard';
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>1 THEN RAISE EXCEPTION 'valid revocation failed'; END IF;
  RAISE EXCEPTION USING ERRCODE='P2304',MESSAGE='intentional fixture rollback';
 EXCEPTION WHEN SQLSTATE 'P2304' THEN NULL;
 END;
END $v233$;
