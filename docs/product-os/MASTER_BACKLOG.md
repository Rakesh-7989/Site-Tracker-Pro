# Master Backlog — SiteTrack Pro 2.0

**Source**: `docs/planning/BACKLOG.md`, `docs/planning/PENDING_WORK_END_TO_END_PLAN.md`, `docs/planning/END_TO_END_PLAN.md` §4.6, `.agents/sitetrack-pro/work-board.md` (stale, last updated 2026-08-06), CURRENT_STATE open items.
**Owner**: Product Manager Agent (maintains) / Product Owner (prioritizes).
**Cadence**: Updated at each Phase Close; items move Backlog → Triaged → Ready → In Build → Done.

## Format

| ID | Title | Workstream | Priority | Status | Owner (agent) | Founder decision needed? | Est. |
|---|---|---|---|---|---|---|---|

## P0 — Live / safety items (do first)

| ID | Title | Workstream | Priority | Status | Owner | Founder decision? | Est. |
|---|---|---|---|---|---|---|---|
| BL-001 | Delete live `CASHFREE_*` secrets + `cashfree-plan-link`/`cashfree-webhook` EF deployments | STP-024 | P0 | open | DevOps/Release | Yes (credentials change) | Small |
| BL-002 | Reconcile `main` tree (`fe16543`) vs `prod` tree (`ab31ea6`) divergence | STP-001 | P0 | open | Team Lead | No | Medium |
| BL-003 | Re-verify `SUPABASE_ACCESS_TOKEN`, then clean up live Cashfree EFs/secrets | STP-024 | P0 | open | Backend Engineer | Yes | Small |

## P1 — Customer-facing completion

| ID | Title | Workstream | Priority | Status | Owner | Founder decision? | Est. |
|---|---|---|---|---|---|---|---|
| BL-004 | Phase A email visual confirm in Gmail (`boyapatirakesh7777@gmail.com`) | STP-027 | P1 | open | QA/Test | Yes (user confirms receipt) | Small |
| BL-005 | Add `*.sitetrackpro.in` wildcard CNAME → `cname.vercel-dns.com` at registrar | STP-031 / B6 | P1 | open | Founder (DNS only) | Yes (DNS/credentials) | Small |
| BL-006 | TrackingCAA record `0 issue "amazon.com"` for `links1.resend-dns.com` | STP-027 | P1 | open | Founder (DNS only) | Yes | Small |
| BL-007 | DWG/SKP preview completion (CAD preview currently DXF-only) | STP-025 / B5 | P1 | open | Frontend Engineer | No | Medium |
| BL-008 | WhatsApp delivery (Meta phone ID + permanent token) | STP-027 / B4 | P1 | open | Founder (keys) | Yes (provider account) | Medium |
| BL-009 | Twilio / push provider keys | STP-027 / B4 | P1 | open | Founder (keys) | Yes | Medium |
| BL-010 | AI provider keys (floor-plan suggestions, auto change detection, voice comments) | STP-029 | P1 | open | Founder (keys) | Yes | Medium |

## P2 — Mobile & release readiness

| ID | Title | Workstream | Priority | Status | Owner | Founder decision? | Est. |
|---|---|---|---|---|---|---|---|
| BL-011 | Signed Android `.aab` via Android Studio + Play internal testing | STP-030 | P2 | open | Founder + DevOps | Yes (Play Console, signing) | Large |
| BL-012 | Restore drill (scratch Supabase project, pg_dump 17 binary) | STP-033 | P2 | deferred | DevOps/Release | Yes | Medium |
| BL-013 | Sentry DSN on Vercel | STP-034 | P2 | open | DevOps/Release | Yes (DSN value) | Small |
| BL-014 | UptimeRobot monitor | STP-034 | P2 | open | DevOps/Release | Yes | Small |

## P3 — Growth / differentiation (research-backed)

| ID | Title | Workstream | Priority | Status | Owner | Founder decision? | Est. |
|---|---|---|---|---|---|---|---|
| BL-015 | White-label subdomains live (code complete, DNS-blocked) | STP-031 / B6 | P2 | open | Frontend + Founder (DNS) | Yes | Medium |
| BL-016 | Native mobile app features (camera/GPS/share already wired; needs `.aab`) | STP-030 | P2 | open | Frontend | No | Medium |
| BL-017 | AI features: risk scoring refinement, smart summaries | STP-029 | P3 | open | Data/AI Insights | No | Large |

## Deferred / blocked (recorded for traceability)

| ID | Title | Why blocked | Unblocker |
|---|---|---|---|
| BL-D1 | WhatsApp/Twilio/push real delivery | No `WHATSAPP_PERMANENT_TOKEN`/`TWILIO_*`/`PUSH_RELAY_URL` secrets | Founder provides provider accounts |
| BL-D2 | Mobile `.aab` | Needs Android Studio + founder Play Console | Founder machine setup |
| BL-D3 | White-label subdomains DNS | Wildcard CNAME not at registrar | Founder adds CNAME |
| BL-D4 | Restore drill | Deferred until real customer data exists | Founder decision |

## Backlog hygiene rules

- No item stays "open" longer than one session cycle (per bugs.md lifecycle).
- Every new request goes into this backlog first; Team Lead triages and assigns.
- Founder decisions required are escalated, not guessed.
- Completed items move to `docs/product-os/WORK_LOG.md` with commit evidence.
