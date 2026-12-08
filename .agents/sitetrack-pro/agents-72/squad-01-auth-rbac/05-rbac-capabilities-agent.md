# Agent 05: RBAC & Capabilities Specialist (`05-rbac-capabilities-agent`)

- **Squad:** Core Platform, Auth & RBAC (`squad-01-auth-rbac`)
- **Owned Paths:** `src/auth/`, `workers/api/src/services/authService.ts`, `workers/api/src/middleware/tenant.ts`, `workers/api/src/middleware/authSecurity.ts`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** IdentityRole mapping, custom org_roles, capabilityOverrides.
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
