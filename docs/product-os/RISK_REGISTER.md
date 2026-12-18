# Risk Register — SiteTrack Pro 2.0

**Owner**: QA Lead + Security & Permissions Agent (maintains) / Product Owner (accepts residual).
**Status**: Baseline captured 2026-09-18.
**Format**: \| ID \| Risk \| Likelihood \| Impact \| Mitigation \| Owner \| Status \|

## Active risks

| ID | Risk | Likelihood | Impact | Mitigation | Owner | Status |
|---|---|---|---|---|---|---|
| R-001 | Live `CASHFREE_*` secrets + `cashfree-plan-link`/`cashfree-webhook` EF deployments still on Supabase project | Medium | Medium (dormant rail, attack surface) | Re-verify `SUPABASE_ACCESS_TOKEN`; `supabase functions delete ...` + Management-API secret unset | DevOps/Release | Closed (live probe: zero CASHFREE_* secrets, zero cashfree EFs deployed) |
| R-002 | `main` tree (`fe16543`) ≠ `prod` tree (`ab31ea6`) divergence | Medium | High (deploy confusion, lost work) | Reconcile via sync merge; verify tree equality before PR | Team Lead | Open |
| R-003 | WhatsApp/Twilio/push delivery blocked (no provider secrets) | High | Low (B4 partial; email LIVE) | Defer; EF + `whatsapp_client.ts` shells ready; record as deferred in backlog | Founder | Deferred |
| R-004 | Mobile `.aab` not produced (needs Android Studio + Play Console) | High | Medium (STP-030 incomplete) | Defer; PWA + Capacitor shell complete; web untouched | Founder | Deferred |
| R-005 | White-label subdomains DNS not set (wildcard CNAME missing) | High | Medium (B6 blocked) | Defer; code complete (mig 199); founder adds CNAME at registrar | Founder | Deferred |
| R-006 | Cloudflare cutover not executed (branches exist, unmerged) | Medium | High (target architecture incomplete) | Founder cutover approval; validate Worker/D1/React behavior | DevOps/Release | Open |
| R-007 | `database.types.ts` drift vs live schema | Low | Medium (typecheck false-negatives) | `npm run db:types -- --check` gate in CI; regenerate per session | Backend Engineer | Mitigated |
| R-008 | RBAC V2 server-side enforcement not wired outside RLS | Low | Medium | Client fail-closed; RLS remains enforce gate; document residual in SEC-04/05 | Security | Accepted |
| R-009 | esbuild moderate vulnerability (Vite dev dep) | Low | Low (dev-server only) | Accepted; fix requires Vite 5→8 breaking change | DevOps | Accepted |

## Accepted risks (documented)

| ID | Risk | Rationale |
|---|---|---|
| R-008 | RBAC V2 server gap | RLS + client fail-closed covers today; revisit if server RBAC V2 ships outside RLS |
| R-009 | esbuild vuln | Dev-only, no production impact; breaking Vite upgrade not justified |
| SEC-04 by-design residuals (A–E) | Documented in SECURITY_POLICY.md | Deliberate trade-offs with server RLS unaffected |

## Risk review cadence

- Reviewed at each Phase Close.
- New risks added when discovered (QA/Test Agent or Security & Permissions Agent).
- Likelihood/Impact: Low / Medium / High.
- Status: Open / Mitigated / Accepted / Deferred / Closed.
