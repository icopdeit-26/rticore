# Native postal reference recovery
Source: mrayhanfadil/kodepos-id commit 33d362f827030606ab15a4f29a42c22c2eba3c7b, scraped from nomor.net (2026-08-21, administrative basis 2022). This is a third-party compilation, not certified official current master; review provenance, source rights and current official region codes before promotion. Existing local importer uses internal PBD keys, not official Kemendagri codes; retain compatibility pending authoritative mapping review.

1. Run `npm run postal:native:validate` (no database write); record SHA-256, coverage and review duplicate/coverage checks.
2. Use isolated empty staging branch only. Verify endpoint belongs to staging in Neon console. Set RTICORE_STAGING_DATABASE_URL (verify-full), RTICORE_POSTAL_STAGING_EXPECTED_HOST, RTICORE_STAGING_EXPECTED_DATABASE, RTICORE_POSTAL_SOURCE_SHA256 and RTICORE_POSTAL_IMPORT_SCOPE=staging using private environment, never commit credentials.
3. Run `npm run postal:native:import-staging`. Atomic initial load; rejects nonempty target, only sets ready after actual count verification. Never point the command at production. Dedicated importer role needs insert/select and appropriate locking privileges.
4. Test 40111 Braga, 42117, name search, shared postcode, invalid input, unauthorized roles, persistence of canonical fields, and authenticated browser UAT. Keep Finance/FlexGuard unchanged.
5. Production promotion requires verified dataset provenance, staging UAT, backup/restore evidence and separate approval. No production import or release attestation is provided by this PR.
