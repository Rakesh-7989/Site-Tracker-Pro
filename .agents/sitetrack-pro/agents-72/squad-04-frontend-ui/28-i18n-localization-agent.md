# Agent 28: i18n (EN/HI/TE) Specialist (`28-i18n-localization-agent`)

- **Squad:** Frontend Shell, Hooks & Design System (`squad-04-frontend-ui`)
- **Owned Paths:** `src/hooks/`, `src/components/`, `src/app/`, `src/features/shell/`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** en/hi/te translation completeness, zero mojibake, dateLocal formatting.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
