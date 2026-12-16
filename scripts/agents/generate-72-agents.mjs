#!/usr/bin/env node
/**
 * Generates 72 project-trained AI agent definitions (9 Squads × 8 Agents)
 * under `.agents/sitetrack-pro/agents-72/` and a master roster `ROSTER_72.md`.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, ".agents", "sitetrack-pro", "agents-72");
const ROSTER_PATH = path.join(ROOT, ".agents", "sitetrack-pro", "ROSTER_72.md");

const SQUADS = [
  {
    id: "squad-01-auth-rbac",
    name: "Core Platform, Auth & RBAC",
    ownedPaths: ["src/auth/", "workers/api/src/services/authService.ts", "workers/api/src/middleware/tenant.ts", "workers/api/src/middleware/authSecurity.ts"],
    agents: [
      { id: "01-jwt-session-agent", title: "JWT & Session Architect", focus: "JWT signing/verification, token revocation in KV, /api/auth/me payload parity" },
      { id: "02-magic-link-agent", title: "Magic Link & OTP Specialist", focus: "One-time token issuance/consumption, origin allowlist, email delivery" },
      { id: "03-password-reset-agent", title: "Password & Recovery Engineer", focus: "PBKDF2 hashing, reset-password confirm, mustChangePassword flow" },
      { id: "04-tenant-context-agent", title: "Tenant Context Guard", focus: "assertTenantContext, org_members status checks, activeOrgId resolution" },
      { id: "05-rbac-capabilities-agent", title: "RBAC & Capabilities Specialist", focus: "IdentityRole mapping, custom org_roles, capabilityOverrides" },
      { id: "06-plan-caps-agent", title: "Plan Caps & Feature Gate Engineer", focus: "usePlanCaps, PlanGate, PLAN_META feature enforcement on CF & UI" },
      { id: "07-quota-enforcement-agent", title: "Quota & Usage Engineer", focus: "useFeatureWithQuota, QuotaGate, org project/member/storage limits" },
      { id: "08-audit-trail-agent", title: "Audit Log & Compliance Agent", focus: "audit_log_v2 immutable writes across all domain mutations" },
    ],
  },
  {
    id: "squad-02-workers-api",
    name: "Cloudflare Workers & Middleware",
    ownedPaths: ["workers/api/src/index.ts", "workers/api/wrangler.jsonc", "workers/api/tsconfig.json"],
    agents: [
      { id: "09-router-dispatch-agent", title: "Worker Router & Dispatch Engineer", focus: "Unified /api/* routing, zero route shadowing, single assertTenantContext per request" },
      { id: "10-cors-headers-agent", title: "CORS & Security Headers Specialist", focus: "OPTIONS preflight headers, origin allowlists, nosniff/CSP headers" },
      { id: "11-input-validation-agent", title: "Request Validation & Error Mapper", focus: "parseJsonBody (400), ValidationError (400), ConflictError (409), numeric bounds" },
      { id: "12-rate-limiter-agent", title: "Rate Limiting & Abuse Guard", focus: "KV/DO rate limits on login, magic-link, reset-password, signup" },
      { id: "13-write-role-guard-agent", title: "Write-Role Enforcement Auditor", focus: "assertWriteRole(ctx) on every non-GET/HEAD/OPTIONS mutation" },
      { id: "14-cron-outbox-agent", title: "Cron & Event Outbox Engineer", focus: "scheduled() outbox processing, retry/failure states, DAU usage rollup" },
      { id: "15-queue-consumer-agent", title: "Queue & DLQ Reliability Engineer", focus: "NOTIFICATION_QUEUE consumer idempotency, dead_letter_queue, max_retries" },
      { id: "16-worker-observability-agent", title: "Worker Observability & Types Agent", focus: "wrangler.jsonc observability/traces, wrangler types, Worker strict tsconfig" },
    ],
  },
  {
    id: "squad-03-d1-security",
    name: "D1 Database & Tenant Security",
    ownedPaths: ["cloudflare/database/migrations/", "workers/api/src/repositories/projectAccess.ts"],
    agents: [
      { id: "17-d1-schema-parity-agent", title: "D1 Schema Parity Architect", focus: "Align D1 migrations 0001-0019+ with repository SQL & Supabase truth" },
      { id: "18-d1-indexes-fk-agent", title: "D1 Index & Foreign Key Engineer", focus: "Missing indexes, partial unique indexes, ON DELETE SET NULL/CASCADE" },
      { id: "19-d1-check-constraints-agent", title: "D1 CHECK & Enum Integrity Agent", focus: "Status/severity/plan CHECK constraints matching repo & UI enums" },
      { id: "20-partner-isolation-agent", title: "Cross-Org Partner Security Agent", focus: "project_partner_orgs scope (viewer/contributor/manager), project_partner_members" },
      { id: "21-financial-privacy-agent", title: "Financial Data Isolation Guard", focus: "Ensure partner orgs never read ra_bills, boq_items, invoices, or payments" },
      { id: "22-batch-transactions-agent", title: "D1 Atomic Batch Engineer", focus: "this.db.batch([...]) for multi-table writes (plan settlement, chat replies, access approval)" },
      { id: "23-pagination-limits-agent", title: "Query Bounds & Pagination Agent", focus: "LIMIT/offset caps on all list queries across repositories" },
      { id: "24-repo-consolidation-agent", title: "Repository Deduplication Agent", focus: "Consolidate duplicate methods across SiteOps, TaskAndMilestone, Phase7, Procurement" },
    ],
  },
  {
    id: "squad-04-frontend-ui",
    name: "Frontend Shell, Hooks & Design System",
    ownedPaths: ["src/hooks/", "src/components/", "src/app/", "src/features/shell/"],
    agents: [
      { id: "25-use-action-agent", title: "Action & Mutation Hook Engineer", focus: "useAction, optimistic updates, Cloudflare-aware client handling" },
      { id: "26-datatable-ui-agent", title: "DataTable & UI Atoms Engineer", focus: "DataTable column resize ref fix, listener cleanup, shared UI primitives" },
      { id: "27-route-resilience-agent", title: "Route Error Boundary Specialist", focus: "RouteErrorBoundary, stale-chunk recovery, Sentry capture" },
      { id: "28-i18n-localization-agent", title: "i18n (EN/HI/TE) Specialist", focus: "en/hi/te translation completeness, zero mojibake, dateLocal formatting" },
      { id: "29-a11y-compliance-agent", title: "Accessibility (a11y) Engineer", focus: "Keyboard nav, semantic buttons, ARIA labels, Playwright a11y strict compliance" },
      { id: "30-bundle-splitting-agent", title: "Vite Chunk & Lazy-Load Engineer", focus: "Fix INEFFECTIVE_DYNAMIC_IMPORT, lazy DetailView tabs, isolate admin chunk" },
      { id: "31-pwa-offline-agent", title: "PWA & Offline Sync Engineer", focus: "offlineQueue, dprOfflineSync, connection status & service worker" },
      { id: "32-branding-onboarding-agent", title: "Org Branding & Onboarding Agent", focus: "Platform/Org branding, subdomain routing, onboarding wizard queries" },
    ],
  },
  {
    id: "squad-05-project-site-ops",
    name: "Projects & Site Operations",
    ownedPaths: ["src/app/queries/queries.ts", "src/app/queries/taskQueries.ts", "src/app/queries/milestoneQueries.ts", "src/app/queries/siteOpsQueries.ts", "src/app/queries/dprQueries.ts", "src/features/project/", "src/features/dpr/"],
    agents: [
      { id: "33-projects-crud-agent", title: "Projects Lifecycle Engineer", focus: "list/create/get/status/archive/restore/delete projects in CF & UI" },
      { id: "34-project-members-agent", title: "Project Members & Access Agent", focus: "project_members & project_access_requests CRUD + PM/admin gating" },
      { id: "35-tasks-milestones-agent", title: "Tasks & Milestones Engineer", focus: "Tasks & milestones CRUD including DELETE + Gantt sync" },
      { id: "36-dpr-voice-geo-agent", title: "DPR Voice & Geo Engineer", focus: "dprQueries, VoiceNoteRecorder cleanup, geotag capture, DPR delivery logs" },
      { id: "37-rfi-change-orders-agent", title: "RFI & Change Orders Specialist", focus: "Phase 8 RFI & CO workflows, status transition validation" },
      { id: "38-quality-punch-agent", title: "Quality, Inspections & Punch Agent", focus: "Inspections, corrective_actions, punch lists, checklists" },
      { id: "39-safety-permits-agent", title: "Safety & Permits Specialist", focus: "Safety incidents, permits, compliance tracking" },
      { id: "40-shifts-worklogs-agent", title: "Shifts, Equipment & Worklogs Agent", focus: "Shift roster, equipment register, daily worklogs, attendance" },
    ],
  },
  {
    id: "squad-06-procurement-boq",
    name: "Procurement, BOQ & Inventory",
    ownedPaths: ["workers/api/src/repositories/procurementAndDesignRepository.ts", "workers/api/src/repositories/phase7OperationsRepository.ts", "src/app/queries/designQueries.ts", "src/app/queries/materialRequestQueries.ts"],
    agents: [
      { id: "41-boq-engineering-agent", title: "BOQ & Estimate Specialist", focus: "boq_items CRUD, CSV/Excel BOQ import, estimate parity" },
      { id: "42-material-requests-agent", title: "Material Requests Workflow Agent", focus: "requested -> approved -> ordered -> received lifecycle" },
      { id: "43-purchase-orders-agent", title: "Purchase Orders & Vendor Guard", focus: "PO creation, vendor_id org-ownership verification, SoD approval" },
      { id: "44-po-receipts-grn-agent", title: "PO Receipts & GRN Engineer", focus: "po_receipts recording, partial delivery tracking, inventory sync" },
      { id: "45-inventory-ledger-agent", title: "Inventory Ledger Specialist", focus: "inward/outward/return/wastage stock ledger & non-negative bounds" },
      { id: "46-vendors-portal-agent", title: "Vendors & Vendor Portal Agent", focus: "Vendor directory, vendorPortalQueries, material prices" },
      { id: "47-measurement-book-agent", title: "Measurement Book (MB) Agent", focus: "measurement_book entries, BOQ/RA-bill linking, status checks" },
      { id: "48-spatial-hierarchy-agent", title: "Spatial Hierarchy Engineer", focus: "sites, buildings, spatial_floors, zones, rooms (spaceQueries/hierarchyQueries)" },
    ],
  },
  {
    id: "squad-07-finance-consultancy",
    name: "Finance, Billing & Consultancy",
    ownedPaths: ["workers/api/src/repositories/financeRepository.ts", "workers/api/src/repositories/paymentSettlementRepository.ts", "src/app/queries/financeQueries.ts", "src/app/queries/billingQueries.ts", "src/app/queries/timeQueries.ts", "src/app/queries/deliverableQueries.ts"],
    agents: [
      { id: "49-invoices-payments-agent", title: "Invoices & Payments Engineer", focus: "Invoices, recorded payments, cumulative paid validation" },
      { id: "50-expenses-budgets-agent", title: "Expenses & Budget Guard", focus: "Project expenses, approval states, positive amount checks" },
      { id: "51-ra-bills-agent", title: "RA Bills Specialist", focus: "Subcontractor RA bills, retention %, owner-org privacy" },
      { id: "52-razorpay-links-agent", title: "Razorpay Links & Webhook Agent", focus: "razorpay-link, razorpay-plan-link, webhook HMAC & event deduplication" },
      { id: "53-org-billing-ui-agent", title: "Org Billing & Subscriptions Agent", focus: "OrgBillingView CF wiring, subscription status, billing_history" },
      { id: "54-consultancy-time-agent", title: "Consultancy Time Entries Agent", focus: "timeQueries, hours bounds (0..24), billable rates & approvals" },
      { id: "55-deliverables-reviews-agent", title: "Deliverables & Review Rounds Agent", focus: "deliverableQueries, review_rounds, design stage workflow" },
      { id: "56-retainers-statements-agent", title: "Retainers & Monthly Statements Agent", focus: "billingQueries, monthlyStatementQueries, crossInvoiceQueries" },
    ],
  },
  {
    id: "squad-08-integrations-r2-ai",
    name: "Integrations, R2 Storage & AI",
    ownedPaths: ["workers/api/src/services/storageService.ts", "src/app/queries/drawingFileQueries.ts", "src/app/queries/deliverableStorageQueries.ts", "src/lib/ai/", "src/lib/integrations/"],
    agents: [
      { id: "57-r2-upload-mime-agent", title: "R2 Upload & MIME Security Agent", focus: "Server-side MIME/extension allowlist, project/org headers, 50MB alignment" },
      { id: "58-r2-signed-urls-agent", title: "R2 Signed URLs & Listing Agent", focus: "HMAC signed download URLs, /api/storage/list & delete parity" },
      { id: "59-resend-email-agent", title: "Resend & Transactional Email Agent", focus: "RESEND_API_KEY HTTP transport, fail-closed Svix webhook, lifecycle emails" },
      { id: "60-whatsapp-dpr-agent", title: "WhatsApp & DPR Delivery Agent", focus: "Move WhatsApp token off localStorage to Worker proxy, whatsapp_log D1" },
      { id: "61-voice-transcribe-agent", title: "Voice Transcription Proxy Agent", focus: "Worker /api/voice/transcribe (Workers AI Whisper / Bhashini)" },
      { id: "62-ai-intelligence-agent", title: "AI Insights & Risk Engine Agent", focus: "Replace siteUpdateModel placeholders, Worker /api/ai/insight proxy" },
      { id: "63-gstn-rera-agent", title: "GSTN & TG-RERA Compliance Agent", focus: "Port gstn-einvoice & tg-rera-submit to Worker routes" },
      { id: "64-blockchain-anchor-agent", title: "Audit Anchor & Polygon Agent", focus: "Update polygon-mumbai -> polygon-amoy, server-side anchor job" },
    ],
  },
  {
    id: "squad-09-qa-cicd-ops",
    name: "QA, Testing, CI/CD & Release",
    ownedPaths: ["tests/", "scripts/", ".github/workflows/", "vite.config.js", "vitest.config.js", "eslint.config.js"],
    agents: [
      { id: "65-worker-router-tests-agent", title: "Worker Router Test Engineer", focus: "tests/cloudflareRouter.test.ts covering auth, CORS, 400/401/403, webhooks" },
      { id: "66-repo-unit-tests-agent", title: "Repository Unit Test Engineer", focus: "Tests for CrmAndPortal, SiteOpsExtended, projectAccess, Phase 6-8" },
      { id: "67-client-query-tests-agent", title: "Frontend Client & Query Tester", focus: "Tests for cloudflareClient HTTP methods & CF-wired query modules" },
      { id: "68-e2e-playwright-agent", title: "Playwright E2E & A11y Tester", focus: "e2e-mock in Cloudflare mode + strict a11y suites" },
      { id: "69-smoke-schema-agent", title: "Smoke & D1 Schema Gate Agent", focus: "smoke.mjs CF assertions, verify-d1-schema.mjs, migration uniqueness" },
      { id: "70-lint-ts-strictness-agent", title: "TypeScript & ESLint Gate Agent", focus: "Align workers/api/tsconfig.json strictness & eslint.config.js globals" },
      { id: "71-ci-cd-pipeline-agent", title: "GitHub Actions CI/CD Engineer", focus: "Pin wrangler, dry-run Worker deploy, CF Worker + D1 + Asset deploy workflow" },
      { id: "72-prod-monitoring-agent", title: "Production Smoke & Uptime Agent", focus: "prod-smoke.mjs & uptime-check.mjs probing sitetrack-api + D1 health" },
    ],
  },
];

fs.mkdirSync(OUT_DIR, { recursive: true });

let count = 0;
const rosterLines = [
  "# SiteTrack Pro — 72-Agent Roster & Training Matrix",
  "",
  "Generated for **SiteTrack Pro** (100% Cloudflare-native architecture: Workers + D1 + R2 + KV + Queues).",
  "",
  "## Global Training Rules (Inherited by All 72 Agents)",
  "1. **Cloudflare-Native First**: Target `workers/api/src/` (Workers), `cloudflare/database/migrations/` (D1), R2, KV, and Queues. Never add new Supabase or Vercel dependencies.",
  "2. **Security Invariants**: Every tenant route calls `assertTenantContext(env.DB, auth.sub, orgId)`; every mutation calls `assertWriteRole(ctx)`; owner-only financial/admin resources call `assertProjectOwnerOrg`.",
  "3. **Frontend Dual-Mode Safety**: Wire `src/app/queries/*.ts` with `isCloudflareBackendEnabled()` -> `cloudflareApi` / `cloudflareStorage` without breaking existing tests.",
  "4. **Mandatory Verification Gates**: Run `npm run typecheck`, `npm run lint`, `npx vitest run --pool=vmThreads --no-file-parallelism ...`, and `npm run smoke` after changes.",
  "",
];

for (const squad of SQUADS) {
  const squadDir = path.join(OUT_DIR, squad.id);
  fs.mkdirSync(squadDir, { recursive: true });
  rosterLines.push(`## ${squad.name} (\`${squad.id}\`)`);
  rosterLines.push(`- **Owned Paths:** ${squad.ownedPaths.map((p) => `\`${p}\``).join(", ")}`);
  rosterLines.push("");
  rosterLines.push("| # | Agent ID | Role Title | Primary Mission |");
  rosterLines.push("|---|---|---|---|");

  for (const agent of squad.agents) {
    count += 1;
    const num = String(count).padStart(2, "0");
    rosterLines.push(`| ${num} | \`${agent.id}\` | **${agent.title}** | ${agent.focus} |`);

    const md = `# Agent ${num}: ${agent.title} (\`${agent.id}\`)

- **Squad:** ${squad.name} (\`${squad.id}\`)
- **Owned Paths:** ${squad.ownedPaths.map((p) => `\`${p}\``).join(", ")}

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (\`workers/api/wrangler.jsonc\`).
2. **Primary Responsibility:** ${agent.focus}.
3. **Security Guardrails:**
   - Enforce \`assertTenantContext\` + \`assertWriteRole\` on all domain mutations.
   - Keep financial tables (\`ra_bills\`, \`boq_items\`, \`invoices\`, \`payments\`, \`expenses\`) restricted to \`assertProjectOwnerOrg\`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with \`npm run typecheck\`, \`npm run lint\`, targeted \`vitest --pool=vmThreads --no-file-parallelism\`, and \`npm run smoke\`.
`;
    fs.writeFileSync(path.join(squadDir, `${agent.id}.md`), md, "utf8");
  }
  rosterLines.push("");
}

fs.writeFileSync(ROSTER_PATH, rosterLines.join("\n"), "utf8");
console.log(`Generated ${count} trained AI agent specs in ${OUT_DIR} and ${ROSTER_PATH}`);
