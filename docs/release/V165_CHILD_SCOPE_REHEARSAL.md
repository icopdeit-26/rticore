# V16.5 child scope and least-privilege rehearsal

Actual isolated branch br-wandering-recipe-bij1d63e only. Not production evidence.
- Inventoried 133 remaining tables with FK relationships.
- Five child tables now use explicit FK-parent scope; GL lines, reversal links and reversal requests require BOTH parents in the same legal entity.
- Runtime no-scope SELECT count assertions passed on 86/214 tables. Synthetic positive HR asset event and GL line inserts in entities A/B, scoped reads, denied cross-entity HR child INSERT and denied mixed-parent GL INSERT passed in a nested rollback transaction; no business rows retained (sequences may advance). Full reversal and bank-statement positive tests still outstanding.
- Existing postal reference tables already had SELECT-only permissions in this branch. Removed runtime INSERT/UPDATE/DELETE on two historical schema metadata tables; direct runtime SELECT, ACL checks and DELETE privilege denial on all five passed.
- 128 remaining tables require classification and design (IAM, global masters, child scope, cross-entity consolidation, scheduler/service accounts). Blanket policies are not appropriate. Runtime GUC values are trusted server assertions, not DB-authenticated identities.
- The fixture is not in native migration manifest and must not run in production. Full API scope integration, end-to-end UAT, independent review and production backup remain required.
