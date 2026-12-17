# Design System — SiteTrack Pro 2.0

**Source**: `src/index.css`, `src/components/ui/*`, `src/features/*`, Phase 4 (Batches A–Q) + Phase 5 (5A–26) records in AGENTS.md.
**Owner**: UI/UX Designer Agent (proposes) / Frontend Engineer (implements) / Tech Lead (approves).
**Status**: Baseline captured 2026-09-18.

## Design tokens (CSS variables, `--st-*` prefix)

All hardcoded `gray-*/neutral-*/slate-*/red-*/white` replaced across ~140 files (Phases 4A–Q). Zero palette classes remain under `src/` (verified by grep → 0 matches; 3 intentional `bg-white` sites: toggle thumbs, tab badge overlay).

| Group | Classes |
|---|---|
| Surface | `.bg-panel`, `.bg-elevated`, `.bg-card`, `.bg-bg-primary`, `.bg-bg-secondary`, `.bg-ink` |
| Text | `.text-fg-primary`, `.text-fg-secondary`, `.text-fg-tertiary`, `.text-cream` |
| Border | `.border-default`, `.border-stronger`, `.border-success`, `.border-warning` |
| Accent (orange) | `.bg-accent`, `.bg-accent-2`, `.bg-accent-tint`, `.text-accent`, `.text-accent-2`, `.text-accent-light` |
| Violet | `.bg-violet-tint`, `.text-violet` |
| Status | `.bg-success-tint`, `.text-success`, `.bg-warning-tint`, `.text-warning`, `.bg-error-tint`, `.text-error`, `.bg-info-tint`, `.text-info` |
| Role chips (11 families) | `.bg-{teal,cyan,rose,fuchsia,purple,yellow,blue,emerald,indigo,ink}-tint`, `.text-{teal,cyan,rose,fuchsia,purple,yellow}` |

## Component library (`src/components/ui/`)

| Component | Props / variants | Status |
|---|---|---|
| Button | variant (primary/secondary/ghost/danger/gold/dark), size, loading, disabled, leftIcon, rightIcon, fit | ✅ Phase 4G–J |
| Card | title, action, padding (none/sm/md/lg), divide | ✅ Phase 4H–K |
| Input / Select / Textarea / PasswordInput | prefix, suffix, rightIcon, fit, compact, dark, required, disabled | ✅ Phase 4H–N |
| Alert | title, variant, dismiss, action | ✅ Phase 4Q |
| Badge | tone (success/warning/error/info/neutral), size | ✅ Phase 4A |
| ProgressBar | value, aria-valuenow/min/max, ariaLabel | ✅ Phase 4O |
| StatCard | value, label, icon (IconName\|ReactNode) | ✅ Phase 4Q |
| Tabs | id, roving tabindex, aria-controls/aria-selected, disabled-skip, focus-follow | ✅ Phase 4F |
| Modal | role, ariaLabel, action, Esc-to-close, focus trap + restore, body scroll lock | ✅ Phase 4C–K |
| Dialog | size (sm/lg), variant (alertdialog on danger), confirm loading | ✅ Phase 4L–Q |
| DropdownMenu | role=menu, menuitem, aria-haspopup/expanded, Esc, arrow nav | ✅ Phase 4L |
| Tooltip | focus-within reveal | ✅ Phase 4L |
| DataTable | dense, virtualized, resizable, sticky columns, row expansion (expandedContent/onExpandedChange), maxHeight, skeletons | ✅ Phase 5F, 5I, 10, 14, 17 |
| Pager | prev/next/first/last, ←/→/Home/End keys, pageSize selector, totalPages=0 guard | ✅ Phase 5, 7, 13, 16 |
| ChartCard | height, empty, emptyMessage, emptyIcon, footer, legend, animate | ✅ Phase 5D, 9, 15 |
| Charts (dep-free) | BarChart, PieChart, LineChart, ChartLegend, formatValue | ✅ Phase 23–26 |
| EmptyState | compact, icon, title, message, action | ✅ Phase 4P |
| Skeleton | decorative flag | ✅ Phase 5A |

## Breakpoints

- `xs: 480px` (added to tailwind.config.js)
- `sm`, `md`, `lg` standard Tailwind

## Mobile / responsive

- DataTable card rows: `xs:overflow-x-auto` + `min-w-[500px]` inner + right-edge scroll-hint fade (Phase 6, 18).
- 44×44 touch targets on Pager, DataTable interactive rows, ChartCard touch legend (Phase 20–21, 19).
- Board: desktop DnD + mobile accordion with MoveControls + long-press drag feedback (Phase 5E–5K, 8).
- CalendarGrid: `isMobile` stacked list below 640px; weekend tint `text-error` (Phase 5C, 5H).

## Accessibility

- axe-core wired: `npm run test:a11y` / `test:a11y:strict` over 7 authenticated surfaces (/, /projects, /chat, /calendar, /search, /analytics, public /login).
- 7/7 surfaces zero violations after token-level contrast fixes (#767066, #C2410C, #85888F) + `.on-ink` utility + `<main>` landmark.
- Focus-visible rings, roving tabindex, aria-label/aria-controls/aria-selected on Tabs/Modal/Dialog/DataTable sort headers.

## i18n

- en / hi / te in `src/i18n/`.
- Deep-key parity enforced by `tests/i18n/i18n.test.ts` (25 tests).
- Flat `module.*` + `research.*` + `crm.*` + `auth.*` namespaces added per feature.

## Cross-references

- `docs/product-os/MODULE_REGISTRY.md` — moduleId → i18n `module.*` key consistency (three-place rule: migration 155 CHECK ↔ registry.ts ↔ i18n).
- Phase 4 records live in AGENTS.md "Option 4 — Frontend Redesign" section.
