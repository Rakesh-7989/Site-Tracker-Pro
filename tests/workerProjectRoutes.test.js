// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkerHarness } from "./helpers/workerHarness";

const site = "/projects/p";
const date = "2026-05-20";
const other = { user: "other" };
const viewer = { user: "viewer" };
const pm = { user: "pm" };

describe.skipIf(!process.getBuiltinModule?.("node:sqlite"))("Worker project API with migrated D1 schema", () => {
  let worker;
  beforeEach(() => { worker = createWorkerHarness(); });
  afterEach(() => worker.close());

  async function send(status, method, path, body, options) {
    const result = await worker.request(method, path, body, options);
    expect(result.status, `${method} ${path} ${result.body?.error || ""}`).toBe(status);
    expect(result.body.ok).toBe(status < 400);
    if (status >= 400) expect(result.body.error).toEqual(expect.any(String));
    return result.body;
  }
  const get = (path, options) => send(200, "GET", path, undefined, options);
  const post = (path, input, options) => send(201, "POST", path, input, options);
  const patch = (path, input, options) => send(200, "PATCH", path, input, options);
  const remove = (path, options) => send(200, "DELETE", path, undefined, options);

  it("creates projects for the active org and checks membership even for signed requests", async () => {
    await send(401, "GET", "/projects", undefined, { user: null });
    await send(401, "GET", site, undefined, { token: "invalid" });
    await send(400, "GET", site, undefined, { orgId: null });
    await send(403, "GET", "/projects?org_id=x");
    await send(403, "GET", site, undefined, { headers: { "X-Org-Id": "x" } });
    await send(403, "POST", "/projects", { name: "Tower" }, viewer);
    await send(400, "POST", "/projects", "{");
    await send(400, "POST", "/projects", {});
    const { id } = await post("/projects", { name: "Office", budget: 50000, org_id: "x" });
    expect((await get(`/projects/${id}`, viewer)).project).toMatchObject({
      id, name: "Office", budget: 50000, org_id: "o", type: "construction",
    });
    await send(404, "GET", `/projects/${id}`, undefined, other);
    expect((await get("/projects", other)).projects.map(p => p.id)).toEqual(["q"]);
    const second = await post("/projects", { name: "Lake", type: "interior" });
    expect((await get("/projects", pm)).projects).toContainEqual(
      expect.objectContaining({ id: second.id, type: "interior", budget: 0 }),
    );
    worker.sql.exec("UPDATE org_members SET status='suspended' WHERE profile_id='pm'");
    await send(403, "GET", site, undefined, pm);
  });

  it("links tasks to milestones and handles missing, completed and deleted records", async () => {
    const milestones = `${site}/milestones`;
    const tasks = `${site}/tasks`;
    const milestone = await post(milestones, { title: "Handover", description: "Phase 2", dueDate: date, weight: 3, orderIndex: 2 });
    const start = await post(milestones, { title: "Survey" });
    const task = await post(tasks, {
      title: "Check finish", description: "Unit 1", milestoneId: milestone.id, assigneeId: "pm", dueDate: date, priority: "high",
    });
    const prep = await post(tasks, { title: "Visit" }, pm);
    expect((await get(tasks, pm)).tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: task.id, assignee_id: "pm", priority: "high", milestone_id: milestone.id, due_date: date }),
      expect.objectContaining({ id: prep.id, assignee_id: "pm", priority: "medium", status: "todo" }),
    ]));
    expect((await get(milestones)).milestones).toMatchObject([
      { id: start.id, weight: 1, order_index: 0 }, { id: milestone.id, weight: 3, order_index: 2 },
    ]);
    expect(await get(`${site}/risk-signals`)).toMatchObject({ signals: [], riskSignals: [] });
    for (const [path, id, status] of [[tasks, task.id, "done"], [milestones, milestone.id, "completed"]]) {
      const url = `${path}/${id}`;
      await send(400, "POST", path, {});
      await send(400, "PATCH", url, {});
      await send(403, "DELETE", url, undefined, viewer);
      await send(403, "PATCH", url, { status }, other);
      expect(await patch(url, { status }, pm)).toMatchObject({ id, status });
      expect((await get(path))[path.split("/").pop()]).toContainEqual(expect.objectContaining({ id, status }));
      expect((await remove(url)).deleted).toBe(true);
      expect((await remove(url)).deleted).toBe(false);
      await send(404, "PATCH", url, { status });
    }
  });
});
