# Founder Preferences — SiteTrack Pro 2.0

**Captured from**: AGENTS.md session records, END_TO_END_PLAN.md, operating-model prompt (Option B), working-tree conventions.
**Owner**: Founder Rakesh.
**Maintained by**: Documentation Agent (updated after each founder decision).

## Operating model (Option B — Semi-Autonomous)

| Authority | Who decides |
|---|---|
| Existing codebase audit | Dot (independent) |
| Competitor research | Dot (independent) |
| Bug identification | Dot (independent) |
| Feature gap analysis | Dot (independent) |
| UI/UX redesign | Dot (independent) |
| Product requirements | Dot (independent) |
| Sprint planning | Dot (independent) |
| GitHub issue creation | Dot (independent) |
| Development branch creation | Dot (independent) |
| Code implementation | Dot (independent) |
| Automated testing | Dot (independent) |
| Pull request creation | Dot (independent) |
| Code review | Dot (independent) |
| Pull request **merge** | Founder approval required |
| Production **deployment** | Founder approval required |
| Destructive DB migrations | Founder approval required |
| Major architecture changes | Founder approval required |
| Paid subscriptions | Founder approval required |

## Communication style

- "spashtam ga cheppali" — say clearly what is changing, why, and how it will be checked.
- Simple English + familiar Indian construction terms; Telugu transliteration sparingly ("avasaram", "sare", "pending undi", "complete ayyindi").
- Daily report template: modules audited, issues identified/resolved, tests passed, PRs ready, production changes, founder decisions required, next module.
- Do NOT ask routine implementation questions resolvable from repo/docs/research/standards. Escalate only: critical blockers, missing permissions, business decisions, security risks, significant architecture, costs, merge/deploy approvals.

## Technical preferences

- Zero-cost-first and local-first wherever practical.
- Previously selected Cloudflare-native target architecture (subject to validation).
- Centralized RBAC V2; strong tenant isolation; secure authentication.
- Mobile-first responsive design; accessible interfaces (axe-core a11y).
- Reusable components; consistent design system (`--st-*` semantic tokens).
- Automated validation; backward compatibility; safe migrations; rollback readiness.
- No hardcoded credentials; no fabricated test results.
- Keep changes small, reviewable, one phase / one sub-task at a time.

## Payment rail

- **Razorpay is the only live payment rail.** Cashfree fully removed (migration 267, EFs deleted, docs updated). `CASHFREE_*` secrets still pending live cleanup (blocked on `SUPABASE_ACCESS_TOKEN`).

## Known founder actions pending (standing backlog)

1. Visually confirm Phase A emails in Gmail (`boyapatirakesh7777@gmail.com`) — system-side `delivered`/`opened` confirmed.
2. DXF visual test in Drawings (bulges, linetypes, lineweights, POINT, BLOCK).
3. Add `*.sitetrackpro.in` wildcard CNAME → `cname.vercel-dns.com` at registrar (B6 white-label subdomains).
4. TrackingCAA record `0 issue "amazon.com"` for `links1.resend-dns.com` (optional).
5. WhatsApp (Meta phone ID + permanent token), Twilio, push provider keys.
6. Mobile `.aab` via Android Studio.
7. AI provider keys.
8. Restore drill / Sentry DSN / UptimeRobot (non-agent items).

## Repo conventions observed

- Migrations live in `scripts/supabase/<NNNN>_name.sql`; applied via `npm run db:apply`.
- Edge functions live in `supabase/functions/<name>/index.ts`; deployed via `deploy-edge-functions.mjs`.
- Tests: `tests/app/*.test.ts` (query layer), `tests/components/*.test.tsx` (UI), `tests/lib/*.test.ts` (pure lib).
- Smoke checks: `scripts/ci/smoke.mjs` (app-source scan + markers).
- Branch rule: commit on `prod` → push `origin prod` (auto Vercel deploy) → verify live 200 → fast-forward merge `prod` → `main` → push `origin main`.
- Work committed per completed sub-task; never pushed live without release step.
