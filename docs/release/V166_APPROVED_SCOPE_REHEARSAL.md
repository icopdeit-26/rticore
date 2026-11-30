# V16.6 approved opportunity/project child scope rehearsal
Isolated branch br-wandering-recipe-bij1d63e only. No production migration.
- Added eight candidate policies requiring an approved canonical opportunity/project scope with matching tenant and legal entity.
- Runtime no-context reads returned zero on 94 FORCE RLS tables.
- Synthetic approved opportunity scopes A and B: positive bid and forecast insertion and scoped visibility, requirement and deadline inserts, pending opportunity bid denied, cross-entity requirement insert denied. Business triggers remained enabled. Synthetic rows rolled back; sequences may advance.
- Three project-linked tables and feasibility plans have policy/no-context checks only. Positive lifecycle tests remain open.
- Root opportunity/project tables, scope bootstrap, scope approval authorization, multi-parent reference consistency, allocation and procurement flows require explicit design. Existing early-stage workflows may need a restricted pre-approval path. These policies must not be promoted as-is.
- GUCs are trusted server assertions, not authenticated database identities. Existing production Finance hold remains. No authenticated Hostinger route certification.
