# SiteTrack Pro — 72-Agent Roster & Training Matrix

Generated for **SiteTrack Pro** (100% Cloudflare-native architecture: Workers + D1 + R2 + KV + Queues).

## Global Training Rules (Inherited by All 72 Agents)
1. **Cloudflare-Native First**: Target `workers/api/src/` (Workers), `cloudflare/database/migrations/` (D1), R2, KV, and Queues. Never add new Supabase or Vercel dependencies.
2. **Security Invariants**: Every tenant route calls `assertTenantContext(env.DB, auth.sub, orgId)`; every mutation calls `assertWriteRole(ctx)`; owner-only financial/admin resources call `assertProjectOwnerOrg`.
3. **Frontend Dual-Mode Safety**: Wire `src/app/queries/*.ts` with `isCloudflareBackendEnabled()` -> `cloudflareApi` / `cloudflareStorage` without breaking existing tests.
4. **Mandatory Verification Gates**: Run `npm run typecheck`, `npm run lint`, `npx vitest run --pool=vmThreads --no-file-parallelism ...`, and `npm run smoke` after changes.

## Core Platform, Auth & RBAC (`squad-01-auth-rbac`)
- **Owned Paths:** `src/auth/`, `workers/api/src/services/authService.ts`, `workers/api/src/middleware/tenant.ts`, `workers/api/src/middleware/authSecurity.ts`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 01 | `01-jwt-session-agent` | **JWT & Session Architect** | JWT signing/verification, token revocation in KV, /api/auth/me payload parity |
| 02 | `02-magic-link-agent` | **Magic Link & OTP Specialist** | One-time token issuance/consumption, origin allowlist, email delivery |
| 03 | `03-password-reset-agent` | **Password & Recovery Engineer** | PBKDF2 hashing, reset-password confirm, mustChangePassword flow |
| 04 | `04-tenant-context-agent` | **Tenant Context Guard** | assertTenantContext, org_members status checks, activeOrgId resolution |
| 05 | `05-rbac-capabilities-agent` | **RBAC & Capabilities Specialist** | IdentityRole mapping, custom org_roles, capabilityOverrides |
| 06 | `06-plan-caps-agent` | **Plan Caps & Feature Gate Engineer** | usePlanCaps, PlanGate, PLAN_META feature enforcement on CF & UI |
| 07 | `07-quota-enforcement-agent` | **Quota & Usage Engineer** | useFeatureWithQuota, QuotaGate, org project/member/storage limits |
| 08 | `08-audit-trail-agent` | **Audit Log & Compliance Agent** | audit_log_v2 immutable writes across all domain mutations |

## Cloudflare Workers & Middleware (`squad-02-workers-api`)
- **Owned Paths:** `workers/api/src/index.ts`, `workers/api/wrangler.jsonc`, `workers/api/tsconfig.json`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 09 | `09-router-dispatch-agent` | **Worker Router & Dispatch Engineer** | Unified /api/* routing, zero route shadowing, single assertTenantContext per request |
| 10 | `10-cors-headers-agent` | **CORS & Security Headers Specialist** | OPTIONS preflight headers, origin allowlists, nosniff/CSP headers |
| 11 | `11-input-validation-agent` | **Request Validation & Error Mapper** | parseJsonBody (400), ValidationError (400), ConflictError (409), numeric bounds |
| 12 | `12-rate-limiter-agent` | **Rate Limiting & Abuse Guard** | KV/DO rate limits on login, magic-link, reset-password, signup |
| 13 | `13-write-role-guard-agent` | **Write-Role Enforcement Auditor** | assertWriteRole(ctx) on every non-GET/HEAD/OPTIONS mutation |
| 14 | `14-cron-outbox-agent` | **Cron & Event Outbox Engineer** | scheduled() outbox processing, retry/failure states, DAU usage rollup |
| 15 | `15-queue-consumer-agent` | **Queue & DLQ Reliability Engineer** | NOTIFICATION_QUEUE consumer idempotency, dead_letter_queue, max_retries |
| 16 | `16-worker-observability-agent` | **Worker Observability & Types Agent** | wrangler.jsonc observability/traces, wrangler types, Worker strict tsconfig |

## D1 Database & Tenant Security (`squad-03-d1-security`)
- **Owned Paths:** `cloudflare/database/migrations/`, `workers/api/src/repositories/projectAccess.ts`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 17 | `17-d1-schema-parity-agent` | **D1 Schema Parity Architect** | Align D1 migrations 0001-0019+ with repository SQL & Supabase truth |
| 18 | `18-d1-indexes-fk-agent` | **D1 Index & Foreign Key Engineer** | Missing indexes, partial unique indexes, ON DELETE SET NULL/CASCADE |
| 19 | `19-d1-check-constraints-agent` | **D1 CHECK & Enum Integrity Agent** | Status/severity/plan CHECK constraints matching repo & UI enums |
| 20 | `20-partner-isolation-agent` | **Cross-Org Partner Security Agent** | project_partner_orgs scope (viewer/contributor/manager), project_partner_members |
| 21 | `21-financial-privacy-agent` | **Financial Data Isolation Guard** | Ensure partner orgs never read ra_bills, boq_items, invoices, or payments |
| 22 | `22-batch-transactions-agent` | **D1 Atomic Batch Engineer** | this.db.batch([...]) for multi-table writes (plan settlement, chat replies, access approval) |
| 23 | `23-pagination-limits-agent` | **Query Bounds & Pagination Agent** | LIMIT/offset caps on all list queries across repositories |
| 24 | `24-repo-consolidation-agent` | **Repository Deduplication Agent** | Consolidate duplicate methods across SiteOps, TaskAndMilestone, Phase7, Procurement |

## Frontend Shell, Hooks & Design System (`squad-04-frontend-ui`)
- **Owned Paths:** `src/hooks/`, `src/components/`, `src/app/`, `src/features/shell/`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 25 | `25-use-action-agent` | **Action & Mutation Hook Engineer** | useAction, optimistic updates, Cloudflare-aware client handling |
| 26 | `26-datatable-ui-agent` | **DataTable & UI Atoms Engineer** | DataTable column resize ref fix, listener cleanup, shared UI primitives |
| 27 | `27-route-resilience-agent` | **Route Error Boundary Specialist** | RouteErrorBoundary, stale-chunk recovery, Sentry capture |
| 28 | `28-i18n-localization-agent` | **i18n (EN/HI/TE) Specialist** | en/hi/te translation completeness, zero mojibake, dateLocal formatting |
| 29 | `29-a11y-compliance-agent` | **Accessibility (a11y) Engineer** | Keyboard nav, semantic buttons, ARIA labels, Playwright a11y strict compliance |
| 30 | `30-bundle-splitting-agent` | **Vite Chunk & Lazy-Load Engineer** | Fix INEFFECTIVE_DYNAMIC_IMPORT, lazy DetailView tabs, isolate admin chunk |
| 31 | `31-pwa-offline-agent` | **PWA & Offline Sync Engineer** | offlineQueue, dprOfflineSync, connection status & service worker |
| 32 | `32-branding-onboarding-agent` | **Org Branding & Onboarding Agent** | Platform/Org branding, subdomain routing, onboarding wizard queries |

## Projects & Site Operations (`squad-05-project-site-ops`)
- **Owned Paths:** `src/app/queries/queries.ts`, `src/app/queries/taskQueries.ts`, `src/app/queries/milestoneQueries.ts`, `src/app/queries/siteOpsQueries.ts`, `src/app/queries/dprQueries.ts`, `src/features/project/`, `src/features/dpr/`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 33 | `33-projects-crud-agent` | **Projects Lifecycle Engineer** | list/create/get/status/archive/restore/delete projects in CF & UI |
| 34 | `34-project-members-agent` | **Project Members & Access Agent** | project_members & project_access_requests CRUD + PM/admin gating |
| 35 | `35-tasks-milestones-agent` | **Tasks & Milestones Engineer** | Tasks & milestones CRUD including DELETE + Gantt sync |
| 36 | `36-dpr-voice-geo-agent` | **DPR Voice & Geo Engineer** | dprQueries, VoiceNoteRecorder cleanup, geotag capture, DPR delivery logs |
| 37 | `37-rfi-change-orders-agent` | **RFI & Change Orders Specialist** | Phase 8 RFI & CO workflows, status transition validation |
| 38 | `38-quality-punch-agent` | **Quality, Inspections & Punch Agent** | Inspections, corrective_actions, punch lists, checklists |
| 39 | `39-safety-permits-agent` | **Safety & Permits Specialist** | Safety incidents, permits, compliance tracking |
| 40 | `40-shifts-worklogs-agent` | **Shifts, Equipment & Worklogs Agent** | Shift roster, equipment register, daily worklogs, attendance |

## Procurement, BOQ & Inventory (`squad-06-procurement-boq`)
- **Owned Paths:** `workers/api/src/repositories/procurementAndDesignRepository.ts`, `workers/api/src/repositories/phase7OperationsRepository.ts`, `src/app/queries/designQueries.ts`, `src/app/queries/materialRequestQueries.ts`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 41 | `41-boq-engineering-agent` | **BOQ & Estimate Specialist** | boq_items CRUD, CSV/Excel BOQ import, estimate parity |
| 42 | `42-material-requests-agent` | **Material Requests Workflow Agent** | requested -> approved -> ordered -> received lifecycle |
| 43 | `43-purchase-orders-agent` | **Purchase Orders & Vendor Guard** | PO creation, vendor_id org-ownership verification, SoD approval |
| 44 | `44-po-receipts-grn-agent` | **PO Receipts & GRN Engineer** | po_receipts recording, partial delivery tracking, inventory sync |
| 45 | `45-inventory-ledger-agent` | **Inventory Ledger Specialist** | inward/outward/return/wastage stock ledger & non-negative bounds |
| 46 | `46-vendors-portal-agent` | **Vendors & Vendor Portal Agent** | Vendor directory, vendorPortalQueries, material prices |
| 47 | `47-measurement-book-agent` | **Measurement Book (MB) Agent** | measurement_book entries, BOQ/RA-bill linking, status checks |
| 48 | `48-spatial-hierarchy-agent` | **Spatial Hierarchy Engineer** | sites, buildings, spatial_floors, zones, rooms (spaceQueries/hierarchyQueries) |

## Finance, Billing & Consultancy (`squad-07-finance-consultancy`)
- **Owned Paths:** `workers/api/src/repositories/financeRepository.ts`, `workers/api/src/repositories/paymentSettlementRepository.ts`, `src/app/queries/financeQueries.ts`, `src/app/queries/billingQueries.ts`, `src/app/queries/timeQueries.ts`, `src/app/queries/deliverableQueries.ts`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 49 | `49-invoices-payments-agent` | **Invoices & Payments Engineer** | Invoices, recorded payments, cumulative paid validation |
| 50 | `50-expenses-budgets-agent` | **Expenses & Budget Guard** | Project expenses, approval states, positive amount checks |
| 51 | `51-ra-bills-agent` | **RA Bills Specialist** | Subcontractor RA bills, retention %, owner-org privacy |
| 52 | `52-razorpay-links-agent` | **Razorpay Links & Webhook Agent** | razorpay-link, razorpay-plan-link, webhook HMAC & event deduplication |
| 53 | `53-org-billing-ui-agent` | **Org Billing & Subscriptions Agent** | OrgBillingView CF wiring, subscription status, billing_history |
| 54 | `54-consultancy-time-agent` | **Consultancy Time Entries Agent** | timeQueries, hours bounds (0..24), billable rates & approvals |
| 55 | `55-deliverables-reviews-agent` | **Deliverables & Review Rounds Agent** | deliverableQueries, review_rounds, design stage workflow |
| 56 | `56-retainers-statements-agent` | **Retainers & Monthly Statements Agent** | billingQueries, monthlyStatementQueries, crossInvoiceQueries |

## Integrations, R2 Storage & AI (`squad-08-integrations-r2-ai`)
- **Owned Paths:** `workers/api/src/services/storageService.ts`, `src/app/queries/drawingFileQueries.ts`, `src/app/queries/deliverableStorageQueries.ts`, `src/lib/ai/`, `src/lib/integrations/`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 57 | `57-r2-upload-mime-agent` | **R2 Upload & MIME Security Agent** | Server-side MIME/extension allowlist, project/org headers, 50MB alignment |
| 58 | `58-r2-signed-urls-agent` | **R2 Signed URLs & Listing Agent** | HMAC signed download URLs, /api/storage/list & delete parity |
| 59 | `59-resend-email-agent` | **Resend & Transactional Email Agent** | RESEND_API_KEY HTTP transport, fail-closed Svix webhook, lifecycle emails |
| 60 | `60-whatsapp-dpr-agent` | **WhatsApp & DPR Delivery Agent** | Move WhatsApp token off localStorage to Worker proxy, whatsapp_log D1 |
| 61 | `61-voice-transcribe-agent` | **Voice Transcription Proxy Agent** | Worker /api/voice/transcribe (Workers AI Whisper / Bhashini) |
| 62 | `62-ai-intelligence-agent` | **AI Insights & Risk Engine Agent** | Replace siteUpdateModel placeholders, Worker /api/ai/insight proxy |
| 63 | `63-gstn-rera-agent` | **GSTN & TG-RERA Compliance Agent** | Port gstn-einvoice & tg-rera-submit to Worker routes |
| 64 | `64-blockchain-anchor-agent` | **Audit Anchor & Polygon Agent** | Update polygon-mumbai -> polygon-amoy, server-side anchor job |

## QA, Testing, CI/CD & Release (`squad-09-qa-cicd-ops`)
- **Owned Paths:** `tests/`, `scripts/`, `.github/workflows/`, `vite.config.js`, `vitest.config.js`, `eslint.config.js`

| # | Agent ID | Role Title | Primary Mission |
|---|---|---|---|
| 65 | `65-worker-router-tests-agent` | **Worker Router Test Engineer** | tests/cloudflareRouter.test.ts covering auth, CORS, 400/401/403, webhooks |
| 66 | `66-repo-unit-tests-agent` | **Repository Unit Test Engineer** | Tests for CrmAndPortal, SiteOpsExtended, projectAccess, Phase 6-8 |
| 67 | `67-client-query-tests-agent` | **Frontend Client & Query Tester** | Tests for cloudflareClient HTTP methods & CF-wired query modules |
| 68 | `68-e2e-playwright-agent` | **Playwright E2E & A11y Tester** | e2e-mock in Cloudflare mode + strict a11y suites |
| 69 | `69-smoke-schema-agent` | **Smoke & D1 Schema Gate Agent** | smoke.mjs CF assertions, verify-d1-schema.mjs, migration uniqueness |
| 70 | `70-lint-ts-strictness-agent` | **TypeScript & ESLint Gate Agent** | Align workers/api/tsconfig.json strictness & eslint.config.js globals |
| 71 | `71-ci-cd-pipeline-agent` | **GitHub Actions CI/CD Engineer** | Pin wrangler, dry-run Worker deploy, CF Worker + D1 + Asset deploy workflow |
| 72 | `72-prod-monitoring-agent` | **Production Smoke & Uptime Agent** | prod-smoke.mjs & uptime-check.mjs probing sitetrack-api + D1 health |
