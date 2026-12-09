# V28.8 catalog reconciliation — 2026-12-09

Read-only catalog queries. No application rows, no production mutation or branch copy.
Source main: 117130fd790ad5fd6ca723d6d93fdd24b7b8e556.

| Environment | Public tables | Scoped tables | RLS | Ledger |
|---|---:|---:|---:|---|
| Synthetic PG16 br-billowing-flower-bfs0oix1 | 214 | 190 (scope convention) | not assessed here | 43/43 ordered receipts previously verified |
| PG18 production br-super-dust-biyvajvy | 189 | 169 | 0 | absent |
| PG18 schema rehearsal br-bitter-dew-bi88y0tj | 214 | 190 | 0 | absent |
| PG18 RLS rehearsal br-wandering-recipe-bij1d63e | 214 | 190 | 108 | present; historical marker/receipt issue |

All 214 shared tables in PG18 schema rehearsal match PG16 synthetic table names, column names, types, nullability and per-table FK/validated-FK/PK/unique constraint counts. All 188 shared production tables match these same dimensions. This is not full constraint-definition, trigger, policy, ACL or data parity. Production has one additional postal table that must be preserved, and 26 expected tables absent: feature change requests, native backup drill, CTI/GRC, DFIR, FlexGuard portal/service, job recovery, jobs, SOC SLA, VAPT engagement/finding/event.

New PG18 disposable CI job exercises fresh ledger, independently seeded candidate RLS and CAMS tests on actual major version 18 without changing existing PG16 job or enabling production RLS. No results claimed until exact-head CI completes. PG18 recovery/backup, persistent ledger, runtime binding and live production remain separate gates.
