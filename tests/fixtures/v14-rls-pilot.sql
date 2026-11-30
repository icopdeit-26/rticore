-- TEST FIXTURE ONLY: isolated, disposable Neon branch; never execute on production.
-- No business/customer data and no policies on public business tables.
BEGIN;
CREATE SCHEMA rticore_v14_rls_pilot;
CREATE TABLE rticore_v14_rls_pilot.entity_rows (
 id text PRIMARY KEY, tenant_id text NOT NULL, legal_entity_id text NOT NULL, payload text NOT NULL
);
INSERT INTO rticore_v14_rls_pilot.entity_rows VALUES
 ('a1','tenant-a','entity-a','synthetic'),
 ('b1','tenant-a','entity-b','synthetic'),
 ('c1','tenant-b','entity-a','synthetic');
ALTER TABLE rticore_v14_rls_pilot.entity_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE rticore_v14_rls_pilot.entity_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY v14_entity_scope ON rticore_v14_rls_pilot.entity_rows
 FOR ALL TO rticore_app
 USING (tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND legal_entity_id = nullif(current_setting('rticore.legal_entity_id',true),''))
 WITH CHECK (tenant_id = nullif(current_setting('rticore.tenant_id',true),'')
 AND legal_entity_id = nullif(current_setting('rticore.legal_entity_id',true),''));
GRANT USAGE ON SCHEMA rticore_v14_rls_pilot TO rticore_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rticore_v14_rls_pilot.entity_rows TO rticore_app;
COMMIT;
-- Execute the following checks as rticore_app, in separate transactions.
-- Missing context: SELECT id FROM rticore_v14_rls_pilot.entity_rows; -> zero rows.
-- Scope A: BEGIN; SELECT set_config('rticore.tenant_id','tenant-a',true),set_config('rticore.legal_entity_id','entity-a',true);
-- SELECT id FROM rticore_v14_rls_pilot.entity_rows; -> a1 only.
-- UPDATE rticore_v14_rls_pilot.entity_rows SET payload='negative-test' WHERE id='b1' RETURNING id; -> zero rows.
-- ROLLBACK;
-- Cross-entity INSERT ('denied','tenant-a','entity-b','synthetic') under scope A must yield SQLSTATE 42501; rollback.
-- Repeat entity-b (b1 only) and tenant-b/entity-a (c1 only); separate transaction without context must see zero rows.
-- GUCs are trusted backend assertions, not authenticated user identities.
-- Do not promote until server-side membership/capability checks set scope on the same transaction
-- and every affected route, worker, table, constraint, and connection pool reuse is independently tested.
