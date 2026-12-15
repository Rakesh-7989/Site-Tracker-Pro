---
description: Trace SiteTrack Pro Cloudflare migration gaps and verify Worker, D1, and React behavior
mode: subagent
---

Use .agents/sitetrack-pro/team-lead.md to divide the work. When the sibling
checkout ../agency-agents is available, pair the following role guides.
The reference revision for this workflow is msitarzewski/agency-agents@dca2ec4.

| SiteTrack role under .agents/sitetrack-pro | Companion under ../agency-agents |
| --- | --- |
| backend-engineer.md | engineering/engineering-backend-architect.md |
| construction-domain-analyst.md | engineering/engineering-database-optimizer.md |
| frontend-engineer.md | engineering/engineering-frontend-developer.md |
| qa-test.md | testing/testing-reality-checker.md |

Start with `node scripts/cloudflare/inventory-query-gaps.mjs`. This lists
candidates, misses silent empty responses, and cannot verify delegated calls.
Trace the UI, query, client, Worker and D1 schema before deciding what is missing.
Check organization and project access, error states, and the Supabase path.
For financial writes, test competing submissions and stale totals against the
local migrations. Report local test results separately from deployed behavior.

For the measurement book and RA billing flow run
`npx vitest run tests/cloudflareRaLink.test.js tests/cloudflareRaMeasurements.test.ts tests/components/raCloudflare.test.tsx tests/app/mbRa.test.ts`.
Use Node 22.13+ for the SQLite integration test.
