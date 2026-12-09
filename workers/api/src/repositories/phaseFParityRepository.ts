/**
 * SiteTrack Pro — Cloudflare Workers Phase F Parity Repository
 *
 * D1 queries for consultancy fee phases, intelligence forecasts/metrics,
 * research documents & collections, interior mood boards, and payment settings.
 */

import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectReadable } from "./projectAccess";

export class PhaseFParityRepository {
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

  // ── Fee Phases ──────────────────────────────────────────────────────────────

  async listFeePhases(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT id, title, scope, fee_amount, status, due_date, completed_date, sort_order, created_at FROM fee_phases WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createFeePhase(
    ctx: SecurityContext,
    projectId: string,
    input: { id: string; title: string; scope?: string | null; feeAmount?: number; status?: string; dueDate?: string | null; sortOrder?: number }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "create fee phases");
    await this.db
      .prepare(
        `INSERT INTO fee_phases (id, project_id, title, scope, fee_amount, status, due_date, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.title,
        input.scope || null,
        Math.max(0, Math.round(input.feeAmount ?? 0)),
        input.status || "draft",
        input.dueDate || null,
        input.sortOrder ?? 0
      )
      .run();
  }

  async updateFeePhase(
    ctx: SecurityContext,
    projectId: string,
    phaseId: string,
    patch: { title?: string; scope?: string | null; feeAmount?: number; status?: string; dueDate?: string | null; completedDate?: string | null; sortOrder?: number }
  ): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update fee phases");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.title !== undefined) { sets.push("title = ?"); vals.push(patch.title); }
    if (patch.scope !== undefined) { sets.push("scope = ?"); vals.push(patch.scope); }
    if (patch.feeAmount !== undefined) { sets.push("fee_amount = ?"); vals.push(Math.max(0, Math.round(patch.feeAmount))); }
    if (patch.status !== undefined) { sets.push("status = ?"); vals.push(patch.status); }
    if (patch.dueDate !== undefined) { sets.push("due_date = ?"); vals.push(patch.dueDate); }
    if (patch.completedDate !== undefined) { sets.push("completed_date = ?"); vals.push(patch.completedDate); }
    if (patch.sortOrder !== undefined) { sets.push("sort_order = ?"); vals.push(patch.sortOrder); }
    if (sets.length === 0) return true;
    vals.push(phaseId, projectId);
    const res = await this.db
      .prepare(`UPDATE fee_phases SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
      .bind(...vals)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteFeePhase(ctx: SecurityContext, projectId: string, phaseId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete fee phases");
    const res = await this.db.prepare(`DELETE FROM fee_phases WHERE id = ? AND project_id = ?`).bind(phaseId, projectId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Intelligence: Cost Forecast & Labour Metrics ────────────────────────────

  async listCostForecasts(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT project_id, forecast_month, projected_spend, projected_overrun, confidence FROM cost_forecast WHERE project_id = ? ORDER BY forecast_month ASC LIMIT 60`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async listLabourMetrics(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT project_id, week_start, attendance_rate, overtime_ratio, labour_hours, labour_cost, output_units, units_per_labour_day, cost_per_unit FROM labour_metrics WHERE project_id = ? ORDER BY week_start DESC LIMIT 52`)
      .bind(projectId)
      .all();
    return results || [];
  }

  // ── Research Library ────────────────────────────────────────────────────────

  async listDocuments(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT * FROM research_documents WHERE org_id = ? ORDER BY created_at DESC LIMIT 200`)
      .bind(orgId)
      .all();
    return results || [];
  }

  async createDocument(
    ctx: SecurityContext,
    orgId: string,
    input: {
      id: string;
      projectId?: string | null;
      title: string;
      abstract?: string | null;
      sourceType: string;
      sourceUrl?: string | null;
      documentType: string;
      category: string;
      tags?: string[];
      authors?: string[];
      publicationYear?: number | null;
      publisher?: string | null;
    }
  ) {
    await this.assertOrgReadable(ctx, orgId);
    await this.db
      .prepare(
        `INSERT INTO research_documents
         (id, org_id, project_id, title, abstract, source_type, source_url, document_type, category, tags, authors, publication_year, publisher, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
      )
      .bind(
        input.id,
        orgId,
        input.projectId || null,
        input.title,
        input.abstract || null,
        input.sourceType,
        input.sourceUrl || null,
        input.documentType,
        input.category,
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.authors ?? []),
        input.publicationYear ?? null,
        input.publisher || null,
        ctx.userId
      )
      .run();
  }

  async deleteDocument(ctx: SecurityContext, orgId: string, docId: string): Promise<boolean> {
    await this.assertOrgReadable(ctx, orgId);
    const res = await this.db.prepare(`DELETE FROM research_documents WHERE id = ? AND org_id = ?`).bind(docId, orgId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listCollections(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT * FROM research_collections WHERE org_id = ? ORDER BY created_at DESC LIMIT 100`)
      .bind(orgId)
      .all();
    return results || [];
  }

  async createCollection(ctx: SecurityContext, orgId: string, input: { id: string; name: string; description?: string | null; isPublic?: boolean }) {
    await this.assertOrgReadable(ctx, orgId);
    await this.db
      .prepare(`INSERT INTO research_collections (id, org_id, name, description, is_public, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(input.id, orgId, input.name, input.description || null, input.isPublic ? 1 : 0, ctx.userId)
      .run();
  }

  async deleteCollection(ctx: SecurityContext, orgId: string, colId: string): Promise<boolean> {
    await this.assertOrgReadable(ctx, orgId);
    const res = await this.db.prepare(`DELETE FROM research_collections WHERE id = ? AND org_id = ?`).bind(colId, orgId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Mood Boards (Interior) ──────────────────────────────────────────────────

  async listMoodBoards(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM mood_boards WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async upsertMoodBoard(ctx: SecurityContext, projectId: string, input: { id?: string | null; title: string; theme?: string | null; mediaUrl?: string | null; notes?: string | null }): Promise<string> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "manage mood boards");
    const id = input.id || `mb_${crypto.randomUUID()}`;
    if (input.id) {
      await this.db
        .prepare(`UPDATE mood_boards SET title = ?, theme = ?, media_url = ?, notes = ? WHERE id = ? AND project_id = ?`)
        .bind(input.title, input.theme || null, input.mediaUrl || null, input.notes || null, id, projectId)
        .run();
      return id;
    }
    await this.db
      .prepare(`INSERT INTO mood_boards (id, project_id, title, theme, media_url, notes) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(id, projectId, input.title, input.theme || null, input.mediaUrl || null, input.notes || null)
      .run();
    return id;
  }

  async deleteMoodBoard(ctx: SecurityContext, projectId: string, boardId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete mood boards");
    const res = await this.db.prepare(`DELETE FROM mood_boards WHERE id = ? AND project_id = ?`).bind(boardId, projectId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Payment Settings ────────────────────────────────────────────────────────

  async getPaymentSettings() {
    const { results } = await this.db
      .prepare(`SELECT key, value FROM platform_settings WHERE key IN ('upi_id', 'payee_name')`)
      .all();
    const map = new Map<string, string>();
    for (const r of (results || []) as Array<{ key?: string; value?: string }>) {
      if (r.key) map.set(r.key, String(r.value ?? ""));
    }
    return { upiId: map.get("upi_id") || "", payeeName: map.get("payee_name") || "SiteTrack Pro" };
  }

  async setPaymentSetting(ctx: SecurityContext, key: "upi_id" | "payee_name", value: string) {
    if (ctx.role !== "superadmin") {
      throw new TenantSecurityError("Forbidden: Platform superadmin access required.");
    }
    await this.db
      .prepare(
        `INSERT INTO platform_settings (key, value, updated_at, updated_by)
         VALUES (?, ?, datetime('now'), ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
      )
      .bind(key, value, ctx.userId)
      .run();
  }
}
