# Cloudflare rehearsal and decision log

**Hold production traffic.** Reviewed 2026-12-16. Use an isolated target for each rehearsal. Do not run migrations against the existing production D1 based on filenames alone.

## 1. Establish a recoverable baseline

Read-only D1 metadata comparison found 160 application tables and 181 explicit indexes. After ignoring comments and formatting, all 341 definitions matched the local 0019 baseline. Compared with 0027, 22 objects were missing and 20 definitions differed. The remote ledger lists only four migrations. A matching schema cannot establish that backfills ran or that tenant data is complete.

The importer now requires both an exact ordered ledger and matching application schema before any writes. It compares SQLite definitions including constraints, indexes, triggers and views. It ignores SQLite and Cloudflare internal objects and the ledger table. Review differences on a restored clone. Never edit the ledger to bypass this check.

Before any remote write, export a consistent source snapshot and D1 backup and demonstrate a restore to a separate database. Compare table definitions, foreign keys, unique indexes, triggers and backfills there. Prefer a fresh target with a new ledger. Preserve D1-only data for review. Do not insert artificial ledger entries or replay 0005–0019 on the existing database.

For the local tests, 0020–0026 add the missing schema to a simulated 0019 baseline. 0027 widens project status without dropping the parent table. The populated upgrade test checks task retention, null and on-hold project states, foreign keys and integrity. The importer now refuses an incomplete or reordered target ledger before its first write. Matching filenames are necessary but cannot attest to actual schema integrity.

## 2. Reconcile business records

Compared live keys in memory without retaining row identifiers in the report.

| Comparison | Source | D1 | Source only | D1 only |
|---|---:|---:|---:|---:|
| Profile ID | 34 | 34 | 0 | 0 |
| Organization ID | 2 | 2 | 0 | 0 |
| Organization, profile, role, membership status | 24 | 25 | 0 | 1 |
| Project, profile, role | 16 | 16 | 0 | 0 |
| Project ID, organization, status | 10 | 7 | 3 | 0 |

Review the extra membership with the tenant owner. Do not delete it automatically. Check admin flags, staff hierarchy, profile fields and archive timestamps separately. The core importer preserves existing keys and can leave prior batches committed on a later error. Run on a fresh clone and reconcile before promotion.

Six pending tasks map to todo, two in-progress tasks retain their status. Three sent invoices need a verified creator mapping. D1 has no tasks or invoices. Run the offline planner on a private snapshot outside the repository.

    node scripts/cloudflare/plan-operations.mjs snapshot.json

Required arrays are projects, project_members, tasks and invoices. Add milestones, fee_phases and retainers where referenced and invoice_creators with invoice_id and profile_id for every invoice. Review rejected row indexes. Validate currencies, totals, payments, invoice lines, versions and timestamps independently. The planner does not write or transfer records.

## 3. Verify storage

The source catalog had 2 objects in 2 buckets totaling 21,993 bytes. The sitetrack-files listing returned zero objects. Map every source object to an authorized tenant and project before copying into an isolated bucket. Verify access using the intended project roles and check downloaded bytes after copying.

    node scripts/cloudflare/compare-storage.mjs --supabase source.json --r2 target.json

Use arrays of objects. Source fields are bucket_id, name, r2Key, size and sha256. Target fields are key, size and sha256. Use the SHA-256 of the file bytes rather than an ETag. The comparator reports differences without printing object names. It needs real manifests and does not copy objects.

## 4. Exercise the API without production bindings

Run in Bash from the repository root using Node 24. Use a clean checkout without locally configured remote bindings. These commands create synthetic records in disposable local state.

    STATE=$(mktemp -d)
    npx --yes wrangler@4.174.0 d1 migrations apply sitetrack-production --local --persist-to "$STATE" --config workers/api/wrangler.jsonc
    npx --yes wrangler@4.174.0 dev --local --persist-to "$STATE" --port 8871 --config workers/api/wrangler.jsonc --var JWT_SECRET:$(openssl rand -hex 32)

In a second terminal run the following, then stop Wrangler with Ctrl+C.

    node scripts/cloudflare/smoke-local-api.mjs
    npx vitest run tests/cloudflare*.test.* tests/worker*Routes.test.js

The local smoke covers registration, login, identity, upload, signed read, byte comparison, deletion and session revocation. Gateway tests check tenant isolation with local service bindings. For remote validation create a separate test API with dedicated D1, KV, R2, queue, email sink and JWT secret. Disable scheduled jobs and live payment calls. Deploy the API first. Use a distinct staging frontend with explicit service binding to the test API and Cloudflare provider selection. The current frontend preview intentionally omits production service bindings.

## 5. Release decision

Require a tested restore, approved data reconciliation, successful object checks, real sign-in and recovery, authorization checks across tenants, and end-to-end staging tests. Confirm the release SHA and deployment owner. Keep the previous frontend/API versions and a plan for writes after cutover. Stop on any discrepancy. Obtain separate release approval before changing live routing, data or production workers.
