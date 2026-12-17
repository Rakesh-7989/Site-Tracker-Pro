// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { site } from "../workers/api/src/actions/site";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const ctx = { orgId: "org", userId: "pm", role: "pm", isAdmin: false };

describe.skipIf(!sqlite)("site workflows against local Cloudflare migrations", () => {
  let db;
  const adapter = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: () => stmt.get(...args),
        all: () => ({ results: stmt.all(...args) }),
        run: () => ({ meta: stmt.run(...args) }),
      }) };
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
  const run = (action, input, actor = ctx) => site(adapter, actor, action, input);
  const projectId = "p";
  beforeEach(() => {
    db = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
      db.exec(readFileSync(dir + "/" + file, "utf8"));
    }
    db.exec(`
      INSERT INTO organizations (id,slug,name,org_type) VALUES ('org','org','Org','builder'), ('other','other','Other','builder');
      INSERT INTO projects (id,org_id,name,type) VALUES ('p','org','First','construction'),('q','org','Second','construction');
      INSERT INTO users (id,email,full_name) VALUES ('pm','pm@example.com','Project Manager');
      INSERT INTO project_members (project_id,profile_id,role) VALUES ('p','pm','pm');
      INSERT INTO leads (id, org_id, name) VALUES ('lead','org','Prospect');
    `);
  });
  afterEach(() => db.close());

  it("rejects edits outside assigned projects and stale statuses", async () => {
    const task = { projectId, title: "Pour slab", assigneeName: "Raja" };
    await expect(run("createTask", { ...task, projectId: "q" })).rejects.toThrow(/membership/);
    await expect(run("createTask", task, { ...ctx, role:"viewer" })).rejects.toThrow(/Read-only/);
    const { id } = await run("createTask", task);
    const edit = { id, table: "tasks", status: "in_progress", expectedVersion: 1 };
    await expect(run("status", edit)).resolves.toEqual({ ok: true });
    await expect(run("status", edit)).resolves.toEqual({ conflict: true });
    expect(db.prepare("SELECT version,assignee_name FROM tasks WHERE id=?").get(id)).toMatchObject({ version: 2, assignee_name:"Raja" });
    await expect(run("delete", edit, { ...ctx, orgId: "other" })).rejects.toThrow();
    await expect(run("delete", edit)).resolves.toEqual({ ok: true });
  });

  it("persists daily reports and updates statutory records in place", async () => {
    const { id } = await run("createUpdate", { projectId, authorId:"fake", notes:"Slab complete", workersCount:4 });
    expect(await run("listUpdates", { projectId })).toMatchObject([{ id, authorName:"Project Manager", workersCount:4 }]);
    await run("deleteUpdate",{ id });
    const approval = await run("saveStatutory", { projectId, title:"Fire", kind:"fire" });
    await run("saveStatutory", { projectId, title:"Fire certificate", id:approval.id, status:"applied" });
    await run("status", { table:"statutory_approvals", id:approval.id, status:"approved" });
    expect(db.prepare("SELECT title,status FROM statutory_approvals").all()).toEqual([{ title:"Fire certificate", status:"approved" }]);
  });

  it("checks kiosk worker scope, clock order and duplicates, and preserves overtime", async () => {
    db.exec("INSERT INTO labour_register(id, project_id, name, trade) VALUES ('w','p','Asha','Carpentry')");
    const input = { projectId, workerId:"w", attendeeName:"Asha", date:"2026-12-11", inTime:"09:15:00" };
    const { id } = await run("clockIn", input);
    await expect(run("clockIn", input)).rejects.toThrow(/Already/);
    await expect(run("clockOut",{ id, outTime:"07:30" })).rejects.toThrow();
    await run("clockOut",{ id, outTime:"17:45" });
    expect(await run("kiosk",input)).toMatchObject({ logs:[{ id, hours:8.5, trade:"Carpentry" }] });
    await run("recordAttendance",{ projectId, kind:"visitor", attendeeName:"Joe", status:"present", hours:9, overtime:1 });
    expect(await run("listAttendance", { projectId })).toContainEqual(expect.objectContaining({ attendeeName:"Joe", overtime:1 }));
  });

  it("converts quotations and leads exactly once and enforces organization scope", async () => {
    const leadId = "lead";
    const meeting = await run("addMeeting",{ leadId, scheduledAt:"2026-12-11", outcome:"pending" });
    await run("setMeetingOutcome",{ id:meeting.id, outcome:"done" });
    expect(await run("listMeetings",{leadId})).toMatchObject([{ outcome:"done" }]);
    const quote = await run("addQuotation",{ leadId, title:"Phase one", amount:125 });
    await expect(run("acceptQuotation", { quotationId:quote.id })).rejects.toThrow();
    await run("setQuoteStatus",{ id:quote.id, status:"accepted" });
    const agreement = await run("acceptQuotation", { quotationId:quote.id });
    expect(agreement.amount).toBe(125);
    expect(await run("acceptQuotation", { quotationId:quote.id })).toEqual(agreement);
    await run("setAgreementStatus", { id:agreement.id, status:"signed", signedBy:"Client" });
    expect(await run("listAgreements", { leadId },{ ...ctx, orgId:"other" })).toEqual([]);
    const input = { orgId:ctx.orgId, leadId, name:"Build", type:"construction", budget:125 };
    const result = await run("convertLead",input);
    await expect(run("convertLead",input)).rejects.toThrow(/previously/);
    expect(db.prepare("SELECT stage,converted_project_id FROM leads").get()).toEqual({stage:"won",converted_project_id:result.projectId});
  });
});
