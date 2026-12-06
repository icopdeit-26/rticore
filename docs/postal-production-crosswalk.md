# Postal production crosswalk approval

Production remains fail-closed. The existing source is a third-party compilation, not an official national reference. The candidate evidence report is not approved data.

1. Independently reconcile all 1,009 PBD rows, including the 23 unresolved rows and the 986 candidates, against official current administrative references (Kepmendagri 300.2.2-2138/2025 and amendments including 300.2.2-2430/2025) and postal references. Verify postal codes, village type, administrative hierarchy and source terms.
2. Resolve the Raja Ampat district discrepancies explicitly; the comparison dataset lists Dorehkar, Yenkawir, Boiseran and Yenkanfan under Ayau, while the postal source lists them under Kepulauan Ayau. Conversely Abidon, Rutum, Reni and Meosbekwan appear under Kepulauan Ayau in the comparison and Ayau in the postal source. Do not auto-promote these matches.
3. Commit reviewed JSON at docs/data/postal-pbd-approved-crosswalk.json: top-level status (approved), source_version (pinned source commit), approval_ref (change evidence), mappings array with old, code, regency_name, district_name, village_name, evidence_ref for each synthetic PBD row. No template or candidate artifact may be marked approved. Each entry must be supported by evidence.
4. Run tests, validate the full reconciled artifact in isolated rehearsal, verify application UAT and backup/restore, independently review exact HEAD, and configure protected postal-production environment with separate target credentials and approved source and crosswalk SHA-256 variables. The activation workflow is main-only, manual, and requires approval reference. Record the release version and import receipt; verify production queries and authenticated customer address save.
5. Never set ready manually or overwrite existing master data. The importer uses an atomic empty-master transaction, strict TLS, full mapping coverage, canonical hierarchy and duplicate checks. A missing artifact or incorrect checksum fails closed.

Official reference landing pages: https://peraturan.bpk.go.id/Details/322942/keputusan-mendagri-no-nomor-30022-2138-tahun and https://peraturan.bpk.go.id/Details/322912/keputusan-mendagri-no-30022-2430-tahun-2025. These links are reference pointers, not row-level validation.

## Canonical rehearsal and preflight

After independently approving the complete artifact, use its verified SHA-256 as RTICORE_POSTAL_REHEARSAL_CROSSWALK_SHA256 and run `node scripts/import-postal-native.mjs --validate-crosswalk`. This mode exits before resolving or connecting to any database. For isolated empty staging, use `node scripts/import-postal-native.mjs --apply-staging-crosswalk` with the existing staging-only connection, expected host/database, source checksum and scope controls. Never point staging credentials at production. Validate exact canonical release version and source+crosswalk hash in all three tables, then run authenticated staging UAT. Legacy --apply-staging remains unchanged for source-only rehearsal and cannot certify corrected production data.

Exception review options: docs/evidence/postal-pbd-exception-review-20261206.json. All 23 have review options, 22 have at least one unassigned option; Usaha Jaya conflicts with an existing target. No row is approved solely by similarity.
