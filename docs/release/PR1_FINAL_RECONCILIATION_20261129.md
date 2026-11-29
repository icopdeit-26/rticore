# PR #1 conflict reconciliation — 2026-11-29

Historical source: d9219ab257843cb21f2714b6937a8b1263a7fbae. Main baseline: 1afa0cde4c654a2e346952a1156f692b0f308b32. 155 paths verified against the original PR list. This integration merge retains main's current tree, except the explicit audited changes in this commit; obsolete SQLite migrations and Cloudflare runtime code are not restored. Historical PR remains in ancestry without a force push.

- Inventory target updates: hostinger build workflow, package.json, Navbar and the Finance historical scanner/test changed in this commit.
- Finance read-only scanner now counts orphan journal lines, including cross-entity account mismatches; added mock regression and isolated PostgreSQL fixture.
- Review inventory now records per-file source/current diff statistics and counts legacy replacement reviews among outstanding independent dispositions.
- This does not certify semantic/native equivalence; individual independent file-level records and real operational release evidence remain mandatory under the existing release gate. Do not merge solely because CI is green.
