# Product Vision — SiteTrack Pro 2.0

**Source of truth**: `docs/research/01_CHAT_SOURCE.md` + `docs/planning/END_TO_END_PLAN.md`.
**Owner**: Product Owner (Founder Rakesh).
**Status**: Baseline captured 2026-09-18 during Phase 0 audit; maintained by the Documentation Agent.

## One-line vision

A unified, multi-tenant SaaS construction-management platform that lets contractors, architects, interior firms, real-estate developers, PMCs and clients run a project end-to-end — from CRM lead to handover — with role-scoped access, per-industry module toggles, and a single source of truth for every drawing, bill, invoice and site update.

## Target users

| Segment | Primary jobs-to-be-done |
|---|---|
| Construction companies | Site execution, DPR, labour, materials, BOQ, RA bills, quality/safety |
| Architecture firms | Design workflow, drawings register, FF&E, statutory approvals |
| Interior design firms | Mood boards, rooms, installations, procurement quotes |
| Real-estate developers | CRM sales pipeline, project financials, client portal |
| Contractors / subcontractors | Material requests, POs, GRN, invoices, attendance |
| Project management companies | Multi-project rollup, utilization, cash flow, org analytics |
| Clients / property owners | Client portal: payments, milestones, approved drawings, activity feed |

## Core value propositions

1. **One platform, many industries** — Core (orgs, projects, RBAC, billing) + per-industry plugins (Construction / Architecture / Interior / Consultancy), chosen at onboarding via `enabled_modules` toggles + `INDUSTRY_TEMPLATES`.
2. **Role-scoped everything** — Centralized RBAC V2 with 22 identity roles; tenant isolation enforced by RLS at the DB layer; no cross-org data leakage.
3. **Client-facing surfaces** — Client portal with payments, upcoming milestones, approved drawings, activity feed; share links with approval + final lock + digital signature (B1 killer feature).
4. **India-ready compliance** — GST/TDS percentage math, RERA per-state submission, EPF/ESI, attendance/shift roster, labour register.
5. **Offline-first field use** — PWA + Capacitor shell, IndexedDB offline queue for DPR submit, voice + geotag photo.

## What already ships (evidence from repo)

| Area | Evidence |
|---|---|
| Multi-tenant orgs + RLS | `organizations`, `org_id`, `user_org_ids()`, 158 RLS policies |
| Auth / roles / RBAC | `capabilities.ts`, `permissions-matrix.ts`, `RoleResolver.ts`, 22 roles |
| CRM sales pipeline | `leads` → `lead_meetings` → `lead_quotations` → `lead_agreements` (mig 161, 172) |
| Client portal | `ClientPortalProjectView` at `/client/:projectId` |
| Design studio | `design_workflow`, drawings register, diff overlay, FF&E (C1-D6) |
| Drawings revisions | `drawings.parent_id` revisions + version diff + CAD preview (B5) |
| Figma-style comments | `drawing_comments` x/y anchors + threads (B1, mig 185) |
| Share links + approval + lock | `validate_share_link`/`share_project_payload` + `/share-link/:token` |
| Digital signature | `handover_signatures` captured on approval |
| BOQ & estimation | `BoqTab`, `EstimateTab`, `boq_items` |
| Site execution | milestones, tasks, daily progress, photos (Sprint 1) |
| DPR | Sprint 2 DPR module, voice + geotag + offline queue |
| Supervision | G2 inspections + corrective actions (mig 168) |
| Labour | G3 shift roster, overtime, EPF/ESI (mig 169) |
| Materials | G1 material requests → PO → GRN → inventory (mig 167) |
| Finance & billing | invoices, RA bills, retainer/hourly, plan payments (C2, mig 140-147) |
| Document / drawing mgmt | `deliverables` bucket, download audit (mig 159) |
| Quality & safety | inspections, corrective actions (mig 168) |
| Notifications | in-app ✅; email LIVE via Resend (mig 198 + notify-deliver v18); WhatsApp/Twilio/push deferred |
| Reports & analytics | `ReportsPage`, `/approval-analytics`, cross-project rollups |
| Core + plugins | `src/plugins/catalog.ts`, `ModuleGate`, `createPluginRoutes()` |
| Onboarding | `INDUSTRY_TEMPLATES`, `enabled_modules`, `/register` unified flow (P-D) |
| Subscriptions | `plans`, `PlanGate`, `QuotaGate`, usage-limit enforcement |
| Per-org branding | `branding` row, `BrandingEffect`, `useOrgBranding` (Phase F) |
| Superadmin panel | Track A complete (SA-F → SA-T, mig 184 live) |

## Explicitly NOT in scope (per research + founder)

| Item | Reason |
|---|---|
| Blind full rewrite | "Improve the existing product rather than blindly replacing it" |
| White-label subdomains (B6) | Deferred — blocked on founder DNS/wildcard CNAME step |
| Native mobile `.aab` | Deferred — needs Android Studio + founder Play Console |
| AI features / voice comments | Deferred — needs provider keys |
| Proprietary source copying | Studied competitors (Procore, RDash, Buildertrend, Zoho, ACC) but use original implementations only |

## Success metrics (to be baselined)

- Gate suite: tsc 0 errors, eslint 0 errors, vitest all green, smoke check count stable/growing, build clean
- Live prod: `https://www.sitetrackpro.in` returns 200; prod-smoke 3/3
- Zero active bugs in `.agents/sitetrack-pro/bugs.md`
- All migrations apply cleanly against live DB (only documented benign drifts fail)
