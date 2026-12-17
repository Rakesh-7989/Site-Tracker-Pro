# Release Policy — SiteTrack Pro 2.0

**Source**: `docs/planning/AGENTIC_SDLC.md` §3 (Release step), `docs/workflows/WORKFLOW.md` §9 (Release), founder Option B authority table, CURRENT_STATE.md branch rule.
**Owner**: DevOps/Release Agent (prepares) / Founder (approves production deployment + merge).
**Status**: Baseline captured 2026-09-18.

## Release authority (founder-retained)

| Action | Authority |
|---|---|
| PR merge | Founder approval required |
| Production deployment | Founder approval required |
| Destructive DB migrations | Founder approval required |
| PR creation | Dot (independent) |
| Code implementation / testing / review | Dot (independent) |

**Never independently**: merge PRs, deploy to production, delete production data, execute destructive migrations, change production credentials/security policies, purchase subscriptions, make major architecture changes, remove important existing capabilities.

## Branch rule (canonical)

1. Commit work on `prod` (checkpoint commit per completed sub-task).
2. Push `origin prod` → auto Vercel production deploy.
3. Verify live 200 on `https://www.sitetrackpro.in`.
4. Fast-forward merge `prod` → `main` → push `origin main`.

> Note: GitHub production deploys happen via Vercel's GitHub integration on `prod` pushes. The `.github/workflows/deploy.yml` `deploy` job (`head_branch == prod`) has historically created preview deployments only; the production alias follows `prod` pushes.

## Pre-release checklist (DevOps/Release Agent prepares)

- [ ] Gate suite green (tsc, eslint, vitest, smoke, build, e2e-mock).
- [ ] Migrations reviewed; non-destructive unless founder approved destructive.
- [ ] `npm run db:apply` — only documented benign drifts fail.
- [ ] `npm run check:columns` — no drift (or SKIPs cleanly if `SUPABASE_DB_URL` absent).
- [ ] `npm run check:definer -- --strict` — 0 unpinned app functions.
- [ ] `npm run check:rls:coverage` — 158/158.
- [ ] Live probe: `https://www.sitetrackpro.in` returns 200; prod-smoke 3/3.
- [ ] No active bugs in `.agents/sitetrack-pro/bugs.md`.
- [ ] Working tree clean; checkpoint commit message describes scope.
- [ ] Founder sign-off recorded (merge + deploy approvals).

## Rollback readiness

- Every migration additive where possible; destructive migrations require founder approval + a rollback plan documented in the PR.
- `supabase` project linked (`.supabase/.temp/*`: project-ref, pooler-url, versions).
- Vercel production deployments reversible via Vercel dashboard rollback.

## CI workflows

| Workflow | Trigger | Jobs |
|---|---|---|
| `.github/workflows/ci.yml` | push/PR to main/prod | lint → typecheck → build → smoke → unit + coverage |
| `.github/workflows/deploy.yml` | push to prod | preview deploy + prod-smoke (production alias via Vercel GitHub integration) |
| `.github/workflows/nightly.yml` | cron 02:30 UTC + dispatch | lint → typecheck → build → smoke → unit → e2e-mock → live uptime |

## Stray-artifact guard

CI `test` job fails if any temp runner or output dump is committed (`migration_status.txt`, `test-output.txt`, `e2eout.txt`, `error.txt`, `tmp.txt`, `tsout*.txt`, `apply-*/probe-*/verify-*` runners). Temp runners must stay out of commits (main `apply-migrations.mjs` + ledger handle all migrations).

## Post-release

- Verify live 200 + prod-smoke 3/3.
- Record release note + commit SHA in `WORK_LOG.md`.
- Update `docs/product-os/CURRENT_STATE.md` (git trees, live status).
- Fast-forward `prod` → `main` after live verification.
