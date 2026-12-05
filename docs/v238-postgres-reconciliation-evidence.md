# V23.8 PostgreSQL reconciliation evidence — 2026-12-06
Read-only operator evidence; not authorization for production DDL, RLS changes or deployment.
Base main: 93e204310f3063c11d1f21d28e9c11698f0dad69.

| Branch purpose | Tables | Routines | Sequences | RLS / FORCE | Policies | Native ledger |
|---|---:|---:|---:|---:|---:|---|
| production | 188 | 333 | 129 | 0 / 0 | 0 | absent |
| v162-production-schema-rehearsal-20261130 | 214 | 365 | 130 | 0 / 0 | 0 | absent |
| v161-business-rls-rehearsal-20261130 | 214 | 368 | 130 | 108 / 108 | 115 | 23 receipts |
| v120-ordered-replay-20261129 | 214 | 365 | 130 | 0 / 0 | 0 | 42 receipts |

Current manifest: 43 entries (39 Hostinger + 4 native SQL). Ordered replay contains exactly the first 42 paths in applied-time order; missing sql/native-postgres/0056_finance_role_review_immutability.sql. Receipt SHA-256 format valid; actual source checksum/ancestry not revalidated here. Legacy version ledger is not native evidence.

Production vs schema rehearsal: 26 missing tables, 32 routine count difference and one sequence difference. Table names match subset; routine counts are not definition comparisons. RLS rehearsal contains three additional routines; do not copy them or its policies blindly. No unvalidated foreign keys found in the four branch summaries.

Run scripts/v238-postgres-catalog-evidence.sql independently against approved connections using psql -X -A -t -v ON_ERROR_STOP=1 -f; keep output in restricted operator storage and label by independently verified branch identity (database name alone is insufficient). Compare table/routine/sequence identities, flags, policy names and FK validation; same name is not definition equivalence. The SELECT was executed successfully against production and business RLS rehearsal: 273/324 FK constraints, 168/189 tenant-column tables, 60/81 entity-column tables respectively.

Next gates: confirm exact source and checksums using native migration ledger tool with staging-only identity; execute 0056 only on isolated ordered replay after verified backup/recovery and prerequisite checks; run role separation/immutability positive/negative tests; verify actual application runtime identity and tenant context propagation before RLS changes; review policy coverage and recovery strategy; validate Hostinger exact release SHA and authenticated business UAT. No production mutation, migration receipt insertion, or deployment performed.
