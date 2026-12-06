-- Disposable CI only. Candidate policies are not deployable DDL; rollback everything.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'cams_docking_ci' OR current_user<>'cams_ci' OR session_user<>'cams_ci' THEN RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED'; END IF;
END $guard$;
INSERT INTO public.rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES
 ('v260-ar-a','defendit360','V260-AR-A','Synthetic AR A','legal_entity','ci'),
 ('v260-ar-b','defendit360','V260-AR-B','Synthetic AR B','legal_entity','ci');
INSERT INTO public.rticore_erp_project_scopes(tenant_id,project_id,legal_entity_id,status,requested_by,reviewed_by)
 VALUES('defendit360','fg-ci-project','v260-ar-a','approved','ci-maker','ci-checker');
CREATE ROLE v260_ar_probe NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v260_ar_probe;
GRANT SELECT ON public.rticore_billing_invoices,public.rticore_delivery_milestones,public.rticore_erp_project_scopes,public.rticore_billing_payments TO v260_ar_probe;
GRANT SELECT,INSERT ON public.rticore_finance_ar_invoice_lines,public.rticore_finance_ar_payment_allocations TO v260_ar_probe;
ALTER TABLE public.rticore_billing_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_billing_payments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_ar_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_ar_invoice_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_ar_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_ar_payment_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY v260_payment_read ON public.rticore_billing_payments FOR SELECT TO v260_ar_probe USING (rticore_billing_payments.tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS (SELECT 1 FROM public.rticore_billing_invoices i JOIN public.rticore_delivery_milestones m ON m.tenant_id=i.tenant_id AND m.id=i.milestone_id AND m.project_id=i.project_id JOIN public.rticore_erp_project_scopes s ON s.tenant_id=i.tenant_id AND s.project_id=i.project_id WHERE i.tenant_id=rticore_billing_payments.tenant_id AND i.id=rticore_billing_payments.invoice_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')));
CREATE POLICY v260_line_scope ON public.rticore_finance_ar_invoice_lines FOR ALL TO v260_ar_probe USING (rticore_finance_ar_invoice_lines.tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS (SELECT 1 FROM public.rticore_billing_invoices i JOIN public.rticore_delivery_milestones m ON m.tenant_id=i.tenant_id AND m.id=i.milestone_id AND m.project_id=i.project_id JOIN public.rticore_erp_project_scopes s ON s.tenant_id=i.tenant_id AND s.project_id=i.project_id WHERE i.tenant_id=rticore_finance_ar_invoice_lines.tenant_id AND i.id=rticore_finance_ar_invoice_lines.invoice_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),''))) WITH CHECK (rticore_finance_ar_invoice_lines.tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS (SELECT 1 FROM public.rticore_billing_invoices i JOIN public.rticore_delivery_milestones m ON m.tenant_id=i.tenant_id AND m.id=i.milestone_id AND m.project_id=i.project_id JOIN public.rticore_erp_project_scopes s ON s.tenant_id=i.tenant_id AND s.project_id=i.project_id WHERE i.tenant_id=rticore_finance_ar_invoice_lines.tenant_id AND i.id=rticore_finance_ar_invoice_lines.invoice_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')));
CREATE POLICY v260_alloc_scope ON public.rticore_finance_ar_payment_allocations FOR ALL TO v260_ar_probe USING (rticore_finance_ar_payment_allocations.tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS (SELECT 1 FROM public.rticore_billing_invoices i JOIN public.rticore_delivery_milestones m ON m.tenant_id=i.tenant_id AND m.id=i.milestone_id AND m.project_id=i.project_id JOIN public.rticore_erp_project_scopes s ON s.tenant_id=i.tenant_id AND s.project_id=i.project_id WHERE i.tenant_id=rticore_finance_ar_payment_allocations.tenant_id AND i.id=rticore_finance_ar_payment_allocations.invoice_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')) AND EXISTS (SELECT 1 FROM public.rticore_billing_payments p WHERE p.id=rticore_finance_ar_payment_allocations.payment_id AND p.tenant_id=rticore_finance_ar_payment_allocations.tenant_id AND p.invoice_id=rticore_finance_ar_payment_allocations.invoice_id)) WITH CHECK (rticore_finance_ar_payment_allocations.tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS (SELECT 1 FROM public.rticore_billing_invoices i JOIN public.rticore_delivery_milestones m ON m.tenant_id=i.tenant_id AND m.id=i.milestone_id AND m.project_id=i.project_id JOIN public.rticore_erp_project_scopes s ON s.tenant_id=i.tenant_id AND s.project_id=i.project_id WHERE i.tenant_id=rticore_finance_ar_payment_allocations.tenant_id AND i.id=rticore_finance_ar_payment_allocations.invoice_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')) AND EXISTS (SELECT 1 FROM public.rticore_billing_payments p WHERE p.id=rticore_finance_ar_payment_allocations.payment_id AND p.tenant_id=rticore_finance_ar_payment_allocations.tenant_id AND p.invoice_id=rticore_finance_ar_payment_allocations.invoice_id));
SET LOCAL ROLE v260_ar_probe;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_billing_payments) THEN RAISE EXCEPTION 'UNSCOPED_PAYMENT_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 PERFORM set_config('rticore.legal_entity_id','v260-ar-a',true);
 IF NOT EXISTS(SELECT 1 FROM public.rticore_billing_payments WHERE id='fg-ci-payment') THEN RAISE EXCEPTION 'AUTHORIZED_PAYMENT_MISSING'; END IF;
 INSERT INTO public.rticore_finance_ar_invoice_lines(id,tenant_id,invoice_id,line_number,description,service_category,billing_type,qty,unit_price_cents,line_amount_cents)
 VALUES('v260-line','defendit360','fg-ci-invoice',999,'Synthetic AR line','FlexGuard','milestone',1,100,100);
 INSERT INTO public.rticore_finance_ar_payment_allocations(id,tenant_id,payment_id,invoice_id,allocated_cents,allocation_date,created_by)
 VALUES('v260-alloc','defendit360','fg-ci-payment','fg-ci-invoice',100,'2026-11-30','ci');
 IF NOT EXISTS(SELECT 1 FROM public.rticore_finance_ar_invoice_lines WHERE id='v260-line') OR NOT EXISTS(SELECT 1 FROM public.rticore_finance_ar_payment_allocations WHERE id='v260-alloc') THEN RAISE EXCEPTION 'AUTHORIZED_AR_MISSING'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v260-ar-b',true);
 IF EXISTS(SELECT 1 FROM public.rticore_billing_payments WHERE id='fg-ci-payment') OR EXISTS(SELECT 1 FROM public.rticore_finance_ar_invoice_lines WHERE id='v260-line') OR EXISTS(SELECT 1 FROM public.rticore_finance_ar_payment_allocations WHERE id='v260-alloc') THEN RAISE EXCEPTION 'CROSS_ENTITY_READ'; END IF;
 BEGIN
 INSERT INTO public.rticore_finance_ar_invoice_lines(id,tenant_id,invoice_id,line_number,description,service_category,billing_type,qty,unit_price_cents,line_amount_cents)
 VALUES('v260-denied-line','defendit360','fg-ci-invoice',998,'Synthetic denied line','FlexGuard','milestone',1,100,100);
 RAISE EXCEPTION 'CROSS_ENTITY_LINE_INSERT';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
 INSERT INTO public.rticore_finance_ar_payment_allocations(id,tenant_id,payment_id,invoice_id,allocated_cents,allocation_date,created_by)
 VALUES('v260-denied-alloc','defendit360','fg-ci-payment','fg-ci-invoice',100,'2026-11-30','ci');
 RAISE EXCEPTION 'CROSS_ENTITY_ALLOCATION_INSERT';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('rticore.legal_entity_id','v260-ar-a',true);
 PERFORM set_config('rticore.tenant_id','wrong-tenant',true);
 IF EXISTS(SELECT 1 FROM public.rticore_billing_payments) OR EXISTS(SELECT 1 FROM public.rticore_finance_ar_invoice_lines) OR EXISTS(SELECT 1 FROM public.rticore_finance_ar_payment_allocations) THEN RAISE EXCEPTION 'WRONG_TENANT_READ'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
