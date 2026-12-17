# Decision Log — SiteTrack Pro 2.0

**Source**: dated decisions from AGENTS.md session records, END_TO_END_PLAN.md, architecture docs, founder Option B prompt.
**Owner**: Documentation Agent (records) / Product Owner + Tech Lead (approve).
**Format**: \| Date \| Decision \| Owner \| Reason \| Impact \|
**Rule**: Decisions affecting role access, invoices, GST/TDS, labour, safety, client visibility, or deployment require owner approval — never silent.

## 2026-09-18

| Date | Decision | Owner | Reason | Impact |
|---|---|---|---|---|
| 2026-09-18 | Adopt Option B — Semi-Autonomous AI Development; Dot = AI Product Director & Engineering Coordinator; Rakesh = Founder & Final Decision Maker | Founder Rakesh | Founder wants Dot to independently audit, plan, build, review, create PRs; founder retains merge/deploy/destructive-migration authority | Dot operates with defined independent vs. approval-gated activities (see AGENT_PERMISSIONS.md) |
| 2026-09-18 | Remove Cashfree entirely; Razorpay is the only live payment rail | Founder Rakesh (Telugu mandate) | "Cashfree full ga remove chesi 100% Razorpay cheyali" | Migration 267 applied live; Cashfree EFs + lib + tests + docs deleted; `.env.example` CASHFREE_* removed. Live CASHFREE_* secrets + EF deployments still pending cleanup (blocked on SUPABASE_ACCESS_TOKEN). |
| 2026-09-18 | Create `docs/product-os/` centralized intelligence system | Dot | Founder requires persistent project knowledge so any coding agent follows same instructions | 17 files created this session |

## 2026-09-11 (recorded for traceability)

| Date | Decision | Owner | Reason | Impact |
|---|---|---|---|---|
| 2026-09-11 | Paid-plans frontend shipped to prod (PR #67 → squash `ecb6c5e`) | Founder + DevOps | basic/pro/business pay & activate | `PayUpgradeCard`, `mintPlanPaymentLink` → `razorpay-plan-link`, `payVerifying` timer; smoke 477 |
| 2026-09-11 | Skip React Query adoption (Phase 4) | Dot | Manual `useState`+`useEffect`+`getClient()` pattern is uniform + fully functional across 40+ query files | No new dependency; consistent query layer |

## 2026-09-10 (recorded)

| Date | Decision | Owner | Reason | Impact |
|---|---|---|---|---|
| 2026-09-10 | Lifecycle emails live over Resend; `SITETRACK_LIFECYCLE_LIVE=true` | Founder | Fix null-recipient bug (`order=created_at.asc` → `order=accepted_at.asc`) | 2 real Resend sends delivered/opened; all 7 templates implemented |
| 2026-09-10 | Security hardening + performance pass (mig 258/260) | Dot | Close P0 cross-tenant leak (`orgs` view `security_invoker=true`); pin 62 RLS policies | Applied live; committed on main |

## 2026-09-02 (recorded)

| Date | Decision | Owner | Reason | Impact |
|---|---|---|---|---|
| 2026-09-02 | Razorpay one-off invoice payment links (PR #44 → `2317192`) | Founder | Enable invoice pay via Razorpay hosted link | Migration 253 + EFs + frontend; live prod 200 |
| 2026-09-02 | Phase A email DNS + Resend + GoTrue SMTP verified live | Dot | `sitetrackpro.in` fully wired | API send `hello@sitetrackpro.in` → `boyapatirakesh7777@gmail.com` delivered (`29bbf5e8…`); founder visual confirm pending |

## 2026-08-26 (recorded)

| Date | Decision | Owner | Reason | Impact |
|---|---|---|---|---|
| 2026-08-26 | V2 greenfield shell removed from production; single clean sitetrackpro.in | Founder ("url lo only sitetrackpro.in undali") | Avoid /v2/ path fragmentation | `v2/` deleted; build chain restored to plain `vite build`; PR #27 squash `5c14146` |

## Pending decisions (awaiting founder)

| Date | Decision needed | Owner | Reason |
|---|---|---|---|
| — | Merge/push pending Cashfree removal (mig 267 + EF cleanup) | Founder | Production deployment approval |
| — | Add `*.sitetrackpro.in` wildcard CNAME → Vercel | Founder (DNS) | B6 white-label subdomains live |
| — | TrackingCAA `0 issue "amazon.com"` for `links1.resend-dns.com` | Founder (DNS) | Optional Resend tracking-cert |
| — | WhatsApp (Meta phone ID + permanent token), Twilio, push keys | Founder (credentials) | B4 notification delivery completion |
| — | Mobile `.aab` via Android Studio + Play Console | Founder | STP-030 mobile release |
| — | AI provider keys | Founder | STP-029 AI features |
| — | Cloudflare cutover (D1 + Workers) | Founder | STP-031 migration approval |
| — | Restore drill, Sentry DSN, UptimeRobot | Founder | Non-agent ops items |

## How decisions are recorded

- Every approved scope change, architecture decision, role/permission change, and release decision is added here dated.
- The Team Lead Agent references this log before starting work to avoid reversing past decisions.
