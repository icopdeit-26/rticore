-- ISOLATED REHEARSAL ONLY. Verify branch identity independently. Not a production migration.
BEGIN;
DO $$ BEGIN IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND policyname='v167_nested_scope')<>4 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolbypassrls) THEN RAISE EXCEPTION 'Isolated rehearsal or owner prerequisite missing'; END IF; END $$;
CREATE OR REPLACE FUNCTION public.v169_allocation_capacity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE capacity double precision; used double precision; old_id text;
BEGIN
 IF TG_RELID<>'public.rticore_resource_allocations'::regclass OR TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'V169_INVALID_TRIGGER'; END IF;
 IF current_setting('transaction_isolation')<>'serializable' THEN RAISE EXCEPTION 'V169_SERIALIZABLE_REQUIRED'; END IF;
 IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('rticore.tenant_id',true),'') OR NOT EXISTS(SELECT 1 FROM public.rticore_erp_opportunity_scopes s WHERE s.tenant_id=NEW.tenant_id AND s.opportunity_id=NEW.opportunity_id AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'') AND s.status='approved') THEN RAISE EXCEPTION 'V169_ALLOCATION_SCOPE_DENIED'; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id THEN RAISE EXCEPTION 'V169_ALLOCATION_SCOPE_IMMUTABLE'; END IF;
  old_id:=OLD.id;
 END IF;
 IF NEW.status='active' THEN
  SELECT p.capacity_pd_month INTO capacity FROM public.rticore_resource_people p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.person_id AND p.active=1;
  SELECT coalesce(sum(a.person_days),0) INTO used FROM public.rticore_resource_allocations a WHERE a.tenant_id=NEW.tenant_id AND a.person_id=NEW.person_id AND a.allocation_month=NEW.allocation_month AND a.status='active' AND a.id IS DISTINCT FROM old_id;
  IF capacity IS NULL OR NEW.person_days+used>capacity THEN RAISE EXCEPTION 'RESOURCE_CAPACITY_CONFLICT'; END IF;
 END IF;
 IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM public.rticore_project_timesheets t WHERE t.tenant_id=OLD.tenant_id AND t.allocation_id=OLD.id AND t.status<>'rejected') THEN
  IF NEW.status<>'active' OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.allocation_month IS DISTINCT FROM OLD.allocation_month OR round(NEW.person_days*480)<(SELECT coalesce(sum(t.minutes),0) FROM public.rticore_project_timesheets t WHERE t.tenant_id=OLD.tenant_id AND t.allocation_id=OLD.id AND t.status<>'rejected') THEN RAISE EXCEPTION 'V169_ALLOCATION_HAS_TIMESHEETS'; END IF;
 END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.v169_resource_master_capacity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
BEGIN
 IF TG_RELID<>'public.rticore_resource_people'::regclass OR TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'V169_INVALID_TRIGGER'; END IF;
 IF NEW.capacity_pd_month IS NOT DISTINCT FROM OLD.capacity_pd_month AND NEW.active IS NOT DISTINCT FROM OLD.active THEN RETURN NEW; END IF;
 IF current_setting('transaction_isolation')<>'serializable' THEN RAISE EXCEPTION 'V169_SERIALIZABLE_REQUIRED'; END IF;
 IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('rticore.tenant_id',true),'') OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id THEN RAISE EXCEPTION 'V169_RESOURCE_SCOPE_DENIED'; END IF;
 IF EXISTS(SELECT 1 FROM public.rticore_resource_allocations a WHERE a.tenant_id=OLD.tenant_id AND a.person_id=OLD.id AND a.status='active' GROUP BY a.allocation_month HAVING sum(a.person_days)>NEW.capacity_pd_month OR NEW.active<>1) THEN RAISE EXCEPTION 'RESOURCE_CAPACITY_CONFLICT'; END IF;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.v169_allocation_capacity_guard(),public.v169_resource_master_capacity_guard() FROM PUBLIC,rticore_app;
CREATE TRIGGER v169_capacity_guard BEFORE INSERT OR UPDATE ON public.rticore_resource_allocations FOR EACH ROW EXECUTE FUNCTION public.v169_allocation_capacity_guard();
CREATE TRIGGER v169_master_capacity_guard BEFORE UPDATE OF capacity_pd_month,active ON public.rticore_resource_people FOR EACH ROW EXECUTE FUNCTION public.v169_resource_master_capacity_guard();
CREATE POLICY v169_allocation_scope ON public.rticore_resource_allocations FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_erp_opportunity_scopes s
  WHERE ((s.tenant_id = rticore_resource_allocations.tenant_id) AND (s.opportunity_id = rticore_resource_allocations.opportunity_id) AND (s.legal_entity_id = NULLIF(current_setting('rticore.legal_entity_id'::text, true), ''::text)) AND (s.status = 'approved'::text)))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM rticore_erp_opportunity_scopes s
  WHERE ((s.tenant_id = rticore_resource_allocations.tenant_id) AND (s.opportunity_id = rticore_resource_allocations.opportunity_id) AND (s.legal_entity_id = NULLIF(current_setting('rticore.legal_entity_id'::text, true), ''::text)) AND (s.status = 'approved'::text))))));
ALTER TABLE public.rticore_resource_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_resource_allocations FORCE ROW LEVEL SECURITY;
COMMIT;
