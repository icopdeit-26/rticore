-- ISOLATED REHEARSAL ONLY; never run against production.
BEGIN;
DO $$ BEGIN IF (SELECT count(*) FROM pg_policies WHERE policyname='v169_allocation_scope' AND schemaname='public')<>1 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolbypassrls) OR has_schema_privilege('rticore_app','public','CREATE') THEN RAISE EXCEPTION 'Isolated rehearsal prerequisite missing'; END IF; END $$;
CREATE OR REPLACE FUNCTION public.rticore_delivery_initial_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE _rc bigint := 0;
BEGIN
  IF TG_RELID<>'public.rticore_delivery_projects'::regclass OR TG_OP<>'INSERT' THEN RAISE EXCEPTION 'V170_INVALID_HANDOVER_TRIGGER'; END IF;
  IF NEW.status<>'draft' OR NEW.tenant_id IS DISTINCT FROM nullif(current_setting('rticore.tenant_id',true),'') OR NOT EXISTS(SELECT 1 FROM public.rticore_erp_opportunity_scopes s JOIN public.rticore_delivery_source src ON src.tenant_id=s.tenant_id AND src.opportunity_id=s.opportunity_id WHERE s.tenant_id=NEW.tenant_id AND s.opportunity_id=NEW.opportunity_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'') AND src.id=NEW.id AND src.release_id=NEW.release_id AND src.customer_id=NEW.customer_id AND src.baseline_json::jsonb=NEW.baseline_json::jsonb AND src.budget_json::jsonb=NEW.budget_json::jsonb AND src.contract_cents=NEW.contract_cents) THEN RAISE EXCEPTION 'V170_HANDOVER_SCOPE_DENIED'; END IF;
    INSERT INTO rticore_delivery_tasks(id,tenant_id,project_id,code,title)
 SELECT NEW.id||'-'||value,NEW.tenant_id,NEW.id,value,
 CASE value WHEN 'kickoff_scope' THEN 'Konfirmasi scope baseline' WHEN 'kickoff_access' THEN 'Akses, NDA dan jadwal kickoff' WHEN 'kickoff_team' THEN 'Tim delivery dan PIC pelanggan'
 WHEN 'vapt_scope' THEN 'Testing scope, aset dan rules of engagement' WHEN 'vapt_test' THEN 'Pelaksanaan testing' WHEN 'vapt_report' THEN 'Laporan VAPT' WHEN 'vapt_retest' THEN 'Retest dan closure findings'
 WHEN 'soc_logs' THEN 'Onboarding log source dan use case' WHEN 'soc_sla' THEN 'SLA, eskalasi dan service window' WHEN 'soc_report' THEN 'Monthly service report'
 WHEN 'grc_assessment' THEN 'Assessment dan evidence' WHEN 'grc_gap' THEN 'Gap analysis' WHEN 'grc_remediation' THEN 'Remediation dan action plan'
 WHEN 'tech_license' THEN 'SKU, lisensi dan entitlement' WHEN 'tech_implementation' THEN 'Implementasi dan acceptance test' WHEN 'tech_support' THEN 'Support, warranty dan eskalasi'
 ELSE 'Deliverable dan acceptance layanan' END
 FROM rticore_json_each(CASE WHEN NEW.service_family='VAPT' THEN '["kickoff_scope","kickoff_access","kickoff_team","vapt_scope","vapt_test","vapt_report","vapt_retest"]'
 WHEN NEW.service_family IN ('SOC/MDR','Managed Security') THEN '["kickoff_scope","kickoff_access","kickoff_team","soc_logs","soc_sla","soc_report"]'
 WHEN NEW.service_family IN ('GRC','Cybersecurity Governance') THEN '["kickoff_scope","kickoff_access","kickoff_team","grc_assessment","grc_gap","grc_remediation"]'
 WHEN NEW.service_family IN ('FortiSIEM','Cybersecurity Technology') THEN '["kickoff_scope","kickoff_access","kickoff_team","tech_license","tech_implementation","tech_support"]'
 ELSE '["kickoff_scope","kickoff_access","kickoff_team","service_deliverable"]' END);
    INSERT INTO rticore_delivery_milestones(id,tenant_id,project_id,title,trigger_text,amount_cents,created_by)
 SELECT NEW.id||'-ms-'||key,NEW.tenant_id,NEW.id,coalesce(json_extract(value,'$.label'),'Termin '||(key+1)),coalesce(json_extract(value,'$.trigger'),''),
 CASE WHEN rticore_json_type(value,'$.amount') IN ('integer','real') AND (json_extract(value,'$.amount'))::numeric>0 THEN CAST(round((json_extract(value,'$.amount'))::numeric*100) AS INTEGER) ELSE NULL END,NEW.created_by
 FROM rticore_json_each(CASE WHEN json_valid(json_extract(NEW.baseline_json,'$.scope.fields.payment_milestones')) AND rticore_json_type(json_extract(NEW.baseline_json,'$.scope.fields.payment_milestones'))='array' THEN json_extract(NEW.baseline_json,'$.scope.fields.payment_milestones') ELSE '[]' END) WHERE key<20;
    INSERT INTO rticore_service_contracts(id,tenant_id,project_id,customer_id,model)
 VALUES('contract-'||NEW.opportunity_id,NEW.tenant_id,NEW.id,NEW.customer_id,CASE WHEN json_extract(NEW.baseline_json,'$.scope.fields.contract_model')='Recurring' THEN 'MRC' ELSE 'OTC' END);
    INSERT INTO rticore_operations_events(id,tenant_id,area,entity_id,action,actor_email,snapshot_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,'delivery',NEW.id,'AUTO_HANDOVER',NEW.created_by,jsonb_build_object('release_id',NEW.release_id,'customer_id',NEW.customer_id,'po_number',NEW.po_number));
  RETURN NULL;
END
$function$;
CREATE OR REPLACE FUNCTION public.v170_timesheet_global_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE available_days double precision; daily_used bigint; allocation_used bigint; old_id text;
BEGIN
 IF TG_RELID<>'public.rticore_project_timesheets'::regclass OR TG_OP NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'V170_INVALID_TIMESHEET_TRIGGER'; END IF;
 IF current_setting('transaction_isolation')<>'serializable' THEN RAISE EXCEPTION 'V170_SERIALIZABLE_REQUIRED'; END IF;
 IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('rticore.tenant_id',true),'') OR NOT EXISTS(
 SELECT 1 FROM public.rticore_erp_project_scopes ps JOIN public.rticore_delivery_projects p ON p.tenant_id=ps.tenant_id AND p.id=ps.project_id
 JOIN public.rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id AND os.legal_entity_id=ps.legal_entity_id
 JOIN public.rticore_resource_allocations a ON a.tenant_id=p.tenant_id AND a.opportunity_id=p.opportunity_id AND a.id=NEW.allocation_id AND a.person_id=NEW.person_id
 WHERE ps.tenant_id=NEW.tenant_id AND ps.project_id=NEW.project_id AND ps.status='approved' AND os.status='approved' AND ps.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')
 ) THEN RAISE EXCEPTION 'V170_TIMESHEET_SCOPE_DENIED'; END IF;
 IF TG_OP='UPDATE' THEN old_id:=OLD.id; END IF;
 IF NEW.status<>'rejected' THEN
 SELECT a.person_days INTO available_days FROM public.rticore_resource_allocations a JOIN public.rticore_resource_people r ON r.tenant_id=a.tenant_id AND r.id=a.person_id WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.allocation_id AND a.person_id=NEW.person_id AND a.status='active' AND r.active=1;
 SELECT coalesce(sum(t.minutes),0) INTO daily_used FROM public.rticore_project_timesheets t WHERE t.tenant_id=NEW.tenant_id AND t.person_id=NEW.person_id AND t.work_date=NEW.work_date AND t.status<>'rejected' AND t.id IS DISTINCT FROM old_id;
 SELECT coalesce(sum(t.minutes),0) INTO allocation_used FROM public.rticore_project_timesheets t WHERE t.tenant_id=NEW.tenant_id AND t.allocation_id=NEW.allocation_id AND t.status<>'rejected' AND t.id IS DISTINCT FROM old_id;
 IF available_days IS NULL OR daily_used+NEW.minutes>480 OR allocation_used+NEW.minutes>round(available_days*480) THEN RAISE EXCEPTION 'TIMESHEET_CAPACITY_CONFLICT'; END IF;
 END IF;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.rticore_delivery_initial_fn(),public.v170_timesheet_global_guard() FROM PUBLIC,rticore_app;
CREATE TRIGGER v170_timesheet_global_guard BEFORE INSERT OR UPDATE ON public.rticore_project_timesheets FOR EACH ROW EXECUTE FUNCTION public.v170_timesheet_global_guard();
CREATE POLICY v170_timesheet_scope ON public.rticore_project_timesheets FOR ALL TO rticore_app USING (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM ((rticore_erp_project_scopes ps
     JOIN rticore_delivery_projects p ON (((p.tenant_id = ps.tenant_id) AND (p.id = ps.project_id))))
     JOIN rticore_resource_allocations a ON (((a.tenant_id = p.tenant_id) AND (a.opportunity_id = p.opportunity_id) AND (a.id = rticore_project_timesheets.allocation_id) AND (a.person_id = rticore_project_timesheets.person_id))))
  WHERE ((ps.tenant_id = rticore_project_timesheets.tenant_id) AND (ps.project_id = rticore_project_timesheets.project_id) AND (ps.status = 'approved'::text) AND (ps.legal_entity_id = NULLIF(current_setting('rticore.legal_entity_id'::text, true), ''::text))))))) WITH CHECK (((tenant_id = NULLIF(current_setting('rticore.tenant_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM ((rticore_erp_project_scopes ps
     JOIN rticore_delivery_projects p ON (((p.tenant_id = ps.tenant_id) AND (p.id = ps.project_id))))
     JOIN rticore_resource_allocations a ON (((a.tenant_id = p.tenant_id) AND (a.opportunity_id = p.opportunity_id) AND (a.id = rticore_project_timesheets.allocation_id) AND (a.person_id = rticore_project_timesheets.person_id))))
  WHERE ((ps.tenant_id = rticore_project_timesheets.tenant_id) AND (ps.project_id = rticore_project_timesheets.project_id) AND (ps.status = 'approved'::text) AND (ps.legal_entity_id = NULLIF(current_setting('rticore.legal_entity_id'::text, true), ''::text)))))));
ALTER TABLE public.rticore_project_timesheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_project_timesheets FORCE ROW LEVEL SECURITY;
COMMIT;
