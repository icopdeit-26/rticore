# V16.4 scoped PostgreSQL rehearsal (not a release receipt)

- Setup and acceptance fixtures require the existing V16.1 isolated business-table pilot.
- Verified branch identity: br-wandering-recipe-bij1d63e; never run these fixtures on production.
- Catalog: 80 direct non-null text tenant/entity tables, 109 tenant-only tables, 1 entity-only table, 24 without direct scope.
- Added 79 candidate policies; 80 direct scope tables plus admin options (81 total) have ENABLE and FORCE RLS.
- Actual runtime no-scope queries passed on 81 tables; existing synthetic cash forecast rows passed entity isolation regression and denied cross-entity UPDATE.
- Empty table checks do not establish positive or negative write-path certification. GUCs are trusted server assertions, not authenticated DB identities.
- The policies are deliberately rehearsal-only; portal, background worker, finance assignments, consolidation, child mappings, trigger dependencies and least privilege must be individually designed and tested. Never deploy the generic rehearsal policies as production migrations.
- Native adapter now exposes an explicitly scoped transaction entrypoint; existing public Finance 503 release hold is unchanged. No production route has been certified or enabled.
- Final independent approval and exact HEAD CI are required after all changes.
