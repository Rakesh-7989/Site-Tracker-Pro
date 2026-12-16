// @vitest-environment node
import { expect, it } from "vitest";
import { planOperations } from "../scripts/cloudflare/plan-operations.mjs";

const timestamp = "2026-01-01T00:00:00Z";
const task = { id: "t", project_id: "p", title: "Survey", priority: "high", version: 2,
  created_at: timestamp, updated_at: timestamp, status: "completed", assignee_name: "Alex" };
const invoice = { id: "i", project_id: "p", no: "A", issued_date: "2026-01-01",
  status: "overdue", amount: "101", gst: "18.00", tds: "2.50" };
const snapshot = {
  projects: [{ id: "p", org_id: "org" }],
  project_members: [{ profile_id: "u", project_id: "p" }],
  invoice_creators: [{ invoice_id: "i", profile_id: "u" }],
  tasks: [task], invoices: [invoice],
};

it("preserves task names and computes D1 invoice totals", () => {
  const result = planOperations(snapshot);
  expect(result.rejected).toEqual([]);
  expect(result.tasks[0]).toMatchObject({ status: "done", version: 2, assignee_name: "Alex" });
  expect(result.invoices[0]).toMatchObject({ invoice_number: "A", status: "unpaid", overdue: 1,
    subtotal: 101, gst_amount: 18.18, tds_amount: 2.53, total_amount: 116.65, created_by: "u" });
});

it.each([{ amount: "9007199254740993" }, { gst: null }, { status: "unknown" },
  { paid_date: "2026-01-01" }, { razorpay_status: "paid" }, { issued_date: "2025-02-29" },
  { phase_id: "missing" }, { project_id: "missing" }])("rejects incompatible invoice %j", patch => {
  const result = planOperations({ ...snapshot, invoices: [{ ...invoice, ...patch }] });
  expect(result.invoices).toEqual([]);
  expect(result.rejected).toHaveLength(1);
});

it("rejects cross-project milestones and removed creators", () => {
  const result = planOperations({ ...snapshot, milestones: [{ id: "m", project_id: "other" }],
    tasks: [{ ...task, milestone_id: "m" }],
    project_members: [{ ...snapshot.project_members[0], removed_at: timestamp }] });
  expect(result.rejected.map(r => r.reason)).toEqual(["milestone_id", "created_by"]);
});

it("detects duplicate invoice numbers within a project", () => {
  const result = planOperations({ ...snapshot, invoices: [invoice, { ...invoice, id: "j" }],
    invoice_creators: [...snapshot.invoice_creators, { invoice_id: "j", profile_id: "u" }] });
  expect(result.rejected).toEqual([{ table: "invoices", index: 1, reason: "duplicate invoice number" }]);
});
