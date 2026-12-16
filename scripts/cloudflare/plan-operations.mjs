// Offline only. Input arrays use Supabase column names and ISO strings.
// Supply invoice_creators as reviewed {invoice_id, profile_id} pairs.
// This checks header compatibility only, not line items or payment reconciliation.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function text(value, field) {
  check(typeof value === "string" && value.trim() && !value.includes("\0"), field);
  return value;
}

function date(value, field) {
  if (value == null) return null;
  check(/^\d{4}-\d{2}-\d{2}$/.test(text(value, field)) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value), field);
  return value;
}

function index(rows, field = "id") {
  const byId = new Map();
  for (const row of rows) {
    const id = text(row[field], field);
    check(!byId.has(id), "duplicate " + field);
    byId.set(id, row);
  }
  return byId;
}

function task(row, milestones) {
  const status = new Map([["pending", "todo"], ["in_progress", "in_progress"], ["completed", "done"]]).get(row.status);
  check(status, "status");
  check(["high", "medium", "low"].includes(row.priority), "priority");
  check(Number.isSafeInteger(row.version) && row.version > 0, "version");
  if (row.milestone_id != null) {
    check(milestones.get(row.milestone_id)?.project_id === row.project_id, "milestone_id");
  }
  for (const field of ["created_at", "updated_at"]) {
    check(Number.isFinite(Date.parse(text(row[field], field))), field);
    date(row[field].slice(0, 10), field);
  }
  if (row.assignee_name != null) text(row.assignee_name, "assignee_name");
  return {
    milestone_id: row.milestone_id ?? null, title: text(row.title, "title"),
    assignee_name: row.assignee_name ?? null, priority: row.priority, status,
    version: row.version, created_at: row.created_at, updated_at: row.updated_at,
  };
}

function rate(value, field) {
  check(/^[0-9]{1,2}(\.\d{1,2})?$/.test(text(String(value), field)) &&
    ["string", "number"].includes(typeof value), field);
  return Number(value);
}

function invoice(row, creators, members, phases, retainers) {
  for (const field of ["paid_date", "milestone_id", "razorpay_payment_link_id", "razorpay_status", "razorpay_payment_at"]) {
    check(row[field] == null, "unsupported " + field);
  }
  for (const [field, refs] of [["phase_id", phases], ["retainer_id", retainers]]) {
    if (row[field] != null) check(refs.get(row[field])?.project_id === row.project_id, field);
  }
  const created_by = creators.get(row.id)?.profile_id;
  check(members.has(JSON.stringify([row.project_id, created_by])), "created_by");
  const status = new Map([["sent", "unpaid"], ["overdue", "unpaid"], ["paid", "paid"], ["cancelled", "void"]]).get(row.status);
  check(status, "status");
  check(row.issued_date != null, "issued_date");
  check(["string", "number"].includes(typeof row.amount) && /^\d+$/.test(String(row.amount)), "amount");
  const subtotal = Number(row.amount);
  const gst_rate = rate(row.gst, "gst");
  const tds_rate = rate(row.tds, "tds");
  // Source amount is whole rupees. Compute taxes in paise before converting to REAL.
  const tax = percent => Number((BigInt(subtotal) * BigInt(Math.round(percent * 100)) + 50n) / 100n);
  const gst = tax(gst_rate);
  const tds = tax(tds_rate);
  check(Number.isSafeInteger(subtotal * 100 + gst), "amount");
  const period_from = date(row.period_from, "period_from");
  const period_to = date(row.period_to, "period_to");
  check((!period_from && !period_to) || (period_from && period_to && period_from <= period_to), "period");
  if (row.source != null) text(row.source, "source");
  return {
    invoice_number: text(row.no, "no"), issue_date: date(row.issued_date, "issued_date"),
    subtotal, gst_rate, tds_rate, gst_amount: gst / 100, tds_amount: tds / 100,
    total_amount: (subtotal * 100 + gst - tds) / 100, status, overdue: Number(row.status === "overdue"),
    created_by, source: row.source ?? null, period_from, period_to,
    phase_id: row.phase_id ?? null, retainer_id: row.retainer_id ?? null,
  };
}

export function planOperations({
  projects, project_members, tasks, invoices, invoice_creators = [],
  milestones = [], fee_phases = [], retainers = [],
}) {
  check([projects, project_members, tasks, invoices, invoice_creators, milestones, fee_phases, retainers].every(Array.isArray), "expected arrays");
  const tenants = index(projects);
  const creators = index(invoice_creators, "invoice_id");
  const members = new Set(project_members.filter(m => m.removed_at == null)
    .map(m => JSON.stringify([text(m.project_id, "project_id"), text(m.profile_id, "profile_id")])));
  const dependencies = [milestones, fee_phases, retainers].map(rows => index(rows));
  const rejected = [];
  function plan(table, rows, map) {
    const ids = new Set();
    const numbers = new Set();
    return rows.flatMap((row, i) => {
      try {
        const id = text(row?.id, "id");
        check(!ids.has(id), "duplicate id");
        ids.add(id);
        const project_id = text(row.project_id, "project_id");
        text(tenants.get(project_id)?.org_id, "missing project or org");
        const result = { id, project_id, due_date: date(row.due_date, "due_date"), ...map(row) };
        if (table === "invoices") {
          const key = JSON.stringify([project_id, result.invoice_number]);
          check(!numbers.has(key), "duplicate invoice number");
          numbers.add(key);
        }
        return [result];
      } catch (error) {
        rejected.push({ table, index: i, reason: error.message });
        return [];
      }
    });
  }
  return {
    tasks: plan("tasks", tasks, row => task(row, dependencies[0])),
    invoices: plan("invoices", invoices, row => invoice(row, creators, members, dependencies[1], dependencies[2])),
    rejected,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { tasks, invoices, rejected } = planOperations(JSON.parse(readFileSync(process.argv[2], "utf8")));
    console.log(JSON.stringify({ tasks: tasks.length, invoices: invoices.length, rejected }));
    if (rejected.length) process.exitCode = 1;
  } catch {
    console.error("Invalid snapshot. Usage: node scripts/cloudflare/plan-operations.mjs snapshot.json");
    process.exitCode = 2;
  }
}
