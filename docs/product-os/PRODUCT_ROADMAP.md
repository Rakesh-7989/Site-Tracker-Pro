# Product Roadmap — SiteTrack Pro 2.0

**Source**: `docs/planning/END_TO_END_PLAN.md` (Tracks A/B/C/D/E), `docs/planning/V4_INDUSTRY_PLATFORM_PLAN.md`, `docs/planning/V5_CONSTRUCTION_DEPTH_PLAN.md`, `docs/product-os/CURRENT_STATE.md`.
**Owner**: Product Manager Agent (drafts) / Product Owner (approves priority).
**Cadence**: Reviewed at Phase Close; updated when founder approves new scope.

## Roadmap structure

The roadmap is organized as **Tracks** (A–E) from END_TO_END_PLAN.md plus the **35 workstreams** (STP-001→STP-035) from the founder's Option B scope. Each track ships via the agentic loop: Deep-Dive → Plan → Build → Verify → Commit → Phase Re-check → Testing Loop → Release → Push Live.

## Track A — Super Admin Platform Platform Panel ✅ COMPLETE

| Phase | Scope | Commit | Status |
|---|---|---|---|
| SA-F | Capability matrix + audit consolidation | `73d3d37` | ✅ shipped |
| SA-D | Platform dashboard rebuild | `73d3d37` | ✅ shipped |
| SA-O | Organizations screen (MRR, plan mix, CSV) | `a09d7f8` | ✅ shipped |
| SA-U | Users & Staff (migration 184 `platform_users` live) | `d8c8c50`, `b1575f7`, `f3ed4d1` | ✅ shipped |
| SA-AR | Active Requests / platform support | `ede4f3d` | ✅ shipped |
| SA-S | Subscription & billing platform screens | `8d0cb11` | ✅ shipped |
| SA-T | Testing + ship (db:apply 171 passed, live 200) | — | ✅ shipped |

**Migration 184 live**: `platform_users` RETURN TABLE (`staff_tier text`, active-membership `org_count int`).

## Track B — Research-Gap Product Features

| Item | Scope | Status | Details |
|---|---|---|---|
| B1 | Client Approval & Revision (killer feature) | ✅ code + DB live | mig 185-187, bugs fixed in `e9c5889`, 23/23 probe |
| B2 | Client Portal depth | ✅ shipped + verified | `/client/:projectId`, payments rollup, milestones, drawings, feed |
| B3 | Subscription & limits enforcement | ✅ shipped + verified | `QuotaGate`, `useFeatureWithQuota`, `plan_cap`/`org_quota_snapshot` |
| B4 | Notifications | 🟡 partial | Email LIVE (mig 198 + notify-deliver v18). WhatsApp/Twilio/push deferred (no secrets) |
| B5 | Storage & CAD preview | 🟡 partial | Storage buckets + download audit + CAD preview (`ef4e601`). DWG/SKP preview ⬜ |
| B6 | White-label branding | ✅ | Org branding shipped. Subdomains code-complete (mig 199), DNS pending |

## Track C — Live DB drift + health sweep ✅ COMPLETE

| Item | Scope | Status |
|---|---|---|
| C1 | Missing table grants (mig 189) | ✅ applied live |
| C2 | Column/query drift audit (mig 190) | ✅ applied live |
| C3 | RPC signature/EXECUTE audit (mig 191) | ✅ applied live |
| P1 | Live-drift final sweep (9/9 EFs, 3/3 buckets) | ✅ verified |
| P2 | B5 CAD/DXF preview | ✅ `ef4e601` |
| P3 | Testing loop | ✅ full gate green |
| P4 | Release | ✅ `ef4e601`, live 200 |

## Track D — Buildable backlog (2026-08-15) ✅ COMPLETE

| Phase | Scope | Status |
|---|---|---|
| P-A | Column/query drift: auth.users embeds (mig 192) | ✅ applied live |
| P-B | Org project lifecycle (mig 193) | ✅ applied live |
| P-C | Better project UI | ✅ applied live |
| P-D | Zoho-style org signup onboarding (mig 194) | ✅ applied live |
| P-E | Payment-at-signup + temp password + forced change (mig 195) | ✅ applied live |
| P-F | General issues sweep (mig 196) | ✅ applied live |
| P-G | B6 white-label subdomains (mig 199) | ✅ code complete, DNS pending |
| P-H | B5 storage quota usage (mig 200) | ✅ applied live |
| P-I | Testing loop + release | ✅ done |

## Track E — 2026-09-18 sessions (most recent)

| Session | Scope | Status |
|---|---|---|
| 09-18 (2nd) | Cashfree removed → Razorpay-only (mig 267) | ✅ applied live, uncommitted |
| 09-18 | EF health sweep (razorpay-payment-link BOOT_ERROR + cashfree-webhook 500) | ✅ fixed, unverified live |

## STP-001→STP-035 workstreams (founder scope) — audit pending

The founder proposed 35 workstreams. Actual modules in the repo vs. gaps vs. new additions must be finalized in Phase 0. Current mapping:

| ID | Workstream | Repo evidence | Gap assessment |
|---|---|---|---|
| STP-001 | Repository and architecture audit | AGENTS.md, docs/architecture/* | This Phase 0 |
| STP-002 | Database architecture | 258 migrations, DATA_MODEL_ER.md | In place; drift gates active |
| STP-003 | Authentication | supabase auth, loginRouting, mfa | In place; Resend SMTP configured |
| STP-004 | Multi-tenancy + org mgmt | organizations, RLS, enabled_modules | In place |
| STP-005 | Centralized RBAC V2 | capabilities, RoleResolver, planCaps | In place; fail-closed |
| STP-006 | Design system | `--st-*` tokens, components/ui/* | In place; Phases 4-26 done |
| STP-007 | Landing + public website | src/features/marketing/site/* | ✅ shipped (PR #54, #55, #56) |
| STP-008 | Registration + onboarding | /register unified flow (P-D) | ✅ shipped |
| STP-009 | Subscription + trial | plans, PlanGate, QuotaGate | In place |
| STP-010 | Dashboard + navigation | nav-config, ShellLayout, DetailView | In place |
| STP-011 | Project management | projects, project_members, lifecycle | In place |
| STP-012 | Construction site mgmt | DPR, kiosks, materials, labour | In place (G1-G3) |
| STP-013 | Architecture mgmt | design_workflow, drawings, FF&E | In place (C1-D6) |
| STP-014 | Interior design mgmt | mood boards, rooms (Phase B) | In place |
| STP-015 | Real-estate mgmt | CRM pipeline, client portal | In place (Phase A) |
| STP-016 | Task + workflow | milestones, tasks, issues | In place |
| STP-017 | Employee + workforce | labour_register, attendance, shift roster | In place (G3) |
| STP-018 | Attendance management | attendance + kiosk clock-in/out | In place (mig 169, 197) |
| STP-019 | Client portal | ClientPortalProjectView | ✅ shipped (B2) |
| STP-020 | Vendor + contractor mgmt | vendors, procurement_quotes, vendor portal | In place |
| STP-021 | Procurement + material mgmt | POs, receipts, GRN, material requests | In place (E, G1) |
| STP-022 | Inventory mgmt | inventory_transactions (GRN) | In place (G1) |
| STP-023 | BOQ + estimation | boq_items, BoqTab, EstimateTab | In place |
| STP-024 | Finance + billing | invoices, RA bills, retainer, plan payments | In place (C2, Razorpay) |
| STP-025 | Document + drawing mgmt | deliverables bucket, download audit, CAD preview | In place (E4, B5 partial) |
| STP-026 | Quality + safety | inspections, corrective actions | In place (G2) |
| STP-027 | Communication + notifications | in-app ✅, email LIVE, WhatsApp/Twilio/push ⬜ | Partial |
| STP-028 | Reports + analytics | ReportsPage, /approval-analytics, rollups | In place |
| STP-029 | AI + workflow automation | risk signals (mig 263-265) | Partial |
| STP-030 | Mobile PWA + offline | Capacitor 8, offline queue | In place; .aab pending |
| STP-031 | Cloudflare migration | cloudflare/, wrangler.jsonc, branches | In progress (branches exist) |
| STP-032 | Super Admin platform | Track A complete | ✅ shipped |
| STP-033 | Security + compliance | SEC-04/05/06/07 register, RLS audit | Continuous |
| STP-034 | Performance optimization | pinned RLS, duplicate indexes dropped | Continuous |
| STP-035 | Testing + release | CI gates, smoke, vitest, e2e-mock | Continuous |

## Next-phase candidates (needs founder go)

1. Real WhatsApp/email round-trip confirm + provider keys (B4 completion).
2. DWG/SKP preview completion (B5).
3. Wildcard CNAME + TrackingCAA (B6 subdomains live).
4. Mobile `.aab` via Android Studio (STP-030).
5. AI provider keys (STP-029).
6. Cloudflare migration cutover (STP-031) — branches exist, needs founder approval.
7. Restore drill, Sentry DSN, UptimeRobot.
