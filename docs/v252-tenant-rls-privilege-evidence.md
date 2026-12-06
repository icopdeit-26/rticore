# V25.2 tenant RLS coverage evidence (2026-12-06)
Read-only Neon PostgreSQL catalog queries. Main 239e1d45. No application rows read, no policy/role changes.
| Branch | Direct tenant base tables | Additional source/entity scope tables | Scoped total | RLS / FORCE RLS | App SELECT without RLS |
|---|---:|---:|---:|---:|---:|
| production br-super-dust-biyvajvy | 168 | 1 | 169 | 0 / 0 | 169 |
| schema rehearsal br-bitter-dew-bi88y0tj | 189 | 1 | 190 | 0 / 0 | 190 |
| business RLS rehearsal br-wandering-recipe-bij1d63e | 189 | 1 | 190 | 108 / 108 | 82 |

Direct tenant tables exclude views; prior information_schema column counts included other relation types. On all direct tenant tables the application role has effective SELECT/INSERT/UPDATE/DELETE and is not a member of the owning role. Production and schema rehearsal rticore_app are neither superuser nor BYPASSRLS. The existing RLS rehearsal has 115 policies on 108 direct tenant tables. Scope columns alone cannot prove complete isolation; indirect tenancy, role inheritance, SECURITY DEFINER, policy predicates and real authenticated API paths require separate validation.

Use scripts/v252-tenant-rls-privilege-coverage.sql to rerun per independently verified branch. This inventory is not a production migration or a policy acceptance gate. Prioritize remaining Finance/CAMS and commercial scopes, validate physical connection binding, denial tests, maker-checker and rollback in disposable rehearsal. Do not enable broad RLS in production before reviewed migrations, backup/restore, and authenticated E2E acceptance.
