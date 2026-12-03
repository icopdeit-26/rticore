# V19 AR-05E — delivery handover privilege reconciliation

Read-only audit: production branch `br-super-dust-biyvajvy`; business rehearsal `br-wandering-recipe-bij1d63e`; source main `7738cfc7274f56b2268e894af221f82bda91675a`. This record is not a migration or authorization to change production.

## Observed semantic drift

The existing function `public.rticore_delivery_initial_fn()` is present in both databases, so a name-only missing-object inventory cannot detect this difference.

| Property | Production | Business rehearsal |
|---|---|---|
| Owner | neondb_owner | rticore_handover_guard_v172 |
| SECURITY DEFINER | false | true |
| Explicit search_path | absent | pg_catalog, public, pg_temp |
| Explicit row_security | absent | on |
| PUBLIC EXECUTE | true | false |
| SHA256 of UTF8 pg_get_functiondef | 819289644667b7ea29d8f7df9cbaaaad1b0daabf9aea9642e97ba4d37770bfda | c214442239cd75de44b5101bd3da9aef0248f23ad0cdb67bec32f1ecc871022e |

The generated source `rticore_postgresql_triggers.sql` at the pinned main contains the invoker handover body, not the rehearsal's initial trigger-context and approved opportunity/source binding checks. Do not replace the rehearsal function with that generated definition. Do not copy the rehearsal SECURITY DEFINER body into production without reviewed source, role provisioning, and full regression.

The rehearsal guard verifies INSERT on delivery_projects, draft status, tenant setting, approved opportunity scope in the legal entity setting, and source matching id/release/customer/baseline/budget/contract. It creates tasks, payment milestones, service contract and operation event atomically. Source authorization is not equivalent to full authenticated browser UAT.

## Explicit column grants

Rehearsal has 68 explicit column ACL entries: 29 SELECT for capacity guard; 39 for handover guard (15 SELECT and 24 INSERT). Neither role has login, inherit, superuser, bypass RLS, create DB, create role, replication, schema CREATE, or runtime membership. Handover guard has no table-level privileges. All 68 column ACL entries lack grant option.

| Table | Handover privilege | Columns |
|---|---|---|
| delivery_projects | SELECT | id, opportunity_id, tenant_id |
| delivery_source | SELECT | baseline_json, budget_json, contract_cents, customer_id, id, opportunity_id, release_id, tenant_id |
| erp_opportunity_scopes | SELECT | legal_entity_id, opportunity_id, status, tenant_id |
| delivery_milestones | INSERT | amount_cents, created_by, id, project_id, tenant_id, title, trigger_text |
| delivery_tasks | INSERT | code, id, project_id, tenant_id, title |
| operations_events | INSERT | action, actor_email, area, entity_id, id, snapshot_json, tenant_id |
| service_contracts | INSERT | customer_id, id, model, project_id, tenant_id |

All table names above use the rticore_ prefix. Production and same-Neon recovery clone currently each have 3021 relation ACL entries and no explicit column ACLs, identical observed fingerprint. Rehearsal has 3395 total ACL entries including 68 column ACL entries.

## RLS dependency matrix

- FORCE RLS enabled: opportunity_scopes (runtime direct entity scope, capacity tenant-wide SELECT, handover approved entity SELECT); delivery_tasks and delivery_milestones (runtime approved project scope, dedicated handover INSERT via approved opportunity).
- FORCE RLS absent: delivery_projects, delivery_source, operations_events, service_contracts. Resource people is separately tracked in capacity guard evidence.
- Do not apply blanket entity RLS to the capacity guard: capacity aggregation intentionally spans entities within an authenticated tenant. Do not apply a project-scope prerequisite to the initial handover insert before project-scope creation.
- Handover guard policy dependencies require scoped reads of delivery_projects and opportunity_scopes; preserve these when hardening parent tables. Review source-table permissions, trigger ordering, dependent helpers, immutable source linkage, and every application route before enabling RLS.

## Release gates

1. Reconcile the hardened routine against generated source and reviewed ordered migration; preserve trigger behavior and helper resolution, pin safe search path and explicit privileges.
2. Verify non-login ownership, effective privilege graph and no PUBLIC EXECUTE; certify all 39 handover and 29 capacity column grants.
3. Prove positive authenticated handover, negative foreign tenant/entity and missing-context cases, source mismatch, transaction rollback and no duplicate task/milestone/contract/event. Verify capacity concurrency across entities.
4. Rehearse on isolated PostgreSQL 18, independently review and verify exact-head CI. Production changes remain blocked by independent encrypted backup and restore certification.

No production writes, DDL, grant changes, or deployment were performed for this audit.
