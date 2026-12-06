-- Disposable CI only. Metadata SELECT candidate, not download authorization or production migration.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'cams_docking_ci' OR current_user<>'cams_ci' OR session_user<>'cams_ci' THEN RAISE EXCEPTION 'DISPOSABLE_CI_REQUIRED'; END IF;
END $guard$;
INSERT INTO public.rticore_erp_org_units(id,tenant_id,code,label,kind,created_by) VALUES
 ('v265-doc-a','defendit360','V265-A','Synthetic Document A','legal_entity','ci'),
 ('v265-doc-b','defendit360','V265-B','Synthetic Document B','legal_entity','ci');
INSERT INTO public.rticore_erp_opportunity_scopes(tenant_id,opportunity_id,legal_entity_id,status,requested_by,reviewed_by) VALUES
 ('defendit360','fg-ci-opportunity','v265-doc-a','approved','ci-maker','ci-checker'),
 ('defendit360','dfir-ci-opportunity','v265-doc-b','approved','ci-maker','ci-checker');
INSERT INTO public.rticore_document_vault(id,tenant_id,opportunity_id,release_id,kind,file_name,media_type,byte_length,sha256,iv,chunk_count,created_by) VALUES
 ('v265-vault-a','defendit360','fg-ci-opportunity','fg-ci-release','proposal','synthetic-a.pdf','application/pdf',1,repeat('a',64),repeat('b',16),1,'ci'),
 ('v265-vault-b','defendit360','dfir-ci-opportunity','dfir-ci-release','proposal','synthetic-b.pdf','application/pdf',1,repeat('c',64),repeat('d',16),1,'ci'),
 ('v265-vault-unassigned','defendit360','soc-ci-opportunity','soc-ci-release','proposal','synthetic-unassigned.pdf','application/pdf',1,repeat('e',64),repeat('f',16),1,'ci');
CREATE ROLE v265_doc_probe NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO v265_doc_probe;
GRANT SELECT ON public.rticore_document_vault,public.rticore_document_library,public.rticore_erp_opportunity_scopes,public.rticore_sales_releases TO v265_doc_probe;
ALTER TABLE public.rticore_document_vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_document_vault FORCE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_document_library ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rticore_document_library FORCE ROW LEVEL SECURITY;
CREATE POLICY v265_vault_read ON public.rticore_document_vault FOR SELECT TO v265_doc_probe USING (tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND EXISTS(SELECT 1 FROM public.rticore_erp_opportunity_scopes s WHERE s.tenant_id=rticore_document_vault.tenant_id AND s.opportunity_id=rticore_document_vault.opportunity_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')) AND EXISTS(SELECT 1 FROM public.rticore_sales_releases r WHERE r.id=rticore_document_vault.release_id AND r.tenant_id=rticore_document_vault.tenant_id AND r.opportunity_id=rticore_document_vault.opportunity_id));
CREATE POLICY v265_library_read ON public.rticore_document_library FOR SELECT TO v265_doc_probe USING (tenant_id=nullif(current_setting('rticore.tenant_id',true),'') AND EXISTS(SELECT 1 FROM public.rticore_erp_opportunity_scopes s WHERE s.tenant_id=rticore_document_library.tenant_id AND s.opportunity_id=rticore_document_library.opportunity_id AND s.status='approved' AND s.legal_entity_id=nullif(current_setting('rticore.legal_entity_id',true),'')));
SET LOCAL ROLE v265_doc_probe;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.rticore_document_vault) OR EXISTS(SELECT 1 FROM public.rticore_document_library) THEN RAISE EXCEPTION 'UNSCOPED_DOCUMENT_READ'; END IF;
 PERFORM set_config('rticore.tenant_id','defendit360',true);
 PERFORM set_config('rticore.legal_entity_id','v265-doc-a',true);
 IF (SELECT count(*) FROM public.rticore_document_vault WHERE id LIKE 'v265-%')<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_document_vault WHERE id='v265-vault-a') THEN RAISE EXCEPTION 'VAULT_SCOPE_A_FAILURE'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.rticore_document_library WHERE id='fg-ci-doc') OR EXISTS(SELECT 1 FROM public.rticore_document_library WHERE id IN ('dfir-ci-doc','soc-ci-doc')) THEN RAISE EXCEPTION 'LIBRARY_SCOPE_A_FAILURE'; END IF;
 PERFORM set_config('rticore.legal_entity_id','v265-doc-b',true);
 IF (SELECT count(*) FROM public.rticore_document_vault WHERE id LIKE 'v265-%')<>1 OR NOT EXISTS(SELECT 1 FROM public.rticore_document_vault WHERE id='v265-vault-b') THEN RAISE EXCEPTION 'VAULT_SCOPE_B_FAILURE'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.rticore_document_library WHERE id='dfir-ci-doc') OR EXISTS(SELECT 1 FROM public.rticore_document_library WHERE id IN ('fg-ci-doc','soc-ci-doc')) THEN RAISE EXCEPTION 'LIBRARY_SCOPE_B_FAILURE'; END IF;
 BEGIN
 UPDATE public.rticore_document_library SET file_name='forbidden.pdf' WHERE id='dfir-ci-doc';
 RAISE EXCEPTION 'METADATA_MUTATION_PERMITTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('rticore.tenant_id','wrong-tenant',true);
 IF EXISTS(SELECT 1 FROM public.rticore_document_vault) OR EXISTS(SELECT 1 FROM public.rticore_document_library) THEN RAISE EXCEPTION 'CROSS_TENANT_DOCUMENT_READ'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
