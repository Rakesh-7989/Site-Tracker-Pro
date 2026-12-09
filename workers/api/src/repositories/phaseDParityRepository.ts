/**
 * SiteTrack Pro — Cloudflare Workers Phase D Platform Admin, Governance & Remaining Modules Parity Repository
 *
 * D1 queries for FF&E entries, statutory approvals, org templates/chains/rules,
 * download audit events, digest subscriptions, platform feature toggles,
 * org custom roles, and role capability overrides.
 */

import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectReadable } from "./projectAccess";

export class PhaseDParityRepository {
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

  private assertSuperadmin(ctx: SecurityContext) {
    if (ctx.role !== "superadmin") {
      throw new TenantSecurityError("Forbidden: Platform superadmin access required.");
    }
  }

  private assertOrgAdmin(ctx: SecurityContext, orgId: string) {
    if (ctx.role === "superadmin") return;
    if (ctx.orgId !== orgId || !ctx.isAdmin) {
      throw new TenantSecurityError("Forbidden: Organization admin access required.");
    }
  }

  // ── FF&E Entries ────────────────────────────────────────────────────────────

  async listFfeEntries(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM ffe_entries WHERE project_id = ? ORDER BY code ASC LIMIT 300`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async listOrgFfe(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT fe.*, p.name AS project_name, p.type AS project_type
         FROM ffe_entries fe JOIN projects p ON p.id = fe.project_id
         WHERE p.org_id = ? AND p.archived_at IS NULL
         ORDER BY fe.created_at DESC LIMIT 400`
      )
      .bind(orgId)
      .all();
    return results || [];
  }

  async upsertFfeEntry(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id?: string | null;
      code: string;
      category: string;
      name: string;
      spaceOrRoom?: string | null;
      manufacturer?: string | null;
      model?: string | null;
      finish?: string | null;
      dimensions?: string | null;
      qty?: number;
      unitCost?: number;
      status?: string;
      notes?: string | null;
    }
  ): Promise<string> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "manage FF&E entries");
    const id = input.id || `ffe_${crypto.randomUUID()}`;
    if (input.id) {
      await this.db
        .prepare(
          `UPDATE ffe_entries
           SET code = ?, category = ?, name = ?, space_or_room = ?, manufacturer = ?, model = ?,
               finish = ?, dimensions = ?, qty = ?, unit_cost = ?, status = COALESCE(?, status), notes = ?
           WHERE id = ? AND project_id = ?`
        )
        .bind(
          input.code,
          input.category,
          input.name,
          input.spaceOrRoom || null,
          input.manufacturer || null,
          input.model || null,
          input.finish || null,
          input.dimensions || null,
          Math.max(1, Math.round(input.qty ?? 1)),
          Math.max(0, Math.round(input.unitCost ?? 0)),
          input.status || null,
          input.notes || null,
          id,
          projectId
        )
        .run();
      return id;
    }
    await this.db
      .prepare(
        `INSERT INTO ffe_entries
         (id, project_id, code, category, name, space_or_room, manufacturer, model, finish, dimensions, qty, unit_cost, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        projectId,
        input.code,
        input.category,
        input.name,
        input.spaceOrRoom || null,
        input.manufacturer || null,
        input.model || null,
        input.finish || null,
        input.dimensions || null,
        Math.max(1, Math.round(input.qty ?? 1)),
        Math.max(0, Math.round(input.unitCost ?? 0)),
        input.status || "specified",
        input.notes || null
      )
      .run();
    return id;
  }

  async setFfeStatus(ctx: SecurityContext, projectId: string, entryId: string, status: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update FF&E entries");
    const res = await this.db
      .prepare(`UPDATE ffe_entries SET status = ? WHERE id = ? AND project_id = ?`)
      .bind(status, entryId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteFfeEntry(ctx: SecurityContext, projectId: string, entryId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete FF&E entries");
    const res = await this.db
      .prepare(`DELETE FROM ffe_entries WHERE id = ? AND project_id = ?`)
      .bind(entryId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Statutory Approvals ─────────────────────────────────────────────────────

  async listStatutoryApprovals(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    const { results } = await this.db
      .prepare(`SELECT * FROM statutory_approvals WHERE project_id = ? ORDER BY created_at ASC LIMIT 200`)
      .bind(projectId)
      .all();
    return results || [];
  }

  async createStatutoryApproval(
    ctx: SecurityContext,
    projectId: string,
    input: {
      id: string;
      kind: string;
      title: string;
      authority?: string | null;
      refNo?: string | null;
      appliedAt?: string | null;
      validUntil?: string | null;
      cost?: number;
      notes?: string | null;
    }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "create statutory approvals");
    await this.db
      .prepare(
        `INSERT INTO statutory_approvals
         (id, project_id, kind, title, authority, ref_no, applied_at, status, valid_until, cost, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`
      )
      .bind(
        input.id,
        projectId,
        input.kind,
        input.title,
        input.authority || null,
        input.refNo || null,
        input.appliedAt || null,
        input.validUntil || null,
        Math.max(0, Math.round(input.cost ?? 0)),
        input.notes || null
      )
      .run();
  }

  async setStatutoryStatus(ctx: SecurityContext, projectId: string, itemId: string, status: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update statutory approvals");
    const res = await this.db
      .prepare(`UPDATE statutory_approvals SET status = ?, decision_at = CASE WHEN ? IN ('approved','rejected') THEN date('now') ELSE decision_at END WHERE id = ? AND project_id = ?`)
      .bind(status, status, itemId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteStatutoryApproval(ctx: SecurityContext, projectId: string, itemId: string): Promise<boolean> {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "delete statutory approvals");
    const res = await this.db
      .prepare(`DELETE FROM statutory_approvals WHERE id = ? AND project_id = ?`)
      .bind(itemId, projectId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Org Config: Templates, Approval Chains, Notification Rules ──────────────

  async listTemplates(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT id, kind, name, description FROM templates WHERE org_id = ? ORDER BY kind ASC`)
      .bind(orgId)
      .all();
    return results || [];
  }

  async createTemplate(ctx: SecurityContext, orgId: string, input: { id: string; kind: string; name: string; description?: string }) {
    this.assertOrgAdmin(ctx, orgId);
    await this.db
      .prepare(`INSERT INTO templates (id, org_id, kind, name, description, payload, created_by) VALUES (?, ?, ?, ?, ?, '{}', ?)`)
      .bind(input.id, orgId, input.kind, input.name, input.description || null, ctx.userId)
      .run();
  }

  async deleteTemplate(ctx: SecurityContext, orgId: string, templateId: string): Promise<boolean> {
    this.assertOrgAdmin(ctx, orgId);
    const res = await this.db.prepare(`DELETE FROM templates WHERE id = ? AND org_id = ?`).bind(templateId, orgId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listChains(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT resource, name, rungs FROM approval_chains WHERE org_id = ? ORDER BY resource ASC`)
      .bind(orgId)
      .all();
    return (results || []).map((r: Record<string, unknown>) => ({
      resource: r.resource,
      name: r.name,
      rungs: typeof r.rungs === "string" ? JSON.parse(r.rungs) : (r.rungs ?? []),
    }));
  }

  async upsertChain(ctx: SecurityContext, orgId: string, input: { resource: string; name: string; rungs: unknown[] }) {
    this.assertOrgAdmin(ctx, orgId);
    await this.db
      .prepare(
        `INSERT INTO approval_chains (org_id, resource, name, rungs, updated_at, updated_by)
         VALUES (?, ?, ?, ?, datetime('now'), ?)
         ON CONFLICT(org_id, resource) DO UPDATE SET name = excluded.name, rungs = excluded.rungs, updated_at = datetime('now'), updated_by = excluded.updated_by`
      )
      .bind(orgId, input.resource, input.name, JSON.stringify(input.rungs || []), ctx.userId)
      .run();
  }

  async deleteChain(ctx: SecurityContext, orgId: string, resource: string): Promise<boolean> {
    this.assertOrgAdmin(ctx, orgId);
    const res = await this.db.prepare(`DELETE FROM approval_chains WHERE org_id = ? AND resource = ?`).bind(orgId, resource).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listRules(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT id, trigger, channel, enabled FROM notification_rules WHERE org_id = ? ORDER BY created_at ASC`)
      .bind(orgId)
      .all();
    return results || [];
  }

  async createRule(ctx: SecurityContext, orgId: string, input: { id: string; trigger: string; channel: string }) {
    this.assertOrgAdmin(ctx, orgId);
    await this.db
      .prepare(`INSERT INTO notification_rules (id, org_id, trigger, channel, recipients, enabled, created_by) VALUES (?, ?, ?, ?, '[]', 1, ?)`)
      .bind(input.id, orgId, input.trigger, input.channel, ctx.userId)
      .run();
  }

  async setRuleEnabled(ctx: SecurityContext, orgId: string, ruleId: string, enabled: boolean): Promise<boolean> {
    this.assertOrgAdmin(ctx, orgId);
    const res = await this.db
      .prepare(`UPDATE notification_rules SET enabled = ? WHERE id = ? AND org_id = ?`)
      .bind(enabled ? 1 : 0, ruleId, orgId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteRule(ctx: SecurityContext, orgId: string, ruleId: string): Promise<boolean> {
    this.assertOrgAdmin(ctx, orgId);
    const res = await this.db.prepare(`DELETE FROM notification_rules WHERE id = ? AND org_id = ?`).bind(ruleId, orgId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  // ── Download Audit ──────────────────────────────────────────────────────────

  async logDownloadEvent(
    ctx: SecurityContext,
    input: { id: string; projectId: string; register: string; refId: string; fileName: string; filePath: string; sizeBytes: number }
  ) {
    await assertProjectReadable(this.db, ctx, input.projectId);
    await this.db
      .prepare(
        `INSERT INTO download_events (id, project_id, register, ref_id, file_name, file_path, size_bytes, downloaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(input.id, input.projectId, input.register, input.refId, input.fileName, input.filePath, Math.max(0, Math.round(input.sizeBytes)), ctx.userId)
      .run();
  }

  async listOrgDownloadEvents(ctx: SecurityContext, orgId: string, limit = 200) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(
        `SELECT de.*, p.name AS project_name, u.name AS downloaded_by_name
         FROM download_events de
         JOIN projects p ON p.id = de.project_id
         LEFT JOIN users u ON u.id = de.downloaded_by
         WHERE p.org_id = ?
         ORDER BY de.downloaded_at DESC LIMIT ?`
      )
      .bind(orgId, Math.min(500, Math.max(1, limit)))
      .all();
    return results || [];
  }

  // ── Digest Subscriptions ────────────────────────────────────────────────────

  async listDigestSubscriptions(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results } = await this.db
      .prepare(`SELECT id, org_id, project_id, promoter_phone_e164, promoter_name, language, timezone, hour_local, status FROM digest_subscriptions WHERE org_id = ? ORDER BY created_at DESC`)
      .bind(orgId)
      .all();
    return results || [];
  }

  // ── Platform Admin & Governance ─────────────────────────────────────────────

  async listOpsToggles(ctx: SecurityContext) {
    this.assertSuperadmin(ctx);
    const { results } = await this.db
      .prepare(`SELECT key, enabled FROM platform_feature_flags ORDER BY key ASC`)
      .all();
    return results || [];
  }

  async upsertOpsToggle(ctx: SecurityContext, key: string, enabled: boolean) {
    this.assertSuperadmin(ctx);
    await this.db
      .prepare(
        `INSERT INTO platform_feature_flags (key, enabled, updated_at, updated_by)
         VALUES (?, ?, datetime('now'), ?)
         ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled, updated_at = datetime('now'), updated_by = excluded.updated_by`
      )
      .bind(key, enabled ? 1 : 0, ctx.userId)
      .run();
  }

  async listOrgRoles(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const { results: roles } = await this.db
      .prepare(`SELECT id, org_id, key, label, description, based_on FROM org_roles WHERE org_id = ? ORDER BY label ASC`)
      .bind(orgId)
      .all();
    const out: Array<Record<string, unknown>> = [];
    for (const r of (roles || []) as Array<Record<string, unknown>>) {
      const { results: caps } = await this.db
        .prepare(`SELECT capability FROM org_role_capabilities WHERE org_role_id = ?`)
        .bind(String(r.id))
        .all();
      out.push({ ...r, org_role_capabilities: caps || [] });
    }
    return out;
  }

  async createOrgRole(
    ctx: SecurityContext,
    orgId: string,
    input: { id: string; key: string; label: string; description?: string; basedOn?: string | null; capabilities: string[] }
  ) {
    this.assertSuperadmin(ctx);
    await this.db
      .prepare(`INSERT INTO org_roles (id, org_id, key, label, description, based_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(input.id, orgId, input.key, input.label, input.description || null, input.basedOn || null, ctx.userId)
      .run();
    for (const cap of input.capabilities) {
      await this.db
        .prepare(`INSERT OR IGNORE INTO org_role_capabilities (org_role_id, capability) VALUES (?, ?)`)
        .bind(input.id, cap)
        .run();
    }
  }

  async deleteOrgRole(ctx: SecurityContext, orgId: string, roleId: string): Promise<boolean> {
    this.assertSuperadmin(ctx);
    const res = await this.db.prepare(`DELETE FROM org_roles WHERE id = ? AND org_id = ?`).bind(roleId, orgId).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listCapabilityOverrides(ctx: SecurityContext, orgId: string | null) {
    this.assertSuperadmin(ctx);
    if (orgId === null) {
      const { results } = await this.db
        .prepare(`SELECT org_id, role, capability, mode FROM role_capability_overrides WHERE org_id IS NULL`)
        .all();
      return results || [];
    }
    const { results } = await this.db
      .prepare(`SELECT org_id, role, capability, mode FROM role_capability_overrides WHERE org_id = ?`)
      .bind(orgId)
      .all();
    return results || [];
  }

  async setCapabilityOverride(
    ctx: SecurityContext,
    input: { id: string; orgId: string | null; role: string; capability: string; mode: "grant" | "revoke" }
  ) {
    this.assertSuperadmin(ctx);
    if (input.orgId === null) {
      await this.db
        .prepare(`DELETE FROM role_capability_overrides WHERE org_id IS NULL AND role = ? AND capability = ?`)
        .bind(input.role, input.capability)
        .run();
    } else {
      await this.db
        .prepare(`DELETE FROM role_capability_overrides WHERE org_id = ? AND role = ? AND capability = ?`)
        .bind(input.orgId, input.role, input.capability)
        .run();
    }
    await this.db
      .prepare(`INSERT INTO role_capability_overrides (id, org_id, role, capability, mode, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(input.id, input.orgId, input.role, input.capability, input.mode, ctx.userId)
      .run();
  }

  async clearCapabilityOverride(ctx: SecurityContext, orgId: string | null, role: string, capability: string) {
    this.assertSuperadmin(ctx);
    if (orgId === null) {
      await this.db
        .prepare(`DELETE FROM role_capability_overrides WHERE org_id IS NULL AND role = ? AND capability = ?`)
        .bind(role, capability)
        .run();
    } else {
      await this.db
        .prepare(`DELETE FROM role_capability_overrides WHERE org_id = ? AND role = ? AND capability = ?`)
        .bind(orgId, role, capability)
        .run();
    }
  }

  // ── Phase E: Design Workflow, Org Integrations, Self Profile, PO Receipts, Project P&L ─

  async getDesignWorkflow(ctx: SecurityContext, projectId: string) {
    await assertProjectReadable(this.db, ctx, projectId);
    return (await this.db
      .prepare(`SELECT project_id, stage_order, review_note, reviewed_by, reviewed_at, approved_by, approved_at FROM design_workflow WHERE project_id = ? LIMIT 1`)
      .bind(projectId)
      .first()) || null;
  }

  async upsertDesignWorkflow(
    ctx: SecurityContext,
    projectId: string,
    patch: { stageOrder?: number; reviewNote?: string | null; reviewedBy?: string | null; approvedBy?: string | null }
  ) {
    const access = await assertProjectReadable(this.db, ctx, projectId);
    this.assertOwnerWrite(access, "update design workflow");
    const existing = await this.getDesignWorkflow(ctx, projectId) as Record<string, unknown> | null;
    const nextOrder = patch.stageOrder !== undefined ? patch.stageOrder : Number(existing?.stage_order ?? 0);
    if (existing) {
      await this.db
        .prepare(
          `UPDATE design_workflow
           SET stage_order = ?,
               review_note = COALESCE(?, review_note),
               reviewed_by = COALESCE(?, reviewed_by),
               reviewed_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE reviewed_at END,
               approved_by = COALESCE(?, approved_by),
               approved_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE approved_at END
           WHERE project_id = ?`
        )
        .bind(
          nextOrder,
          patch.reviewNote ?? null,
          patch.reviewedBy ?? null,
          patch.reviewedBy ?? null,
          patch.approvedBy ?? null,
          patch.approvedBy ?? null,
          projectId
        )
        .run();
    } else {
      await this.db
        .prepare(
          `INSERT INTO design_workflow (id, project_id, stage_order, review_note, reviewed_by, approved_by)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(`dwf_${crypto.randomUUID()}`, projectId, nextOrder, patch.reviewNote ?? null, patch.reviewedBy ?? null, patch.approvedBy ?? null)
        .run();
    }
  }

  async getIntegrationStatus(ctx: SecurityContext, orgId: string) {
    await this.assertOrgReadable(ctx, orgId);
    const row = (await this.db
      .prepare(`SELECT whatsapp, ai, razorpay FROM org_integrations WHERE org_id = ? LIMIT 1`)
      .bind(orgId)
      .first()) as Record<string, unknown> | null;
    const hasKeys = (v: unknown) => {
      if (!v) return false;
      try {
        const obj = typeof v === "string" ? JSON.parse(v) : v;
        return Boolean(obj && typeof obj === "object" && Object.keys(obj as object).length > 0);
      } catch {
        return false;
      }
    };
    return { whatsapp: hasKeys(row?.whatsapp), ai: hasKeys(row?.ai), razorpay: hasKeys(row?.razorpay) };
  }

  async saveIntegrationProvider(ctx: SecurityContext, orgId: string, provider: "whatsapp" | "ai" | "razorpay", config: Record<string, string>) {
    this.assertOrgAdmin(ctx, orgId);
    const existing = await this.db.prepare(`SELECT org_id FROM org_integrations WHERE org_id = ? LIMIT 1`).bind(orgId).first();
    const jsonVal = JSON.stringify(config || {});
    if (existing) {
      await this.db
        .prepare(`UPDATE org_integrations SET ${provider} = ?, updated_by = ?, updated_at = datetime('now') WHERE org_id = ?`)
        .bind(jsonVal, ctx.userId, orgId)
        .run();
    } else {
      await this.db
        .prepare(`INSERT INTO org_integrations (org_id, ${provider}, updated_by) VALUES (?, ?, ?)`)
        .bind(orgId, jsonVal, ctx.userId)
        .run();
    }
  }

  async getMyProfile(ctx: SecurityContext) {
    const row = (await this.db
      .prepare(`SELECT name, phone, pref_language FROM users WHERE id = ? LIMIT 1`)
      .bind(ctx.userId)
      .first()) as Record<string, unknown> | null;
    const orgRow = (await this.db
      .prepare(`SELECT name FROM organizations WHERE id = ? LIMIT 1`)
      .bind(ctx.orgId)
      .first()) as Record<string, unknown> | null;
    return {
      name: String(row?.name ?? ""),
      phone: String(row?.phone ?? ""),
      company: String(orgRow?.name ?? ""),
      jobTitle: "",
      city: "",
      language: String(row?.pref_language ?? "en"),
    };
  }

  async updateMyProfile(ctx: SecurityContext, input: { name: string; phone?: string; language?: string }) {
    await this.db
      .prepare(`UPDATE users SET name = ?, phone = COALESCE(?, phone), pref_language = COALESCE(?, pref_language), updated_at = datetime('now') WHERE id = ?`)
      .bind(input.name, input.phone ?? null, input.language ?? null, ctx.userId)
      .run();
  }

  async listPoReceiptsByPo(ctx: SecurityContext, poId: string) {
    const po = (await this.db.prepare(`SELECT project_id FROM purchase_orders WHERE id = ? LIMIT 1`).bind(poId).first()) as { project_id?: string } | null;
    if (!po?.project_id) return [];
    await assertProjectReadable(this.db, ctx, po.project_id);
    const { results } = await this.db
      .prepare(
        `SELECT pr.*, u.name AS received_by_name
         FROM po_receipts pr LEFT JOIN users u ON u.id = pr.received_by
         WHERE pr.po_id = ? ORDER BY pr.received_date DESC, pr.created_at DESC LIMIT 200`
      )
      .bind(poId)
      .all();
    return results || [];
  }

  async addPoReceiptByPo(ctx: SecurityContext, input: { id: string; poId: string; receivedDate?: string; qty: number; unitPrice: number; notes?: string | null }) {
    const po = (await this.db.prepare(`SELECT project_id FROM purchase_orders WHERE id = ? LIMIT 1`).bind(input.poId).first()) as { project_id?: string } | null;
    if (!po?.project_id) throw new TenantSecurityError("Purchase order not found.");
    const access = await assertProjectReadable(this.db, ctx, po.project_id);
    this.assertOwnerWrite(access, "record PO receipts");
    const qty = Math.max(1, Math.round(input.qty));
    const unitPrice = Math.max(0, Math.round(input.unitPrice));
    await this.db
      .prepare(`INSERT INTO po_receipts (id, po_id, received_date, qty, unit_price, amount, notes, received_by) VALUES (?, ?, COALESCE(?, date('now')), ?, ?, ?, ?, ?)`)
      .bind(input.id, input.poId, input.receivedDate || null, qty, unitPrice, qty * unitPrice, input.notes || null, ctx.userId)
      .run();
  }
}
