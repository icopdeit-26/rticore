-- Isolated rehearsal only; verify branch identity independently. Not a production migration.
BEGIN;
DO $$ BEGIN IF (SELECT count(*) FROM pg_policies WHERE policyname='v166_approved_parent_scope' AND schemaname='public')<>8 THEN RAISE EXCEPTION 'Isolated prerequisite missing'; END IF; END $$;
CREATE POLICY v167_nested_scope ON public.rticore_billing_invoices FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_delivery_milestones p
  WHERE ((p.tenant_id = rticore_billing_invoices.tenant_id) AND (p.id = rticore_billing_invoices.milestone_id) AND (p.project_id = rticore_billing_invoices.project_id)))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_delivery_milestones p
  WHERE ((p.tenant_id = rticore_billing_invoices.tenant_id) AND (p.id = rticore_billing_invoices.milestone_id) AND (p.project_id = rticore_billing_invoices.project_id))))));
ALTER TABLE public.rticore_billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_billing_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY v167_nested_scope ON public.rticore_cyber_case_assignments FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_cyber_cases p
  WHERE ((p.tenant_id = rticore_cyber_case_assignments.tenant_id) AND (p.id = rticore_cyber_case_assignments.case_id)))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_cyber_cases p
  WHERE ((p.tenant_id = rticore_cyber_case_assignments.tenant_id) AND (p.id = rticore_cyber_case_assignments.case_id))))));
ALTER TABLE public.rticore_cyber_case_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_cyber_case_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY v167_nested_scope ON public.rticore_security_dispatches FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_cyber_cases p
  WHERE ((p.tenant_id = rticore_security_dispatches.tenant_id) AND (p.id = rticore_security_dispatches.case_id)))) AND (EXISTS ( SELECT 1
   FROM rticore_security_connectors p
  WHERE ((p.tenant_id = rticore_security_dispatches.tenant_id) AND (p.id = rticore_security_dispatches.connector_id)))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_cyber_cases p
  WHERE ((p.tenant_id = rticore_security_dispatches.tenant_id) AND (p.id = rticore_security_dispatches.case_id)))) AND (EXISTS ( SELECT 1
   FROM rticore_security_connectors p
  WHERE ((p.tenant_id = rticore_security_dispatches.tenant_id) AND (p.id = rticore_security_dispatches.connector_id))))));
ALTER TABLE public.rticore_security_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_security_dispatches FORCE ROW LEVEL SECURITY;
CREATE POLICY v167_nested_scope ON public.rticore_tender_compliance_items FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_sales_requirements p
  WHERE ((p.tenant_id = rticore_tender_compliance_items.tenant_id) AND (p.id = rticore_tender_compliance_items.requirement_id) AND (p.opportunity_id = rticore_tender_compliance_items.opportunity_id)))) AND ((vendor_offer_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rticore_vendor_offers p
  WHERE ((p.tenant_id = rticore_tender_compliance_items.tenant_id) AND (p.id = rticore_tender_compliance_items.vendor_offer_id))))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_sales_requirements p
  WHERE ((p.tenant_id = rticore_tender_compliance_items.tenant_id) AND (p.id = rticore_tender_compliance_items.requirement_id) AND (p.opportunity_id = rticore_tender_compliance_items.opportunity_id)))) AND ((vendor_offer_id IS NULL) OR (EXISTS ( SELECT 1
   FROM rticore_vendor_offers p
  WHERE ((p.tenant_id = rticore_tender_compliance_items.tenant_id) AND (p.id = rticore_tender_compliance_items.vendor_offer_id)))))));
ALTER TABLE public.rticore_tender_compliance_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_tender_compliance_items FORCE ROW LEVEL SECURITY;
COMMIT;
