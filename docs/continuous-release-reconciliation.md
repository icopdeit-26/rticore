# Continuous release reconciliation

The workflow runs on the default branch approximately every ten minutes (UTC minutes 03,13,23,33,43,53), plus manual dispatch and a read-only workflow-specific PR check. GitHub can delay or drop scheduled runs. The schedule takes effect only after the workflow is merged to the default branch and enabled.

It records exact main push CI and each open main-targeted PR head's pull_request CI, four required status contexts (including the observed GitHub Actions app identity), review state and merge readiness. It never modifies PRs, bypasses review, writes production data, provisions infrastructure or deploys. A review-ready classification is not authorization; verify current branch rules, exact HEAD and all expected checks before merging. Do not infer certification from a green reconciliation job. A missing run or check remains HOLD. Required context list must be reviewed if ruleset changes.

Use GitHub native auto-merge only after repository-level Allow auto-merge is enabled and policy permits; preserve independent approval and strict required checks. Never use an Actions token to bypass post-merge CI. This workflow is a technical reconciliation schedule, not an autonomous code-development agent. The production decision remains governed by deployment/hostinger/PRODUCTION-CERTIFICATION.md and independent actual evidence.
