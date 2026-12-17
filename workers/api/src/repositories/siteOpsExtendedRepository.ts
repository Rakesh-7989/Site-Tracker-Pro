/**
 * SiteTrack Pro — Cloudflare Workers Extended Site Operations Repository
 *
 * Tenant-scoped D1 queries for material requests, safety incidents,
 * inspections, punch items, and measurement book entries.
 * Every query verifies project ownership or active cross-org partner membership.
 */

import { assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg, assertProjectReadable } from "./projectAccess";

export class SiteOpsExtendedRepository {
  constructor(private db: D1Database) {}

  // ── Material Requests (table: material_requests) ──────────────────────────

  async listMaterialRequests(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM material_requests WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createMaterialRequest(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      item: string;
      unit?: string;
      qty: number;
      needDate?: string;
      reason?: string;
      notes?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError("Forbidden: Only owner organization members can create material requests.");
    }
    await this.db
      .prepare(
        `INSERT INTO material_requests (id, project_id, item, unit, qty, need_date, reason, requested_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.item,
        input.unit || null,
        input.qty,
        input.needDate || null,
        input.reason || null,
        ctx.userId,
        input.notes || null
      )
      .run();
  }

  // ── Safety Incidents (table: safety) ──────────────────────────────────────

  async listSafetyIncidents(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM safety WHERE project_id = ? ORDER BY incident_date DESC, created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createSafetyIncident(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      description: string;
      severity: "near_miss" | "first_aid" | "minor" | "major" | "fatal";
      category?: string;
      location?: string;
      actionTaken?: string;
      incidentDate?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError("Forbidden: Only owner organization members can report safety incidents.");
    }
    await this.db
      .prepare(
        `INSERT INTO safety (id, project_id, incident_date, severity, category, description, location, reported_by, action_taken)
         VALUES (?, ?, COALESCE(?, date('now')), ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.incidentDate || null,
        input.severity,
        input.category || null,
        input.description,
        input.location || null,
        ctx.userId,
        input.actionTaken || null
      )
      .run();
  }

  // ── Inspections (table: inspections) ──────────────────────────────────────

  async listInspections(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM inspections WHERE project_id = ? ORDER BY scheduled_date DESC, created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createInspection(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      type: string;
      scope?: string;
      scheduledDate?: string;
      inspectorName?: string;
      observations?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError("Forbidden: Only owner organization members can schedule inspections.");
    }
    await this.db
      .prepare(
        `INSERT INTO inspections (id, project_id, type, scheduled_date, inspector_name, inspector_id, scope, result, observations)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(
        input.id,
        projectId,
        input.type,
        input.scheduledDate || null,
        input.inspectorName || null,
        ctx.userId,
        input.scope || null,
        input.observations || null
      )
      .run();
  }

  // ── Punch List (table: punch) ─────────────────────────────────────────────

  async listPunchItems(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM punch WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createPunchItem(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      location: string;
      defect: string;
      trade?: string;
      severity?: string;
      unitId?: string;
      assignedTo?: string;
      dueDate?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError("Forbidden: Only owner organization members can create punch items.");
    }
    await this.db
      .prepare(
        `INSERT INTO punch (id, project_id, unit_id, location, trade, defect, severity, reported_by, reported_date, assigned_to, due_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, date('now'), ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.unitId || null,
        input.location,
        input.trade || null,
        input.defect,
        input.severity || "medium",
        ctx.userId,
        input.assignedTo || null,
        input.dueDate || null
      )
      .run();
  }

  // ── Measurement Book (table: measurement_book) ────────────────────────────

  async verifyMeasurement(ctx: SecurityContext, projectId: string, entryId: string) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId);
    const orgWide = ctx.isAdmin || ["orgadmin", "superadmin"].includes(ctx.role);
    if (!orgWide) {
      const assignment = await this.db.prepare(
        `SELECT role FROM project_members WHERE project_id = ? AND profile_id = ? AND removed_at IS NULL`
      ).bind(projectId, ctx.userId).first<{ role: string }>();
      const allowed = ["pm", "project_head", "project_admin"];
      if (!assignment || !(allowed.includes(ctx.role) || allowed.includes(assignment.role))) {
        throw new TenantSecurityError("Forbidden: Project management access required.");
      }
    }
    const result = await this.db.prepare(
      `UPDATE measurement_book SET status = 'verified', verified_by = ?, verified_at = datetime('now')
       WHERE id = ? AND project_id = ? AND status = 'recorded' AND ra_bill_id IS NULL`
    ).bind(ctx.userId, entryId, projectId).run();
    return result.meta.changes === 1;
  }

  async listUnlinkedMb(ctx: SecurityContext, projectId: string) {
    await assertProjectOwnerOrg(this.db, ctx, projectId);
    const { results } = await this.db.prepare(
      `SELECT id, mb_no, page_no, description, unit, qty, rate, amount, status
       FROM measurement_book WHERE project_id = ? AND ra_bill_id IS NULL AND status = 'verified' AND amount IS NOT NULL
       ORDER BY measured_at DESC, created_at DESC LIMIT 200`
    ).bind(projectId).all();
    return results;
  }

  async readRaMeasurements(ctx: SecurityContext, billId: string, totals: boolean) {
    const bill = await this.db.prepare(
      `SELECT b.project_id FROM ra_bills b JOIN projects p ON p.id = b.project_id
       WHERE b.id = ? AND p.org_id = ?`
    ).bind(billId, ctx.orgId).first<{ project_id: string }>();
    if (!bill) throw new TenantSecurityError("Forbidden: RA bill outside tenant scope.");
    // D1 has no composite FK enforcing that the entry and bill share a project.
    const scope = "FROM measurement_book WHERE project_id = ? AND ra_bill_id = ?";
    if (totals) {
      const summary = await this.db.prepare(
        `SELECT coalesce(sum(qty), 0) AS totalQty, coalesce(sum(amount), 0) AS totalAmount,
                count(*) AS rowCount ${scope}`
      ).bind(bill.project_id, billId).first();
      return { summary };
    }
    const { results } = await this.db.prepare(
      `SELECT id, mb_no, page_no, description, unit, qty, rate, amount, status
       ${scope} ORDER BY measured_at DESC, created_at DESC`
    ).bind(bill.project_id, billId).all();
    return { entries: results };
  }

  async listMeasurementBook(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM measurement_book WHERE project_id = ? ORDER BY measured_at DESC, created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createMeasurementBookEntry(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      mbNo: string;
      pageNo?: number;
      boqItemId?: string;
      description: string;
      location?: string;
      blockId?: string;
      floorId?: string;
      unit?: string;
      length?: number;
      breadth?: number;
      depth?: number;
      qty: number;
      rate?: number;
      notes?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    if (!access.isOwnerOrg) {
      throw new TenantSecurityError("Forbidden: Only owner organization members can create measurement book entries.");
    }
    const amount = input.rate != null ? Math.round(input.qty * input.rate * 100) / 100 : null;
    await this.db
      .prepare(
        `INSERT INTO measurement_book (
           id, project_id, mb_no, page_no, boq_item_id, description, location,
           block_id, floor_id, unit, length, breadth, depth, qty, rate, amount,
           measured_by, measured_at, status, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'recorded', ?)`
      )
      .bind(
        input.id,
        projectId,
        input.mbNo,
        input.pageNo ?? null,
        input.boqItemId || null,
        input.description,
        input.location || null,
        input.blockId || null,
        input.floorId || null,
        input.unit || null,
        input.length ?? null,
        input.breadth ?? null,
        input.depth ?? null,
        input.qty,
        input.rate ?? null,
        amount,
        ctx.userId,
        input.notes || null
      )
      .run();
  }
}
