# V30.4 production cutover reconciliation — HOLD
Observed 2026-12-10 at main 657872f35db77cd92c93f50b0141da134de2b60a. Catalog-only read-only Neon comparison (both PostgreSQL 18.7), 4751 production and 5395 rehearsal fingerprints, no truncated or duplicate identities.

| Kind | Prod | Rehearsal | Missing | Extra | Changed |
|---|---:|---:|---:|---:|---:|
| Table columns | 189 | 214 | 26 | 1 | 0 |
| Constraint | 3459 | 3965 | 527 | 21 | 1 |
| Index | 477 | 534 | 59 | 2 | 0 |
| Trigger | 293 | 317 | 24 | 0 | 0 |
| Routine | 333 | 365 | 32 | 0 | 5 |

Preserve the production-only postal data/schema. Extra objects require disposition, not deletion. Changed constraint: rticore_catalog_pricing_snapshots_pricing_method_check. Changed routines: rticore_catalog_workflow_command, rticore_fg_event_guard, rticore_fg_dock, rticore_fg_expiry_due, rticore_fg_historical_allocation_review. Reconcile against reviewed migrations before cutover, not by blindly copying rehearsal definitions.
 
The synthetic PG16 branch has 43 ordered receipts with a matching branch marker; the evidence file contains only migration metadata. CI checks receipt hashes against source bytes; this does not establish production application. Existing PG18 RLS rehearsal has an inherited wrong branch marker and incomplete historical receipts: do not rewrite them. Production migration remains HOLD.
 
Operator repeatable catalog audit (no writes): set protected RTICORE_CUTOVER_PRODUCTION_{URL,EXPECTED_HOST,EXPECTED_DATABASE,EXPECTED_ROLE,PROJECT,BRANCH,ENDPOINT} and corresponding RTICORE_CUTOVER_REHEARSAL_* values after independently matching the project, branch and endpoint IDs in the Neon inventory. The collector verifies all three against read-only `current_setting('neon.*', true)` values from the connected PostgreSQL server before any catalog/receipt reads; missing or mismatched identity fails closed. This applies to Neon targets only. Obtain the Hostinger runtime's identity separately; a successful connection from the operator machine does not prove which endpoint Hostinger uses. Use separate approved read-only audit logins, TLS verify-full, full trusted Git history, and exact approved checkout. Run `node scripts/native-cutover-reconciliation.mjs` and retain private JSON output. A ledger permission failure fails closed. The output is review-required, not authorization. No customer records or raw routine bodies are emitted. This audit does not validate ownership/grants, policy semantics, transaction data, independent backup or authenticated UAT. No production DDL or credential changes.
