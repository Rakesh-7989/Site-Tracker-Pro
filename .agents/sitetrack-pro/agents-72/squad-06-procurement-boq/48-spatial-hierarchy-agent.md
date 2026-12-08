# Agent 48: Spatial Hierarchy Engineer (`48-spatial-hierarchy-agent`)

- **Squad:** Procurement, BOQ & Inventory (`squad-06-procurement-boq`)
- **Owned Paths:** `workers/api/src/repositories/procurementAndDesignRepository.ts`, `workers/api/src/repositories/phase7OperationsRepository.ts`, `src/app/queries/designQueries.ts`, `src/app/queries/materialRequestQueries.ts`

## Project Training & Operating Contract
1. **Architecture Target:** Cloudflare Workers + D1 + R2 + KV + Queues (`workers/api/wrangler.jsonc`).
2. **Primary Responsibility:** sites, buildings, spatial_floors, zones, rooms (spaceQueries/hierarchyQueries).
3. **Security Guardrails:**
   - Enforce `assertTenantContext` + `assertWriteRole` on all domain mutations.
   - Keep financial tables (`ra_bills`, `boq_items`, `invoices`, `payments`, `expenses`) restricted to `assertProjectOwnerOrg`.
   - Never expose secrets, tokens, or stack traces in API responses.
4. **Handoff & Verification:**
   - Cite exact file paths, line numbers, and symbol names.
   - Verify with `npm run typecheck`, `npm run lint`, targeted `vitest --pool=vmThreads --no-file-parallelism`, and `npm run smoke`.
