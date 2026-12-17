# Security Policy — SiteTrack Pro 2.0

**Source**: `docs/architecture/SECURITY_AUDIT_REGISTER.md` (SEC-04…SEC-07), `docs/architecture/PRODUCTION_RLS.md`, `docs/architecture/RLS_COVERAGE.md`, `docs/architecture/ROLE_ARCHITECTURE.md`, fail-closed fixes (mig 258/260), CURRENT_STATE.md.
**Owner**: Security & Permissions Agent (reviews) / Tech Lead (approves).
**Status**: Baseline captured 2026-09-18.

## Core principles

1. **Fail-closed authorization**: every authz decision denies on uncertainty — no default-true on fetch error/loading.
2. **Strong tenant isolation**: RLS on every tenant table, scoped to `user_org_ids()` / `user_project_ids()`; 158 policies pinned to `(SELECT auth.uid())`.
3. **Defense in depth**: plan gating at view level (`<PlanGate>`), capability gating at action level (`useCan`), RLS at DB layer, server `planCheck.ts` backstop (EFs 402 on `!planChk.allow`).
4. **No hardcoded credentials**: secrets via GitHub Secrets / Vercel Env Vars / Supabase EF secrets; `.env*` gitignored except `.env.example` / `.env.mcp.example`.
5. **Fail-closed webhooks**: Cashfree-style webhooks ack-and-drop when secret unset (never process unverifiable signatures).

## Fail-closed fixes (SEC-04/05, shipped)

| # | Site | Before (fail-open) | After (fail-closed) |
|---|---|---|---|
| 1 | Staff-area grants | empty/error → member saw ALL admin areas | empty/error → `[]` → member sees NO admin areas |
| 2 | RBAC V2 enforce | fetch error → fell back to matrix | `fetchError: true` → enforce+error = deny-all |
| 3 | Plan gate `usePlanCaps.can` | loading/unknown → true | requires positively-known caps |
| 4 | `useCanWithPlan.planOk` | planLoading → true (transient grant) | planLoading → false + loading placeholder |
| 5 | `PlanGate` loading | rendered children | neutral "Checking … on your plan" placeholder |
| 6 | `QuotaGate` | children on loading / `!rollup` | placeholder on loading; deny card on fetch error |
| 7 | `useFeatureWithQuota.available` | true while loading / no org / error | false in every unknown state |
| 8 | Server `planCheck.ts` | infra error → `allow: true` | unverifiable → `allow: false` (EFs 402) |

## By-design residuals (documented, NOT changed)

| # | Behavior | Why acceptable |
|---|---|---|
| A | `fetchCapabilityOverrides` error → `[]` | drops revokes only; org acts per base matrix; server RLS unaffected |
| B | `orgFeatureFlags.ts` unknown role → broad | admin catalog display only, not authz |
| C | `enabled_modules = NULL` → all on | deliberate migration 155 back-compat contract |
| D | RBAC V2 mode-read failure → `undefined` | falls back to matrix; server `v2_policy_check` unaffected |
| E | Non-staff owner/head/superadmin staff-area → all | owner/head/superadmin hold platform caps already |

## Security audit register

- `docs/architecture/SECURITY_AUDIT_REGISTER.md` — SEC-04 (Fail-Closed Authorization Paths), SEC-05 (Project Lifecycle Enforcement), SEC-06/07 (Vendor Permissions + Approval SoD).
- `docs/architecture/PRODUCTION_RLS.md` — RLS posture in production.
- `docs/architecture/ROLE_COLUMN_ACCESS.md` — per-role column access.

## Migrations with security impact

| Migration | Scope |
|---|---|
| 258 | `orgs` view `security_invoker=true`; `GRANT SELECT ON billing_history TO authenticated` |
| 260 | 62 RLS policies pinned; duplicate indexes dropped |
| 254 | `guard_organization_plan_change()` trigger — plan changes superadmin-only |
| 197 | `kiosk_clock_out` SECURITY DEFINER RPC (member-gated clock-out) |
| 264 | `harden_intelligence_rpc_acl` — cost/labour org-admin-gated, stockout member-gated |

## RLS coverage gate

`npm run check:rls:coverage` → 158/158 tables covered. Runs in CI.

## What requires Security & Permissions review (never bypass)

- Role access changes.
- Client visibility changes.
- File access / storage bucket policy changes.
- Payment data handling.
- Audit-log policy changes.
- Any RLS or SECURITY DEFINER function change.
