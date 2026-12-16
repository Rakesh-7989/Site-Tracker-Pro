// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { requireCurrentLedger } from "../scripts/cloudflare/migrate-supabase-to-d1.mjs";

const dir = "cloudflare/database/migrations";
const files = readdirSync(dir).filter(name => name.endsWith(".sql")).sort();

it("refuses the partial live ledger before any import requests", async () => {
  const request = vi.fn(async (_, options) => {
    expect(JSON.parse(options.body).sql).toBe("SELECT name FROM d1_migrations ORDER BY id");
    return Response.json({ success: true, result: [{ success: true, results: applied.map(name => ({ name })) }] });
  });
  const applied = files.slice(0, 4);
  vi.stubGlobal("fetch", request);
  try {
    await expect(requireCurrentLedger({})).rejects.toThrow(/ledger differs/);
    applied.push(...files.slice(4));
    await requireCurrentLedger({});
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("upgrades a populated 0019 baseline without losing children or rewriting project history", () => {
  const db = new DatabaseSync(":memory:");
  const apply = name => db.exec(readFileSync(dir + "/" + name, "utf8"));
  try {
    files.filter(name => name < "0020").forEach(apply);
    db.exec(`
      PRAGMA foreign_keys = ON;
      INSERT INTO organizations(id, slug, name, org_type) VALUES ('o','org','Demo','builder');
      INSERT INTO projects(id, org_id, name, status) VALUES ('p','o','Test','on_hold'), ('q','o','Old',NULL);
      INSERT INTO tasks(id, project_id, title) VALUES ('t','p','Retain');
    `);
    files.filter(name => name >= "0020").forEach(apply);
    expect(db.prepare("SELECT status FROM projects ORDER BY id").all().map(x => x.status)).toEqual(["on_hold", null]);
    expect(db.prepare("SELECT project_id, version FROM tasks WHERE id='t'").get()).toEqual({ project_id:"p", version:1 });
    const change = db.prepare("UPDATE projects SET status=? WHERE id='p'");
    for (const status of ["paused", "deactivated", "cancelled"]) expect(change.run(status).changes).toBe(1);
    expect(() => change.run("invalid")).toThrow(/CHECK/);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA integrity_check").get().integrity_check).toBe("ok");
  } finally {
    db.close();
  }
});
