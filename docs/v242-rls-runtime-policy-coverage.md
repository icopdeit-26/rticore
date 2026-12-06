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

## V24.4 addendum
PR125 merged at 06b908f131033450785d56f84b1ed75c47aec257 after 25 passing workflows and two approvals tied to exact head. PR129 synced without conflict. Direct Neon login as rticore_app confirmed both current_user and session_user, without BYPASSRLS; production least-privilege query returned all 12 flags false using this role, not owner substitution. Actual Hostinger connection identity remains unverified.

Business RLS rehearsal metadata: actual branch br-wandering-recipe-bij1d63e, migration marker inherited br-icy-base-bi0vd0xy. Do not perform persistent migration against a mismatched marker. Owner SET ROLE attempt denied; direct runtime login worked. Executed tests/fixtures/v244-cams-rls-runtime-prototype.sql twice on direct runtime connection with only temporary synthetic data, FORCE RLS, and rollback. Verified unscoped read denial, own scope read, cross-source/entity reads, own row lock, own insert, two cross-scope insert denials, cross-scope update/delete zero rows, and temporary object rollback. No application table policy changed.

CAMS receiver still uses pool.query without same-transaction scope propagation; existing native draft and review functions depend on already protected GL tables. Candidate policy cannot be activated until service authentication, source mapping, same-connection tenant/entity/source assertions, receipt/draft/review transactions, immutable trigger interaction, pooled context clearing and authenticated UAT are verified. Prototype does not prove application or production isolation. Recovery quota and native migration remain outstanding.
