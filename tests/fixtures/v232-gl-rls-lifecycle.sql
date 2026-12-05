-- Isolated synthetic V161 rehearsal only; verify branch outside SQL.
-- Direct database role test, not proof of authenticated actor authorization.
-- Rows roll back; sequence counters may advance.
DO $v232$
DECLARE n integer; d bigint; c bigint;
BEGIN
 IF current_user <> 'rticore_app' OR session_user <> 'rticore_app' THEN RAISE EXCEPTION 'runtime login required'; END IF;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);
 PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
 IF NOT EXISTS(SELECT 1 FROM public.rticore_erp_org_units WHERE id='v161-eb') THEN RAISE EXCEPTION 'synthetic entity missing'; END IF;
 BEGIN
  INSERT INTO public.rticore_gl_accounts(id,tenant_id,legal_entity_id,code,name,category,created_by) VALUES ('v232-b','v161-ta','v161-eb','V232-B','Synthetic B cash','asset','v232-maker');
  PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  INSERT INTO public.rticore_gl_accounts(id,tenant_id,legal_entity_id,code,name,category,created_by) VALUES ('v232-a','v161-ta','v161-ea','V232-A','Synthetic A cash','asset','v232-maker'),('v232-r','v161-ta','v161-ea','V232-R','Synthetic A revenue','revenue','v232-maker');
  INSERT INTO public.rticore_gl_periods(id,tenant_id,legal_entity_id,period,created_by) VALUES ('v232-period','v161-ta','v161-ea','2099-12','v232-maker');
  INSERT INTO public.rticore_gl_journals(id,tenant_id,legal_entity_id,period_id,source_type,source_key,memo,created_by) VALUES ('v232-j','v161-ta','v161-ea','v232-period','manual','v232-source','Synthetic GL acceptance entry','v232-maker');
  INSERT INTO public.rticore_gl_lines(id,tenant_id,journal_id,account_id,debit_cents,credit_cents) VALUES ('v232-d','v161-ta','v232-j','v232-a',100,0),('v232-c','v161-ta','v232-j','v232-r',0,100);
  SELECT sum(debit_cents),sum(credit_cents) INTO d,c FROM public.rticore_gl_lines WHERE journal_id='v232-j';
  IF d IS DISTINCT FROM 100::bigint OR c IS DISTINCT FROM 100::bigint THEN RAISE EXCEPTION 'balance failure'; END IF;
  IF EXISTS(SELECT 1 FROM public.rticore_gl_accounts WHERE id='v232-b') THEN RAISE EXCEPTION 'cross entity account visible'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-eb',true);
  IF EXISTS(SELECT 1 FROM public.rticore_gl_journals WHERE id='v232-j') OR EXISTS(SELECT 1 FROM public.rticore_gl_lines WHERE journal_id='v232-j') THEN RAISE EXCEPTION 'cross entity journal visible'; END IF;
  UPDATE public.rticore_gl_journals SET status='approved',version=version+1,reviewed_by='v232-checker',review_notes='Synthetic independent review' WHERE id='v232-j';
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>0 THEN RAISE EXCEPTION 'cross entity review allowed'; END IF;
  PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
  UPDATE public.rticore_gl_journals SET status='approved',version=version+1,reviewed_by='v232-checker',review_notes='Synthetic independent review',reviewed_at='2099-12-01 00:00:00' WHERE id='v232-j';
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>1 THEN RAISE EXCEPTION 'review failed'; END IF;
  UPDATE public.rticore_gl_journals SET status='posted',version=version+1,posted_by='v232-poster',posted_at='2099-12-01 00:00:01' WHERE id='v232-j';
  IF NOT EXISTS(SELECT 1 FROM public.rticore_gl_journals WHERE id='v232-j' AND status='posted' AND version=3) THEN RAISE EXCEPTION 'posting failed'; END IF;
  RAISE EXCEPTION USING ERRCODE='P2302',MESSAGE='intentional synthetic rollback';
 EXCEPTION WHEN SQLSTATE 'P2302' THEN NULL;
 END;
 PERFORM set_config('rticore.tenant_id','v161-ta',true);
 PERFORM set_config('rticore.legal_entity_id','v161-ea',true);
 IF EXISTS(SELECT 1 FROM public.rticore_gl_journals WHERE id='v232-j') THEN RAISE EXCEPTION 'rollback failure'; END IF;
END $v232$;
