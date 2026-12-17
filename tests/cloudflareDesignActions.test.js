// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { ProcurementAndDesignRepository } from "../workers/api/src/repositories/procurementAndDesignRepository";
import { design } from "../workers/api/src/actions/design";
import { cloudflareAuth } from "@/lib/api/cloudflareClient";
import * as hierarchy from "@/app/queries/hierarchyQueries";
import * as rooms from "@/app/queries/interiorQueries";
import * as library from "@/app/queries/researchQueries";
import * as drawings from "@/app/queries/designQueries";
import * as workflow from "@/app/queries/designWorkflowQueries";
import * as spaces from "@/app/queries/spaceQueries";
import * as ffe from "@/app/queries/ffeQueries";

const sqlite = process.getBuiltinModule?.("node:sqlite");

describe.skipIf(!sqlite)("Cloudflare design query client and migrated D1", () => {
  let conn, db;
  const manager = { userId: "u", orgId: "o", role: "pm", isAdmin: false };
  const junior = { ...manager, userId: "j", role: "junior_architect" };
  beforeEach(() => {
    conn = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    for (const name of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
      conn.exec(readFileSync(dir + "/" + name, "utf8"));
    }
    conn.exec(`
      INSERT INTO users (id,email) VALUES ('u','pm@example.com'),('j','junior@example.com');
      INSERT INTO organizations (id,slug,name,org_type) VALUES ('o','org','Org','builder'),('x','other','Other','builder');
      INSERT INTO projects (id,org_id,name,type) VALUES ('p','o','Active','construction'),('q','o','Unassigned','construction'),('z','x','Other','construction');
      INSERT INTO project_members (project_id,profile_id,role) VALUES ('p','u','pm'),('p','j','junior_architect');
      INSERT INTO org_members(org_id,profile_id,role) VALUES ('o','u','pm'),('o','j','junior_architect');
    `);
    db = {
      prepare(sql) {
        const stmt = conn.prepare(sql);
        return { bind: (...args) => ({
          first: () => stmt.get(...args) ?? null,
          all: () => ({ results: stmt.all(...args) }),
          run: () => ({ success: true, meta: stmt.run(...args) }),
        }) };
      },
      batch(stmts) {
        conn.exec("BEGIN");
        try {
          const result = stmts.map(s => s.run());
          conn.exec("COMMIT");
          return result;
        } catch (e) {
          conn.exec("ROLLBACK");
          throw e;
        }
      },
    };
    vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
    vi.spyOn(cloudflareAuth, "getToken").mockReturnValue("test");
    // Exercise the actual client serialization and mappers without a network connection.
    vi.stubGlobal("fetch", async (path, options) => {
      const match = /\/actions\/design\/(\w+)$/.exec(path);
      if (path.endsWith("/projects/p/drawings")) {
        const repo = new ProcurementAndDesignRepository(db);
        return Response.json({ ok: true, drawings: await repo.listDrawings(manager, "p") });
      }
      if (!match) throw new Error("Unexpected endpoint " + path);
      expect(options.method).toBe("POST");
      const input = JSON.parse(options.body);
      if (input.orgId) expect(options.headers["X-Org-Id"]).toBe("o");
      try {
        const data = await design(db, manager, match[1], input);
        return Response.json({ ok: true, data });
      } catch (e) {
        return Response.json({ ok: false, error: e.message }, { status: 400 });
      }
    });
  });
  afterEach(() => {
    conn.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function unwrap(promise) {
    const result = await promise;
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }

  it("scopes blocks, floors and units through the selected project", async () => {
    const { id: blockId } = await unwrap(hierarchy.createBlock(null, { projectId: "p", name: "East" }));
    const { id: floorId } = await unwrap(hierarchy.createFloor(null, { projectId: "p", blockId, number: "2" }));
    const unit = { projectId: "p", blockId, floorId, name: "2A", type: "Flat" };
    await unwrap(hierarchy.createUnit(null, unit));
    expect(await unwrap(hierarchy.listUnits(null, "p"))).toMatchObject([{ ...unit, status: "planned" }]);
    expect((await hierarchy.createUnit(null, { ...unit, projectId: "q" })).ok).toBe(false);
    expect((await hierarchy.createFloor(null, { projectId: "q", blockId, number: "3" })).ok).toBe(false);
    expect((await hierarchy.listBlocks(null, "q")).ok).toBe(false);
    await expect(design(db, { ...manager, orgId: "x", isAdmin: true }, "deleteFloor", { floorId })).rejects.toThrow();
    await unwrap(hierarchy.deleteBlock(null, blockId));
    expect(await unwrap(hierarchy.listUnits(null, "p"))).toEqual([]);
  });

  it("retains ordered and installed states and restricts destructive changes", async () => {
    const { id: roomId } = await unwrap(rooms.upsertRoom(null, { projectId: "p", name: "Hall", area: 40, notes: "Box" }));
    const { id } = await unwrap(rooms.addInstallation(null, { roomId, item: "Shelf", status: "ordered", notes: "Oak" }));
    expect(await unwrap(rooms.listInstallations(null, roomId))).toMatchObject([{ id, status: "ordered", notes: "Oak" }]);
    await unwrap(rooms.setInstallStatus(null, id, "installed"));
    expect(await unwrap(rooms.listInstallations(null, roomId))).toMatchObject([{ id, status: "installed" }]);
    await expect(design(db, junior, "deleteInstallation", { id })).rejects.toThrow();
    await expect(design(db, junior, "deleteRoom", { id: roomId })).rejects.toThrow();
    await unwrap(rooms.deleteRoom(null, roomId));
    expect(await unwrap(rooms.listInteriorRooms(null, "p"))).toEqual([]);
  });

  it("keeps estimates scoped and FF&E edits separate from manager deletes", async () => {
    conn.exec("INSERT INTO ffe_entries(id,project_id,code,name) VALUES ('item','p','C1','Chair')");
    await unwrap(ffe.setFfeStatus(null, "item", "selected"));
    expect(conn.prepare("SELECT status FROM ffe_entries").get().status).toBe("selected");
    const estimate = { projectId: "p", name: "Fit out", totalAmount: 250.5, version: 1 };
    await unwrap(drawings.createEstimate(null, estimate));
    expect((await drawings.createEstimate(null, estimate)).ok).toBe(false);
    expect(await unwrap(drawings.listEstimates(null, "p"))).toMatchObject([{ name: "Fit out", totalAmount: 250.5 }]);
    await expect(design(db, junior, "deleteFfeEntry", { id: "item" })).rejects.toThrow();
  });

  it("persists design stages and uses the authenticated reviewer and approver", async () => {
    await unwrap(workflow.advanceDesignWorkflow(null, "p", "3d"));
    await unwrap(workflow.ensureDesignWorkflow(null, "p"));
    await unwrap(workflow.reviewDesignWorkflow(null, "p", "Add notes", "j"));
    const row = () => conn.prepare("SELECT * FROM design_workflow").get();
    expect(row()).toMatchObject({ stage_order: 4, reviewed_by: "u", review_note: "Add notes" });
    await unwrap(workflow.approveDesignWorkflow(null, "p", "j"));
    expect(row()).toMatchObject({ stage_order: 6, approved_by: "u", reviewed_by: null, review_note: null });
    await expect(design(db, junior, "workflow", { op: "reset", projectId: "p" })).rejects.toThrow();
    await unwrap(workflow.resetDesignWorkflow(null, "p"));
    expect(row()).toMatchObject({ stage_order: 0, approved_by: null, approved_at: null });
  });

  it("supports repeated revision labels for different drawings, superseding the correct predecessor", async () => {
    const drawing = { projectId: "p", title: "Plan", type: "Floor plan", revision: "A", releasedBy: "j" };
    const { id } = await unwrap(drawings.createDrawing(null, drawing));
    await unwrap(drawings.createDrawing(null, { ...drawing, title: "Plan 2" }));
    const next = await unwrap(drawings.createDrawing(null, { ...drawing, revision: "B" }));
    await unwrap(drawings.setDrawingStage(null, next.id, "floorplan"));
    const all = await unwrap(drawings.listDrawings(null, "p"));
    expect(all).toHaveLength(3);
    expect(all.find(d => d.id === id)).toMatchObject({ status: "superseded", supersededBy: next.id });
    expect(all.find(d => d.id === next.id)).toMatchObject({ status: "current", revision: "B", type: "Floor plan", designStage: "floorplan", storagePath: null });
    expect(conn.prepare("SELECT DISTINCT uploaded_by FROM drawings").all()).toMatchObject([{ uploaded_by: "u" }]);
    conn.exec("UPDATE drawings SET approval_status='locked'");
    expect((await drawings.deleteDrawing(null, next.id)).ok).toBe(false);
  });

  it("retains document tags and avoids exposing unassigned project data", async () => {
    const { id } = await unwrap(library.createDocument(null, { orgId: "o", projectId: "p", title: "Wall details", sourceType: "is_code", category: "steel", authors: ["A"], tags: ["steel"] }));
    await unwrap(library.updateDocument(null, "o", id, { abstract: "Black steel" }));
    conn.exec(`INSERT INTO research_documents(id,org_id,project_id,title,source_type,document_type,category,tags)
      VALUES ('hidden','o','q','Wall details','is_code','pdf','steel','["steel"]');
      INSERT INTO research_collections(id,org_id,name,created_by) VALUES ('c','o','Walls','u');`);
    expect(await unwrap(library.listDocuments(null, "o", { tags: ["steel"] }))).toMatchObject([{ id, authors: ["A"], tags: ["steel"] }]);
    expect(await unwrap(library.searchDocuments(null, "o", "black details"))).toMatchObject([{ id }]);
    expect(await unwrap(library.getDocument(null, "o", "hidden"))).toBeNull();
    expect((await library.addDocumentToCollection(null, "c", "hidden")).ok).toBe(false);
    await unwrap(library.addDocumentToCollection(null, "c", id));
    expect(await unwrap(library.listCollectionDocuments(null, "c"))).toMatchObject([{ documentId: id }]);
    await unwrap(library.removeDocumentFromCollection(null, "c", id));
    expect(await unwrap(library.listCollectionDocuments(null, "c"))).toEqual([]);
  });

  it("resolves the five spatial levels without crossing organization or project boundaries", async () => {
    conn.exec(`
      INSERT INTO sites (id,project_id,organization_id,name) VALUES ('s','p','o','Site');
      INSERT INTO buildings (id,site_id,organization_id,name) VALUES ('b','s','o','Building');
      INSERT INTO spatial_floors(id,building_id,name,floor_number) VALUES ('f','b','Upper',2);
      INSERT INTO zones(id,floor_id,name) VALUES ('z','f','Residential');
      INSERT INTO rooms(id,zone_id,name) VALUES ('r','z','Bedroom');
    `);
    expect(await unwrap(spaces.listSites(null, "p"))).toMatchObject([{ id: "s" }]);
    expect(await unwrap(spaces.listBuildings(null, "s"))).toMatchObject([{ id: "b" }]);
    expect(await unwrap(spaces.listFloors(null, "b"))).toMatchObject([{ level: 2 }]);
    expect(await unwrap(spaces.listZones(null, "f"))).toMatchObject([{ zoneName: "Residential" }]);
    expect(await unwrap(spaces.listRooms(null, "z"))).toMatchObject([{ roomName: "Bedroom" }]);
    conn.exec("UPDATE project_members SET removed_at=datetime('now') WHERE profile_id='u'");
    expect((await spaces.listRooms(null, "z")).ok).toBe(false);
  });
});
