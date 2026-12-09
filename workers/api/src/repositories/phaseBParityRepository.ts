/**
 * SiteTrack Pro — Cloudflare Workers Phase B Operations Parity Repository
 *
 * D1 queries for materials, submittals, permits, worklogs, equipment,
 * inspection updates, pending approvals, org analytics, org calendar,
 * global search, and org/storage quotas.
 */

import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectReadable } from "./projectAccess";

export class PhaseBParityRepository {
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

  // ── Materials ───────────────────────────────────────────────────────────────

  async listMaterials(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM materials WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createMaterial(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; material: string; quantity?: string; supplier?: string; deliveryDate?: string | null }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "log materials");
    await this.db
      .prepare(
        `INSERT INTO materials (id, project_id, material, quantity, supplier, delivery_date, logged_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.material,
        input.quantity || null,
        input.supplier || null,
        input.deliveryDate || null,
        ctx.userId
      )
      .run();
  }

  // ── Submittals ──────────────────────────────────────────────────────────────

  async listSubmittals(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM submittals WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createSubmittal(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; no: string; type: string; title: string; description?: string }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "create submittals");
    await this.db
      .prepare(
        `INSERT INTO submittals (id, project_id, no, type, title, description, submitted_by, submitted_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), 'pending')`
      )
      .bind(
        input.id,
        projectId,
        input.no,
        input.type,
        input.title,
        input.description || null,
        ctx.userId
      )
      .run();
  }

  // ── Permits ─────────────────────────────────────────────────────────────────

  async listPermits(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM permits WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createPermit(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; kind: string; issuingAuthority?: string; refNo?: string; appliedAt?: string; cost?: number }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "create permits");
    await this.db
      .prepare(
        `INSERT INTO permits (id, project_id, kind, issuing_authority, ref_no, applied_at, cost, applied_by, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .bind(
        input.id,
        projectId,
        input.kind,
        input.issuingAuthority || null,
        input.refNo || null,
        input.appliedAt || null,
        input.cost ?? null,
        ctx.userId
      )
      .run();
  }

  // ── Worklogs ────────────────────────────────────────────────────────────────

  async listWorklogs(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM worklogs WHERE project_id = ? ORDER BY date DESC, created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createWorklog(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; profileId?: string; date: string; activity: string; hours: number; notes?: string; taskId?: string }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "log work hours");
    await this.db
      .prepare(
        `INSERT INTO worklogs (id, project_id, profile_id, date, activity, hours, notes, task_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.profileId || ctx.userId,
        input.date,
        input.activity,
        input.hours,
        input.notes || null,
        input.taskId || null
      )
      .run();
  }

  // ── Equipment ───────────────────────────────────────────────────────────────

  async listEquipment(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM equipment WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createEquipment(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      name: string;
      assetNo?: string;
      type?: string;
      ownership?: string;
      ratePerDay?: number;
      operatorName?: string;
      notes?: string;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "register equipment");
    await this.db
      .prepare(
        `INSERT INTO equipment (id, project_id, name, asset_no, type, ownership, rate_per_day, operator_name, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .bind(
        input.id,
        projectId,
        input.name,
        input.assetNo || null,
        input.type || null,
        input.ownership || null,
        input.ratePerDay ?? null,
        input.operatorName || null,
        input.notes || null
      )
      .run();
  }

  // ── Inspection Result Update ────────────────────────────────────────────────

  async updateInspectionResult(ctx: SecurityContext, projectId: string, inspectionId: string, result: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update inspections");
    const status = result === "pending" ? "scheduled" : "completed";
    const res = await this.db
      .prepare(`UPDATE inspections SET result = ?, status = ?, conducted_date = COALESCE(conducted_date, date('now')) WHERE id = ? AND project_id = ?`)
      .bind(result, status, inspectionId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Pending Approvals Aggregation & Decision ────────────────────────────────

  async listPendingApprovals(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const [co, ra, po] = await Promise.all([
      this.db.prepare(`SELECT id, no, description, cost_impact, status FROM change_orders WHERE project_id = ? AND status = 'submitted'`).bind(projectId).all(),
      this.db.prepare(`SELECT id, no, subcontractor, bill_amount, status FROM ra_bills WHERE project_id = ? AND status = 'submitted'`).bind(projectId).all(),
      this.db.prepare(`SELECT id, po_number, total_amount, status FROM purchase_orders WHERE project_id = ? AND status = 'draft'`).bind(projectId).all(),
    ]);
    const out: Array<{ id: string; kind: "changeorder" | "rabill" | "po"; ref: string; title: string; amount: number | null }> = [];
    for (const r of (co.results || []) as Array<Record<string, unknown>>) {
      out.push({ id: String(r.id), kind: "changeorder", ref: String(r.no ?? "CO"), title: String(r.description ?? ""), amount: r.cost_impact == null ? null : Number(r.cost_impact) });
    }
    for (const r of (ra.results || []) as Array<Record<string, unknown>>) {
      out.push({ id: String(r.id), kind: "rabill", ref: String(r.no ?? "RA"), title: String(r.subcontractor ?? "Sub-contractor bill"), amount: r.bill_amount == null ? null : Number(r.bill_amount) });
    }
    for (const r of (po.results || []) as Array<Record<string, unknown>>) {
      out.push({ id: String(r.id), kind: "po", ref: String(r.po_number ?? "PO"), title: "Purchase order", amount: r.total_amount == null ? null : Number(r.total_amount) });
    }
    return out;
  }

  async decideApproval(
    ctx: SecurityContext,
    projectId: string,
    kind: "changeorder" | "rabill" | "po",
    itemId: string,
    decision: "approved" | "rejected"
  ): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "approve items");
    if (kind === "changeorder") {
      const status = decision === "approved" ? "approved" : "rejected";
      const res = await this.db
        .prepare(`UPDATE change_orders SET status = ?, approved_by = ?, approved_at = datetime('now') WHERE id = ? AND project_id = ?`)
        .bind(status, ctx.userId, itemId, projectId)
        .run();
      return (res.meta.changes ?? 0) > 0;
    }
    if (kind === "rabill") {
      const status = decision === "approved" ? "approved" : "rejected";
      const res = await this.db
        .prepare(`UPDATE ra_bills SET status = ? WHERE id = ? AND project_id = ?`)
        .bind(status, itemId, projectId)
        .run();
      return (res.meta.changes ?? 0) > 0;
    }
    const status = decision === "approved" ? "issued" : "cancelled";
    const res = await this.db
      .prepare(`UPDATE purchase_orders SET status = ? WHERE id = ? AND project_id = ?`)
      .bind(status, itemId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Org Analytics ───────────────────────────────────────────────────────────

  async getOrgAnalytics(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const [projRows, msRows, taskRows, poRow, invRow, raRow] = await Promise.all([
      this.db.prepare(`SELECT status, budget, progress FROM projects WHERE org_id = ? AND archived_at IS NULL`).bind(orgId).all(),
      this.db.prepare(`SELECT m.status FROM milestones m JOIN projects p ON p.id = m.project_id WHERE p.org_id = ? AND p.archived_at IS NULL`).bind(orgId).all(),
      this.db.prepare(`SELECT t.status FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? AND p.archived_at IS NULL`).bind(orgId).all(),
      this.db.prepare(`SELECT COALESCE(SUM(po.total_amount), 0) AS total FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE p.org_id = ?`).bind(orgId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(inv.total_amount), 0) AS total FROM invoices inv JOIN projects p ON p.id = inv.project_id WHERE p.org_id = ?`).bind(orgId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(ra.bill_amount), 0) AS total FROM ra_bills ra JOIN projects p ON p.id = ra.project_id WHERE p.org_id = ?`).bind(orgId).first(),
    ]);

    const projects = (projRows.results || []) as Array<{ status?: string; budget?: number; progress?: number }>;
    const projectsByStatus: Record<string, number> = {};
    let totalBudget = 0;
    let totalProgress = 0;
    for (const p of projects) {
      const st = String(p.status || "active");
      projectsByStatus[st] = (projectsByStatus[st] || 0) + 1;
      totalBudget += Number(p.budget || 0);
      totalProgress += Number(p.progress || 0);
    }

    const milestoneStatus: Record<string, number> = {};
    for (const m of (msRows.results || []) as Array<{ status?: string }>) {
      const st = String(m.status || "pending");
      milestoneStatus[st] = (milestoneStatus[st] || 0) + 1;
    }

    const taskStatus: Record<string, number> = {};
    for (const t of (taskRows.results || []) as Array<{ status?: string }>) {
      const st = String(t.status || "pending");
      taskStatus[st] = (taskStatus[st] || 0) + 1;
    }

    return {
      projectCount: projects.length,
      projectsByStatus,
      totalBudget,
      avgProgress: projects.length > 0 ? Math.round(totalProgress / projects.length) : 0,
      milestoneStatus,
      taskStatus,
      finance: {
        poTotal: Number((poRow as { total?: number } | null)?.total || 0),
        invoiceTotal: Number((invRow as { total?: number } | null)?.total || 0),
        raBillTotal: Number((raRow as { total?: number } | null)?.total || 0),
      },
    };
  }

  // ── Org Calendar ────────────────────────────────────────────────────────────

  async getOrgCalendar(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const [msRows, taskRows, permitRows] = await Promise.all([
      this.db
        .prepare(
          `SELECT m.id, m.project_id, p.name AS project_name, m.title, m.due_date, m.status
           FROM milestones m JOIN projects p ON p.id = m.project_id
           WHERE p.org_id = ? AND p.archived_at IS NULL AND m.due_date IS NOT NULL
           ORDER BY m.due_date ASC LIMIT 200`
        )
        .bind(orgId)
        .all(),
      this.db
        .prepare(
          `SELECT t.id, t.project_id, p.name AS project_name, t.title, t.due_date, t.status
           FROM tasks t JOIN projects p ON p.id = t.project_id
           WHERE p.org_id = ? AND p.archived_at IS NULL AND t.due_date IS NOT NULL
           ORDER BY t.due_date ASC LIMIT 200`
        )
        .bind(orgId)
        .all(),
      this.db
        .prepare(
          `SELECT pm.id, pm.project_id, p.name AS project_name, pm.kind AS title, pm.valid_until AS due_date, pm.status
           FROM permits pm JOIN projects p ON p.id = pm.project_id
           WHERE p.org_id = ? AND p.archived_at IS NULL AND pm.valid_until IS NOT NULL
           ORDER BY pm.valid_until ASC LIMIT 100`
        )
        .bind(orgId)
        .all(),
    ]);

    const items: Array<{ kind: "milestone" | "task" | "noc"; id: string; project_id: string; project_name: string; title: string; due_date: string; status: string }> = [];
    for (const r of (msRows.results || []) as Array<Record<string, unknown>>) {
      items.push({ kind: "milestone", id: String(r.id), project_id: String(r.project_id), project_name: String(r.project_name || ""), title: String(r.title || ""), due_date: String(r.due_date || ""), status: String(r.status || "pending") });
    }
    for (const r of (taskRows.results || []) as Array<Record<string, unknown>>) {
      items.push({ kind: "task", id: String(r.id), project_id: String(r.project_id), project_name: String(r.project_name || ""), title: String(r.title || ""), due_date: String(r.due_date || ""), status: String(r.status || "pending") });
    }
    for (const r of (permitRows.results || []) as Array<Record<string, unknown>>) {
      items.push({ kind: "noc", id: String(r.id), project_id: String(r.project_id), project_name: String(r.project_name || ""), title: String(r.title || ""), due_date: String(r.due_date || ""), status: String(r.status || "pending") });
    }
    items.sort((a, b) => a.due_date.localeCompare(b.due_date));
    return items;
  }

  // ── Global Search ───────────────────────────────────────────────────────────

  async globalSearch(ctx: SecurityContext, query: string) {
    const q = `%${query.trim()}%`;
    const orgId = ctx.orgId;
    const [projs, vendors, milestones, tasks] = await Promise.all([
      this.db.prepare(`SELECT id, name AS label, COALESCE(location, status) AS sublabel FROM projects WHERE org_id = ? AND archived_at IS NULL AND (name LIKE ? OR location LIKE ?) LIMIT 10`).bind(orgId, q, q).all(),
      this.db.prepare(`SELECT id, name AS label, COALESCE(category, email, '') AS sublabel FROM vendors WHERE org_id = ? AND name LIKE ? LIMIT 10`).bind(orgId, q).all(),
      this.db.prepare(`SELECT m.id, m.project_id, m.title AS label, p.name AS sublabel FROM milestones m JOIN projects p ON p.id = m.project_id WHERE p.org_id = ? AND m.title LIKE ? LIMIT 10`).bind(orgId, q).all(),
      this.db.prepare(`SELECT t.id, t.project_id, t.title AS label, p.name AS sublabel FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? AND t.title LIKE ? LIMIT 10`).bind(orgId, q).all(),
    ]);

    const hits: Array<{ kind: "project" | "vendor" | "milestone" | "task"; id: string; project_id: string | null; label: string; sublabel: string }> = [];
    for (const r of (projs.results || []) as Array<Record<string, unknown>>) hits.push({ kind: "project", id: String(r.id), project_id: String(r.id), label: String(r.label || ""), sublabel: String(r.sublabel || "") });
    for (const r of (vendors.results || []) as Array<Record<string, unknown>>) hits.push({ kind: "vendor", id: String(r.id), project_id: null, label: String(r.label || ""), sublabel: String(r.sublabel || "") });
    for (const r of (milestones.results || []) as Array<Record<string, unknown>>) hits.push({ kind: "milestone", id: String(r.id), project_id: String(r.project_id || ""), label: String(r.label || ""), sublabel: String(r.sublabel || "") });
    for (const r of (tasks.results || []) as Array<Record<string, unknown>>) hits.push({ kind: "task", id: String(r.id), project_id: String(r.project_id || ""), label: String(r.label || ""), sublabel: String(r.sublabel || "") });
    return hits.slice(0, 30);
  }

  // ── Org Quotas & Storage Quota ──────────────────────────────────────────────

  async getOrgQuotas(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const [orgRow, usersRow, projectsRow, storageRow] = await Promise.all([
      this.db.prepare(`SELECT plan FROM organizations WHERE id = ? LIMIT 1`).bind(orgId).first(),
      this.db.prepare(`SELECT COUNT(*) AS cnt FROM org_members WHERE org_id = ? AND status = 'active'`).bind(orgId).first(),
      this.db.prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE org_id = ? AND archived_at IS NULL`).bind(orgId).first(),
      this.db.prepare(`SELECT COALESCE(SUM(a.size), 0) AS total_bytes FROM attachments a JOIN projects p ON p.id = a.project_id WHERE p.org_id = ?`).bind(orgId).first(),
    ]);

    const plan = String((orgRow as { plan?: string } | null)?.plan || "trial").toLowerCase();
    const limits: Record<string, { users: number | null; projects: number | null; storageMb: number | null }> = {
      trial: { users: 5, projects: 2, storageMb: 500 },
      starter: { users: 10, projects: 5, storageMb: 2048 },
      basic: { users: 15, projects: 10, storageMb: 5120 },
      pro: { users: 50, projects: 50, storageMb: 25600 },
      business: { users: 200, projects: 200, storageMb: 102400 },
      enterprise: { users: null, projects: null, storageMb: null },
    };
    const cap = limits[plan] || limits.trial;
    const usersCnt = Number((usersRow as { cnt?: number } | null)?.cnt || 0);
    const projCnt = Number((projectsRow as { cnt?: number } | null)?.cnt || 0);
    const usedBytes = Number((storageRow as { total_bytes?: number } | null)?.total_bytes || 0);
    const usedMb = Math.round(usedBytes / (1024 * 1024));

    return {
      quotas: [
        { resource: "users", current_count: usersCnt, max_allowed: cap.users, at_quota: cap.users !== null && usersCnt >= cap.users },
        { resource: "projects", current_count: projCnt, max_allowed: cap.projects, at_quota: cap.projects !== null && projCnt >= cap.projects },
        { resource: "storage", current_count: usedMb, max_allowed: cap.storageMb, at_quota: cap.storageMb !== null && usedMb >= cap.storageMb },
      ],
      storage: [
        {
          bucket: "deliverables",
          used_bytes: usedBytes,
          total_bytes: cap.storageMb ? cap.storageMb * 1024 * 1024 : 10737418240,
          used_pct: cap.storageMb ? Math.min(100, Math.round((usedBytes / (cap.storageMb * 1024 * 1024)) * 100)) : 0,
        },
      ],
    };
  }
}
