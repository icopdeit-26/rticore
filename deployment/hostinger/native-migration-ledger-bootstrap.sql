-- Apply only by a migration owner to an independently identified isolated staging branch.
-- This bootstrap creates no applied migration records.
CREATE SCHEMA IF NOT EXISTS rticore_migration_control;
REVOKE ALL ON SCHEMA rticore_migration_control FROM PUBLIC, rticore_app;
CREATE TABLE IF NOT EXISTS rticore_migration_control.target (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  branch_id text NOT NULL CHECK (branch_id ~ '^br-[a-z0-9-]+$'),
  scope text NOT NULL CHECK (scope = 'isolated_staging')
);
CREATE TABLE IF NOT EXISTS rticore_migration_control.applied (
  stream text NOT NULL CHECK (stream IN ('deployment/hostinger/migrations','sql/native-postgres')),
  path text PRIMARY KEY,
  version integer NOT NULL CHECK (version > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  source_sha text NOT NULL CHECK (source_sha ~ '^[0-9a-f]{40}$'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  applied_by name NOT NULL DEFAULT current_user,
  UNIQUE(stream,version),
  CHECK (path LIKE stream || '/%')
);
REVOKE ALL ON ALL TABLES IN SCHEMA rticore_migration_control FROM PUBLIC, rticore_app;
