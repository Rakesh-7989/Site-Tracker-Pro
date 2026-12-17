# SiteTrack Pro Cloudflare migration review

PR #76 adds Workers handlers and D1 migrations 0020 through 0026. Pushing the code to the PR branch does not apply these migrations. Keep the production merge separate from review.

## Data comparison

The read-only source check used the SiteTrack Pro project's public table statistics. The destination for this comparison was an empty local SQLite database with the repository's D1 migrations applied. It contained 164 application tables. Of 162 public source tables, 157 had a matching name. All 17 tables with positive estimated live row counts had a matching name. PostgreSQL statistics are estimates and may be stale.

| Source without a name match | Disposition to verify |
| --- | --- |
| org_dau_rollup | Rebuild from usage events and compare daily totals. |
| schema_migrations, site_track_migrations | Keep the PostgreSQL history with the source. Track applied D1 migrations independently. |
| spatial_ref_sys | Check whether any reporting requires PostGIS transforms. |
| whatsapp_log | Reconcile delivery history and retention before retiring the source. |

No production D1 counts, object checksums or row-level matches were verified. The existing core import script covers users, profiles, organizations, org members, projects and project members. It skips conflicting keys and cannot establish equivalence for other records.

## Before production

1. Inspect the destination migration ledger, current schema and bindings. Take restorable snapshots of both databases and inventory storage objects. Validate the restore on an isolated copy.
2. Rehearse only outstanding migrations in order on a populated copy. Migration 0025 replaces lead_agreements to widen its status constraint. Compare every original ID, lead, status, signature date and creation time before and after it. Run foreign key checks and ensure no missing references.
3. Compare source and target by organization and project. Reconcile missing and duplicate IDs, timestamps, role assignments, archived rows and financial totals down to the paise. Explicitly resolve conflicts where both databases have changes. Compare bucket keys, sizes and checksums and verify private downloads with authorized test accounts.
4. Run TypeScript, lint, build, smoke, D1 checks, and the Workers integration tests with Node 24. Exercise staff and client access, measurement verification, invoice settlement, drawing approval, chat isolation and invite redemption in staging.
5. After release approval, stop competing writes, reconcile the final delta, apply the schema before the Worker and frontend, then verify health and sample workflows. The deployment workflow alone does not apply D1 migrations.
6. If checks fail, stop writes, restore the prior Worker and frontend and reconcile any new transactions before reverting data or switching traffic. Retain the original source and snapshots until the reconciliation is signed off.
