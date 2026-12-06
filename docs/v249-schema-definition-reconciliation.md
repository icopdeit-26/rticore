# V24.9 schema definition reconciliation evidence
Source: production br-super-dust-biyvajvy and schema rehearsal br-bitter-dew-bi88y0tj, PostgreSQL 18.7 (180007), identical search_path "$user", public. Read-only catalog queries, 2026-12-06. Main 707a06a9938377f3ef21ae61fdf45cdfc7d29175.

| Object kind | Production | Rehearsal | Missing in production | Extra in production | Changed shared |
|---|---:|---:|---:|---:|---:|
| Table column fingerprint | 188 | 214 | 26 | 0 | 0 |
| Constraint | 3438 | 3965 | 527 | 0 | 1 |
| Index | 475 | 534 | 59 | 0 | 0 |
| Noninternal trigger | 293 | 317 | 24 | 0 | 0 |
| Function/procedure | 333 | 365 | 32 | 0 | 5 |

Run scripts/v249-schema-definition-fingerprints.sql on each approved branch, compare by kind and identity_hash. Verify no duplicates, no truncation, same major version and search path. Identity hashes are derived inside PostgreSQL from JSON arrays of full object identifiers; comparing concatenated display strings is unsafe because connector outputs may truncate them. No raw definition bodies are emitted. Fingerprints cover selected attributes only; not owner/grants, RLS policy expressions, data parity, collation, partition topology, sequence state, or all physical storage properties. Do not infer migration authorization or complete definition equality.

Production has no native migration control ledger, 0 RLS tables; ordered rehearsal has 42 of 43 receipts; separate RLS rehearsal has 108 FORCE RLS tables. Ten branches and one existing 2026-11-28 production snapshot remain; historical recovery quota blocker not remediated. No DDL, role changes, customer reads, receipt writes or backup deletion. Resolve changed definitions against reviewed source before any production DDL. Production backup/restore and exact deployed SHA evidence remain mandatory.
