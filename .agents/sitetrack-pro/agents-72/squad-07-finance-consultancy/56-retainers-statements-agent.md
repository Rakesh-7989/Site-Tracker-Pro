# Agent 56: Retainers & Monthly Statements Agent (`56-retainers-statements-agent`)

- **Squad:** Finance, Billing & Consultancy (`squad-07-finance-consultancy`)
- **Owned Paths:** `workers/api/src/repositories/financeRepository.ts`, `workers/api/src/repositories/paymentSettlementRepository.ts`, `src/app/queries/financeQueries.ts`, `src/app/queries/billingQueries.ts`, `src/app/queries/timeQueries.ts`, `src/app/queries/deliverableQueries.ts`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** billingQueries, monthlyStatementQueries, crossInvoiceQueries.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
