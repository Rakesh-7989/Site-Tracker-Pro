# Agent 65: Worker Router Test Engineer (`65-worker-router-tests-agent`)

- **Squad:** QA, Testing, CI/CD & Release (`squad-09-qa-cicd-ops`)
- **Owned Paths:** `tests/`, `scripts/`, `.github/workflows/`, `vite.config.js`, `vitest.config.js`, `eslint.config.js`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** tests/cloudflareRouter.test.ts covering auth, CORS, 400/401/403, webhooks.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
