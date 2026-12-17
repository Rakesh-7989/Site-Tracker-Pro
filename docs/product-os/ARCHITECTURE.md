# Architecture — SiteTrack Pro 2.0

**Source**: `docs/architecture/*` (ARCHITECTURE.md, DATA_MODEL_ER.md, DOMAIN_BOUNDARY_MAP.md, ROLE_ARCHITECTURE.md, SYSTEM_DESIGN.md, SPRINT_2_ARCHITECTURE.md, CROSS_ORG_COLLABORATION_PLAN.md), `src/plugins/catalog.ts`, `src/auth/*`, `scripts/supabase/` migrations.
**Owner**: Solution Architect (drafts) / Tech Lead (approves).
**Status**: Baseline captured 2026-09-18.

## High-level architecture

```
Browser (React 19 + RR7 + Vite)
   │ HTTPS / WSS (PWA, Capacitor shell optional)
   ▼
Vercel Edge (static SPA, filesystem-first /v2/ style routing)
   │
   ▼
Supabase (Postgres 17 + PostgREST + GoTrue Auth + Storage + Edge Functions + pg_cron)
   │  RLS on every tenant table
   │  SECURITY DEFINER RPCs for privileged writes
   │  pg_cron for nightly/weekly jobs (risk signals, retainer billing, digest)
   ▼
Resend (email SMTP + webhooks)   Razorpay (payment links + webhooks)
```

## Tenant isolation (multi-tenancy)

- Every tenant table carries `org_id` (or `project_id` → `projects.org_id`).
- RLS policies scoped to `user_org_ids()` / `user_project_ids()` — 158 policies, all pinned to `(SELECT auth.uid())` (one-time evaluation, mig 260).
- `orgs` view set `security_invoker = true` (mig 258) — closed P0 cross-tenant leak.
- Super Admin role sits OUTSIDE any org; RLS bypass intentional; UI marked slate-gold.

## Auth & RBAC

- **Auth**: Supabase GoTrue; Resend SMTP for confirm/magic-link/reset; `site_url = https://sitetrackpro.in`.
- **RBAC V2**: 22 identity roles in `roles.ts`; `permissions-matrix.ts` maps role → capabilities; `RoleResolver.ts` resolves enforce/shadow mode; `capabilities.ts` defines all capabilities; `planCaps.ts` maps `PlanFeature` → min plan.
- **Fail-closed posture** (SEC-04/05): plan gates, QuotaGate, PlanGate, useFeatureWithQuota, server `planCheck.ts` all deny on uncertainty. Server `planCheck.ts` → EFs 402 on `!planChk.allow`.
- **Capabilities** are orthogonal to plan gating: plan at view level (`<PlanGate feature="…">`), capability at action level (`useCan("capability")`).
- Tab visibility: `visibleTabs()` checks capabilities + plans (`planCan`) + modules + segments + project types.

## Data layer

- **Migrations**: 258 files in `scripts/supabase/` (01 → 267), applied via `npm run db:apply`. Only documented benign drifts fail (old `CREATE POLICY` without `IF NOT EXISTS`, dev seed `120`).
- **Generated types**: `src/lib/supabase/database.types.ts` regenerated via `npm run db:types` (161→162 tables).
- **RLS coverage gate**: `npm run check:rls:coverage` (158/158).
- **Column drift gate**: `npm run check:columns` (parses frontend `.select()` against live `information_schema`; self-skips if `SUPABASE_DB_URL` absent).
- **Security definer gate**: `npm run check:definer -- --strict` (0 unpinned app functions).

## Edge functions (27)

| Function | Purpose | Auth |
|---|---|---|
| `notify-deliver` | Notification delivery (email + push), verify_jwt:false | internal token |
| `register_org` | Self-service org signup, creates user+org+profile | JWT |
| `razorpay-plan-link` | Mint Razorpay payment link for plan upgrade | JWT + org scope |
| `razorpay-webhook` | Razorpay webhook → settle plan_payments + activate plan | no JWT (signature) |
| `razorpay-payment-link` | Invoice payment links | JWT |
| `lifecycle-emails-cron` | Day1/3/7/10/14/21/weekly emails | cron secret |
| `promoter_digest_cron` | Daily promoter digest | cron secret |
| `resend_confirmation` / `resend-webhook` | Resend confirm + inbound email | JWT / webhook secret |
| `invite_org_member` / `redeem-staff-invite` | Org invitations | JWT / SMTP fallback |
| `send-staff-invite` / `remove_org_member` | Staff management | JWT |
| `create_org_with_admin` | Org creation with admin | JWT |
| `gstn-einvoice` / `ka-rera-submit` / `mh-rera-submit` / `tg-rera-submit` | RERA state submission | JWT |
| `whatsapp-send` / `whatsapp_dpr_send` | WhatsApp (deferred, no token) | JWT |
| `voice_transcribe` | Voice transcription | JWT |
| `buildnow_anchor` / `anchor-digest` | BuildNow integration | cron secret |
| `refresh_dau_rollup` | DAU rollup | internal |

## Offline / mobile

- Capacitor 8 (core + android + camera/geolocation/filesystem/network/share/app/status-bar).
- IndexedDB offline queue (`sitetrack-offline-v1`): pending→sending→sent/failed, 5-retry backoff, 7-day stale GC.
- PWA service worker (`public/sw.js`): push + notificationclick handlers.

## Cross-cutting

- **Design system**: semantic `--st-*` CSS tokens (replaced all `gray-*/neutral-*/red-*` hardcodes).
- **i18n**: en / hi / te in `src/i18n/`.
- **Charts**: dependency-free `Charts.tsx` (BarChart, PieChart, LineChart, ChartLegend) — recharts removed (Phase 23).
- **CSV**: `src/lib/genericCsv.ts` (RFC-4180, formula-injection defusal, BOM).
- **PDF**: jspdf client-side (monthly statement, DPR PDF).

## Known architectural debt / decisions

| Item | Status | Notes |
|---|---|---|
| Cloudflare-native target (D1 + Workers) | In progress | Branches exist (`cloudflare-migration`, `fix/cloudflare-*`); needs founder cutover approval |
| `database.types.ts` drift vs live schema | Regenerated per session | `--check` gate added to CI |
| RBAC V2 server-side enforcement outside RLS | Not yet wired | Client fail-closed; RLS remains the enforce gate |
| White-label subdomains | Code complete, DNS pending | mig 199 applied; needs wildcard CNAME at registrar |

## Cross-references

- `docs/architecture/SECURITY_AUDIT_REGISTER.md` — SEC-04…SEC-07 findings.
- `docs/architecture/ROLE_ARCHITECTURE.md` — role model.
- `docs/architecture/DATA_MODEL_ER.md` — ER diagrams (`er-overview.mmd`, `er-saas.mmd`, `er-tenant.mmd`).
- `docs/architecture/CROSS_ORG_COLLABORATION_PLAN.md` — partner org substrate.
