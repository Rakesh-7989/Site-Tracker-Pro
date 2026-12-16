import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const usage = `node scripts/cloudflare/compare-storage.mjs --supabase source.json --r2 target.json
Compare two local JSON arrays for one destination bucket. Supply all pages.
Supabase rows: {bucket_id, name, r2Key, size, sha256}
R2 rows: {key, size, sha256}
Map source objects to orgs/<orgId>/... explicitly. Size is in bytes.
Use hex SHA-256 of the object bytes, never ETags. Missing hashes prevent verification.
Exit 0 for a verified match, 1 for discrepancies, 2 for invalid input.`;

function check(condition) {
  if (!condition) throw new Error("Invalid storage manifest");
}

function nonempty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function index(rows, source) {
  check(Array.isArray(rows));
  const files = new Map();
  const identities = new Set();
  for (const row of rows) {
    check(row && typeof row === "object");
    if (source) {
      check(nonempty(row.bucket_id) && nonempty(row.name));
      const id = JSON.stringify([row.bucket_id, row.name]);
      check(!identities.has(id));
      identities.add(id);
    }
    const key = source ? row.r2Key : row.key;
    check(nonempty(key) && !files.has(key));
    if (source) {
      const parts = key.split("/");
      check(parts.length >= 3 && parts[0] === "orgs");
      check(parts.every(part => nonempty(part) && part !== "." && part !== ".."));
    }
    const size = row.size ?? (source ? row.metadata?.size : undefined);
    check(Number.isSafeInteger(size) && size >= 0);
    check(row.sha256 == null || (typeof row.sha256 === "string" && /^[a-f0-9]{64}$/i.test(row.sha256)));
    files.set(key, { size, hash: row.sha256?.toLowerCase() });
  }
  return files;
}

export function compareStorage(supabase, r2) {
  const source = index(supabase, true);
  const target = index(r2, false);
  const report = {
    source: source.size,
    target: target.size,
    verified: 0,
    missing: 0,
    extra: 0,
    sizeMismatch: 0,
    hashMismatch: 0,
    unverified: 0,
  };
  for (const [key, file] of source) {
    const copy = target.get(key);
    if (!copy) report.missing++;
    else if (file.size !== copy.size) report.sizeMismatch++;
    else if (!file.hash || !copy.hash) report.unverified++;
    else if (file.hash !== copy.hash) report.hashMismatch++;
    else report.verified++;
  }
  report.extra = target.size - (source.size - report.missing);
  return { ...report, ok: source.size > 0 && report.verified === source.size && !report.extra };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { supabase: { type: "string" }, r2: { type: "string" }, help: { type: "boolean" } },
    });
    if (values.help) console.log(usage);
    else {
      const read = path => JSON.parse(readFileSync(path, "utf8"));
      const report = compareStorage(read(values.supabase), read(values.r2));
      console.log(JSON.stringify(report));
      process.exitCode = report.ok ? 0 : 1;
    }
  } catch {
    // Parser and filesystem errors may contain raw filenames or object metadata.
    console.error("Unable to read or validate storage manifests.", usage);
    process.exitCode = 2;
  }
}
