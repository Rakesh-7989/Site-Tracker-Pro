// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { reviews, publicReviews } from "../workers/api/src/actions/reviews";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const manager = { userId: "u", role: "pm", email: "manager@example.org", orgId: "o", isAdmin: false };
const client = { ...manager, userId: "c", role: "client", email: "client@example.org" };
const env = { JWT_SECRET: "test-only" };
let db;
let adapter;
const act = (verb, input, ctx = manager) => reviews(adapter, ctx, verb, input, env);
const anon = (verb, input) => publicReviews(adapter, verb, input, env);

describe.skipIf(!sqlite)("D1 drawing reviews", () => {
  beforeEach(() => {
    db = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    db.exec("PRAGMA foreign_keys = ON");
    for (const name of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) db.exec(readFileSync(dir + "/" + name, "utf8"));
    db.exec(`
      INSERT INTO users(id,email,full_name) VALUES ('u','manager@example.org','Morgan'),('c','client@example.org','Client');
      INSERT INTO organizations(id,name,slug,org_type) VALUES ('o','Org','org','builder'),('z','Other','other','builder');
      INSERT INTO projects(id,org_id,name,client_email) VALUES ('p','o','Project','client@example.org'),('q','z','Other',NULL);
      INSERT INTO project_members(project_id,profile_id,role) VALUES ('p','u','pm');
      INSERT INTO drawings(id,project_id,drawing_number,title,current_file_key,uploaded_by) VALUES
        ('a','p','A','Roof','key','u'),('b','p','B','Internal','key','u'),('z','q','Z','Outside','key','u');
    `);
    adapter = {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return { bind: (...args) => ({
          first: () => stmt.get(...args) ?? null, all: () => ({ results: stmt.all(...args) }),
          run: () => ({ meta: stmt.run(...args) }),
        }) };
      },
      batch(statements) {
        db.exec("BEGIN");
        try {
          const result = statements.map(s => s.run());
          db.exec("COMMIT");
          return result;
        } catch (e) { db.exec("ROLLBACK"); throw e; }
      },
    };
  });
  afterEach(() => db.close());
  it("records caller identity and enforces the review lifecycle", async () => {
    await expect(act("requestApproval", { drawingId: "z" })).rejects.toThrow();
    await expect(act("requestApproval", { drawingId: "a" }, client)).rejects.toThrow();
    await act("requestApproval", { drawingId: "a" });
    await act("approveDrawing", { drawingId: "a", approvedBy: "u", signature: "Signed" }, client);
    await act("lockDrawing", { drawingId: "a" });
    await expect(act("rejectDrawing", { drawingId: "a" })).rejects.toThrow();
    const result = await act("listApprovalDrawings", { projectId: "p" });
    expect(result.find(d => d.id === "a")).toMatchObject({ approvalStatus: "locked", hasSignature: true, approvedByName: "Client" });
    expect(result[0]).not.toHaveProperty("signature");
    expect((await act("listClientDrawings", { projectId: "p" }, client)).map(d => d.id)).toEqual(["a"]);
    await expect(act("listClientDrawings", { projectId: "p" }, { ...client, email: "different@example.org" })).rejects.toThrow();
  });
  it("permits threaded comments only on the same drawing and chains new revisions", async () => {
    const { id } = await act("addDrawingComment", { drawingId: "a", authorId: "c", body: "Check", x: 0, y: 1 });
    await expect(act("addDrawingComment", { drawingId: "b", parentId: id, body: "Wrong drawing" })).rejects.toThrow();
    await act("setCommentStatus", { commentId: id, status: "resolved" });
    expect((await act("listDrawingComments", { drawingId: "a" }))[0]).toMatchObject({ authorId: "u", status: "resolved" });
    await act("deleteDrawingComment", { commentId: id });
    expect(await act("listDrawingComments", { drawingId: "a" })).toEqual([]);
    const revision = { parentId: "a", projectId: "p", title: "Roof", revision: "R1" };
    await act("createRevision", revision);
    await expect(act("createRevision", revision)).rejects.toThrow();
    expect(await act("listApprovalDrawings", { projectId: "p" })).toEqual(expect.arrayContaining([
      expect.objectContaining({ parentId: "a", revision: "R1" }),
      expect.objectContaining({ id: "a", status: "superseded" }),
    ]));
  });
  it("requires both factors, counts one verified view, and revokes active grants", async () => {
    await act("requestApproval", { drawingId: "a" });
    const { id, token, otp } = await act("createShareLink", { projectId: "p", needOtp: true, password: "test-pass", maxViews: 1 });
    expect(await anon("validateShareLink", { token })).toMatchObject({ valid: true, requiresPassword: true, requiresOtp: true });
    await expect(anon("fetchSharePayload", { token, password: "wrong", otp })).rejects.toThrow();
    await expect(anon("fetchSharePayload", { token, password: "test-pass" })).rejects.toThrow();
    const payload = await anon("fetchSharePayload", { token, password: "test-pass", otp });
    expect(payload.drawings.map(d => d.id)).toEqual(["a"]);
    expect(payload.project).not.toHaveProperty("client_email");
    await expect(anon("fetchSharePayload", { token, password: "test-pass", otp })).rejects.toThrow();
    const decision = { token, drawingId: "a", signature: "Signed", decision: "approved" };
    await expect(anon("approveViaShareLink", decision)).rejects.toThrow();
    decision.grant = payload.grant;
    await expect(anon("approveViaShareLink", { ...decision, drawingId: "b" })).rejects.toThrow();
    await act("setShareLinkRevoked", { id, revoked: true });
    await expect(anon("approveViaShareLink", decision)).rejects.toThrow();
    expect(db.prepare("SELECT views FROM share_links").get().views).toBe(1);
  });
  it("supports signed approval on the final permitted view, once", async () => {
    await act("requestApproval", { drawingId: "a" });
    const { token } = await act("createShareLink", { projectId: "p", maxViews: 1 });
    const { grant } = await anon("fetchSharePayload", { token });
    const decision = { token, grant, drawingId: "a", signature: "Signed", decision: "approved" };
    expect(await anon("approveViaShareLink", decision)).toEqual({ drawingId: "a", newStatus: "approved" });
    await expect(anon("approveViaShareLink", decision)).rejects.toThrow();
  });
});
