// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { SiteOpsExtendedRepository } from "../workers/api/src/repositories/siteOpsExtendedRepository";
import { expect, it } from "vitest";
import { Phase8SiteControlsRepository } from "../workers/api/src/repositories/phase8SiteControlsRepository";

// Node 20 CI lacks node:sqlite. Exercise the actual Worker SQL on Node 22.13+.
const sqlite = process.getBuiltinModule?.("node:sqlite");
it.skipIf(!sqlite)("creates an RA bill only for a complete, eligible selection at the quoted total", async () => {
  const db = new sqlite.DatabaseSync(":memory:");
  const dir = "cloudflare/database/migrations";
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(dir + "/" + file, "utf8"));
  }
  db.exec(`
    INSERT INTO organizations (id,slug,name,org_type) VALUES ('o','org','Org','builder');
    INSERT INTO projects (id,org_id,name,type) VALUES ('p','o','First','construction'),('other','o','Second','construction');
    INSERT INTO users (id,email,full_name) VALUES ('pm','pm@example.com','Project Manager');
    INSERT INTO project_members (project_id,profile_id,role) VALUES ('p','pm','pm');
    INSERT INTO measurement_book (id,project_id,mb_no,description,qty,amount,status) VALUES
      ('b','p','B','Roof',2,30,'verified'),
      ('c','other','C','Other',2,30,'verified'), ('d','p','D','Draft',2,30,'draft');
  `);
  const adapter = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({ first: () => stmt.get(...args), all: () => ({ results: stmt.all(...args) }), run: () => ({ meta: stmt.run(...args) }) }) };
    },
    batch(statements) {
      db.exec("BEGIN");
      try {
        const result = statements.map(s => s.run());
        db.exec("COMMIT");
        return result;
      } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
  const repo = new Phase8SiteControlsRepository(adapter);
  const measurements = new SiteOpsExtendedRepository(adapter);
  const ctx = { userId: "pm", orgId: "o", role: "pm" };
  const create = (mbIds, billAmount = 50.25, id = "ra") => repo.createRaBill(
    { orgId: "o", role: "pm" }, "p", { no: "RA1", id, mbIds, billAmount });
  try {
    await measurements.createMeasurementBookEntry(ctx, "p", {
      id: "a", mbNo: "A", description: "Floor", qty: 1, rate: 20.25,
    });
    expect(await measurements.listUnlinkedMb(ctx, "p")).toHaveLength(1);
    expect(await measurements.verifyMeasurement(ctx, "p", "a")).toBe(true);
    expect(await measurements.verifyMeasurement(ctx, "p", "a")).toBe(false);
    expect(await measurements.listUnlinkedMb(ctx, "p")).toHaveLength(2);
    for (const id of ["c", "d", "missing"]) expect(await create(["a", id])).toHaveProperty("status", 409);
    expect(await create(["a", "a"], 40)).toHaveProperty("status", 400);
    expect(await create(["a", "b"], 51)).toHaveProperty("status", 409);
    expect(await create(["a", "b"])).toEqual({ id: "ra" });
    expect(await create(["a", "b"], 50.25, "retry")).toHaveProperty("status", 409);
    expect(await measurements.listUnlinkedMb(ctx, "p")).toHaveLength(0);
    expect((await measurements.readRaMeasurements(ctx, "ra", false)).entries).toHaveLength(2);
    expect((await measurements.readRaMeasurements(ctx, "ra", true)).summary).toEqual({
      totalQty: 3, totalAmount: 50.25, rowCount: 2,
    });
    await expect(measurements.readRaMeasurements({ ...ctx, orgId: "other" }, "ra", false)).rejects.toThrow(/Forbidden/);
    expect(db.prepare("SELECT bill_amount FROM ra_bills").get().bill_amount).toBe(50.25);
    expect(db.prepare("SELECT count(*) n FROM ra_bills").get().n).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM measurement_book WHERE ra_bill_id='ra' AND status='billed'").get().n).toBe(2);
  } finally { db.close(); }
});
