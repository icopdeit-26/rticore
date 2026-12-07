# V27.1 production security evidence — 2026-12-07

Read-only Neon catalog queries on production and business RLS rehearsal; no application rows or DDL. Main 79e004286b0955ae369a73c748b9e1a8bba89b3c.

| Branch | Public tables | Scoped tables | RLS | FORCE RLS | App SELECT without RLS | Native ledger | Finance 0056 guard |
|---|---:|---:|---:|---:|---:|---|---|
| production | 189 | 169 | 0 | 0 | 169 | absent | absent |
| business RLS rehearsal | 214 | 190 | 108 | 108 | 82 | present | absent |

Scope is inferred from tenant_id, source_tenant_id or legal_entity_id columns on public base tables. This does not certify indirect scope or API access. Production Finance release remains blocked pending ledger reconciliation, independently reviewed policies, trusted runtime scope binding, backup/restore and authenticated acceptance. Never fabricate receipts or activate blanket RLS.
