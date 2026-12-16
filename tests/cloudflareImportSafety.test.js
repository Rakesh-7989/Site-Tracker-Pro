// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { buildInsertBatches, exportCoreTables } from "../scripts/cloudflare/migrate-supabase-to-d1.mjs";

const sqlite = process.getBuiltinModule?.("node:sqlite");

function plan(status = "active", manager = "boss") {
  const tables = [
    [
      { id: "report", email: "report@example.org", is_staff: true, staff_tier: "member", staff_manager_id: manager },
      { id: "boss", email: "boss@example.org", is_staff: true, staff_tier: "head" },
    ],
    [{ id: "org", slug: "org", name: "Org" }],
    [{ org_id: "org", profile_id: "report" }],
    [{ id: "excluded", org_id: null }, { id: "kept", org_id: "org", name: "Site", status }],
    ["excluded", "kept"].map(project_id => ({ project_id, profile_id: "report" })),
  ];
  return exportCoreTables({ query: async () => ({ rows: tables.shift() }) });
}

it.each(["unknown", "canceled", "deleted"])("blocks unsupported status %s before writes", async status => {
  await expect(plan(status)).rejects.toThrow("Unsupported D1 project status");
});

it("rejects unresolved managers and cycles before writes", async () => {
  await expect(plan("active", "missing")).rejects.toThrow("Missing staff manager");
  await expect(plan("active", "report")).rejects.toThrow("Cyclic staff hierarchy");
});

it.skipIf(!sqlite)("imports staff in FK order, excludes orphan memberships and only ignores primary key conflicts", async () => {
  const db = new sqlite.DatabaseSync(":memory:");
  try {
    const dir = "cloudflare/database/migrations";
    for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
      db.exec(readFileSync(dir + "/" + file, "utf8"));
    }
    db.exec("PRAGMA foreign_keys = ON");
    const data = await plan("cancelled");
    expect(data.skippedProjectMembers).toBe(1);
    const apply = () => data.tables.flatMap(({ name, columns, rows }) =>
      buildInsertBatches(name, columns, rows, 1).map(({ sql, params }) => db.prepare(sql).run(...params).changes)
    );
    apply();
    expect(db.prepare("SELECT status FROM projects WHERE id='kept'").get().status).toBe("cancelled");
    expect(apply().every(changes => changes === 0)).toBe(true);
    expect(db.prepare("SELECT staff_tier, staff_manager_id FROM users WHERE id='report'").get())
      .toEqual({ staff_tier: "member", staff_manager_id: "boss" });
    expect(db.prepare("SELECT project_id FROM project_members").all()).toEqual([{ project_id: "kept" }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.exec("UPDATE users SET email='other@example.org' WHERE id='boss'");
    db.exec("INSERT INTO users(id,email) VALUES('duplicate','new@example.org')");
    data.tables[0].rows.push(["new", "new@example.org", null, "", null, null, 0, null, null, null]);
    expect(apply).toThrow(/UNIQUE/);
  } finally {
    db.close();
  }
});
