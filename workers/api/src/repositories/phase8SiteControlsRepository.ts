/**
 * SiteTrack Pro — Phase 8 Site Controls Repository (RFI, Change Orders, RA Bills)
 *
 * Implements D1-backed CRUD with tenant + write-role enforcement for:
 *   - rfi
 *   - change_orders
 *   - ra_bills
 */

import { assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg, assertProjectReadable } from "./projectAccess";

export type RfiStatus = "open" | "answered" | "closed" | "overdue";
export type ChangeOrderStatus = "submitted" | "approved" | "rejected" | "cancelled";
export type RaBillStatus = "submitted" | "approved" | "paid" | "rejected";
export type CorrectivePriority = "low" | "medium" | "high" | "critical";
export type CorrectiveStatus = "open" | "in_progress" | "resolved" | "verified";
export type ShiftName = "day" | "night" | "general" | "special";
export type PartnerScope = "viewer" | "contributor" | "manager";
export type SpatialLevel = "site" | "building" | "floor" | "zone" | "room";

export class Phase8SiteControlsRepository {
  constructor(private db: D1Database) {}

  // ── RFI ─────────────────────────────────────────────────────────────────────

  async listRfis(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, no, subject, question, category, asked_by, asked_at, due_date, status, response, responded_by, responded_at, created_at
         FROM rfi
         WHERE project_id = ?
         ORDER BY created_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createRfi(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; no: string; subject: string; question: string; category?: string; dueDate?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can create RFIs.");
    await this.db
      .prepare(
        `INSERT INTO rfi (id, project_id, no, subject, question, category, asked_by, asked_at, due_date, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'open')`
      )
      .bind(
        input.id,
        projectId,
        input.no.trim(),
        input.subject.trim(),
        input.question.trim(),
        input.category || null,
        ctx.userId,
        input.dueDate || null
      )
      .run();
    return { id: input.id };
  }

  async updateRfi(
    ctx: SecurityContext,
    projectId: string,
    rfiId: string,
    input: { status?: RfiStatus; response?: string }
  ): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update RFIs.");
    const nextStatus = input.status || (input.response ? "answered" : "open");
    const res = await this.db
      .prepare(
        `UPDATE rfi
         SET status = ?,
             response = COALESCE(?, response),
             responded_by = CASE WHEN ? IS NOT NULL THEN ? ELSE responded_by END,
             responded_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE responded_at END
         WHERE id = ? AND project_id = ?`
      )
      .bind(
        nextStatus,
        input.response ?? null,
        input.response ?? null,
        ctx.userId,
        input.response ?? null,
        rfiId,
        projectId
      )
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── CHANGE ORDERS ───────────────────────────────────────────────────────────

  async listChangeOrders(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, no, description, scope_change, cost_impact, schedule_impact, reason, raised_by, raised_at, status, approved_by, approved_at, created_at
         FROM change_orders
         WHERE project_id = ?
         ORDER BY created_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createChangeOrder(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      no: string;
      description: string;
      scopeChange?: string;
      costImpact?: number;
      scheduleImpact?: number;
      reason?: string;
    }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can create change orders.");
    await this.db
      .prepare(
        `INSERT INTO change_orders (id, project_id, no, description, scope_change, cost_impact, schedule_impact, reason, raised_by, raised_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'submitted')`
      )
      .bind(
        input.id,
        projectId,
        input.no.trim(),
        input.description.trim(),
        input.scopeChange || null,
        input.costImpact ?? null,
        input.scheduleImpact ?? null,
        input.reason || null,
        ctx.userId
      )
      .run();
    return { id: input.id };
  }

  async updateChangeOrderStatus(
    ctx: SecurityContext,
    projectId: string,
    coId: string,
    status: ChangeOrderStatus
  ): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update change orders.");
    const res = await this.db
      .prepare(
        `UPDATE change_orders
         SET status = ?,
             approved_by = CASE WHEN ? = 'approved' THEN ? ELSE approved_by END,
             approved_at = CASE WHEN ? = 'approved' THEN datetime('now') ELSE approved_at END
         WHERE id = ? AND project_id = ?`
      )
      .bind(status, status, ctx.userId, status, coId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── RA BILLS ────────────────────────────────────────────────────────────────

  async listRaBills(ctx: SecurityContext, projectId: string) {
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: RA bills are restricted to the owner organization.");
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, no, subcontractor, scope, bill_amount, cumulative, retention_pct, paid_amount, status, bill_date, retention_released, retention_released_at
         FROM ra_bills
         WHERE project_id = ?
         ORDER BY bill_date DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createRaBill(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      no: string;
      subcontractor?: string;
      scope?: string;
      billAmount: number;
      cumulative?: number;
      retentionPct?: number;
      mbIds?: string[];
      billDate?: string;
    }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can create RA bills.");
    const ids = input.mbIds === undefined ? [] : input.mbIds;
    const retention = input.retentionPct ?? 5;
    if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== "string" || !id.trim())
        || new Set(ids).size !== ids.length || !Number.isSafeInteger(Math.round(input.billAmount * 100))
        || !Number.isFinite(retention) || retention < 0 || retention > 100
        || input.billAmount < 0.005 || typeof input.no !== "string" || !input.no.trim()) {
      return { error: "Invalid RA bill number, amount or measurement selection.", status: 400 };
    }
    const insert = `INSERT INTO ra_bills (id, project_id, no, subcontractor, scope, bill_amount, cumulative, retention_pct, paid_amount, status, bill_date)`;
    const params = [
      input.id, projectId, input.no.trim(), input.subcontractor || null, input.scope || null,
      input.billAmount, input.cumulative ?? null, retention, input.billDate || null,
    ];
    if (!ids.length) {
      await this.db.prepare(`${insert} VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'submitted', COALESCE(?, date('now')))`).bind(...params).run();
    } else {
      // The insert and link run as one D1 transaction. Recheck the selection
      // inside the insert to reject a stale or partially available quote.
      const selection = `project_id = ? AND ra_bill_id IS NULL AND status = 'verified'
        AND amount IS NOT NULL AND id IN (SELECT value FROM json_each(?))`;
      const selected = [projectId, JSON.stringify(ids)];
      const [created] = await this.db.batch([
        this.db.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ROUND(?, 2), ?, ?, 0, 'submitted', COALESCE(?, date('now'))
          WHERE EXISTS (SELECT COUNT(*) FROM measurement_book WHERE ${selection}
          HAVING COUNT(*) = ? AND ROUND(SUM(amount), 2) = ROUND(?, 2))`)
          .bind(...params, ...selected, ids.length, input.billAmount),
        this.db.prepare(`UPDATE measurement_book SET ra_bill_id = ?, status = 'billed'
          WHERE ${selection} AND EXISTS (SELECT 1 FROM ra_bills WHERE id = ? AND project_id = ?)`)
          .bind(input.id, ...selected, input.id, projectId),
      ]);
      if (!created.meta.changes) {
        return { error: "Measurements unavailable or total changed. Refresh and reselect entries.", status: 409 };
      }
    }
    return { id: input.id };
  }

  async updateRaBillStatus(
    ctx: SecurityContext,
    projectId: string,
    billId: string,
    input: { status: RaBillStatus; paidAmount?: number }
  ): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update RA bills.");
    if (!ctx.isAdmin && !["orgadmin", "superadmin"].includes(ctx.role)) {
      throw new TenantSecurityError("Administrator required for RA bill approvals and settlement.");
    }
    const res = await this.db
      .prepare(
        `UPDATE ra_bills
         SET status = ?,
             paid_amount = COALESCE(?, paid_amount)
         WHERE id = ? AND project_id = ?`
      )
      .bind(input.status, input.paidAmount ?? null, billId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── CORRECTIVE ACTIONS (QUALITY) ───────────────────────────────────────────

  async listCorrectiveActions(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, inspection_id, description, priority, status, assigned_to, due_date, opened_by, opened_at, verified_by, verified_at
         FROM corrective_actions
         WHERE project_id = ?
         ORDER BY opened_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createCorrectiveAction(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; description: string; priority?: CorrectivePriority; assignedTo?: string; dueDate?: string; inspectionId?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can create corrective actions.");
    await this.db
      .prepare(
        `INSERT INTO corrective_actions (id, project_id, inspection_id, description, priority, status, assigned_to, due_date, opened_by)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.inspectionId || null,
        input.description.trim(),
        input.priority || "medium",
        input.assignedTo || null,
        input.dueDate || null,
        ctx.userId
      )
      .run();
    return { id: input.id };
  }

  async updateCorrectiveActionStatus(
    ctx: SecurityContext,
    projectId: string,
    actionId: string,
    status: CorrectiveStatus
  ): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update corrective actions.");
    const res = await this.db
      .prepare(
        `UPDATE corrective_actions
         SET status = ?,
             verified_by = CASE WHEN ? = 'verified' THEN ? ELSE verified_by END,
             verified_at = CASE WHEN ? = 'verified' THEN datetime('now') ELSE verified_at END,
             updated_at = datetime('now')
         WHERE id = ? AND project_id = ?`
      )
      .bind(status, status, ctx.userId, status, actionId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── SHIFT ROSTER ───────────────────────────────────────────────────────────

  async listShifts(ctx: SecurityContext, projectId: string, shiftDate?: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    if (shiftDate) {
      const { results } = await this.db
        .prepare(
          `SELECT id, project_id, labour_id, worker_name, shift_date, shift_name, start_time, end_time, notes, created_by, created_at
           FROM shift_roster
           WHERE project_id = ? AND shift_date = ?
           ORDER BY created_at DESC`
        )
        .bind(projectId, shiftDate)
        .all();
      return results || [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, labour_id, worker_name, shift_date, shift_name, start_time, end_time, notes, created_by, created_at
         FROM shift_roster
         WHERE project_id = ?
         ORDER BY shift_date DESC, created_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createShift(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; labourId?: string; workerName?: string; shiftDate?: string; shiftName?: ShiftName; startTime?: string; endTime?: string; notes?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can schedule shifts.");
    await this.db
      .prepare(
        `INSERT INTO shift_roster (id, project_id, labour_id, worker_name, shift_date, shift_name, start_time, end_time, notes, created_by)
         VALUES (?, ?, ?, ?, COALESCE(?, date('now')), ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.labourId || null,
        input.workerName || null,
        input.shiftDate || null,
        input.shiftName || "day",
        input.startTime || null,
        input.endTime || null,
        input.notes || null,
        ctx.userId
      )
      .run();
    return { id: input.id };
  }

  // ── SITE ISSUES ────────────────────────────────────────────────────────────

  async listIssues(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, title, description, severity, status, reported_by, reported_date, resolved_by, resolved_date, version, updated_at
         FROM issues
         WHERE project_id = ?
         ORDER BY updated_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createIssue(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; title: string; description?: string; severity?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can report issues.");
    await this.db
      .prepare(
        `INSERT INTO issues (id, project_id, title, description, severity, status, reported_by, reported_date)
         VALUES (?, ?, ?, ?, ?, 'open', ?, date('now'))`
      )
      .bind(input.id, projectId, input.title.trim(), input.description || null, input.severity || "medium", ctx.userId)
      .run();
    return { id: input.id };
  }

  async updateIssueStatus(ctx: SecurityContext, projectId: string, issueId: string, status: string): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update issues.");
    const isResolved = status === "resolved" || status === "closed";
    const res = await this.db
      .prepare(
        `UPDATE issues
         SET status = ?,
             resolved_by = CASE WHEN ? = 1 THEN ? ELSE resolved_by END,
             resolved_date = CASE WHEN ? = 1 THEN date('now') ELSE resolved_date END,
             version = version + 1,
             updated_at = datetime('now')
         WHERE id = ? AND project_id = ?`
      )
      .bind(status, isResolved ? 1 : 0, ctx.userId, isResolved ? 1 : 0, issueId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── DELEGATIONS ────────────────────────────────────────────────────────────

  async listDelegations(ctx: SecurityContext) {
    const { results } = await this.db
      .prepare(
        `SELECT id, org_id, from_user, to_user, resource, start_at, end_at, reason, active, revoked_at, created_at
         FROM delegations
         WHERE org_id = ? AND from_user = ?
         ORDER BY created_at DESC`
      )
      .bind(ctx.orgId, ctx.userId)
      .all();
    return results || [];
  }

  async createDelegation(
    ctx: SecurityContext,
    input: { id: string; toUser: string; resource: string; startAt: string; endAt: string; reason?: string }
  ) {
    assertWriteRole(ctx);
    await this.db
      .prepare(
        `INSERT INTO delegations (id, org_id, from_user, to_user, resource, start_at, end_at, reason, active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .bind(
        input.id,
        ctx.orgId,
        ctx.userId,
        input.toUser,
        input.resource,
        input.startAt,
        input.endAt,
        input.reason || null,
        ctx.userId
      )
      .run();
    return { id: input.id };
  }

  async revokeDelegation(ctx: SecurityContext, delegationId: string): Promise<boolean> {
    assertWriteRole(ctx);
    const res = await this.db
      .prepare(
        `UPDATE delegations
         SET active = 0, revoked_at = datetime('now'), revoked_by = ?
         WHERE id = ? AND org_id = ? AND (from_user = ? OR ? = 1)`
      )
      .bind(ctx.userId, delegationId, ctx.orgId, ctx.userId, ctx.isAdmin ? 1 : 0)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── CONSULTANCY: TIME ENTRIES & DELIVERABLES ───────────────────────────────

  async listTimeEntries(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, profile_id, date, activity, hours, billable, rate, notes, created_at
         FROM time_entries
         WHERE project_id = ?
         ORDER BY date DESC, created_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createTimeEntry(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; date?: string; activity: string; hours: number; billable?: boolean; rate?: number; notes?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can log time entries.");
    if (!(input.hours > 0 && input.hours <= 24)) {
      throw new Error("hours must be between 0 and 24");
    }
    await this.db
      .prepare(
        `INSERT INTO time_entries (id, project_id, profile_id, date, activity, hours, billable, rate, notes)
         VALUES (?, ?, ?, COALESCE(?, date('now')), ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        ctx.userId,
        input.date || null,
        input.activity.trim(),
        input.hours,
        input.billable === false ? 0 : 1,
        input.rate ?? null,
        input.notes || null
      )
      .run();
    return { id: input.id };
  }

  async listDeliverables(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, phase_id, title, doc_type, status, due_date, owner_id, created_at
         FROM deliverables
         WHERE project_id = ?
         ORDER BY due_date ASC, created_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async createDeliverable(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; phaseId?: string; title: string; docType: string; dueDate?: string }
  ) {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can create deliverables.");
    await this.db
      .prepare(
        `INSERT INTO deliverables (id, project_id, phase_id, title, doc_type, status, due_date, owner_id)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.phaseId || null,
        input.title.trim(),
        input.docType,
        input.dueDate || null,
        ctx.userId
      )
      .run();
    return { id: input.id };
  }

  async updateDeliverableStatus(ctx: SecurityContext, projectId: string, deliverableId: string, status: string): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can update deliverables.");
    const res = await this.db
      .prepare(`UPDATE deliverables SET status = ? WHERE id = ? AND project_id = ?`)
      .bind(status, deliverableId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── PROJECT MEMBERS & ACCESS REQUESTS ──────────────────────────────────────

  private assertProjectManagerRole(ctx: SecurityContext): void {
    assertWriteRole(ctx);
    const r = ctx.role.toLowerCase();
    if (!ctx.isAdmin && !["pm", "project_admin", "promoter", "orgadmin", "superadmin", "admin", "owner"].includes(r)) {
      throw new TenantSecurityError("Forbidden: Project manager or admin role required.");
    }
  }

  async addProjectMember(ctx: SecurityContext, projectId: string, profileId: string, role: string): Promise<void> {
    this.assertProjectManagerRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can manage project members.");
    await this.db
      .prepare(
        `INSERT INTO project_members (project_id, profile_id, role, assigned_at, assigned_by, removed_at)
         VALUES (?, ?, ?, datetime('now'), ?, NULL)
         ON CONFLICT(project_id, profile_id) DO UPDATE SET
           role = excluded.role,
           assigned_at = datetime('now'),
           assigned_by = excluded.assigned_by,
           removed_at = NULL`
      )
      .bind(projectId, profileId, role, ctx.userId)
      .run();
  }

  async removeProjectMember(ctx: SecurityContext, projectId: string, profileId: string): Promise<boolean> {
    this.assertProjectManagerRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can remove project members.");
    const res = await this.db
      .prepare(
        `UPDATE project_members
         SET removed_at = datetime('now')
         WHERE project_id = ? AND profile_id = ? AND removed_at IS NULL`
      )
      .bind(projectId, profileId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async requestProjectAccess(ctx: SecurityContext, projectId: string, requestId: string): Promise<void> {
    const proj = await this.db
      .prepare(`SELECT id FROM projects WHERE id = ? AND org_id = ?`)
      .bind(projectId, ctx.orgId)
      .first<{ id: string }>();
    if (!proj) {
      throw new TenantSecurityError("Forbidden: Project does not belong to your organization.");
    }
    await this.db
      .prepare(
        `INSERT INTO project_access_requests (id, project_id, requester_id, status)
         VALUES (?, ?, ?, 'pending')
         ON CONFLICT(project_id, requester_id) DO UPDATE SET
           status = 'pending',
           reviewed_by = NULL,
           reviewed_at = NULL`
      )
      .bind(requestId, projectId, ctx.userId)
      .run();
  }

  async listPendingAccessRequests(ctx: SecurityContext, projectId: string) {
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can view access requests.");
    const { results } = await this.db
      .prepare(
        `SELECT r.id, r.project_id, r.requester_id, r.created_at,
                u.full_name AS requester_name, m.role AS requester_role
         FROM project_access_requests r
         LEFT JOIN users u ON u.id = r.requester_id
         LEFT JOIN org_members m ON m.profile_id = r.requester_id AND m.org_id = ? AND m.status = 'active'
         WHERE r.project_id = ? AND r.status = 'pending'
         ORDER BY r.created_at ASC`
      )
      .bind(ctx.orgId, projectId)
      .all();
    return results || [];
  }

  async reviewAccessRequest(ctx: SecurityContext, requestId: string, decision: "approved" | "rejected"): Promise<boolean> {
    this.assertProjectManagerRole(ctx);
    const reqRow = await this.db
      .prepare(
        `SELECT r.id, r.project_id, r.requester_id, m.role AS member_role
         FROM project_access_requests r
         JOIN projects p ON p.id = r.project_id
         LEFT JOIN org_members m ON m.profile_id = r.requester_id AND m.org_id = p.org_id AND m.status = 'active'
         WHERE r.id = ? AND p.org_id = ? AND r.status = 'pending'`
      )
      .bind(requestId, ctx.orgId)
      .first<{ id: string; project_id: string; requester_id: string; member_role: string | null }>();
    if (!reqRow) {
      throw new TenantSecurityError("Forbidden: Pending access request not found in your organization.");
    }
    const updateStmt = this.db
      .prepare(
        `UPDATE project_access_requests
         SET status = ?, reviewed_by = ?, reviewed_at = datetime('now')
         WHERE id = ? AND status = 'pending'`
      )
      .bind(decision, ctx.userId, requestId);

    if (decision === "approved") {
      const memberStmt = this.db
        .prepare(
          `INSERT INTO project_members (project_id, profile_id, role, assigned_at, assigned_by, removed_at)
           VALUES (?, ?, ?, datetime('now'), ?, NULL)
           ON CONFLICT(project_id, profile_id) DO UPDATE SET
             assigned_at = datetime('now'),
             assigned_by = excluded.assigned_by,
             removed_at = NULL`
        )
        .bind(reqRow.project_id, reqRow.requester_id, reqRow.member_role || "viewer", ctx.userId);
      const batchRes = await this.db.batch([updateStmt, memberStmt]);
      return (batchRes[0]?.meta?.changes ?? 0) > 0;
    }

    const res = await updateStmt.run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── DPR MESSAGES & DELIVERY LOG ────────────────────────────────────────────

  async listDprMessages(ctx: SecurityContext, limit = 50) {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 200);
    const { results } = await this.db
      .prepare(
        `SELECT d.id, p.org_id, d.project_id, d.transcript_text, d.voice_audio_url,
                d.photo_lat, d.photo_lon, d.promoter_phone_e164, d.attempts,
                d.sent_at, d.created_at, u.full_name AS supervisor_name
         FROM dpr_messages d
         JOIN projects p ON p.id = d.project_id
         LEFT JOIN users u ON u.id = d.supervisor_id
         WHERE p.org_id = ?
         ORDER BY d.created_at DESC
         LIMIT ?`
      )
      .bind(ctx.orgId, safeLimit)
      .all();
    return results || [];
  }

  async getDprMessage(ctx: SecurityContext, id: string) {
    const row = await this.db
      .prepare(
        `SELECT d.id, p.org_id, d.project_id, d.transcript_text, d.voice_audio_url,
                d.photo_lat, d.photo_lon, d.promoter_phone_e164, d.attempts,
                d.sent_at, d.created_at, u.full_name AS supervisor_name
         FROM dpr_messages d
         JOIN projects p ON p.id = d.project_id
         LEFT JOIN users u ON u.id = d.supervisor_id
         WHERE d.id = ? AND p.org_id = ?`
      )
      .bind(id, ctx.orgId)
      .first();
    return row ?? null;
  }

  async listDprDeliveryLog(ctx: SecurityContext, dprMessageId: string) {
    const { results } = await this.db
      .prepare(
        `SELECT l.id, l.message_id AS dpr_message_id, l.channel, l.status AS outcome,
                l.error AS error_detail, l.created_at AS attempted_at
         FROM dpr_delivery_log l
         JOIN dpr_messages d ON d.id = l.message_id
         JOIN projects p ON p.id = d.project_id
         WHERE l.message_id = ? AND p.org_id = ?
         ORDER BY l.created_at ASC`
      )
      .bind(dprMessageId, ctx.orgId)
      .all();
    return results || [];
  }

  // ── CROSS-ORG PARTNER COLLABORATION ────────────────────────────────────────

  async listProjectPartners(ctx: SecurityContext, projectId: string) {
    await assertProjectOwnerOrg(
      this.db,
      ctx,
      projectId,
      "Forbidden: Only the owner organization can view project partners."
    );
    const { results } = await this.db
      .prepare(
        `SELECT id, project_id, org_id, org_name_snapshot, scope, status, invite_code, invited_at, accepted_at
         FROM project_partner_orgs
         WHERE project_id = ?
         ORDER BY invited_at DESC`
      )
      .bind(projectId)
      .all();
    return results || [];
  }

  async invitePartnerOrg(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; scope: PartnerScope; inviteCode: string }
  ) {
    this.assertProjectManagerRole(ctx);
    await assertProjectOwnerOrg(
      this.db,
      ctx,
      projectId,
      "Forbidden: Only the owner organization can invite partner organizations."
    );
    await this.db
      .prepare(
        `INSERT INTO project_partner_orgs (id, project_id, scope, status, invite_code, invited_by, invited_at)
         VALUES (?, ?, ?, 'invited', ?, ?, datetime('now'))`
      )
      .bind(input.id, projectId, input.scope, input.inviteCode, ctx.userId)
      .run();
    return { id: input.id, inviteCode: input.inviteCode, scope: input.scope, status: "invited" as const };
  }

  async updatePartnerScope(
    ctx: SecurityContext,
    projectId: string,
    partnerId: string,
    scope: PartnerScope
  ): Promise<boolean> {
    this.assertProjectManagerRole(ctx);
    await assertProjectOwnerOrg(
      this.db,
      ctx,
      projectId,
      "Forbidden: Only the owner organization can update partner scopes."
    );
    const res = await this.db
      .prepare(
        `UPDATE project_partner_orgs
         SET scope = ?
         WHERE id = ? AND project_id = ? AND status != 'revoked'`
      )
      .bind(scope, partnerId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async revokePartnerOrg(ctx: SecurityContext, projectId: string, partnerId: string): Promise<boolean> {
    this.assertProjectManagerRole(ctx);
    await assertProjectOwnerOrg(
      this.db,
      ctx,
      projectId,
      "Forbidden: Only the owner organization can revoke partner organizations."
    );
    const res = await this.db
      .prepare(
        `UPDATE project_partner_orgs
         SET status = 'revoked', revoked_at = datetime('now')
         WHERE id = ? AND project_id = ? AND status != 'revoked'`
      )
      .bind(partnerId, projectId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async acceptPartnerInvite(ctx: SecurityContext, inviteCode: string) {
    if (!ctx.isAdmin) {
      throw new TenantSecurityError("Forbidden: Organization admin role required to accept partner invites.");
    }
    const invite = await this.db
      .prepare(
        `SELECT id, project_id, scope
         FROM project_partner_orgs
         WHERE invite_code = ? AND status = 'invited'`
      )
      .bind(inviteCode.trim())
      .first<{ id: string; project_id: string; scope: PartnerScope }>();
    if (!invite) {
      throw new TenantSecurityError("Forbidden: Invite code is invalid, already used, or revoked.");
    }

    const org = await this.db
      .prepare(`SELECT name FROM organizations WHERE id = ?`)
      .bind(ctx.orgId)
      .first<{ name: string }>();
    const orgName = org?.name ?? null;

    const updatePartnerStmt = this.db
      .prepare(
        `UPDATE project_partner_orgs
         SET org_id = ?, org_name_snapshot = ?, status = 'active', accepted_at = datetime('now')
         WHERE id = ? AND status = 'invited'`
      )
      .bind(ctx.orgId, orgName, invite.id);

    const insertMemberStmt = this.db
      .prepare(
        `INSERT INTO project_partner_members (project_id, org_id, profile_id, role, added_by)
         VALUES (?, ?, ?, 'partner_viewer', ?)
         ON CONFLICT(project_id, org_id, profile_id) DO NOTHING`
      )
      .bind(invite.project_id, ctx.orgId, ctx.userId, ctx.userId);

    const batchRes = await this.db.batch([updatePartnerStmt, insertMemberStmt]);
    if ((batchRes[0]?.meta?.changes ?? 0) === 0) {
      throw new TenantSecurityError("Forbidden: Invite code is no longer available.");
    }

    return {
      partnerId: invite.id,
      projectId: invite.project_id,
      orgId: ctx.orgId,
      scope: invite.scope,
    };
  }

  async listSharedProjects(ctx: SecurityContext) {
    const { results } = await this.db
      .prepare(
        `SELECT ppo.id AS partner_id,
                ppo.project_id,
                p.name AS project_name,
                p.status AS project_status,
                p.type AS project_type,
                p.location AS project_location,
                p.org_id AS host_org_id,
                host.name AS host_org_name,
                ppo.scope,
                ppo.accepted_at
         FROM project_partner_orgs ppo
         JOIN projects p ON p.id = ppo.project_id
         LEFT JOIN organizations host ON host.id = p.org_id
         WHERE ppo.org_id = ? AND ppo.status = 'active'
         ORDER BY ppo.accepted_at DESC, ppo.invited_at DESC`
      )
      .bind(ctx.orgId)
      .all();
    return results || [];
  }

  // ── AUDIT LOGS, FEATURE FLAGS & BRANDING (ORG CONTROLS) ───────────────────

  async listAuditLogs(ctx: SecurityContext, limit = 100) {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 100)), 500);
    const { results } = await this.db
      .prepare(
        `SELECT id, org_id, project_id, actor_id, actor_name, actor_role, action, resource, resource_id, before, after, message, ts
         FROM audit_log_v2
         WHERE org_id = ?
         ORDER BY ts DESC
         LIMIT ?`
      )
      .bind(ctx.orgId, safeLimit)
      .all();
    return results || [];
  }

  async listOrgFeatureFlags(ctx: SecurityContext) {
    const { results } = await this.db
      .prepare(
        `SELECT org_id, key, enabled, updated_by, updated_at
         FROM org_feature_flags
         WHERE org_id = ?
         ORDER BY key ASC`
      )
      .bind(ctx.orgId)
      .all();
    return results || [];
  }

  async setOrgFeatureFlag(ctx: SecurityContext, flagKey: string, enabled: boolean) {
    if (!ctx.isAdmin) {
      throw new TenantSecurityError("Forbidden: Organization admin role required to update feature flags.");
    }
    const normalizedKey = flagKey.trim();
    if (!normalizedKey) {
      throw new Error("flagKey is required");
    }
    await this.db
      .prepare(
        `INSERT INTO org_feature_flags (org_id, key, enabled, updated_by, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(org_id, key) DO UPDATE SET
           enabled = excluded.enabled,
           updated_by = excluded.updated_by,
           updated_at = datetime('now')`
      )
      .bind(ctx.orgId, normalizedKey, enabled ? 1 : 0, ctx.userId)
      .run();
    return { org_id: ctx.orgId, key: normalizedKey, enabled: enabled ? 1 : 0 };
  }

  async getOrgBranding(ctx: SecurityContext) {
    const row = await this.db
      .prepare(
        `SELECT id, org_id, project_id, logo_url, tagline, accent, theme, letterhead, footer_text, pdf_header, pdf_footer, updated_by, updated_at
         FROM branding
         WHERE org_id = ? AND project_id IS NULL
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .bind(ctx.orgId)
      .first();
    return row || null;
  }

  async updateOrgBranding(ctx: SecurityContext, patch: Record<string, unknown>) {
    if (!ctx.isAdmin) {
      throw new TenantSecurityError("Forbidden: Organization admin role required to update branding.");
    }

    const pick = (snake: string, camel?: string): unknown => {
      if (Object.prototype.hasOwnProperty.call(patch, snake)) return patch[snake];
      if (camel && Object.prototype.hasOwnProperty.call(patch, camel)) return patch[camel];
      return undefined;
    };

    const serializeText = (val: unknown): string | null | undefined => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      return String(val);
    };

    const serializeJsonText = (val: unknown): string | null | undefined => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      return typeof val === "string" ? val : JSON.stringify(val);
    };

    const fields: Array<{ col: string; val: string | null | undefined }> = [
      { col: "logo_url", val: serializeText(pick("logo_url", "logoUrl")) },
      { col: "tagline", val: serializeText(pick("tagline")) },
      { col: "accent", val: serializeText(pick("accent")) },
      { col: "theme", val: serializeText(pick("theme")) },
      { col: "letterhead", val: serializeText(pick("letterhead")) },
      { col: "footer_text", val: serializeText(pick("footer_text", "footerText")) },
      { col: "pdf_header", val: serializeJsonText(pick("pdf_header", "pdfHeader")) },
      { col: "pdf_footer", val: serializeJsonText(pick("pdf_footer", "pdfFooter")) },
    ];

    const existing = await this.db
      .prepare(`SELECT id FROM branding WHERE org_id = ? AND project_id IS NULL LIMIT 1`)
      .bind(ctx.orgId)
      .first<{ id: string }>();

    if (existing) {
      const provided = fields.filter((f) => f.val !== undefined);
      const setClauses = [
        ...provided.map((f) => `${f.col} = ?`),
        "updated_by = ?",
        "updated_at = datetime('now')",
      ];
      const binds = [...provided.map((f) => f.val ?? null), ctx.userId, existing.id, ctx.orgId];
      await this.db
        .prepare(`UPDATE branding SET ${setClauses.join(", ")} WHERE id = ? AND org_id = ?`)
        .bind(...binds)
        .run();
    } else {
      const id = `brand_${crypto.randomUUID()}`;
      await this.db
        .prepare(
          `INSERT INTO branding (id, org_id, project_id, logo_url, tagline, accent, theme, letterhead, footer_text, pdf_header, pdf_footer, updated_by, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        )
        .bind(
          id,
          ctx.orgId,
          fields[0].val ?? null,
          fields[1].val ?? null,
          fields[2].val ?? null,
          fields[3].val ?? null,
          fields[4].val ?? null,
          fields[5].val ?? null,
          fields[6].val ?? null,
          fields[7].val ?? null,
          ctx.userId
        )
        .run();
    }

    return this.getOrgBranding(ctx);
  }

  // ── SPATIAL HIERARCHY ─────────────────────────────────────────────────────────

  async getProjectSpatialHierarchy(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const [sitesRes, buildingsRes, floorsRes, zonesRes, roomsRes] = await Promise.all([
      this.db
        .prepare(
          `SELECT id, project_id, organization_id, name, code, address, lat, lng, area_sqft, status, notes, created_at, updated_at
           FROM sites
           WHERE project_id = ?
           ORDER BY created_at ASC`
        )
        .bind(projectId)
        .all(),
      this.db
        .prepare(
          `SELECT b.id, b.site_id, b.organization_id, b.name, b.code, b.floors_total, b.building_type, b.address, b.year_built, b.notes, b.created_at, b.updated_at
           FROM buildings b
           INNER JOIN sites s ON s.id = b.site_id
           WHERE s.project_id = ?
           ORDER BY b.created_at ASC`
        )
        .bind(projectId)
        .all(),
      this.db
        .prepare(
          `SELECT f.id, f.building_id, f.name, f.floor_number, f.notes, f.created_at
           FROM spatial_floors f
           INNER JOIN buildings b ON b.id = f.building_id
           INNER JOIN sites s ON s.id = b.site_id
           WHERE s.project_id = ?
           ORDER BY f.floor_number ASC, f.created_at ASC`
        )
        .bind(projectId)
        .all(),
      this.db
        .prepare(
          `SELECT z.id, z.floor_id, z.name, z.zone_type, z.notes, z.created_at
           FROM zones z
           INNER JOIN spatial_floors f ON f.id = z.floor_id
           INNER JOIN buildings b ON b.id = f.building_id
           INNER JOIN sites s ON s.id = b.site_id
           WHERE s.project_id = ?
           ORDER BY z.created_at ASC`
        )
        .bind(projectId)
        .all(),
      this.db
        .prepare(
          `SELECT r.id, r.zone_id, r.name, r.room_code, r.notes, r.created_at
           FROM rooms r
           INNER JOIN zones z ON z.id = r.zone_id
           INNER JOIN spatial_floors f ON f.id = z.floor_id
           INNER JOIN buildings b ON b.id = f.building_id
           INNER JOIN sites s ON s.id = b.site_id
           WHERE s.project_id = ?
           ORDER BY r.created_at ASC`
        )
        .bind(projectId)
        .all(),
    ]);

    return {
      sites: sitesRes.results || [],
      buildings: buildingsRes.results || [],
      floors: floorsRes.results || [],
      zones: zonesRes.results || [],
      rooms: roomsRes.results || [],
    };
  }

  async createSpatialNode(
    ctx: SecurityContext,
    projectId: string,
    level: SpatialLevel,
    input: Record<string, unknown>
  ): Promise<{ id: string; level: SpatialLevel }> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can manage spatial hierarchy.");

    const pick = (snake: string, camel?: string): unknown => {
      if (Object.prototype.hasOwnProperty.call(input, snake)) return input[snake];
      if (camel && Object.prototype.hasOwnProperty.call(input, camel)) return input[camel];
      return undefined;
    };
    const strOrNull = (val: unknown): string | null =>
      typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
    const numOrNull = (val: unknown): number | null => {
      if (val === undefined || val === null || val === "") return null;
      const n = Number(val);
      return Number.isFinite(n) ? n : null;
    };

    const name = strOrNull(pick("name"));
    if (!name) {
      throw new Error("Spatial node name is required");
    }

    const prefixMap: Record<SpatialLevel, string> = {
      site: "site",
      building: "bldg",
      floor: "flr",
      zone: "zone",
      room: "room",
    };
    const explicitId = strOrNull(pick("id"));
    const id = explicitId || `${prefixMap[level]}_${crypto.randomUUID()}`;

    if (level === "site") {
      const statusRaw = strOrNull(pick("status")) || "active";
      await this.db
        .prepare(
          `INSERT INTO sites (id, project_id, organization_id, name, code, address, lat, lng, area_sqft, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          projectId,
          ctx.orgId,
          name,
          strOrNull(pick("code")),
          strOrNull(pick("address")),
          numOrNull(pick("lat")),
          numOrNull(pick("lng")),
          numOrNull(pick("area_sqft", "areaSqft")),
          statusRaw,
          strOrNull(pick("notes"))
        )
        .run();
      return { id, level };
    }

    if (level === "building") {
      const siteId = strOrNull(pick("site_id", "siteId"));
      if (!siteId) throw new Error("siteId is required for building");
      const parentSite = await this.db
        .prepare(`SELECT id FROM sites WHERE id = ? AND project_id = ? LIMIT 1`)
        .bind(siteId, projectId)
        .first<{ id: string }>();
      if (!parentSite) throw new Error("Site not found in project");

      const floorsTotal = Math.max(0, Math.trunc(numOrNull(pick("floors_total", "floorsTotal")) ?? 0));
      await this.db
        .prepare(
          `INSERT INTO buildings (id, site_id, organization_id, name, code, floors_total, building_type, address, year_built, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          siteId,
          ctx.orgId,
          name,
          strOrNull(pick("code")),
          floorsTotal,
          strOrNull(pick("building_type", "buildingType")),
          strOrNull(pick("address")),
          numOrNull(pick("year_built", "yearBuilt")),
          strOrNull(pick("notes"))
        )
        .run();
      return { id, level };
    }

    if (level === "floor") {
      const buildingId = strOrNull(pick("building_id", "buildingId"));
      if (!buildingId) throw new Error("buildingId is required for floor");
      const parentBuilding = await this.db
        .prepare(
          `SELECT b.id FROM buildings b INNER JOIN sites s ON s.id = b.site_id WHERE b.id = ? AND s.project_id = ? LIMIT 1`
        )
        .bind(buildingId, projectId)
        .first<{ id: string }>();
      if (!parentBuilding) throw new Error("Building not found in project");

      const floorNumber = Math.trunc(numOrNull(pick("floor_number", "floorNumber")) ?? 0);
      await this.db
        .prepare(
          `INSERT INTO spatial_floors (id, building_id, name, floor_number, notes)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(id, buildingId, name, floorNumber, strOrNull(pick("notes")))
        .run();
      return { id, level };
    }

    if (level === "zone") {
      const floorId = strOrNull(pick("floor_id", "floorId"));
      if (!floorId) throw new Error("floorId is required for zone");
      const parentFloor = await this.db
        .prepare(
          `SELECT f.id
           FROM spatial_floors f
           INNER JOIN buildings b ON b.id = f.building_id
           INNER JOIN sites s ON s.id = b.site_id
           WHERE f.id = ? AND s.project_id = ?
           LIMIT 1`
        )
        .bind(floorId, projectId)
        .first<{ id: string }>();
      if (!parentFloor) throw new Error("Floor not found in project");

      await this.db
        .prepare(
          `INSERT INTO zones (id, floor_id, name, zone_type, notes)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(id, floorId, name, strOrNull(pick("zone_type", "zoneType")), strOrNull(pick("notes")))
        .run();
      return { id, level };
    }

    const zoneId = strOrNull(pick("zone_id", "zoneId"));
    if (!zoneId) throw new Error("zoneId is required for room");
    const parentZone = await this.db
      .prepare(
        `SELECT z.id
         FROM zones z
         INNER JOIN spatial_floors f ON f.id = z.floor_id
         INNER JOIN buildings b ON b.id = f.building_id
         INNER JOIN sites s ON s.id = b.site_id
         WHERE z.id = ? AND s.project_id = ?
         LIMIT 1`
      )
      .bind(zoneId, projectId)
      .first<{ id: string }>();
    if (!parentZone) throw new Error("Zone not found in project");

    await this.db
      .prepare(
        `INSERT INTO rooms (id, zone_id, name, room_code, notes)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(id, zoneId, name, strOrNull(pick("room_code", "roomCode")), strOrNull(pick("notes")))
      .run();
    return { id, level };
  }

  async deleteSpatialNode(
    ctx: SecurityContext,
    projectId: string,
    level: SpatialLevel,
    nodeId: string
  ): Promise<boolean> {
    assertWriteRole(ctx);
    await assertProjectOwnerOrg(this.db, ctx, projectId, "Forbidden: Only the owner organization can manage spatial hierarchy.");

    const deleteQueries: Record<SpatialLevel, string> = {
      site: `DELETE FROM sites WHERE id = ? AND project_id = ?`,
      building: `DELETE FROM buildings WHERE id = ? AND site_id IN (SELECT id FROM sites WHERE project_id = ?)`,
      floor: `DELETE FROM spatial_floors WHERE id = ? AND building_id IN (SELECT b.id FROM buildings b INNER JOIN sites s ON s.id = b.site_id WHERE s.project_id = ?)`,
      zone: `DELETE FROM zones WHERE id = ? AND floor_id IN (SELECT f.id FROM spatial_floors f INNER JOIN buildings b ON b.id = f.building_id INNER JOIN sites s ON s.id = b.site_id WHERE s.project_id = ?)`,
      room: `DELETE FROM rooms WHERE id = ? AND zone_id IN (SELECT z.id FROM zones z INNER JOIN spatial_floors f ON f.id = z.floor_id INNER JOIN buildings b ON b.id = f.building_id INNER JOIN sites s ON s.id = b.site_id WHERE s.project_id = ?)`,
    };

    const res = await this.db.prepare(deleteQueries[level]).bind(nodeId, projectId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ── PLATFORM ADMIN ──────────────────────────────────────────────────────────

  async listPlatformOverview() {
    const [orgCountRow, userCountRow, projectCountRow, pendingSignupRow, revenueRow, planRows] =
      await Promise.all([
        this.db.prepare(`SELECT COUNT(*) AS count FROM organizations`).first<{ count: number }>(),
        this.db.prepare(`SELECT COUNT(*) AS count FROM users`).first<{ count: number }>(),
        this.db.prepare(`SELECT COUNT(*) AS count FROM projects`).first<{ count: number }>(),
        this.db
          .prepare(`SELECT COUNT(*) AS count FROM signup_requests WHERE status = 'pending'`)
          .first<{ count: number }>(),
        this.db
          .prepare(`SELECT COALESCE(SUM(amount_paise), 0) AS total FROM plan_payments WHERE status = 'paid'`)
          .first<{ total: number }>(),
        this.db
          .prepare(
            `SELECT COALESCE(plan, 'basic') AS plan, COUNT(*) AS count
             FROM organizations
             GROUP BY COALESCE(plan, 'basic')`
          )
          .all<{ plan: string; count: number }>(),
      ]);

    return {
      totalOrgs: orgCountRow?.count ?? 0,
      totalUsers: userCountRow?.count ?? 0,
      totalProjects: projectCountRow?.count ?? 0,
      pendingSignups: pendingSignupRow?.count ?? 0,
      paidRevenuePaise: revenueRow?.total ?? 0,
      orgsByPlan: planRows.results || [],
    };
  }

  async listPlatformOrgs(limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
    const { results } = await this.db
      .prepare(
        `SELECT
           o.id,
           o.slug,
           o.name,
           o.plan,
           o.org_type,
           o.contact_email,
           o.billing_period,
           o.subdomain,
           o.created_at,
           o.updated_at,
           (SELECT COUNT(*) FROM org_members om WHERE om.org_id = o.id AND om.status = 'active') AS member_count,
           (SELECT COUNT(*) FROM projects p WHERE p.org_id = o.id) AS project_count
         FROM organizations o
         ORDER BY o.created_at DESC
         LIMIT ?`
      )
      .bind(safeLimit)
      .all();
    return results || [];
  }

  async listPlatformSignupRequests(status?: string) {
    const trimmedStatus = status?.trim();
    if (trimmedStatus) {
      const { results } = await this.db
        .prepare(
          `SELECT id, firm_name, contact_name, email, phone, plan, message, status, review_notes, reviewed_by, reviewed_at, created_org_id, created_at
           FROM signup_requests
           WHERE status = ?
           ORDER BY created_at DESC`
        )
        .bind(trimmedStatus)
        .all();
      return results || [];
    }

    const { results } = await this.db
      .prepare(
        `SELECT id, firm_name, contact_name, email, phone, plan, message, status, review_notes, reviewed_by, reviewed_at, created_org_id, created_at
         FROM signup_requests
         ORDER BY created_at DESC`
      )
      .all();
    return results || [];
  }

  async reviewPlatformSignupRequest(
    requestId: string,
    decision: "approved" | "rejected",
    reviewerId: string
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE signup_requests
         SET status = ?,
             reviewed_by = ?,
             reviewed_at = datetime('now')
         WHERE id = ? AND status = 'pending'`
      )
      .bind(decision, reviewerId, requestId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
}
