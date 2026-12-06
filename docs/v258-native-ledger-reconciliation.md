# V25.8 Native ledger reconciliation — 2026-12-06
Read-only metadata observed against main 575382f2fb0897f5ed62b42d85116fb0f7cb44ce.
- Manifest: 43 paths. V111 staging br-icy-base-bi0vd0xy contains 23 receipts, deployment stream 0071–0093. Missing: 16 deployment paths (0053, 0054, 0057–0070) and 4 native-postgres paths (0053–0056). No out-of-manifest paths observed. Ordered prefix: zero because first required path is absent.
- Receipt source ae1a45218d3998b3a889a5701db41ba4f93827db is an ancestor of current main; compare shows no changes in those 23 migration paths. This is not individual SHA-256 or physical schema certification.
- Business RLS rehearsal br-wandering-recipe-bij1d63e inherited target marker br-icy-base-bi0vd0xy; do not apply through the staging ledger runner on that branch.
- Production has no native ledger and lacks the 0056 immutable guard. National postal master has zero rows; limited reference has two rows.
- Do not insert missing receipts or rewrite marker to bypass validation. Rehearse from a separately approved clean isolated target, with verified backup and owner identity; use ordered explicit file replay, checksums and independent review.

## Offline report
Export metadata only from a verified rehearsal connection:
```sql
SELECT jsonb_build_object(
 'observed_branch_id', '<independently verified Neon branch ID>',
 'marker', (SELECT to_jsonb(t) FROM (SELECT branch_id,scope FROM rticore_migration_control.target WHERE singleton) t),
 'rows', (SELECT coalesce(jsonb_agg(a ORDER BY stream,version),'[]'::jsonb) FROM
 (SELECT stream,path,version,sha256,source_sha,applied_at FROM rticore_migration_control.applied) a)
);
```
Save only the JSON value to an operator-controlled file outside the repository. With a full reviewed git checkout run `node scripts/native-ledger-offline-audit.mjs /path/to/export.json`.
Exit 2 means incomplete or invalid; errors fail closed. The supplied branch ID must be independently verified; this tool cannot attest to export origin. It makes no database connection, never writes a receipt, and never certifies production. Run `node --test tests/native-ledger-offline-audit.test.mjs` for regression coverage.
