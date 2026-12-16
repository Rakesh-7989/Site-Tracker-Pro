# Agent 09: Worker Router & Dispatch Engineer (`09-router-dispatch-agent`)

- **Squad:** Cloudflare Workers & Middleware (`squad-02-workers-api`)
- **Owned Paths:** `workers/api/src/index.ts`, `workers/api/wrangler.jsonc`, `workers/api/tsconfig.json`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** Unified /api/* routing, zero route shadowing, single assertTenantContext per request.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
