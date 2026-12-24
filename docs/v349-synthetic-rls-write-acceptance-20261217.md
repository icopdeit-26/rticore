# V34.9 — Synthetic RLS read/write acceptance, 2026-12-17
Reviewed baseline: 6adc820e5b1e168cc6dc18caccea2046f02bf4a9.
Scope: separate synthetic PostgreSQL 16 project and dedicated v348-rls-runtime-pilot branch. Not production, not authenticated application UAT, not a release certificate.

## Observed controls
Two tables have ENABLE and FORCE RLS: admin_options (tenant) and finance_cash_forecasts (tenant + legal entity).
The runtime role is NOLOGIN, NOSUPERUSER, NOBYPASSRLS. Direct runtime authentication was unavailable. Existing synthetic owner membership had SET FALSE; temporarily enabled SET on that branch for testing and restored SET FALSE afterward. Final membership check: two memberships, zero SET-enabled. Tests use SET LOCAL ROLE rticore_app, not a login session as that role.

## Read assertions
Six scope cases: no scope, A/A1, A/A2, B/B1, A/B1, B/A1. All matched observed fixture IDs after reconciling an extra positive A1 fixture. No scope returned zero for both tables. Cross-entity and cross-tenant combinations returned zero forecasts. Admin options remained tenant-scoped as designed.
Initial A1 count assumption was one, actual owner inventory contained two matching synthetic rows; retest compared exact forecast IDs rather than the stale assumed count.

## Write assertions
As scoped runtime role A/A1, valid forecast INSERT committed (one synthetic row); INSERT for A/A2 and B/B1 rejected with SQLSTATE 42501 and explicit RLS policy violation. Owner postcheck: allowed fixture count one, denied fixture count zero. No production changes.
These tests cover two policy patterns only; do not extrapolate to all 169 production scope candidates or replace authorization, maker-checker and cross-entity authenticated UAT.

## Decision
HOLD production activation. Preserve prior recovery branches. Fresh approved backup and independently verified restore, native ordered receipt reconciliation, scoped policy review and exact deployed Hostinger acceptance remain mandatory.
