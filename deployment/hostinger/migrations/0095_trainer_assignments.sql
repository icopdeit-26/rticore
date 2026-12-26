-- Operator-reviewed PostgreSQL migration. No runtime DDL.
-- Associate trainers received from rtiinstitute.id, their assignments and fees.
-- rtiinstitute.id owns the profile and consent. RTICORE owns assignments and fees and never pays by itself.
BEGIN;
CREATE TABLE IF NOT EXISTS rticore_trainers (
 tenant_id text NOT NULL,id text NOT NULL,
 registration_number text NOT NULL,name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 headline text,email text,whatsapp text,city text,
 academy_codes jsonb NOT NULL DEFAULT '[]',delivery_modes jsonb NOT NULL DEFAULT '[]',
 status text NOT NULL CHECK(status IN ('active','inactive','erased')),
 source_revision integer NOT NULL CHECK(source_revision>0),
 synced_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,registration_number),
 CHECK(status<>'erased' OR (headline IS NULL AND email IS NULL AND whatsapp IS NULL AND city IS NULL))
);
CREATE TABLE IF NOT EXISTS rticore_trainer_assignments (
 id text PRIMARY KEY,tenant_id text NOT NULL,legal_entity_id text NOT NULL,trainer_id text NOT NULL,
 trainer_name text NOT NULL,
 program_code text NOT NULL CHECK(program_code ~ '^[A-Z0-9-]{3,20}$'),program_title text NOT NULL CHECK(length(program_title) BETWEEN 3 AND 200),
 client_name text NOT NULL CHECK(length(client_name) BETWEEN 2 AND 200),
 mode text NOT NULL CHECK(mode IN ('onsite','online','hybrid')),location text NOT NULL CHECK(length(location) BETWEEN 2 AND 200),
 start_date text NOT NULL CHECK(start_date ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'),
 end_date text NOT NULL CHECK(end_date ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'),
 training_days integer NOT NULL CHECK(training_days BETWEEN 1 AND 60),
 day_rate_cents bigint NOT NULL CHECK(day_rate_cents>0 AND day_rate_cents<100000000000),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','rejected','cancelled','completed')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_by text,reviewed_at timestamptz,review_notes text,
 closed_by text,closed_at timestamptz,closing_notes text,
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,legal_entity_id) REFERENCES rticore_erp_org_units(tenant_id,id),
 FOREIGN KEY(tenant_id,trainer_id) REFERENCES rticore_trainers(tenant_id,id),
 CHECK(end_date>=start_date),
 CHECK(reviewed_by IS NULL OR lower(reviewed_by)<>lower(created_by)),
 CHECK(status NOT IN ('approved','rejected','completed') OR (reviewed_by IS NOT NULL AND length(coalesce(review_notes,''))>=12)),
 CHECK(status NOT IN ('cancelled','completed') OR (closed_by IS NOT NULL AND length(coalesce(closing_notes,''))>=12))
);
CREATE INDEX IF NOT EXISTS rticore_trainer_assignment_schedule ON rticore_trainer_assignments(tenant_id,trainer_id,start_date);
CREATE TABLE IF NOT EXISTS rticore_trainer_fees (
 id text PRIMARY KEY,tenant_id text NOT NULL,legal_entity_id text NOT NULL,assignment_id text NOT NULL,
 gross_cents bigint NOT NULL CHECK(gross_cents>0 AND gross_cents<900000000000000),
 tax_code text NOT NULL CHECK(length(tax_code) BETWEEN 3 AND 60),
 tax_cents bigint NOT NULL CHECK(tax_cents>=0),net_cents bigint NOT NULL CHECK(net_cents>0),
 payout_bank text NOT NULL CHECK(length(payout_bank) BETWEEN 2 AND 80),
 payout_holder text NOT NULL CHECK(length(payout_holder) BETWEEN 3 AND 160),
 payout_last4 text NOT NULL CHECK(payout_last4 ~ '^[0-9]{4}$'),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','rejected','paid')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_by text,reviewed_at timestamptz,review_notes text,
 paid_by text,paid_on text CHECK(paid_on IS NULL OR paid_on ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'),bank_reference text,
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,assignment_id) REFERENCES rticore_trainer_assignments(tenant_id,id),
 CHECK(net_cents=gross_cents-tax_cents),
 CHECK(reviewed_by IS NULL OR lower(reviewed_by)<>lower(created_by)),
 CHECK(status='draft' OR (reviewed_by IS NOT NULL AND length(coalesce(review_notes,''))>=12)),
 CHECK(status<>'paid' OR (paid_by IS NOT NULL AND lower(paid_by)<>lower(reviewed_by) AND paid_on IS NOT NULL AND length(coalesce(bank_reference,''))>=3))
);
-- A rejected fee may be drafted again; at most one live fee per assignment.
CREATE UNIQUE INDEX IF NOT EXISTS rticore_trainer_fee_live ON rticore_trainer_fees(tenant_id,assignment_id) WHERE status<>'rejected';

CREATE OR REPLACE FUNCTION rticore_trainer_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $g$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TRAINER_IMMUTABLE'; END IF;
 IF NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.registration_number<>OLD.registration_number THEN RAISE EXCEPTION 'TRAINER_IMMUTABLE'; END IF;
 IF NEW.source_revision<=OLD.source_revision OR (OLD.status='erased' AND NEW.status<>'erased') THEN RAISE EXCEPTION 'TRAINER_REVISION_CONFLICT'; END IF;
 RETURN NEW;
END $g$;
DROP TRIGGER IF EXISTS rticore_trainer_guard ON rticore_trainers;
CREATE TRIGGER rticore_trainer_guard BEFORE UPDATE OR DELETE ON rticore_trainers FOR EACH ROW EXECUTE FUNCTION rticore_trainer_guard();

CREATE OR REPLACE FUNCTION rticore_trainer_assignment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $g$
DECLARE trainer_status text; mutable text[]:=ARRAY['status','version','reviewed_by','reviewed_at','review_notes','closed_by','closed_at','closing_notes'];
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_IMMUTABLE'; END IF;
 IF NEW.training_days>(NEW.end_date::date-NEW.start_date::date)+1 THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_DAYS_INVALID'; END IF;
 -- Locking the trainer serializes schedule checks for the same person.
 SELECT status INTO trainer_status FROM rticore_trainers WHERE tenant_id=NEW.tenant_id AND id=NEW.trainer_id FOR UPDATE;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' OR NEW.version<>1 OR trainer_status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_INVALID'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_IMMUTABLE'; END IF;
 IF NOT ((OLD.status='draft' AND NEW.status IN ('approved','rejected','cancelled')) OR (OLD.status='approved' AND NEW.status IN ('completed','cancelled'))) THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_TRANSITION_INVALID'; END IF;
 IF NEW.status='approved' THEN
  IF trainer_status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'TRAINER_ASSIGNMENT_INVALID'; END IF;
  IF EXISTS(SELECT 1 FROM rticore_trainer_assignments a WHERE a.tenant_id=NEW.tenant_id AND a.trainer_id=NEW.trainer_id AND a.id<>NEW.id AND a.status IN ('approved','completed') AND a.start_date<=NEW.end_date AND a.end_date>=NEW.start_date) THEN RAISE EXCEPTION 'TRAINER_SCHEDULE_CONFLICT'; END IF;
 END IF;
 RETURN NEW;
END $g$;
DROP TRIGGER IF EXISTS rticore_trainer_assignment_guard ON rticore_trainer_assignments;
CREATE TRIGGER rticore_trainer_assignment_guard BEFORE INSERT OR UPDATE OR DELETE ON rticore_trainer_assignments FOR EACH ROW EXECUTE FUNCTION rticore_trainer_assignment_guard();

CREATE OR REPLACE FUNCTION rticore_trainer_fee_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $g$
DECLARE work record; mutable text[]:=ARRAY['status','version','reviewed_by','reviewed_at','review_notes','paid_by','paid_on','bank_reference'];
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'TRAINER_FEE_IMMUTABLE'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT status,legal_entity_id,training_days*day_rate_cents AS gross INTO work FROM rticore_trainer_assignments WHERE tenant_id=NEW.tenant_id AND id=NEW.assignment_id FOR UPDATE;
  IF NOT FOUND OR work.status<>'completed' OR work.legal_entity_id<>NEW.legal_entity_id OR work.gross<>NEW.gross_cents OR NEW.status<>'draft' OR NEW.version<>1 THEN RAISE EXCEPTION 'TRAINER_FEE_INVALID'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'TRAINER_FEE_IMMUTABLE'; END IF;
 IF NOT ((OLD.status='draft' AND NEW.status IN ('approved','rejected')) OR (OLD.status='approved' AND NEW.status='paid')) THEN RAISE EXCEPTION 'TRAINER_FEE_TRANSITION_INVALID'; END IF;
 RETURN NEW;
END $g$;
DROP TRIGGER IF EXISTS rticore_trainer_fee_guard ON rticore_trainer_fees;
CREATE TRIGGER rticore_trainer_fee_guard BEFORE INSERT OR UPDATE OR DELETE ON rticore_trainer_fees FOR EACH ROW EXECUTE FUNCTION rticore_trainer_fee_guard();
COMMIT;
