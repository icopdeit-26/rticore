-- Operator-reviewed PostgreSQL migration. No runtime DDL.
-- Single-use recovery codes for native Business IAM. Only keyed hashes are stored.
-- The feature stays off until RTICORE_IAM_RECOVERY_ENABLED=1; see docs/iam-self-recovery.md.
BEGIN;
CREATE TABLE IF NOT EXISTS rticore_iam_recovery_codes (
 email text NOT NULL REFERENCES rticore_iam_credentials(email) ON DELETE CASCADE,
 code_hash text NOT NULL CHECK(code_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(email,code_hash)
);
ALTER TABLE rticore_iam_audit DROP CONSTRAINT IF EXISTS rticore_iam_audit_action_check;
ALTER TABLE rticore_iam_audit ADD CONSTRAINT rticore_iam_audit_action_check CHECK(action IN ('invite','enrolled','login','logout','revoke','recovery_codes','password_recovered','mfa_recovered'));
COMMIT;
