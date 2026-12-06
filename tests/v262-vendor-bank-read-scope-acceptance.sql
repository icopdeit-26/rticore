-- Disposable CI candidate for READ isolation only. Not a production migration.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'cams_docking_ci' OR current_user<>'cams_ci' OR session_user<>'cams_ci' THEN RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED'; END IF;
END $guard$;
INSERT INTO public.rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES
 ('v262-entity-a','defendit360','V262-A','Synthetic Bank A','legal_entity','ci'),
 ('v262-entity-b','defendit360','V262-B','Synthetic Bank B','legal_entity','ci');
INSERT INTO public.rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,status,requested_by,reviewed_by)
 VALUES('defendit360','fg-ci-opportunity','v262-entity-a','approved','ci-maker','ci-checker');
INSERT INTO public.rticore_vendors(id,tenant_id,legal_name,registration_number,contact_email,capabilities,capacity_units,capacity_unit,evidence_reference,evidence_sha256,valid_until,status,created_by,reviewed_by)
VALUES ('v262-vendor-a','defendit360','Synthetic Vendor A','V262-VA','vendor-a@example.invalid','testing',10,'unit','synthetic',repeat('a',64),'2099-12-31','validated','ci-maker','ci-checker'),
 ('v262-vendor-b','defendit360','Synthetic Vendor B','V262-VB','vendor-b@example.invalid','testing',10,'unit','synthetic',repeat('b',64),'2099-12-31','validated','ci-maker','ci-checker');
INSERT INTO public.rticore_vendor_offers(id,tenant_id,opportunity_id,vendor_id,scope,quantity,unit,unit_price_idr,capacity_confirmed,valid_until,evidence_reference,evidence_sha256,status,created_by,reviewed_by)
VALUES ('v262-offer','defendit360','fg-ci-opportunity','v262-vendor-a','Synthetic scope',1,'unit',100,1,'2099-12-31','synthetic',repeat('c',64),'validated','ci-maker','ci-checker');
INSERT INTO public.rticore_purchase_orders(id,tenant_id,vendor_id,offer_id,opportunity_id,po_number,qty,unit_price_cents,status,created_by,reviewed_by,review_notes)
VALUES ('v262-po','defendit360','v262-vendor-a','v262-offer','fg-ci-opportunity','V262-PO',1,10000,'approved','ci-maker','ci-checker','Synthetic PO approval');
INSERT INTO public.rticore_finance_vendor_bank_accounts(id,tenant_id,vendor_id,bank_name,account_holder_name,masked_account_number,account_hash_sha256,change_reason,evidence_document_id,created_by)
VALUES ('v262-valid','defendit360','v262-vendor-a','Synthetic Bank','Synthetic Vendor A','XXXX',repeat('d',64),'Synthetic bank registration','fg-ci-doc','ci'),
 ('v262-unassigned','defendit360','v262-vendor-a','Synthetic Bank','Synthetic Vendor A','XXXX',repeat('e',64),'Synthetic bank registration','fg-ci-doc','ci'),
 ('v262-wrong-vendor','defendit360','v262-vendor-b','Synthetic Bank','Synthetic Vendor B','XXXX',repeat('f',64),'Synthetic bank registration','fg-ci-doc','ci'),
 ('v262-wrong-entity','defendit360','v262-vendor-a','Synthetic Bank','Synthetic Vendor A','XXXX',repeat('1',64),'Synthetic bank registration','fg-ci-doc','ci');
INSERT INTO public.rticore_finance_vendor_bank_scopes(tenant_id,bank_account_id,legal_entity_id,purchase_order_id) VALUES
 ('defendit360','v262-valid','v262-entity-a','v262-po'),
 ('defendit360','v262-wrong-vendor','v262-entity-a','v262-po'),
 ('defendit360','v262-wrong-entity','v262-entity-b','v262-po');
CREATE ROLE v262_vbank_probe NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v262_vbank_probe;
GRANT SELECT ON public.rticore_finance_vendor_bank_accounts,public.rticore_finance_vendor_bank_scopes,public.rticore_purchase_orders,public.rticore_erp_opportunity_scopes TO v262_vbank_probe;
ALTER TABLE public.rticore_finance_vendor_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_finance_vendor_bank_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY v262_vbank_read ON public.rticore_finance_vendor_bank_accounts FOR SELECT TO v262_vbank_probe
 USING (
 tenant_id=nullif(current_setting('rticore.tenant_id',true),'')
 AND EXISTS(SELECT 1 FROM public.rticore_finance_vendor_bank_scopes sc
 JOIN public.rticore_purchase_orders po ON po.tenant_id=sc.tenant_id AND po.id=sc.purchase_order_id
 JOIN public.rticore_erp_opportunity_scopes os ON os.tenant_id=po.tenant_id AND os.opportunity_id=po.opportunity_id
 WHERE sc.tenant_id=rticore_finance_vendor_bank_accounts.tenant_id
 AND sc.bank_account_id=rticore_finance_vendor_bank_accounts.id
 AND sc.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')
 AND os.legal_entity_id=sc.legal_entity_id AND os.status='approved'
 AND po.status='approved' AND po.vendor_id=rticore_finance_vendor_bank_accounts.vendor_id));
SET LOCAL ROLE v262_vbank_probe;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_finance_vendor_bank_accounts) THEN RAISE EXCEPTION 'UNSCOPED_BANK_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 PERFORM set_config('rticore.legal_entity_id','v262-entity-a',true);
 IF (SELECT count(*) FROM public.rticore_finance_vendor_bank_accounts WHERE id LIKE 'v262-%')<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_finance_vendor_bank_accounts WHERE id='v262-valid') THEN RAISE EXCEPTION 'BANK_SCOPE_READ_FAILURE'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v262-entity-b',true);
 IF EXISTS(SELECT 1 FROM public.rticore_finance_vendor_bank_accounts WHERE id LIKE 'v262-%') THEN RAISE EXCEPTION 'CROSS_ENTITY_BANK_READ'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v262-entity-a',true);
 PERFORM set_config('rticore.tenant_id','wrong-tenant',true);
 IF EXISTS(SELECT 1 FROM public.rticore_finance_vendor_bank_accounts) THEN RAISE EXCEPTION 'CROSS_TENANT_BANK_READ'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
