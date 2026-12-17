# Module Registry — SiteTrack Pro

**Source**: `src/modules/registry.ts`, `src/plugins/catalog.ts`, `docs/planning/END_TO_END_PLAN.md` §2, migration 155 (`enabled_modules`), `src/auth/segmentConfig.ts` (`INDUSTRY_TEMPLATES`).
**Status**: Baseline captured 2026-09-18. Maintained by Documentation Agent; updated when modules are added/gated/removed.

## Module system contract

| Artifact | File | Purpose |
|---|---|---|
| Module IDs | `src/modules/types.ts` (`ModuleId`) | 11 known module ids; CHECK constraint in migration 155 |
| Registry | `src/modules/registry.ts` | `MODULES`, `moduleById`, `isModuleId`, `normalizeModules`, `INDUSTRY_TEMPLATES`, `templateModules` |
| Hook | `src/modules/useModules.ts` | `{ enabledModules, isEnabled(id), orgId }` from active org |
| Guard (UI) | `src/modules/ModuleGate.tsx` | Renders children only if module enabled |
| Guard (route) | `src/plugins/ModuleGuard.tsx` | Route-level module gate (defense-in-depth) |
| Catalog | `src/plugins/catalog.ts` | `PLUGIN_CATALOG`: 9 plugins → 24 routes, lazy factories |
| Plugin router | `src/plugins/router.tsx` | `createPluginRoutes()` — static router with per-route ModuleGuard |
| Migration | `scripts/supabase/155_enabled_modules.sql` | `organizations.enabled_modules text[]` + CHECK + GIN index |

## The 11 module ids (migration 155 CHECK + registry)

`projects` (CORE, always on), `clients`, `procurement`, `finance`, `consultancy`, `compliance`, `people`, `insights`, `site_ops`, `kiosks`, `design` — plus `crm` and `research` admitted by later migrations (161, 182).

## Industry templates (INDUSTRY_TEMPLATES)

| Segment | Modules enabled |
|---|---|
| construction | site_ops, procurement, finance, people, compliance, insights, kiosks |
| architecture | design, consultancy, finance, clients, compliance, insights |
| interior | design, consultancy, finance, procurement, clients, insights |
| consultancy | consultancy, finance, clients, insights |
| multiple | union of above per org pick (legacy 'multiple' → all four) |
| null / legacy | all modules enabled (back-compat contract) |

## Plugin catalog → routes (from src/plugins/catalog.ts)

| Plugin | Routes (lazy) |
|---|---|
| clients | `/client` |
| site_ops | `/dpr`, `/dpr/history`, `/handover` (also clients), `/measurement-book` |
| procurement | `/vendors`, `/procurement`, `/pos`, `/material-prices`, `/equipment`, `/vendor` |
| finance | `/revenue` |
| insights | `/analytics`, `/forecast` |
| consultancy | `/utilization` |
| compliance | `/compliance` |
| people | `/worklogs`, `/hierarchy` |
| kiosks | `/kiosk/labour`, `/kiosk/site`, `/kiosk/ar`, `/kiosk/snapshot` |

Note: `/rabills` (CrossRaBillsView) was added to finance plugin (commit `2febcbd`), closing the last nav→route gap.

## DetailView project tabs (moduleId mapping, tabs-config.ts)

| Tab | moduleId | projectTypes | planFeature | requires |
|---|---|---|---|---|
| overview | — | all | — | — |
| team | — | all | — | — |
| milestones | — | all | — | — |
| tasks | — | all | — | — |
| updates | — | all | — | — |
| issues | — | all | — | — |
| rfi | — | all | — | — |
| changeorders | — | all | — | — |
| estimate | — | all | — | — |
| map | — | all | — | — |
| boq | — | all | — | — |
| gantt | — | all | — | — |
| messages | — | all | — | — |
| handover | — | all | — | — |
| fieldops | site_ops | construction | — | — |
| safety | site_ops | construction | — | — |
| inspections | site_ops | construction | — | — |
| punchlist | site_ops | construction | — | — |
| drawings | design | design/interior | ffe | drawings:upload |
| ffe | design | design/interior | ffe | ffe:manage |
| phases | consultancy | consultant/design | fee_billing | phase:manage |
| time | consultancy | consultant/design | time_tracking | time:log |
| deliverables | consultancy | consultant/design | deliverables | deliverable:manage |
| reviews | consultancy | consultant/design | review_rounds | review:comment |
| utilization | consultancy | consultant/design | utilization | utilization:view |
| billing | finance | consultant/design | — | rate:manage/retainer:manage/billing:generate |
| budget | finance | all | finance | — |
| ledger | finance | all | finance | — |
| invoices | finance | all | finance | invoice:create |
| rabills | finance | all | finance | — |
| po | procurement | all | procurement | po:create |
| materials | procurement | all | procurement | material:add |
| statutory | compliance | design/interior/construction | statutory | statutory:manage |
| compliance | compliance | all | compliance | — |
| attendance | people | all | — | attendance:view |
| labour | people | all | — | — |

ModuleGate is additive to capability + plan + segment + project-type gates. Null `enabled_modules` → tab shown (back-compat).

## Module gating enforcement points

1. `buildNav()` — 4th filter: `NavItem.modules` ANY-of gate (null config → show).
2. `visibleTabs()` / `isTabVisible()` — 5th gate: `moduleEnabled(id)` predicate.
3. `DetailView.tsx` render — `<ModuleGate module={tabModuleId(activeId)}>` wraps module-owned tab content.
4. `createPluginRoutes()` — each route wrapped in `<ModuleGuard>` (defense-in-depth for direct URL access).

## Cross-references

- Migration 155 CHECK ↔ `registry.ts` MODULE_IDS ↔ `i18n` `module.*` keys: three-place consistency rule (docs/architecture/MODULES.md §3).
- `INDUSTRY_TEMPLATES` matched against register reality in v4 Phase 3.
