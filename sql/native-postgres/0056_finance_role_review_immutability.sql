-- Append after 0055 CAMS review to preserve the original 42-receipt prefix.
-- Reviewed staging migration only; production authorization is independent.
BEGIN;
CREATE OR REPLACE FUNCTION public.rticore_fin_role_review_fn()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO public, pg_catalog AS $guard$
BEGIN
 IF NEW.version IS DISTINCT FROM OLD.version+1
    OR (to_jsonb(NEW)-ARRAY['version','status','reviewed_by','review_notes','reviewed_at'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','reviewed_by','review_notes','reviewed_at'])
    OR nullif(btrim(NEW.reviewed_by),'') IS NULL
    OR lower(btrim(NEW.reviewed_by)) IN (lower(btrim(OLD.requested_by)),lower(btrim(OLD.email)))
    OR NOT ((OLD.status='pending' AND NEW.status IN ('approved','revoked')) OR (OLD.status='approved' AND NEW.status='revoked'))
 THEN RAISE EXCEPTION 'FIN_ROLE_SOD_VIOLATION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $guard$;
COMMIT;
