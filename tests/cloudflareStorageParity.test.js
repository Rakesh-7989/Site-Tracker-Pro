// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compareStorage } from "../scripts/cloudflare/compare-storage.mjs";

const sha256 = "a".repeat(64);
const source = name => ({ bucket_id: "private", name, r2Key: "orgs/a/" + name, metadata: { size: 0 }, sha256 });
const target = name => ({ key: source(name).r2Key, size: 0, sha256: sha256.toUpperCase() });

it("counts exact matches, differences and gaps without exposing identifiers", () => {
  const rows = ["good", "missing", "size", "hash", "unknown"].map(source);
  expect(
    compareStorage(rows, [
      target("extra"),
      { ...target("size"), size: 1 },
      target("good"),
      { ...target("hash"), sha256: "b".repeat(64) },
      { ...target("unknown"), sha256: null, etag: sha256 },
    ]),
  ).toEqual({
    source: 5,
    target: 5,
    verified: 1,
    missing: 1,
    extra: 1,
    sizeMismatch: 1,
    hashMismatch: 1,
    unverified: 1,
    ok: false,
  });
  expect(compareStorage([], []).ok).toBe(false);
});

it("rejects ambiguous mappings, unsafe destinations and invalid metadata", () => {
  const row = source("file");
  for (const patch of [
    { name: "different" },
    { r2Key: "orgs/b/file" },
    { r2Key: "orgs/a/../file" },
    { size: -1 },
    { sha256: "bad" },
  ]) {
    const changed = { ...row, ...patch };
    expect(() =>
      compareStorage(patch.name || patch.r2Key === "orgs/b/file" ? [row, changed] : [changed], []),
    ).toThrow();
  }
  expect(() => compareStorage([], [target("file"), target("file")])).toThrow();
});

it("returns distinct CLI statuses and redacts even malformed JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "parity-"));
  try {
    const a = join(dir, "sensitive-source");
    const b = join(dir, "sensitive-target");
    writeFileSync(a, JSON.stringify([source("sensitive")]));
    for (const [contents, status] of [
      [JSON.stringify([target("sensitive")]), 0],
      ["[]", 1],
      ["sensitive", 2],
    ]) {
      writeFileSync(b, contents);
      const result = spawnSync(
        process.execPath,
        ["scripts/cloudflare/compare-storage.mjs", "--supabase", a, "--r2", b],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(status);
      expect(result.stdout + result.stderr).not.toContain("sensitive");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
