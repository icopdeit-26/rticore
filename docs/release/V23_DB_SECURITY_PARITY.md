# V23 database security parity preflight — HOLD

Read-only catalog evidence, not migration or production authorization. Use an independently identified isolated target, same catalog role, same PostgreSQL version and search_path for reproducible comparisons. Run:

```sh
psql -X -v ON_ERROR_STOP=1 -At -f scripts/v23-db-security-parity.sql
psql -X -v ON_ERROR_STOP=1 -At -f scripts/v162-schema-parity.sql
```

Keep outputs private and compare sorted kind/key/digest tuples. The new query covers runtime role attributes, effective table privileges (including DELETE/TRUNCATE), table ownership membership, ENABLE/FORCE RLS, policy command, permissiveness, roles and USING/WITH CHECK expressions. It does not certify schema/column/function grants, role membership graph, security definer behavior, policy correctness, data integrity, GUC provenance, or runtime access.

## Observed baseline — 2026-12-05

| Environment | Table security fingerprints | Policies | Runtime role |
|---|---:|---:|---:|
| Production | 188 | 0 | 1 |
| Ordered replay | 214 | 0 | 1 |
| Business RLS rehearsal | 214 | 115 | 1 |

Production vs ordered: 26 additional table fingerprints, no shared fingerprint differences. Ordered vs RLS rehearsal: 113 changed table fingerprints, 115 additional policy fingerprints, no missing table fingerprints. These observations are not a release receipt. Ordered replay has 42/42 verified migration checksums but no RLS; rehearsal has 108 FORCE RLS tables but incomplete ordered receipts.

## Consolidation prerequisites

- Establish isolated branch from independently verified staging baseline, restrict inherited credentials/access, confirm synthetic-only fixture targets; copied ledger rows are historical evidence, not a new replay receipt.
- Reconcile actual source manifest and catalog before applying changes. Do not backfill receipts by inference or deploy generic rehearsal fixtures to production.
- Classify the six outstanding Finance tables: invoice lines (invoice parent), payment allocations (invoice plus payment consistency), docking connections and exchange rates (tenant/global configuration authorization), eliminations (both entities), vendor bank accounts (approved vendor/PO entity scope). Do not assume identical policy for all six.
- Test positive and denied SELECT/INSERT/UPDATE/DELETE, stale/replayed transactions, actor/tenant/entity context, pool cleanup, trigger dependencies, worker and service identities, and actual API access under the runtime role.
- Require exact source SHA, independent review, signed business UAT and backup/restore evidence. No production DDL or removal of Finance 503 guard until approved.

Related: #110, #112.
