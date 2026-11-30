-- ISOLATED rehearsal only. Synthetic hash and invalid credential material; not a login fixture.
BEGIN;
DO $v168$
DECLARE e text:='v168-scope@example.invalid'; h text:=encode(sha256(convert_to('v168-isolated-test-token-not-a-credential','UTF8')),'hex'); stmt text:=$auth$WITH RECURSIVE scoped(unit_id) AS (
 SELECT s.unit_id FROM rticore_erp_staff_org s
 JOIN rticore_erp_org_units u ON u.tenant_id=s.tenant_id AND u.id=s.unit_id AND u.active=1
 JOIN rticore_iam_sessions sess ON lower(sess.email)=lower(s.email) AND sess.token_hash=$1
 WHERE s.tenant_id=$2 AND s.status='approved'
 UNION
 SELECT u.parent_id FROM rticore_erp_org_units u JOIN scoped x ON x.unit_id=u.id
 JOIN rticore_erp_org_units p ON p.tenant_id=u.tenant_id AND p.id=u.parent_id AND p.active=1
 WHERE u.tenant_id=$2 AND u.active=1 AND u.parent_id IS NOT NULL
)
SELECT m.email FROM rticore_iam_sessions sess
 JOIN rticore_members m ON m.email=sess.email AND m.active=1
 JOIN rticore_iam_credentials c ON c.email=m.email AND c.enrolled_at IS NOT NULL
 JOIN rticore_erp_role_capability_matrix pol ON pol.role=m.role AND pol.capability=$4 AND pol.allowed=1
 JOIN rticore_erp_capability_grants g ON lower(g.email)=lower(m.email) AND g.tenant_id=$2 AND g.unit_id=$3 AND g.capability=$4 AND g.status='approved'
 JOIN rticore_erp_org_units u ON u.tenant_id=$2 AND u.id=$3 AND u.kind='legal_entity' AND u.active=1
 WHERE sess.token_hash=$1 AND sess.expires_at>now() AND sess.last_seen>now()-interval '30 minutes'
 AND EXISTS(SELECT 1 FROM scoped WHERE unit_id=$3)
 LIMIT 1$auth$; actual text; ids text[]; denied boolean:=false;
BEGIN
 IF current_user<>'rticore_app' OR session_user<>'rticore_app' THEN RAISE EXCEPTION 'Runtime role required'; END IF;
 BEGIN
  INSERT INTO public.rticore_members(email,role,active) VALUES(e,'finance',1);
  INSERT INTO public.rticore_iam_credentials(email,password_hash,totp_cipher,enrolled_at) VALUES(e,'synthetic-not-valid-password-hash','synthetic-not-valid-cipher',now());
  INSERT INTO public.rticore_iam_sessions(token_hash,email,expires_at) VALUES(h,e,now()+interval '1 hour');
  INSERT INTO public.rticore_erp_staff_org(tenant_id,email,unit_id,position_title,created_by,status,reviewed_by,review_notes) VALUES('v161-ta',e,'v161-ea','Synthetic Finance','maker@example.invalid','approved','checker@example.invalid','Isolated scope fixture');
  INSERT INTO public.rticore_erp_capability_grants(id,tenant_id,email,capability,unit_id,status,requested_by,reviewed_by,review_notes) VALUES
   ('v168-ga','v161-ta',e,'finance_gl','v161-ea','approved','maker@example.invalid','checker@example.invalid','Isolated scope fixture'),
   ('v168-gb','v161-ta',e,'finance_gl','v161-eb','approved','maker@example.invalid','checker@example.invalid','Isolated scope fixture');
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS DISTINCT FROM e THEN RAISE EXCEPTION 'Positive scope authorization failed'; END IF;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-eb','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Cross entity grant without affiliation accepted'; END IF;
  EXECUTE stmt INTO actual USING h,'v161-tb','v161-ec','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Cross tenant authorization accepted'; END IF;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','procurement';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Disallowed capability accepted'; END IF;
  EXECUTE stmt INTO actual USING repeat('0',64),'v161-ta','v161-ea','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Forged session accepted'; END IF;
  PERFORM set_config('rticore.tenant_id','v161-ta',true);PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  SELECT array_agg(id ORDER BY id) INTO ids FROM public.rticore_finance_cash_forecasts;
  IF ids IS DISTINCT FROM ARRAY['v161-ca'] THEN RAISE EXCEPTION 'Authorized read returned wrong entity'; END IF;
  PERFORM set_config('rticore.tenant_id','',true);PERFORM set_config('rticore.legal_entity_id','',true);
  UPDATE public.rticore_iam_sessions SET last_seen=now()-interval '31 minutes' WHERE token_hash=h;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Idle session accepted'; END IF;
  UPDATE public.rticore_iam_sessions SET last_seen=now(),created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE token_hash=h;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Expired session accepted'; END IF;
  UPDATE public.rticore_iam_sessions SET expires_at=now()+interval '1 hour' WHERE token_hash=h;
  UPDATE public.rticore_members SET active=0 WHERE email=e;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Disabled member accepted'; END IF;
  UPDATE public.rticore_members SET active=1 WHERE email=e;
  BEGIN
   DELETE FROM public.rticore_iam_sessions WHERE token_hash=h;
   EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
   IF actual IS NOT NULL THEN RAISE EXCEPTION 'Deleted session accepted'; END IF;
   RAISE SQLSTATE 'P1681' USING MESSAGE='Restore synthetic session';
  EXCEPTION WHEN SQLSTATE 'P1681' THEN IF SQLERRM<>'Restore synthetic session' THEN RAISE; END IF;
  END;
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS DISTINCT FROM e THEN RAISE EXCEPTION 'Restored fixture session denied'; END IF;
  BEGIN UPDATE public.rticore_erp_capability_grants SET status='revoked',version=version+1 WHERE id='v168-ga'; EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE '%ERP_GRANT_IMMUTABLE%' THEN denied:=true; ELSE RAISE; END IF; END;
  IF NOT denied THEN RAISE EXCEPTION 'Direct revocation bypass accepted'; END IF;
  INSERT INTO public.rticore_erp_access_change_requests(id,tenant_id,grant_id,action,reason,requested_by) VALUES('v168-revoke','v161-ta','v168-ga','revoke','Isolated test revocation','maker@example.invalid');
  UPDATE public.rticore_erp_access_change_requests SET status='approved',version=version+1,reviewed_by='checker@example.invalid',review_notes='Approved fixture revocation' WHERE id='v168-revoke';
  EXECUTE stmt INTO actual USING h,'v161-ta','v161-ea','finance_gl';
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'Revoked grant accepted'; END IF;
  RAISE SQLSTATE 'P1680' USING MESSAGE='V168 synthetic rollback';
 EXCEPTION WHEN SQLSTATE 'P1680' THEN IF SQLERRM<>'V168 synthetic rollback' THEN RAISE; END IF;
 END;
END $v168$;
ROLLBACK;
