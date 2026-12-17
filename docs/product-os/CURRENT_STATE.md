# Current State — SiteTrack Pro (Phase 0 baseline)

**Captured**: 2026-09-18 (Phase 0 audit).
**Source**: read-only discovery of working tree, git, package.json, src/, supabase/, scripts/, docs/.
**Maintained by**: Documentation Agent; refreshed at each phase close.

## Git / release state

| Item | Value |
|---|---|
| Working branch | `resolve-prod-conflicts` (clean tree) |
| HEAD commit | `38fcf2c` (Merge branch 'main' into resolve-prod-conflicts) |
| Origin main tree | `fe165438af859610de86016a11cd1ba6aea73f90` |
| Origin prod tree | `ab31ea6050e2816c1a19f2ce81979a231cfda205` |
| Main vs Prod trees | **DIFFERENT** — divergence exists (resolve-prod-conflicts created to reconcile) |
| Remote | `origin` = https://github.com/Rakesh-7989/Site-Tracker-Pro.git |
| Production URL | https://www.sitetrackpro.in (Vercel, project sitetrack-rakesh) |
| Vercel prod branch | `prod` |
| Live status | Last known: prod-smoke 3/3 on https://sitetrackpro.in (2026-09-18) |

## Tech stack (from package.json)

| Layer | Stack |
|---|---|
| Framework | React 19 + React Router 7 + Vite 8 |
| Styling | Tailwind CSS 3 + semantic CSS vars (`--st-*`) |
| Backend / DB | Supabase (Postgres 17), supabase-js v2.108.2 |
| Edge functions | Deno, 27 functions in `supabase/functions/` |
| Migrations | 258 SQL files in `scripts/supabase/` (01 → 267) |
| Mobile | Capacitor 8 + android/ shell |
| PDF | jspdf 4.2 |
| Testing | Vitest + Playwright (e2e, e2e-mock, a11y) |
| CI | GitHub Actions (lint → typecheck → build → smoke → unit + coverage + e2e-mock) |

## Code surface (from discovery)

| Directory | Purpose |
|---|---|
| `src/app/` | AppV3, router, queries (services/engines/pdf/config), RouteErrorBoundary, razorpay/rbac queries |
| `src/auth/` | Auth/RBAC V2: capabilities, planCaps, RoleResolver, PlanGate, QuotaGate, guards, fetchAuthSession, OrganizationContext |
| `src/components/ui/` | Design-system atoms (Button, Card, Input, Select, Dialog, Tabs, DataTable, etc.) |
| `src/features/` | Feature views: account, admin, auth, dashboards, dpr, handover, kiosk, marketing, org, project, pwa, share, shared, shell |
| `src/hooks/` | useAction, useDataList, useLocationContext, useMediaQuery, useStorageQuota, useSwipe |
| `src/i18n/` | en/hi/te translations |
| `src/lib/` | Pure lib: ai, api, integrations, platform, supabase, utils + dxfPreview, projectLifecycle, subdomain, etc. |
| `src/modules/` | Module system: registry, types, ModuleGate, useModules, space |
| `src/plugins/` | Plugin catalog: catalog, router, ModuleGuard, types (lazy routes per module) |
| `supabase/functions/` | 27 edge functions (notify-deliver, register_org, razorpay-*, lifecycle-emails-cron, etc.) |
| `scripts/supabase/` | 258 migrations |
| `scripts/tests/` | 16 RLS / infra test harnesses |
| `scripts/ci/` | 15 CI checks (smoke, column-drift, security-definer, rls-coverage, prod-smoke, etc.) |

## Key implemented capabilities (evidence-backed)

- **RBAC V2**: 22 identity roles, centralized `capabilities.ts` + `permissions-matrix.ts`, fail-closed plan gates (SEC-04/05 fixed).
- **Multi-tenancy**: org-scoped RLS, `user_org_ids()` / `user_project_ids()`, 158 policies pinned to `(SELECT auth.uid())`.
- **Module system**: `organizations.enabled_modules` (mig 155), `INDUSTRY_TEMPLATES` per segment, `ModuleGate` + `ModuleGuard`.
- **Plugin architecture**: `src/plugins/catalog.ts` — 9 plugins owning ~24 lazy routes; `createPluginRoutes()`.
- **Payments**: Razorpay-only rail (Cashfree removed, mig 267); `plan_payments` (mig 257), `razorpay-plan-link` + `razorpay-webhook` EFs.
- **Consultancy stack**: fee phases, time entries, rate cards, retainers, invoice lines, utilization rollups (C1-C3, mig 136-147).
- **Architecture stack**: drawings file register, FF&E, statutory approvals, procurement quotes, PO→quote links, NOC calendar (D0-D6, mig 148-154).
- **Procurement lifecycle**: PO receipts/GRN, supplier scoring, cross-project FF&E rollup, download audit, monthly statement (E, E2-E5, mig 157-160).
- **CRM**: leads → meetings → quotations → agreements + sales→project handoff (Phase A, mig 161, 172).
- **Risk analytics**: compute_cost_forecast / labour_metrics / material_stockout RPCs + result tables (mig 263-265).
- **Client approval & revision**: drawing_comments x/y pins, share links, signature, approval analytics (B1, mig 185-187).
- **Notifications**: email LIVE via Resend (mig 198 + notify-deliver v18); WhatsApp/Twilio/push deferred.
- **Web Push**: self-hosted VAPID + aes128gcm, `profiles.push_endpoint/keys` (mig 266), notify-deliver push channel.
- **Storage quota**: per-org usage vs plan caps, `StorageUploadGate` (mig 200).
- **White-label subdomains**: `organizations.subdomain` + `resolve_org_by_subdomain` (mig 199), code complete, DNS pending.

## Known open items (standing backlog, founder-gated)

1. Live `CASHFREE_*` secrets + live `cashfree-plan-link`/`cashfree-webhook` deployments still on Supabase project (delete + unset secrets).
2. Phase A email visual confirm in Gmail (`boyapatirakesh7777@gmail.com`) — system-side delivered/opened confirmed.
3. `*.sitetrackpro.in` wildcard CNAME → Vercel (B6 white-label subdomains blocked on founder DNS).
4. TrackingCAA record (optional).
5. WhatsApp/Meta/Twilio/push provider keys.
6. Mobile `.aab` via Android Studio.
7. AI provider keys.
8. Restore drill / Sentry DSN / UptimeRobot.

## Recent session thread (2026-09-18)

- Cashfree fully removed → Razorpay is the only payment rail (mig 267 applied live, EFs + docs deleted, uncommitted until founder asks).
- `razorpay-payment-link` BOOT_ERROR + `cashfree-webhook` 500 fixed (live probe sweep: zero 500/503/502 across 28 EFs).
