import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudflareAuth } from "@/lib/api/cloudflareClient";
import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { VERSION_CONFLICT_ERROR } from "@/lib/versionedUpdate";
import * as attendance from "@/app/queries/attendanceQueries";
import * as issues from "@/app/queries/issueQueries";
import * as materials from "@/app/queries/materialRequestQueries";
import * as milestones from "@/app/queries/milestoneQueries";
import * as quality from "@/app/queries/qualityQueries";
import * as shifts from "@/app/queries/shiftQueries";
import * as site from "@/app/queries/siteOpsQueries";
import * as tasks from "@/app/queries/taskQueries";

// Exercise the real Cloudflare adapter. No query should reach the Supabase client.
const request = vi.fn<typeof fetch>();
const from = vi.fn();
const db = { from } as unknown as TypedSupabaseClient;
const projectId = "site-7";
const id = "row-3";
const date = "2026-04-08";
const denied = { ok: false, error: "Project access denied" };
const saved = { ok: true, data: { ok: true } };

beforeEach(() => {
  vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
  vi.spyOn(cloudflareAuth, "getToken").mockReturnValue("site-session");
  vi.stubGlobal("fetch", request.mockReset());
  from.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  expect(from).not.toHaveBeenCalled();
});

function reply(payload: object, status = 200) {
  request.mockResolvedValueOnce(Response.json({ ok: true, ...payload }, { status }));
}

function expectRequest(method: string, path: string, body?: object) {
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(String(url).endsWith(path)).toBe(true);
  expect(init?.method).toBe(method);
  expect(init?.headers).toMatchObject({ Authorization: "Bearer site-session" });
  expect(init?.body ? JSON.parse(String(init.body)) : undefined).toStrictEqual(body);
}

describe("Cloudflare project reads", () => {
  const lists = [
    {
      path: "materials", key: "materials", list: site.listMaterials,
      row: { material: "Steel", quantity: 0, delivery_date: date, status: "unknown" },
      expected: { material: "Steel", quantity: "0", deliveryDate: date, supplier: null, status: "expected" },
    },
    {
      path: "safety", key: "incidents", list: site.listSafety,
      row: { description: "Leak", action_taken: "Isolated", incident_date: date, status: "escalated", severity: "major" },
      expected: { description: "Leak", actionTaken: "Isolated", incidentDate: date, status: "escalated", severity: "major" },
    },
    {
      path: "inspections", key: "inspections", list: site.listInspections,
      row: { inspector_name: "Priya", scheduled_date: date, result: "conditional" },
      expected: { inspectorName: "Priya", scheduledDate: date, scope: null, result: "conditional" },
    },
    {
      path: "punch", key: "punchItems", list: site.listPunch,
      row: { defect: "Cracked tile", assigned_to: 13, severity: "critical", status: "legacy" },
      expected: { defect: "Cracked tile", assignedTo: "13", severity: "critical", status: "open", trade: null },
    },
    {
      path: "submittals", key: "submittals", list: site.listSubmittals,
      row: { no: 9, submitted_by: 3, submitted_at: date, reviewer_role: "manager", status: "approved_w_comments" },
      expected: { no: "9", submittedBy: "3", submittedAt: date, reviewerRole: "manager", status: "approved_w_comments" },
    },
    {
      path: "permits", key: "permits", list: site.listPermits,
      row: { kind: "fire", issuing_authority: "City", ref_no: 3, cost: "800.50", valid_until: date },
      expected: { kind: "fire", issuingAuthority: "City", refNo: "3", cost: 800.5, validUntil: date, issuedAt: null },
    },
    {
      path: "worklogs", key: "worklogs", list: site.listWorklogs,
      row: { profile_id: 7, hours: "1.5", task_id: 8, activity: "Wiring" },
      expected: { profileId: "7", hours: 1.5, taskId: "8", activity: "Wiring", notes: null },
    },
    {
      path: "equipment", key: "equipment", list: site.listEquipment,
      row: { asset_no: 11, ownership: "hire", rate_per_day: "30", next_maintenance: date, operator_name: "Sri" },
      expected: { assetNo: "11", ownership: "hire", ratePerDay: 30, nextMaintenance: date, operatorName: "Sri" },
    },
    {
      path: "measurement-book", key: "entries", list: site.listMeasurementBook,
      row: { mb_no: "MB-4", page_no: "2", length: "1.25", qty: "2.5", amount: "0", measured_at: date },
      expected: { mbNo: "MB-4", pageNo: 2, length: 1.25, qty: 2.5, amount: 0, measuredAt: date, verifiedAt: null },
    },
    {
      path: "corrective-actions", key: "actions", list: quality.listCorrectiveActions,
      row: { inspection_id: 7, assigned_to: 9, opened_by_name: "Ravi", priority: "critical", due_date: date },
      expected: { projectId, inspectionId: "7", assignedTo: "9", openedByName: "Ravi", priority: "critical", dueDate: date },
    },
    {
      path: "material-requests", key: "materialRequests", list: materials.listMaterialRequests,
      row: { qty: "2.25", need_date: date, requested_by_name: "Ravi", po_id: 8, status: "ordered" },
      expected: { qty: 2.25, needDate: date, requestedByName: "Ravi", poId: "8", status: "ordered", approvedByName: null },
    },
    {
      path: "shifts", key: "shifts", list: shifts.listShiftRoster,
      row: { labour_id: 8, worker_name: "Sara", shift_date: date, shift_name: "night", start_time: "22:00" },
      expected: { labourId: "8", workerName: "Sara", shiftDate: date, shiftName: "night", startTime: "22:00", endTime: null },
    },
    {
      path: "tasks", key: "tasks", list: tasks.listTasks,
      row: { assignee_name: "Dev", due_date: date, priority: "critical", status: "review", version: 4 },
      expected: { assigneeName: "Dev", dueDate: date, priority: "high", status: "in_progress", version: 4 },
    },
    {
      path: "issues", key: "issues", list: issues.listIssues,
      row: { reported_date: date, status: "legacy", severity: "unknown" },
      expected: { reportedDate: date, resolvedDate: null, status: "open", severity: "medium", version: 1 },
    },
    {
      path: "milestones", key: "milestones", list: milestones.listMilestones,
      row: { order_index: "3", completed_date: date, status: "completed", version: 8 },
      expected: { sortOrder: 3, completedDate: date, dueDate: null, status: "completed", version: 8 },
    },
  ];

  it.each(lists)("normalizes $path rows from the project route", async ({ path, key, list, row, expected }) => {
    reply({ [key]: [{ id: 42, ...row }] });
    expect(await list(db, projectId)).toMatchObject({ ok: true, data: [{ id: "42", ...expected }] });
    expectRequest("GET", `/projects/${projectId}/${path}`);
  });

  it.each(lists)("distinguishes denied $path reads from empty results", async ({ list }) => {
    reply(denied, 403);
    expect(await list(db, projectId)).toEqual(denied);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("maps both completed task formats and defaults unversioned tasks", async () => {
    reply({ tasks: [{ id: "1", status: "done" }, { id: "2", status: "completed" }, { id: "3", status: "todo" }] });
    expect(await tasks.listTasks(db, projectId)).toMatchObject({
      ok: true, data: [{ status: "completed" }, { status: "completed" }, { status: "pending", version: 1, title: "Untitled" }],
    });
  });
});

describe("Cloudflare project creation payloads", () => {
  const creates = [
    {
      path: "materials", body: { material: "Bricks", quantity: "30", deliveryDate: null },
      create: () => site.createMaterial(db, { projectId, material: "Bricks", quantity: "30", deliveryDate: null, loggedBy: "local" }),
    },
    {
      path: "safety", body: { description: "Leak", severity: "major", actionTaken: "Isolated" },
      create: () => site.createSafety(db, { projectId, description: "Leak", severity: "major", actionTaken: "Isolated", reportedBy: "local" }),
    },
    {
      path: "inspections", body: { type: "Electrical", scope: "Floor 1" },
      create: () => site.createInspection(db, { projectId, type: "Electrical", scope: "Floor 1", inspectorId: "local", scheduledDate: null }),
    },
    {
      path: "punch", body: { location: "Lobby", defect: "Crack", severity: "high" },
      create: () => site.createPunch(db, { projectId, location: "Lobby", defect: "Crack", severity: "high", reportedBy: "local" }),
    },
    {
      path: "submittals", body: { no: "A1", type: "shop_drawing", title: "Ceiling" },
      create: () => site.createSubmittal(db, { projectId, no: "A1", type: "shop_drawing", title: "Ceiling" }),
    },
    {
      path: "permits", body: { kind: "fire", cost: 0, appliedAt: date },
      create: () => site.createPermit(db, { projectId, kind: "fire", cost: 0, appliedAt: date }),
    },
    {
      path: "worklogs", body: { profileId: "u1", date, activity: "Wiring", hours: 1.5, taskId: "t1" },
      create: () => site.createWorklog(db, { projectId, profileId: "u1", date, activity: "Wiring", hours: 1.5, taskId: "t1" }),
    },
    {
      path: "equipment", body: { name: "Mixer", ownership: "rental", ratePerDay: 42 },
      create: () => site.createEquipment(db, { projectId, name: "Mixer", ownership: "rental", ratePerDay: 42 }),
    },
    {
      path: "measurement-book", body: { mbNo: "MB-1", description: "Wall", qty: 2, breadth: 1.2, rate: 0 },
      create: () => site.createMbEntry(db, { projectId, mbNo: "MB-1", description: "Wall", qty: 2, breadth: 1.2, rate: 0 }),
    },
    {
      path: "issues", body: { title: "Broken light", severity: "low" },
      create: () => issues.createIssue(db, { projectId, title: "Broken light", severity: "low", reportedBy: "local" }),
    },
    {
      path: "milestones", body: { title: "Handover", orderIndex: 0 },
      create: () => milestones.createMilestone(db, { projectId, title: "Handover", sortOrder: 0, dueDate: null }),
    },
    {
      path: "corrective-actions", body: { description: "Repair", inspectionId: "i7" },
      create: () => quality.createCorrectiveAction(db, { projectId, description: "Repair", inspectionId: "i7", dueDate: null }),
    },
    {
      path: "material-requests", body: { item: "Cement", qty: 2, unit: "bags", needDate: date },
      create: () => materials.createMaterialRequest(db, { projectId, item: "Cement", qty: 2, unit: "bags", needDate: date, reason: null }),
    },
    {
      path: "shifts", body: { workerName: "Dev", shiftDate: date, shiftName: "night", startTime: "22:00" },
      create: () => shifts.createShiftRoster(db, { projectId, workerName: "Dev", shiftDate: date, shiftName: "night", startTime: "22:00" }),
    },
  ];

  it.each(creates)("posts only worker fields for $path", async ({ path, body, create }) => {
    reply({ id });
    expect(await create()).toEqual({ ok: true, data: { id } });
    expectRequest("POST", `/projects/${projectId}/${path}`, body);
  });

  it.each(creates)("preserves the worker error on denied $path creation", async ({ create }) => {
    reply(denied, 403);
    expect(await create()).toEqual(denied);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("creates assigned tasks via the site action", async () => {
    const input = { projectId, title: "Pour slab", assigneeName: "Priya", dueDate: date };
    reply({ data: { id } });
    expect(await tasks.createTask(db, input)).toEqual({ ok: true, data: { id } });
    expectRequest("POST", "/actions/site/createTask", input);
  });
});

describe("Cloudflare guarded writes", () => {
  const opts = { expectedVersion: 7 };
  const updates = [
    { table: "tasks", status: "done", write: () => tasks.setTaskStatus(db, id, "completed", opts) },
    { table: "tasks", status: "todo", write: () => tasks.setTaskStatus(db, id, "pending", opts) },
    { table: "tasks", status: "in_progress", write: () => tasks.setTaskStatus(db, id, "in_progress", opts) },
    { table: "issues", status: "resolved", write: () => issues.setIssueResolved(db, id, true, "local", opts) },
    { table: "issues", status: "open", write: () => issues.setIssueResolved(db, id, false, "local", opts) },
    { table: "milestones", status: "completed", write: () => milestones.setMilestoneStatus(db, id, "completed", opts) },
  ];

  it.each(updates)("guards $table → $status with the version read", async ({ table, status, write }) => {
    reply(saved);
    expect(await write()).toEqual(saved);
    expectRequest("POST", "/actions/site/status", { table, id, status, expectedVersion: 7 });
  });

  it.each(updates)("surfaces stale $table → $status without retrying", async ({ write }) => {
    reply({ data: { conflict: true } });
    expect(await write()).toEqual({ ok: false, conflict: true, error: VERSION_CONFLICT_ERROR });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(updates)("does not mislabel denied $table → $status as a conflict", async ({ write }) => {
    reply(denied, 403);
    expect(await write()).toEqual(denied);
  });

  it("only verifies measurements with a project scope", async () => {
    expect(await site.setMbStatus(db, id, "verified")).toMatchObject({ ok: false });
    expect(await site.setMbStatus(db, id, "billed", projectId)).toMatchObject({ ok: false });
    expect(request).not.toHaveBeenCalled();
    reply({ updated: true });
    expect(await site.setMbStatus(db, "mb/4", "verified", projectId)).toEqual(saved);
    expectRequest("PATCH", `/projects/${projectId}/measurement-book/mb%2F4`, { status: "verified" });
  });

  it("does not report a measurement as verified if no rows changed", async () => {
    reply({ updated: false });
    expect(await site.setMbStatus(db, id, "verified", projectId)).toEqual({ ok: false, error: "Measurement verification failed." });
  });

  it("uses the scoped inspection result endpoint when project is known", async () => {
    reply({ id });
    expect(await site.setInspectionResult(db, id, "conditional", projectId)).toEqual(saved);
    expectRequest("PATCH", `/projects/${projectId}/inspections/${id}`, { result: "conditional" });
  });
});

describe("Cloudflare site actions", () => {
  it.each([
    { table: "materials", status: "received", write: () => site.setMaterialStatus(db, id, "received") },
    { table: "safety", status: "escalated", write: () => site.setSafetyStatus(db, id, "escalated") },
    { table: "inspections", status: "pass", write: () => site.setInspectionResult(db, id, "pass") },
    { table: "punch", status: "in_progress", write: () => site.setPunchStatus(db, id, "in_progress") },
    { table: "submittals", status: "resubmit", write: () => site.setSubmittalStatus(db, id, "resubmit") },
    { table: "permits", status: "issued", write: () => site.setPermitStatus(db, id, "issued") },
    { table: "corrective_actions", status: "verified", write: () => quality.setCorrectiveStatus(db, id, "verified", { verifiedBy: "local" }) },
    { table: "attendance", status: "half_day", write: () => attendance.setAttendanceStatus(db, id, "half_day") },
  ])("routes $table status to the site worker", async ({ table, status, write }) => {
    reply(saved);
    expect(await write()).toEqual(saved);
    expectRequest("POST", "/actions/site/status", { table, id, status });
  });

  it.each([
    { table: "materials", remove: site.deleteMaterial },
    { table: "safety", remove: site.deleteSafety },
    { table: "inspections", remove: site.deleteInspection },
    { table: "punch", remove: site.deletePunch },
    { table: "submittals", remove: site.deleteSubmittal },
    { table: "permits", remove: site.deletePermit },
    { table: "worklogs", remove: site.deleteWorklog },
    { table: "equipment", remove: site.deleteEquipment },
    { table: "tasks", remove: tasks.deleteTask },
    { table: "issues", remove: issues.deleteIssue },
    { table: "milestones", remove: milestones.deleteMilestone },
    { table: "corrective_actions", remove: quality.deleteCorrectiveAction },
    { table: "attendance", remove: attendance.deleteAttendance },
    { table: "shift_roster", remove: shifts.deleteShiftRoster },
  ])("targets only the requested $table record for deletion", async ({ table, remove }) => {
    reply(saved);
    expect(await remove(db, id)).toEqual(saved);
    expectRequest("POST", "/actions/site/delete", { table, id });
  });

  it("leaves material request approver identity to procurement", async () => {
    reply(saved);
    expect(await materials.setMaterialRequestStatus(db, id, "approved", "local")).toEqual(saved);
    expectRequest("POST", "/actions/procurement/setMaterialRequestStatus", { id, status: "approved" });
  });

  it("deletes material requests through procurement", async () => {
    reply(saved);
    expect(await materials.deleteMaterialRequest(db, id)).toEqual(saved);
    expectRequest("POST", "/actions/procurement/deleteMaterialRequest", { id });
  });

  it("reads attendance from the action data envelope", async () => {
    const row = { id, attendeeName: "Priya", date, status: "present", overtime: 0 };
    reply({ data: [row] });
    expect(await attendance.listAttendance(db, projectId)).toEqual({ ok: true, data: [row] });
    expectRequest("POST", "/actions/site/listAttendance", { projectId });
  });

  it("records the attendance location and zero overtime", async () => {
    const input = { projectId, attendeeName: "Priya", date, kind: "staff", status: "present", overtime: 0, recordedBy: "u7", locationId: "l1" } as const;
    reply({ data: { id } });
    expect(await attendance.createAttendance(db, input)).toEqual({ ok: true, data: { id } });
    expectRequest("POST", "/actions/site/recordAttendance", input);
  });

  it("lets the worker compute hours at clock-out", async () => {
    reply(saved);
    expect(await attendance.clockOutAttendance(db, id, "17:00", 99)).toEqual(saved);
    expectRequest("POST", "/actions/site/clockOut", { id, outTime: "17:00" });
  });
});
