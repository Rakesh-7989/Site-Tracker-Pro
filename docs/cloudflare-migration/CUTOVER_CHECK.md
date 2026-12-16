# SiteTrack Pro cutover review, 2026-12-16

**Hold production cutover.** This is a point-in-time comparison. Repeat it after any deployment or import. No production records were changed during the review.

## Runtime and delivery

- The connected account listed sitetrackpro with the ASSETS binding only. The sitetrack-api service required for same-origin API traffic was absent. Provision a separate test API first and give the test frontend its own service binding. Never point a preview at the production database.
- Cloudflare Workers Builds used main as its deployment branch. A main build reported a deleted or rolled build token. The older prod preview returned authentication errors 10000 and 9109. The latest failed feature build had no log lines. Replace the credential in Workers Builds itself and verify the selected token on the trigger. GitHub secrets are independent.
- The connected account contains the configured D1 database, R2 bucket, KV namespace and queue. Existence does not establish object integrity, consumer availability, mail delivery or valid credentials.
- The frontend build must explicitly set VITE_BACKEND_PROVIDER=cloudflare for a Cloudflare cutover. Keep existing production traffic on its current provider until validation. Select a single production deploy owner to prevent two pipelines publishing different artifacts.

## Aggregate comparison

| Table | Supabase | D1 |
|---|---:|---:|
| profiles | 34 | 34 |
| organizations | 2 | 2 |
| org_members | 24 | 25 |
| projects | 10 | 7 |
| project_members | 16 | 16 |
| tasks | 8 | 0 |
| invoices | 3 | 0 |

Supabase has seven active and three cancelled projects. D1 has seven active projects. The checked-in D1 constraint excludes cancelled. Preserve the original status in a reviewed schema migration before import. Investigate the extra membership with a per-tenant ID comparison. Equal counts alone do not prove membership or role equality. The core importer does not migrate tasks or invoices.

## Schema differences

A fresh in-memory database used all 26 SQL migrations. Live D1 tracked only 0001 through 0004, yet contained objects from later migrations. Do not replay the full chain on live data. Back up and rehearse on an isolated copy. Verify foreign keys, indexes, constraints and backfills in addition to these column checks.

Missing tables — drawing_signatures, ra_receipts, share_review_grants, support_tickets.

Missing columns in the 160 shared tables

| Table | Missing columns |
|---|---|
| attendance | overtime, location_id |
| chat_channels | kind, scope, project_id, visibility, stream_key, display_name |
| consultancy_reports | created_by, updated_at |
| drawings | drawing_type, superseded_by, preview_url, design_stage, released_to, parent_id, change_note, approval_status, approved_by, approved_at, approver_name, decision_id |
| inspection_checklists | kind, audit_status, created_by, updated_at |
| inspection_results | sort_order |
| interior_rooms | notes |
| invoices | source, period_from, period_to, retainer_id, overdue |
| lead_agreements | title, amount, signed_by, notes, quotation_id, created_by |
| lead_quotations | title, sent_at, created_by |
| leads | converted_project_id |
| milestones | version, completed_date |
| po_receipts | invoice_id, matched_amount, match_status, matched_at, matched_by |
| purchase_orders | delivery_date |
| ra_bills | retention_released, retention_released_at, retention_released_by |
| room_installations | notes, ordered |
| signup_requests | payment_status, utr, paid_amount_paise, assigned_staff_id |
| tasks | version, assignee_name |
| time_entries | approval_status, approved_by, approved_at, billed, billed_invoice_id, phase_id |

## Release evidence

1. Confirm a restorable D1 and source backup. Reconcile the schema on a clone and verify the reviewed migration ledger. Run import preflight and compare each table by tenant and primary key. Compare object keys, sizes and checksums independently.
2. On isolated infrastructure, test the frontend and API as a pair. Require JSON at /api/health, validate login, one-time links, session revocation, tenant access, file round trips, task edits, invoice totals, queue consumption and email delivery. Verify that a signed-in password change works before retiring Supabase.
3. Record the approved Git SHA, Worker version IDs, provider, routing and rollback targets. For rollback, restore the previous frontend/API pair and reconcile writes since cutover before reopening traffic. A code rollback alone cannot undo data changes.
