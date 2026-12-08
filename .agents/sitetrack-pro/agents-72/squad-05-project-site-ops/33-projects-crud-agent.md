# Agent 33: Projects Lifecycle Engineer (`33-projects-crud-agent`)

- **Squad:** Projects & Site Operations (`squad-05-project-site-ops`)
- **Owned Paths:** `src/app/queries/queries.ts`, `src/app/queries/taskQueries.ts`, `src/app/queries/milestoneQueries.ts`, `src/app/queries/siteOpsQueries.ts`, `src/app/queries/dprQueries.ts`, `src/features/project/`, `src/features/dpr/`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** list/create/get/status/archive/restore/delete projects in CF & UI.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
