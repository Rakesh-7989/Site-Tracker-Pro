# Testing Standards — SiteTrack Pro 2.0

**Source**: `docs/qa/QA_PLAYBOOK.md`, `docs/qa/TESTING_STRATEGY.md`, `docs/qa/TESTING_MASTER_PLAN.md`, `docs/qa/QUALITY.md`, `docs/planning/AGENTIC_SDLC.md` §3 Gate Suite, CURRENT_STATE.md.
**Owner**: QA/Test Agent (writes + runs) / QA Lead (certifies release).
**Status**: Baseline captured 2026-09-18.

## Gate suite (definition of done per sub-task / phase)

Run from project root; **all must pass** before commit / phase-close:

| # | Command | Pass criterion |
|---|---|---|
| 1 | `npx tsc --noEmit` | 0 errors |
| 2 | `npx eslint . --max-warnings=0` | 0 errors (1 pre-existing coverage warning allowed) |
| 3 | `npx vitest run` | all tests green |
| 4 | `node scripts/ci/smoke.mjs` | full check count green |
| 5 | `npm run build` | clean build |
| 6 | `npx playwright test --config=playwright.mock.config.ts` | e2e-mock green (when applicable) |

Combined: `npm run test` = lint → typecheck → build → smoke → unit.

## Test layers

| Layer | Tool | Scope | Location |
|---|---|---|---|
| Unit | Vitest | Pure lib + query-layer mappers + RBAC matrices | `tests/lib/*`, `tests/app/*`, `tests/auth/*`, `tests/components/*`, `tests/i18n/*` |
| Integration | Vitest + harnesses | RLS against live DB (rolled-back tx, SAVEPOINTs) | `scripts/tests/test-*.mjs` (`npm run test:rls:*`) |
| E2E (mocked roles) | Playwright (`playwright.mock.config.ts`) | Real router + shell, mocked session, role-access | `e2e-mock/` |
| E2E (live) | Playwright (`playwright.config.ts`) | Live prod with credentials | `e2e/` (CI-gated, not in standard suite) |
| A11y | axe-core + Playwright | 7 authenticated surfaces | `playwright.a11y.config.ts` |
| UX audit | Playwright (`playwright.ux.config.ts`) | 3 viewports × routes × roles | `e2e-mock/ux-audit.spec.ts` |

## RLS harness conventions (live DB)

- Rolled-back transaction; `SET LOCAL ROLE authenticated` + JWT claims.
- Per-assertion SAVEPOINTs (RLS errors abort the tx otherwise).
- `session_replication_role='replica'` disables ordinary triggers — reset to `'origin'` before behavior tests.
- Fixtures seeded as owner BEFORE switching to authenticated.
- `ctid` row keys for assertion targeting.
- Denial on UPDATE/DELETE is silent row-filter (rowCount 0), not exception — assert on row effects.

## Coverage

- `@vitest/coverage-v8` + `npm run test:unit:coverage`.
- Scope = logic layers (`src/app`, `src/auth`, `src/lib`, `src/modules`, `src/plugins`).
- Thresholds: lines 50 / stmts 48 / funcs 50 / branches 38 (just under baseline 53.65/50.68/52.41/41.07).
- CI job `coverage` uploads html/json-summary artifact; fails on any drop.

## Nightly regression

- `.github/workflows/nightly.yml`: cron 02:30 UTC + `workflow_dispatch`.
- lint → typecheck → build → smoke → unit → e2e-mock → live uptime probe (`npm run uptime`).
- Artifacts uploaded; failure = red check on prod.

## Bug lifecycle (`.agents/sitetrack-pro/bugs.md`)

```
open → triaged → in_fix → in_verify → verified-closed
```
- `open`: reported, regression test may/may not exist.
- `triaged`: Team Lead validated severity + layer + assigned agent.
- `in_fix`: specialist actively fixing.
- `in_verify`: QA re-runs regression test.
- `verified-closed`: regression test passes + smoke passes.
- Team Lead reads `bugs.md` at session start and triages all `open` entries.
- Regression test at `tests/bugs/B-XXX.test.js`: FAILs on unfixed code, PASSes after fix.

## Current counts (2026-09-18 baseline)

- vitest: baseline ~177+ files / 2000+ tests (grown across phases; last recorded 177 files/2079 tests in Phase 24, then 2090 in Phase 25, 2097 in Phase 26).
- smoke: 322 checks (Phase 26), grown from 309 (Phase 4F) via added markers.
- e2e-mock: 11/11.
- Active bugs: none (bugs.md clean).

## What QA must NOT do

- Certify release quality without human sign-off.
- Fabricate test results.
