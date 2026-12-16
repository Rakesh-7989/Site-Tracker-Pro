import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as billing from "@/app/queries/billingQueries";
import * as finance from "@/app/queries/financeQueries";
import * as measurements from "@/app/queries/mbRaQueries";
import * as payment from "@/app/queries/paymentQueries";
import * as receipts from "@/app/queries/receiptQueries";
import * as org from "@/auth/activeOrgStore";
import { cloudflareAuth } from "@/lib/api/cloudflareClient";

// Exercise the real query → client boundary. Only the HTTP response is simulated.
const http = vi.fn<typeof fetch>();
const projectId = "p";
const day = "2026-05-15";
const period = { periodFrom: "2026-05-01", periodTo: "2026-05-31" };
const saved = { ok: true };
const denied = { ok: false, error: "Forbidden" };

beforeEach(() => {
  vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
  vi.spyOn(cloudflareAuth, "getToken").mockReturnValue("test-session");
  vi.spyOn(org, "readActiveOrgId").mockReturnValue("org");
  vi.stubGlobal("fetch", http.mockReset());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(day + "T23:59:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function reply(json: object, status = 200) {
  http.mockResolvedValueOnce(Response.json(json, { status }));
}

function checkRequest(path: string, body?: object) {
  const [url, init] = http.mock.calls.at(-1)!;
  expect(String(url).endsWith(path)).toBe(true);
  expect(init?.method).toBe(body ? "POST" : "GET");
  expect(init?.body && JSON.parse(String(init.body))).toEqual(body);
  const headers = new Headers(init?.headers);
  const isPublic = path.startsWith("/actions/publicFinance/");
  expect(headers.get("Authorization")).toBe(isPublic ? null : "Bearer test-session");
  expect(headers.get("X-Org-Id")).toBe(isPublic ? null : "org");
}

async function action(verb: string, input: object, data: unknown, query: () => Promise<unknown>) {
  reply({ ok: true, data });
  expect(await query()).toEqual({ ok: true, data });
  checkRequest("/actions/finance/" + verb, input);
}

function unwrap<T>(result: finance.Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

describe("Cloudflare invoices and expense records", () => {
  it("maps D1 rates, legacy aliases and payment states before calculating billed revenue", async () => {
    reply({ invoices: [
      {
        id: 1, invoice_number: "I-1", subtotal: "500", gst_rate: "18", tds_rate: "2",
        status: "partially_paid", issue_date: day, source: "hourly",
        period_from: period.periodFrom, period_to: period.periodTo, phase_id: 3,
        razorpay_payment_link_id: "pay", razorpay_status: "created",
        invoice_lines: [{ id: 41, description: "Site visit", qty: "2.5", unit_price: "200", amount: "500" }],
      },
      { id: 2, no: "I-2", amount: "600", gst: 0, tds: 0, issued_date: day,
        status: "void", source: "retainer", retainer_id: 7, lines: [{}] },
      { id: 3, status: "paid", subtotal: 200, source: "retainer" },
      { id: 4, status: "draft" },
      { id: 5, status: "unpaid" },
      { id: 6, status: "unpaid", overdue: 1 },
      { id: 7, status: "unknown" },
    ] });
    const rows = unwrap(await finance.listInvoices(null, projectId));
    checkRequest("/projects/p/invoices");
    expect(rows.map(r => r.status)).toEqual(["sent", "cancelled", "paid", "sent", "sent", "overdue", "sent"]);
    expect(rows[0]).toEqual({
      id: "1", no: "I-1", amount: 500, gst: 18, tds: 2, status: "sent", issuedDate: day,
      source: "hourly", ...period, phaseId: "3", retainerId: null,
      razorpayPaymentLinkId: "pay", razorpayStatus: "created",
      lines: [{ id: "41", description: "Site visit", qty: 2.5, unitPrice: 200, amount: 500 }],
    });
    expect(rows[1]).toMatchObject({
      no: "I-2", amount: 600, gst: 0, tds: 0, issuedDate: day, retainerId: "7",
      lines: [{ id: "", description: "", qty: 0, unitPrice: 0, amount: 0 }],
    });
    expect(rows[3]).toMatchObject({ amount: 0, source: null, issuedDate: null, lines: [] });
    expect(finance.invoiceLinesTotal(rows[0].lines)).toBe(500);
    expect(billing.billedToDate(rows)).toBe(700);
    expect(billing.billedBySource(rows, "retainer")).toBe(200);
  });

  it.each([
    { rates: {}, gstRate: 18, tdsRate: 2 },
    { rates: { gst: 0, tds: 0 }, gstRate: 0, tdsRate: 0 },
  ])("dates invoices in UTC and submits tax rates $gstRate / $tdsRate", async ({ rates, gstRate, tdsRate }) => {
    reply({ id: 123 });
    expect(unwrap(await finance.createInvoice(null, { projectId, no: "I-1", amount: 500, ...rates }))).toEqual({ id: "123" });
    checkRequest("/projects/p/invoices", { invoiceNumber: "I-1", issueDate: day, subtotal: 500, gstRate, tdsRate });
  });

  it("maps sparse expense rows and lets the Worker infer the recording user", async () => {
    const fields = { category: "labor", description: "Wages", amount: 1200, paidTo: "Crew" };
    reply({ expenses: [
      { id: 1, category: "labor", description: "Wages", amount: "1200", paid_to: "Crew", expense_date: day, status: "approved" },
      { id: 2, status: "unknown" },
    ] });
    expect(unwrap(await finance.listExpenses(null, projectId))).toEqual([
      { id: "1", ...fields, expenseDate: day, status: "approved" },
      { id: "2", category: "", description: "", amount: 0, paidTo: null, expenseDate: null, status: "recorded" },
    ]);
    checkRequest("/projects/p/expenses");
    reply({ id: "e" });
    expect(unwrap(await finance.createExpense(null, { projectId, ...fields, recordedBy: "client" }))).toEqual({ id: "e" });
    checkRequest("/projects/p/expenses", fields);
  });

  it("routes changes through the correct table, leaving paid totals to the Worker", async () => {
    await action("updateRecord", { table: "invoices", id: "i", status: "paid" }, saved,
      () => finance.setInvoiceStatus(null, "i", "paid"));
    await action("updateRecord", { table: "expenses", id: "e", status: "approved" }, saved,
      () => finance.setExpenseStatus(null, "e", "approved"));
    await action("updateRecord", { table: "ra_bills", id: "r", projectId, status: "paid" }, saved,
      () => finance.setRaBillStatus(null, "r", "paid", 999, projectId));
    await action("deleteRecord", { table: "invoices", id: "i" }, saved, () => finance.deleteInvoice(null, "i"));
    await action("deleteRecord", { table: "expenses", id: "e" }, saved, () => finance.deleteExpense(null, "e"));
    await action("deleteRecord", { table: "ra_bills", id: "r" }, saved, () => finance.deleteRaBill(null, "r"));
  });

  it("retains the selected projects and billing periods, including an empty selection", async () => {
    const projectIds = ["p", "q"];
    await action("listOrgInvoices", { projectIds }, [{ id: "i", projectId, lines: [] }],
      () => billing.listOrgInvoices(null, projectIds));
    await action("listOrgRetainers", { projectIds: [] }, [], () => billing.listOrgRetainers(null, []));
    const hourly = { projectId, ...period };
    const monthly = { retainerId: "r", ...period };
    await action("generateHourlyInvoice", hourly, { id: "i1" }, () => billing.generateHourlyInvoice(null, hourly));
    await action("generateRetainerInvoice", monthly, { id: "i2" }, () => billing.generateRetainerInvoice(null, monthly));
  });
});

describe("Cloudflare measurement-backed running account bills", () => {
  it("uses the selected MB ids in one create request and maps retained amounts", async () => {
    const fields = { no: "R-1", subcontractor: "Crew", scope: "Wall", billAmount: 1000, retentionPct: 5 };
    reply({ id: "r" });
    expect(unwrap(await finance.createRaBill(null, { projectId, ...fields, mbIds: ["m1", "m2"] }))).toEqual({ id: "r" });
    checkRequest("/projects/p/ra-bills", { ...fields, mbIds: ["m1", "m2"] });
    expect(http).toHaveBeenCalledTimes(1);
    reply({ raBills: [
      { id: "r", no: "R-1", subcontractor: "Crew", scope: "Wall", bill_amount: "1000", retention_pct: "5",
        paid_amount: "950", status: "paid", bill_date: day, retention_released: 1, retention_released_at: day },
      { id: "s", status: "unknown" },
    ] });
    const rows = unwrap(await finance.listRaBills(null, projectId));
    checkRequest("/projects/p/ra-bills");
    expect(rows).toEqual([
      { id: "r", ...fields, paidAmount: 950, status: "paid", billDate: day, retentionReleased: true, retentionReleasedAt: day },
      { id: "s", no: "", subcontractor: null, scope: null, billAmount: 0, retentionPct: 0, paidAmount: 0,
        status: "submitted", billDate: null, retentionReleased: false, retentionReleasedAt: null },
    ]);
    expect(finance.raNetPayable(rows[0])).toBe(950);
  });

  it("decodes measured quantities, separates unpriced work and requests the authoritative total", async () => {
    const entry = { id: 1, page_no: "3", mb_no: "M1", description: "Wall", unit: "m", qty: "2.5", rate: "200", amount: "500", status: "verified" };
    reply({ entries: [entry] });
    const available = unwrap(await measurements.listUnlinkedMb(null, "p/1"));
    checkRequest("/projects/p%2F1/measurement-book/unlinked");
    expect(available).toEqual([{ id: "1", pageNo: 3, mbNo: "M1", description: "Wall", unit: "m", qty: 2.5, rate: 200, amount: 500, status: "verified" }]);
    reply({ entries: [entry, { id: 2 }] });
    const rows = unwrap(await measurements.listMbForRa(null, "r/1"));
    checkRequest("/ra-bills/r%2F1/measurement-book");
    expect(rows[1]).toMatchObject({ status: "recorded", amount: null, qty: 0, rate: null, pageNo: null });
    expect(measurements.mbSelectionTotal(rows)).toBe(500);
    const summary = { totalQty: 2.5, totalAmount: 500, rowCount: 2 };
    reply({ summary });
    expect(unwrap(await measurements.sumMbForRa(null, "r/1"))).toEqual(summary);
    checkRequest("/ra-bills/r%2F1/measurement-book/summary");
  });

  it("does not convert a missing measurement collection or summary to a zero balance", async () => {
    const failed = { ok: false, error: "Failed to load measurements" };
    reply({});
    expect(await measurements.listUnlinkedMb(null, projectId)).toEqual(failed);
    reply({});
    expect(await measurements.listMbForRa(null, "r")).toEqual(failed);
    reply({});
    expect(await measurements.sumMbForRa(null, "r")).toEqual(failed);
  });

  it("scopes links, drift history, recalculation and retention release", async () => {
    const raBillId = "r";
    const mbIds = ["m1", "m2"];
    const changes = [{ raBillId, oldAmount: 900, newAmount: 800, delta: -100 }];
    await action("linkMbToRa", { mbIds, raBillId }, saved, () => measurements.linkMbToRa(null, mbIds, raBillId));
    await action("unlinkMb", { mbId: "m1" }, saved, () => measurements.unlinkMb(null, "m1"));
    await action("listMbDriftsForRa", { raBillId }, [{ mbId: "m1" }], () => measurements.listMbDriftsForRa(null, raBillId));
    await action("recalcAllRaBillsFromMb", { projectId }, changes, () => measurements.recalcAllRaBillsFromMb(null, projectId));
    await action("releaseRaRetention", { raBillId }, saved, () => measurements.releaseRaRetention(null, raBillId));
  });
});

describe("Cloudflare reconciliation and public payment links", () => {
  it.each(["invoice", "ra_bill"] as const)("keeps the %s target on receipts and timeline requests", async targetType => {
    const target = { projectId, targetType, targetId: "bill" };
    const row = { ...target, amount: 100, method: "upi" as const, receivedOn: day, reference: "ref" };
    await action("addReceipt", row, { id: "r" }, () => receipts.addReceipt(null, row));
    reply({ ok: true, data: [{ id: "r", ...row, receivedByName: "User", notes: null }] });
    const rows = unwrap(await receipts.listReceipts(null, projectId, targetType, target.targetId));
    checkRequest("/actions/finance/listReceipts", target);
    expect(rows[0]).toMatchObject({ ...row, receivedByName: "User" });
    if (targetType === "invoice") {
      expect(receipts.reconcileInvoice({ amount: 500, gst: 18, tds: 2 }, rows)).toEqual({ net: 580, received: 100, outstanding: 480 });
    } else {
      expect(receipts.reconcileRaBill({ billAmount: 500, retentionPct: 5 }, rows)).toEqual({ net: 475, received: 100, outstanding: 375 });
    }
    await action("listPaymentTimeline", target, [{ kind: "payment_received", amount: 100 }],
      () => receipts.listPaymentTimeline(null, projectId, targetType, target.targetId));
    await action("deleteReceipt", { receiptId: "r" }, null, () => receipts.deleteReceipt(null, "r"));
  });

  it("keeps public requests anonymous even with an active session and uses the recorded charge", async () => {
    const requestId = "12345678-1234-1234-1234-123456789abc";
    const settings = { upiId: "shop@example", payeeName: "Shop" };
    reply({ ok: true, data: settings });
    expect(unwrap(await payment.getPaymentSettings(null))).toEqual(settings);
    checkRequest("/actions/publicFinance/getPaymentSettings", {});
    reply({ ok: true, data: { firmName: "Shop", plan: "pro", paidAmountPaise: 123450, planAmountInr: 1500 } });
    const signup = unwrap(await payment.getSignupForPay(null, requestId));
    checkRequest("/actions/publicFinance/getSignupForPay", { requestId });
    expect(payment.resolveSignupAmount(signup)).toBe(1235);
    reply({ ok: true, data: true });
    expect(unwrap(await payment.submitPaymentClaim(null, requestId, "ABC123"))).toBe(true);
    checkRequest("/actions/publicFinance/submitPaymentClaim", { requestId, utr: "ABC123" });
    reply({ ok: false, error: "Payment link unavailable." }, 400);
    expect(await payment.getSignupForPay(null, requestId)).toEqual({ ok: false, error: "Payment link unavailable." });
  });

  it("authenticates platform edits and returns permission errors", async () => {
    reply({ ok: true });
    expect(unwrap(await payment.setPlatformSetting(null, "payee_name", "Shop"))).toBe(true);
    checkRequest("/platform/payment-settings", { key: "payee_name", value: "Shop" });
    reply(denied, 403);
    expect(await payment.setPlatformSetting(null, "upi_id", "shop@example")).toEqual(denied);
  });
});
