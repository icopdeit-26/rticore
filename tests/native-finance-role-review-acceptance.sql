-- Disposable CI only. Assert actual migrated trigger, not temporary replica.
BEGIN;
DO $test$
DECLARE n integer;
BEGIN
 INSERT INTO public.rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES ('v234-role-entity','defendit360','V234-ROLE','Synthetic role test','legal_entity','ci');
 INSERT INTO public.rticore_members(email,role,created_by) VALUES ('v234-role@example.invalid','finance','ci');
 INSERT INTO public.rticore_finance_role_assignments(id,tenant_id,email,finance_role,legal_entity_id,approval_limit_cents,can_make,requested_by) VALUES ('v234-role','defendit360','v234-role@example.invalid','accounting_officer','v234-role-entity',100,1,'v234-maker@example.invalid');
 BEGIN
  UPDATE public.rticore_finance_role_assignments SET status='approved',version=2,reviewed_by='v234-reviewer@example.invalid',review_notes='Synthetic mutation attempt',approval_limit_cents=10000,can_post=1 WHERE id='v234-role';
  RAISE EXCEPTION 'grant mutation permitted';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM<>'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF; END;
 BEGIN
  UPDATE public.rticore_finance_role_assignments SET status='approved',version=2,reviewed_by=' V234-maker@example.invalid ',review_notes='Synthetic self review attempt' WHERE id='v234-role';
  RAISE EXCEPTION 'self review permitted';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM<>'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF; END;
 UPDATE public.rticore_finance_role_assignments SET status='approved',version=2,reviewed_by='v234-reviewer@example.invalid',review_notes='Synthetic independent approval' WHERE id='v234-role';
 IF NOT EXISTS(SELECT 1 FROM public.rticore_finance_role_assignments WHERE id='v234-role' AND status='approved' AND approval_limit_cents=100 AND can_post=0) THEN RAISE EXCEPTION 'valid approval failed'; END IF;
 BEGIN
  UPDATE public.rticore_finance_role_assignments SET status='revoked',version=2,reviewed_by='v234-reviewer@example.invalid',review_notes='Synthetic stale revocation' WHERE id='v234-role';
  RAISE EXCEPTION 'stale version permitted';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM<>'FIN_ROLE_SOD_VIOLATION' THEN RAISE; END IF; END;
 UPDATE public.rticore_finance_role_assignments SET status='revoked',version=3,reviewed_by='v234-reviewer@example.invalid',review_notes='Synthetic independent revocation' WHERE id='v234-role';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>1 THEN RAISE EXCEPTION 'valid revocation failed'; END IF;
END $test$;
ROLLBACK;
