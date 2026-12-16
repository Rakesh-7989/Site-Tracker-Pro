# Agent 57: R2 Upload & MIME Security Agent (`57-r2-upload-mime-agent`)

- **Squad:** Integrations, R2 Storage & AI (`squad-08-integrations-r2-ai`)
- **Owned Paths:** `workers/api/src/services/storageService.ts`, `src/app/queries/drawingFileQueries.ts`, `src/app/queries/deliverableStorageQueries.ts`, `src/lib/ai/`, `src/lib/integrations/`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** Server-side MIME/extension allowlist, project/org headers, 50MB alignment.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
