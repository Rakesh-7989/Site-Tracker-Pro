/**
 * SiteTrack Pro — Cloudflare Workers Phase C Finance, Procurement & Consultancy Parity Repository
 *
 * D1 queries for retainers, rate cards, PO receipts, vendor performance,
 * procurement quotes, cross-project org invoices/POs/RA bills, monthly statements,
 * project financial summaries, and vendor portal reads.
 */

import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectReadable } from "./projectAccess";

export class PhaseCParityRepository {
  constructor(private db: D1Database) {}

  private assertOwnerWrite(access: { isOwnerOrg: boolean }, label: string) {
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError(`Forbidden: Only owner organization members can ${label}.`);
    }
  }

  private async assertOrgReadable(ctx: SecurityContext, orgId: string) {
    if (ctx.orgId === orgId || ctx.role === "superadmin") return;
    const row = await this.db
      .prepare(`SELECT 1 AS ok FROM org_members WHERE org_id = ? AND profile_id = ? AND status = 'active' LIMIT 1`)
      .bind(orgId, ctx.userId)
      .first();
    if (!row) {
      throw new TenantSecurityError("Forbidden: You do not have access to this organization.");
    }
  }

  // ── Retainers ───────────────────────────────────────────────────────────────

  async listRetainers(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM retainers WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async listOrgRetainers(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM retainers r JOIN projects p ON p.id = r.project_id
         WHERE p.org_id = ? AND p.archived_at IS NULL
         ORDER BY r.created_at DESC LIMIT 300`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async createRetainer(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; title: string; monthlyAmount: number; startDate?: string; endDate?: string | null; billingDay?: number }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "create retainers");
    await this.db
      .prepare(
        `INSERT INTO retainers (id, project_id, title, monthly_amount, status, start_date, end_date, billing_day)
         VALUES (?, ?, ?, ?, 'active', COALESCE(?, date('now')), ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.title,
        Math.round(input.monthlyAmount),
        input.startDate || null,
        input.endDate || null,
        input.billingDay ?? 1
      )
      .run();
  }

  async updateRetainer(
    ctx: SecurityContext,
    projectId: string,
    retainerId: string,
    patch: { title?: string; monthlyAmount?: number; status?: string; endDate?: string | null; billingDay?: number }
  ): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update retainers");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.title !== undefined) { sets.push("title = ?"); vals.push(patch.title); }
    if (patch.monthlyAmount !== undefined) { sets.push("monthly_amount = ?"); vals.push(Math.round(patch.monthlyAmount)); }
    if (patch.status !== undefined) { sets.push("status = ?"); vals.push(patch.status); }
    if (patch.endDate !== undefined) { sets.push("end_date = ?"); vals.push(patch.endDate); }
    if (patch.billingDay !== undefined) { sets.push("billing_day = ?"); vals.push(patch.billingDay); }
    if (sets.length === 0) return true;
    vals.push(retainerId, projectId);
    const res = await this.db
      .prepare(`UPDATE retainers SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
      .bind(...vals)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteRetainer(ctx: SecurityContext, projectId: string, retainerId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete retainers");
    const res = await this.db
      .prepare(`DELETE FROM retainers WHERE id = ? AND project_id = ?`)
      .bind(retainerId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Rate Cards ──────────────────────────────────────────────────────────────

  async listRateCards(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT rc.*, u.full_name AS profile_name
         FROM rate_cards rc LEFT JOIN users u ON u.id = rc.profile_id
         WHERE rc.project_id = ? ORDER BY rc.effective_from DESC LIMIT 200`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async upsertRateCard(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; profileId: string; rate: number; effectiveFrom: string; notes?: string | null }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "manage rate cards");
    await this.db
      .prepare(
        `INSERT INTO rate_cards (id, project_id, profile_id, rate, effective_from, notes)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, profile_id, effective_from) DO UPDATE SET
           rate = excluded.rate,
           notes = excluded.notes`
      )
      .bind(input.id, projectId, input.profileId, input.rate, input.effectiveFrom, input.notes || null)
      .run();
  }

  async deleteRateCard(ctx: SecurityContext, projectId: string, cardId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete rate cards");
    const res = await this.db
      .prepare(`DELETE FROM rate_cards WHERE id = ? AND project_id = ?`)
      .bind(cardId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── PO Receipts & Vendor Performance ────────────────────────────────────────

  async listProjectPOReceipts(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT pr.*, po.po_number, po.project_id
         FROM po_receipts pr JOIN purchase_orders po ON po.id = pr.po_id
         WHERE po.project_id = ? ORDER BY pr.received_date DESC, pr.created_at DESC LIMIT 200`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createPOReceipt(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; poId: string; receivedDate?: string; qty: number; unitPrice: number; amount: number; notes?: string }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "record PO receipts");
    const poRow = await this.db
      .prepare(`SELECT id FROM purchase_orders WHERE id = ? AND project_id = ? LIMIT 1`)
      .bind(input.poId, projectId)
      .first();
    if (!poRow) {
      throw new TenantSecurityError("Purchase order not found in this project.");
    }
    await this.db
      .prepare(
        `INSERT INTO po_receipts (id, po_id, received_date, qty, unit_price, amount, notes, received_by)
         VALUES (?, ?, COALESCE(?, date('now')), ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        input.poId,
        input.receivedDate || null,
        Math.max(1, Math.round(input.qty)),
        Math.round(input.unitPrice),
        Math.round(input.amount),
        input.notes || null,
        ctx.userId
      )
      .run();
  }

  async listVendorPerformance(ctx: SecurityContext, orgId: string, projectId?: string) {
    await this.assertOrgReadable(ctx, orgId);
    if (projectId) {
      const { results } = await this.db
        .prepare(`SELECT * FROM vendor_performance WHERE org_id = ? AND project_id = ? ORDER BY overall_score DESC LIMIT 200`)
        .bind(orgId, projectId)
        .all();
      return results || [];
    }
    const { results } = await this.db
      .prepare(`SELECT * FROM vendor_performance WHERE org_id = ? ORDER BY overall_score DESC LIMIT 200`)
      .bind(orgId)
      .all();
    return results || [];
  }

  // ── Procurement Quotes ──────────────────────────────────────────────────────

  async listOrgQuotes(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT pq.*, v.name AS vendor_name, p.name AS project_name
         FROM procurement_quotes pq
         LEFT JOIN vendors v ON v.id = pq.vendor_id
         LEFT JOIN projects p ON p.id = pq.project_id
         WHERE pq.org_id = ? ORDER BY pq.created_at DESC LIMIT 300`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async listProjectQuotes(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT pq.*, v.name AS vendor_name
         FROM procurement_quotes pq LEFT JOIN vendors v ON v.id = pq.vendor_id
         WHERE pq.project_id = ? ORDER BY pq.created_at DESC LIMIT 200`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async upsertQuote(
    ctx: SecurityContext,
    orgId: string,
    input: {
      id?: string;
      projectId?: string | null;
      ffeEntryId?: string | null;
      vendorId?: string | null;
      itemName?: string | null;
      unitPrice: number;
      qty: number;
      leadDays?: number | null;
      validUntil?: string | null;
      status?: string;
      notes?: string | null;
    }
  ): Promise<string> {
    await this.assertOrgReadable(ctx, orgId);
    const id = input.id || `qot_${crypto.randomUUID()}`;
    if (input.id) {
      await this.db
        .prepare(
          `UPDATE procurement_quotes
           SET project_id = ?, ffe_entry_id = ?, vendor_id = ?, item_name = ?,
               unit_price = ?, qty = ?, lead_days = ?, valid_until = ?,
               status = COALESCE(?, status), notes = ?
           WHERE id = ? AND org_id = ?`
        )
        .bind(
          input.projectId || null,
          input.ffeEntryId || null,
          input.vendorId || null,
          input.itemName || null,
          Math.round(input.unitPrice),
          Math.max(1, Math.round(input.qty)),
          input.leadDays ?? null,
          input.validUntil || null,
          input.status || null,
          input.notes || null,
          id,
          orgId
        )
        .run();
      return id;
    }
    await this.db
      .prepare(
        `INSERT INTO procurement_quotes
         (id, org_id, project_id, ffe_entry_id, vendor_id, item_name, unit_price, qty, lead_days, valid_until, status, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        orgId,
        input.projectId || null,
        input.ffeEntryId || null,
        input.vendorId || null,
        input.itemName || null,
        Math.round(input.unitPrice),
        Math.max(1, Math.round(input.qty)),
        input.leadDays ?? null,
        input.validUntil || null,
        input.status || "received",
        input.notes || null,
        ctx.userId
      )
      .run();
    return id;
  }

  async setQuoteStatus(ctx: SecurityContext, orgId: string, quoteId: string, status: string): Promise<boolean> {
    await this.assertOrgReadable(ctx, orgId);
    const res = await this.db
      .prepare(`UPDATE procurement_quotes SET status = ? WHERE id = ? AND org_id = ?`)
      .bind(status, quoteId, orgId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteQuote(ctx: SecurityContext, orgId: string, quoteId: string): Promise<boolean> {
    await this.assertOrgReadable(ctx, orgId);
    const res = await this.db
      .prepare(`DELETE FROM procurement_quotes WHERE id = ? AND org_id = ?`)
      .bind(quoteId, orgId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Cross-Project Org Finance Rollups ───────────────────────────────────────

  async listOrgInvoices(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT inv.*, p.name AS project_name,
                COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.invoice_id = inv.id), 0) AS received_amount
         FROM invoices inv JOIN projects p ON p.id = inv.project_id
         WHERE p.org_id = ? AND p.archived_at IS NULL
         ORDER BY inv.issue_date DESC, inv.created_at DESC LIMIT 300`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async listOrgPurchaseOrders(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT po.*, p.name AS project_name, v.name AS vendor_name
         FROM purchase_orders po
         JOIN projects p ON p.id = po.project_id
         LEFT JOIN vendors v ON v.id = po.vendor_id
         WHERE p.org_id = ? AND p.archived_at IS NULL
         ORDER BY po.created_at DESC LIMIT 300`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async listOrgRaBills(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT ra.*, p.name AS project_name
         FROM ra_bills ra JOIN projects p ON p.id = ra.project_id
         WHERE p.org_id = ? AND p.archived_at IS NULL
         ORDER BY ra.bill_date DESC LIMIT 300`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async getOrgMonthlyStatementData(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const [invoices, retainers, expenses, raBills, poReceipts, timeEntries] = await Promise.all([
      this.db.prepare(`SELECT inv.project_id, inv.total_amount AS amount, inv.issue_date AS issued_date FROM invoices inv JOIN projects p ON p.id = inv.project_id WHERE p.org_id = ?`).bind(orgId).all(),
      this.db.prepare(`SELECT r.project_id, r.monthly_amount, r.status, r.start_date, r.end_date FROM retainers r JOIN projects p ON p.id = r.project_id WHERE p.org_id = ?`).bind(orgId).all(),
      this.db.prepare(`SELECT e.project_id, e.amount, e.expense_date FROM expenses e JOIN projects p ON p.id = e.project_id WHERE p.org_id = ?`).bind(orgId).all(),
      this.db.prepare(`SELECT ra.project_id, ra.bill_amount, ra.bill_date FROM ra_bills ra JOIN projects p ON p.id = ra.project_id WHERE p.org_id = ?`).bind(orgId).all(),
      this.db.prepare(`SELECT pr.amount, pr.received_date, po.project_id FROM po_receipts pr JOIN purchase_orders po ON po.id = pr.po_id JOIN projects p ON p.id = po.project_id WHERE p.org_id = ?`).bind(orgId).all(),
      this.db.prepare(`SELECT te.project_id, te.hours, te.rate, te.billable, te.date, te.approval_status FROM time_entries te JOIN projects p ON p.id = te.project_id WHERE p.org_id = ?`).bind(orgId).all(),
    ]);
    return {
      invoices: invoices.results || [],
      retainers: retainers.results || [],
      expenses: expenses.results || [],
      raBills: raBills.results || [],
      poReceipts: poReceipts.results || [],
      timeEntries: timeEntries.results || [],
    };
  }

  async getProjectFinancialSummary(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const [proj, inv, pay, exp, po, ra] = await Promise.all([
      this.db.prepare(`SELECT budget FROM projects WHERE id = ? LIMIT 1`).bind(projectId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS total FROM invoices WHERE project_id = ? AND status != 'void'`).bind(projectId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(pay.amount), 0) AS total FROM payments pay JOIN invoices inv ON inv.id = pay.invoice_id WHERE inv.project_id = ?`).bind(projectId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE project_id = ?`).bind(projectId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS total FROM purchase_orders WHERE project_id = ? AND status != 'cancelled'`).bind(projectId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(bill_amount), 0) AS total FROM ra_bills WHERE project_id = ? AND status != 'rejected'`).bind(projectId).first(),
    ]);
    return {
      budget: Number((proj as { budget?: number } | null)?.budget || 0),
      invoicedTotal: Number((inv as { total?: number } | null)?.total || 0),
      collectedTotal: Number((pay as { total?: number } | null)?.total || 0),
      expensesTotal: Number((exp as { total?: number } | null)?.total || 0),
      poCommittedTotal: Number((po as { total?: number } | null)?.total || 0),
      raBilledTotal: Number((ra as { total?: number } | null)?.total || 0),
    };
  }

  // ── Vendor Portal & Material Prices ─────────────────────────────────────────

  async listVendorPOs(ctx: SecurityContext, vendorId: string) {
    const { results } = await this.db
      .prepare(
        `SELECT po.*, p.name AS project_name
         FROM purchase_orders po JOIN projects p ON p.id = po.project_id
         WHERE po.vendor_id = ? AND p.org_id = ?
         ORDER BY po.created_at DESC LIMIT 200`
      )
      .bind(vendorId, ctx.orgId)
      .all();
    return results || [];
  }

  async listMaterialPrices(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT * FROM material_prices WHERE org_id = ? ORDER BY material ASC, effective_at DESC LIMIT 300`)
      .bind(orgId)
      .all();
    return results || [];
  }
}
