# V19 AR-05D — Capacity guard reconciliation baseline

Observation date: 2026-12-02 (WIB). Source repository baseline: `34c31579a1c6e2803ba06ad238e0bf6ecb048778`.
Read-only catalog inspection of the business rehearsal PostgreSQL branch.
This document is **not** a migration, recovery receipt, functional UAT result, or production authorization.

## Provenance

The production-to-rehearsal inventory contains 26 tables, 35 routines, and one sequence absent from production. Migration source mapping accounts for 59 of 62 objects. The following three routine definitions are present in rehearsal; their reviewed source migration remains unlocated in main.

| Routine | SHA-256 of UTF-8 pg_get_functiondef(oid) |
| --- | --- |
| v169_allocation_capacity_guard() | 6052a2f4fc050bd28a0fc3d8bbfa87ddd0cd75008b00c65fdb01ebba5f500d2f |
| v169_resource_master_capacity_guard() | b061376d4850b4b9e4d560276691a3fada8f8a130214d202c143436096e69b |
| v170_timesheet_global_guard() | 3176798beb56f0175d25170820aa160db256c0b9b26304a1714b65829ba59163 |

All three are SECURITY DEFINER with owner rticore_capacity_guard_v171, search_path pg_catalog, public, pg_temp and row_security on. PUBLIC EXECUTE is absent. The owner is NOLOGIN, NOINHERIT, NOBYPASSRLS, not superuser, has no schema CREATE, owns no public relations, and has no upstream role memberships. Runtime rticore_app is not a member and cannot CREATE in public. Two membership records concern the same database owner, neondb_owner; this privileged migration identity must remain distinct from runtime.

## Trigger bindings and dependent tables

| Routine | Trigger | Event |
| --- | --- | --- |
| v169_allocation_capacity_guard | v169_capacity_guard on rticore_resource_allocations | BEFORE INSERT OR UPDATE |
| v169_resource_master_capacity_guard | v169_master_capacity_guard on rticore_resource_people | BEFORE UPDATE OF capacity_pd_month, active |
| v170_timesheet_global_guard | v170_timesheet_global_guard on rticore_project_timesheets | BEFORE INSERT OR UPDATE |

All three enabled in origin mode. Dedicated role has 29 column-level SELECT privileges on six relations; no table-level CRUD or column UPDATE in the inspected catalog. Four of these relations (opportunity scopes, project scopes, allocations, timesheets) have FORCE RLS and tenant-scoped v171_capacity_read policies for the dedicated role. Delivery projects and resource people have neither RLS nor FORCE RLS in this rehearsal.

## Required review before source reconciliation

- Find the original reviewed implementation, or construct a separately reviewed native migration from a controlled source. Catalog hashes are evidence of observed definitions, not authorization to deploy them.
- Review all insert/update/delete paths, including changes to resource identity outside the capacity/active trigger column list, and timesheet identity or scope changes. Existing constraints and companion triggers must be assessed before concluding there is a defect or sufficient protection.
- Preserve tenant-wide capacity aggregation across legal entities while enforcing caller entity authorization. Do not replace cross-entity aggregate validation with an entity-only aggregate that undercounts global capacity.
- Evaluate RLS for delivery projects and resource people, including authorized tenant-wide guard reads, runtime restrictions, and missing-context denial.
- Verify actual PostgreSQL concurrency: competing allocations, concurrent capacity changes, daily minutes and allocation minutes across entities, transaction retries, rollback, and cross-tenant denial. Test through the authenticated application and nonprivileged runtime, not only the database owner.
- Require independently verified backup/restore evidence, exact-source SHA, independent review, ordered staging replay and production release approval. Never install these objects automatically from this document.

## Repeatable read-only fingerprint query

```sql
SELECT p.proname,
       encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS definition_sha256,
       pg_get_triggerdef(t.oid) AS trigger_definition
FROM pg_proc p
JOIN pg_trigger t ON t.tgfoid=p.oid AND NOT t.tgisinternal
WHERE p.pronamespace='public'::regnamespace
  AND p.proname IN ('v169_allocation_capacity_guard',
                    'v169_resource_master_capacity_guard',
                    'v170_timesheet_global_guard')
ORDER BY p.proname;
```

Status: catalog observation complete; reviewed source provenance, complete authorization tests, and production activation remain outstanding.
