# V24.2 — Runtime RLS coverage (2026-12-06)
Read-only catalog evidence. Base a738c84b80ad4f591d233e46c7b90e7dd2e9d8a6. No data or policy bodies emitted.

| Scope | Production | Business RLS rehearsal |
|---|---:|---:|
| Application tables | 188 | 214 |
| Direct tenant column | 168 | 189 |
| Direct legal entity column | 60 | 81 |
| Direct tenant or entity column (union) | 169 | 190 |
| Direct scoped tables without RLS | 169 | 82 |
| Tenant-column tables with FORCE RLS | 0 | 108 |
| Entity-column tables with FORCE RLS | 0 | 80 |
| FORCE RLS tables with permissive command coverage for candidate runtime grants | 0 | 108 |

Executed scripts/v242-rls-runtime-policy-coverage.sql on the production and business RLS rehearsal branches. All 108 protected direct-scope rehearsal tables require policy semantics and authenticated application UAT, even though catalog command coverage is present. The entity-column gap in rehearsal is rticore_cams_finance_inbox. The remaining 81 tenant-column gaps must be classified before rollout. Tables without direct scope columns need separate parent-path or global-reference disposition. Command coverage is not a security proof; restrictive policies, expressions, null handling, trusted runtime context, pool reuse, workers and negative UAT remain mandatory. Missing permissive commands can be intentional default-deny. No RLS blanket activation or grants change. Verify actual Hostinger login identity separately.

PR125 updated against main after PR128 with non-overlapping file changes; fresh approvals and exact-head CI required by strict ruleset. Recovery capacity, 43rd native receipt and production certification remain outstanding.
