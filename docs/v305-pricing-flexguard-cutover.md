# V30.5 — Pricing and FlexGuard migration cutover gate

Read-only Neon catalog comparison on 2026-12-11 confirms production pricing_method constraint accepts only target_margin and cost_plus; PG18 schema rehearsal accepts 12 reviewed methods. Production lacks the missing-outbox candidate routine. Production expiry routine exists, which alone does not establish 0088 application.

| Reviewed migration | Objects | Cutover requirement |
|---|---|---|
| 0075 | Historical allocation review | Exact reviewed body and metadata |
| 0076 | Finance docking, independent posting, event guard | Exact reviewed body and metadata |
| 0088 | Expiry and missing-outbox candidates | Exact reviewed body and metadata |
| 0093 | Pricing workflow and pricing-method CHECK | Both exact reviewed definitions, constraint validated |

The existing native preflight now checks both 0088 routine definitions and the full 0093 CHECK in addition to prior checks. CI includes stale expiry, altered outbox volatility and permissive CHECK regression probes in a disposable transaction. These are release blockers, not authorization to modify financial history. The canonical migration files are unchanged. No production schema change, historical journal posting or ledger backfill. A new production-like rehearsal remains blocked by Neon branch quota; operator must resolve backup, restore and approved target before applying migrations.

The reviewed cutover audit remains read-only; successful CI does not constitute Hostinger deployment or user acceptance.
