# V34.7 — observed migration, postal and runtime RLS rehearsal evidence
Observation date: 2026-12-17. Reviewed repository baseline: 945fb1b49f35861cdae51356cc61e43dd58d014f.
Scope: read-only Neon observations; no production certification, no restore, no DDL, no imported production rows, no independent UAT signature.

## Migration receipt reconciliation
Compare current read-only receipt exports to the 43 historical source hashes in docs/evidence/v304-synthetic-ledger-observation-20261210.json.
- Dedicated synthetic ledger: 43/43 paths, 43/43 matching historical hashes, contiguous presence prefix 43.
- Business RLS rehearsal: 23/43 paths, 23/23 matching historical hashes, contiguous presence prefix zero; 20 missing paths (hostinger 0053,0054,0057–0070; CAMS 0053–0056).
- Production: native ledger absent in preceding direct observation.
Hash agreement here does not independently re-establish Git ancestry or prove execution on production. Do not backfill receipts or replay a non-prefix ledger.

## Regional32 postal candidate
On existing Business RLS rehearsal, SELECT aggregate counts for the approved 32 non-Papua province codes: 76,365 rows; 32 provinces; 9,790 distinct postal codes; zero invalid code format or hierarchy prefixes. This is a subset observation, not an atomic regional import or national identity certification. The separate postal candidate contains 83,712 rows and 10,668 lookup codes; no regional marker.

## Runtime RLS read-only checks
Existing Business RLS rehearsal, actual rticore_app role (not SET ROLE as database owner):
- Inventory: 108 RLS-enabled tables; owner count nonempty in two (admin_options: 2 rows; finance_cash_forecasts: 3 rows). No-scope runtime count zero across all 108 tables. This is 2 nonempty positive controls and 106 empty-table observations, not 108 populated test cases.
- Finance cash forecast: three observed tenant/legal-entity groups, one row each. On actual runtime connection, each correct tenant/entity scope returned one row; wrong legal entity returned zero; wrong tenant plus wrong entity returned zero. 3 correct-scope and 6 negative assertions passed. Session scope set transaction-locally in read-only transactions. No tenant identifiers or business records retained.
- Production catalog: rticore_app has SELECT, INSERT, UPDATE and DELETE grants on all 169 directly scoped candidate tables; no active RLS at previous production observation. This requires least-privilege/operation-level review, not blanket privilege revocation.

## Cutover decision
HOLD. Obtain fresh independently encrypted backup and isolated restore, reconcile 43 ordered receipts against reviewed source, reconcile 26 missing tables and 12 pricing methods, classify scoped access before activating RLS, then run full positive/negative authenticated UAT. Old rehearsal and partial receipt metadata do not authorize production writes.
