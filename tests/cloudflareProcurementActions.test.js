// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { procurement } from "../workers/api/src/actions/procurement";

const sqlite = process.getBuiltinModule?.("node:sqlite");
describe.skipIf(!sqlite)("procurement actions using migrated SQLite", () => {
  let db;
  const ctx = { userId: "u", orgId: "o", role: "pm", isAdmin: false };
  function call(action, input, context = ctx) {
    return procurement(
      {
        prepare(sql) {
          const stmt = db.prepare(sql);
          return {
            bind: (...args) => ({
              first: () => stmt.get(...args),
              all: () => ({ results: stmt.all(...args) }),
              run: () => ({ meta: stmt.run(...args) }),
            }),
          };
        },
      },
      context,
      action,
      input,
    );
  }
  beforeEach(() => {
    db = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    for (const file of readdirSync(dir)
      .filter(f => f.endsWith(".sql"))
      .sort())
      db.exec(readFileSync(dir + "/" + file, "utf8"));
    db.exec(`
 INSERT INTO users(id,email) VALUES('u','u@org.in');
 INSERT INTO organizations(id,slug,name,org_type) VALUES ('o','org','org','builder'),('x','external','external','builder');
 INSERT INTO org_members(org_id,profile_id,role) VALUES('o','u','pm');
 INSERT INTO projects(id,org_id,name,type) VALUES ('p','o','site','construction'),('other','x','other','construction');
 INSERT INTO project_members(project_id,profile_id,role) VALUES('p','u','pm');
 INSERT INTO vendors(id,org_id,name) VALUES('v','o','vendor');
 INSERT INTO purchase_orders(id,project_id,vendor_id,po_number,total_amount,status,created_by) VALUES('po','p','v','PO',100,'issued','u');
 INSERT INTO invoices(id,project_id,invoice_number,issue_date,total_amount,created_by) VALUES('i','p','I',date('now'),100,'u'),('outside','other','X',date('now'),100,'u');
 `);
  });
  afterEach(() => db.close());
  it("scopes receipt matches, rejects stale or concurrent totals and recomputes without double counting", async () => {
    const row = { poId: "po", qty: 2, unitPrice: 50, amount: 100 };
    await expect(call("createPOReceipt", { ...row, amount: 101 })).rejects.toThrow();
    const { id } = await call("createPOReceipt", row);
    const match = { receiptId: id, invoiceId: "i", matchedAmount: 60 };
    await expect(call("matchReceiptToInvoice", { ...match, invoiceId: "outside" })).rejects.toThrow();
    const results = await Promise.allSettled([
      call("matchReceiptToInvoice", match),
      call("matchReceiptToInvoice", match),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    await expect(call("deletePoReceipt", { id })).rejects.toThrow();
    await call("matchReceiptToInvoice", { ...match, matchedAmount: 40 });
    expect(await call("listMatchedReceipts", { invoiceId: "i" })).toMatchObject([
      { matched_amount: 100, match_status: "matched" },
    ]);
    for (let i = 0; i < 2; i++) await call("recomputeAllVendorPerformance", { orgId: "o" });
    expect(db.prepare("SELECT total_pos,total_amount_invoiced,overall_score FROM vendor_performance").all()).toEqual([
      { total_pos: 1, total_amount_invoiced: 100, overall_score: 100 },
    ]);
  });
  it("keeps verdicts and audit status and blocks access outside the tenant", async () => {
    const input = { projectId: "p", title: "Site", kind: "site_visit" };
    await expect(call("upsertChecklist", input, { ...ctx, role: "viewer" })).rejects.toThrow();
    await expect(call("upsertChecklist", { ...input, projectId: "other" })).rejects.toThrow();
    const { id } = await call("upsertChecklist", input);
    await call("upsertResult", { checklistId: id, item: "A", note: "check", result: "fail" });
    await call("setChecklistStatus", { id, status: "failed" });
    expect(await call("listChecklists", input)).toMatchObject([{ status: "failed" }]);
    expect(await call("listResults", { checklistId: id })).toMatchObject([{ note: "check", result: "fail" }]);
    await expect(call("deleteChecklist", { id }, { ...ctx, orgId: "x" })).rejects.toThrow();
    const report = await call("upsertReport", input);
    await call("setReportStatus", { ...report, status: "published" });
    expect(await call("listReports", input)).toMatchObject([{ status: "published" }]);
  });
  it("locks billed time and verifies approvals and review actors", async () => {
    const input = { projectId: "p", activity: "Audit", hours: 4, date: "2026-11-01" };
    const entry = await call("createTimeEntry", input);
    await expect(
      call("approveTimeEntry", { ...entry, status: "approved" }, { ...ctx, role: "engineer" }),
    ).rejects.toThrow();
    await call("approveTimeEntry", { ...entry, status: "approved" });
    expect(await call("listTimeEntries", input)).toMatchObject([{ approval_status: "approved", approved_by: "u" }]);
    db.exec("UPDATE time_entries SET billed=1");
    await expect(call("updateTimeEntry", { ...entry, hours: 5 })).rejects.toThrow();
    await expect(call("deleteTimeEntry", entry)).rejects.toThrow();
    const { id } = await call("createDeliverable", { projectId: "p", title: "Drawing" });
    const round = await call("createReviewRound", { deliverableId: id, roundNo: 1, requestedBy: "fake" });
    await call("closeReviewRound", round);
    expect(await call("listReviewRounds", { deliverableId: id })).toMatchObject([
      { status: "closed", requestedBy: "u", closedBy: "u" },
    ]);
  });

  it("enforces current project assignments for reads, patches and nested record deletion", async () => {
    const input = { projectId: "p", title: "Scope", kind: "quality_audit" };
    const checklist = await call("upsertChecklist", input);
    const result = await call("upsertResult", { checklistId: checklist.id, item: "Site" });
    expect(await call("listOrgProjects", {})).toHaveLength(1);
    await call("setResultVerdict", { ...result, result: "pass" });
    db.exec("UPDATE project_members SET removed_at=datetime('now')");
    expect(await call("listOrgProjects", {})).toEqual([]);
    await expect(call("listChecklists", input)).rejects.toThrow();
    await expect(call("deleteResult", result)).rejects.toThrow();
    await expect(call("setChecklistStatus", { ...checklist, status: "passed" })).rejects.toThrow();
    await expect(call("deleteChecklist", checklist)).rejects.toThrow();
    await expect(call("listPOReceipts", { poId: "po" })).rejects.toThrow();
    expect(await call("listResults", { checklistId: checklist.id }, { ...ctx, isAdmin: true })).toMatchObject([
      { result: "pass" },
    ]);
  });

  it("retains fractional receipt values, names and rate-card identity on conflict", async () => {
    db.exec("UPDATE users SET full_name='Jane'");
    const card = { projectId: "p", profileId: "u", rate: 100.25, effectiveFrom: "2026-01-01" };
    const original = await call("upsertRateCard", card);
    expect(await call("upsertRateCard", { ...card, rate: 99.95 })).toEqual(original);
    expect(await call("listRateCards", card)).toMatchObject([{ profile_name: "Jane", rate: 99.95 }]);
    await call("deleteRateCard", original);
    await expect(call("upsertRateCard", card, { ...ctx, role: "designer" })).rejects.toThrow();
    const receipt = await call("createPOReceipt", { poId: "po", qty: 2, unitPrice: 20.25 });
    await call("updatePOReceipt", { ...receipt, unitPrice: 21.25 });
    expect(await call("listPOReceipts", { poId: "po" })).toMatchObject([{ received_by_name: "Jane", amount: 42.5 }]);
    await call("deletePoReceipt", receipt);
  });

  it("limits vendor portal changes and quote visibility to the linked vendor", async () => {
    const vendor = { ...ctx, role: "vendor" };
    db.exec(`UPDATE vendors SET profile_id='u';
      INSERT INTO vendors(id,org_id,name) VALUES('another','o','other');
      INSERT INTO ffe_entries(id,project_id,code,name) VALUES('ffe','p','C','Chair');`);
    expect(await call("listVendors", {}, vendor)).toMatchObject([{ id: "v" }]);
    await expect(call("updateVendorProfile", { id: "another", name: "X" }, vendor)).rejects.toThrow();
    await call("updateVendorProfile", { id: "v", name: "New" }, vendor);
    const quote = { vendorId: "v", itemName: "Chair", unitPrice: 100 };
    await expect(call("upsertQuote", { ...quote, vendorId: "another" }, vendor)).rejects.toThrow();
    const first = await call("upsertQuote", quote, vendor);
    await call("upsertQuote", { ...quote, vendorId: "another" });
    await expect(call("setQuoteStatus", { ...first, status: "selected" }, vendor)).rejects.toThrow();
    await call("attachQuote", { ...first, projectId: "p", ffeEntryId: "ffe", status: "received" });
    expect(await call("listOrgQuotes", {}, vendor)).toMatchObject([{ vendor_name: "New", status: "received" }]);
    await call("setQuoteStatus", { ...first, status: "selected" });
    expect(await call("listProjectQuotes", { projectId: "p" })).toMatchObject([{ status: "selected" }]);
    await call("deleteQuote", first);
  });

  it("checks transitions and prevents unassigned project changes to fee, retainer and materials", async () => {
    db.exec(`INSERT INTO material_requests(id,project_id,item,qty) VALUES('m','p','Sand',3);
      INSERT INTO retainers(id,project_id,title) VALUES('r','p','Work');
      INSERT INTO fee_phases(id,project_id,title) VALUES('f','p','Work');`);
    await expect(call("setMaterialRequestStatus", { id: "m", status: "received" })).rejects.toThrow();
    await call("setMaterialRequestStatus", { id: "m", status: "approved" });
    await call("updateRetainer", { id: "r", monthlyAmount: 1000 });
    await call("updateFeePhase", { id: "f", feeAmount: 200 });
    expect(db.prepare("SELECT approved_by FROM material_requests").get().approved_by).toBe("u");
    db.exec("DELETE FROM project_members");
    await expect(call("deleteRetainer", { id: "r" })).rejects.toThrow();
    await expect(call("deleteFeePhase", { id: "f" })).rejects.toThrow();
  });
});
