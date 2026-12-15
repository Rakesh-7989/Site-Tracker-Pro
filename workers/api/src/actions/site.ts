import { assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg, assertProjectReadable } from "../repositories/projectAccess";

type Input = Record<string, unknown>;

function required(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("Missing required value.");
  return v.trim();
}
function optional(v: unknown) {
  if (v == null || v === "") return null;
  return required(v);
}
function choice(v: unknown, values: readonly string[]) {
  const value = required(v);
  if (!values.includes(value)) throw new Error("Invalid selection.");
  return value;
}
function amount(v: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max) throw new Error("Invalid amount.");
  return v;
}
function manager(ctx: SecurityContext) {
  return ctx.isAdmin || ["admin", "orgadmin", "pm", "project_head", "project_admin", "superadmin"].includes(ctx.role);
}
function requireManager(ctx: SecurityContext) {
  if (!manager(ctx)) throw new TenantSecurityError("Project manager access required.");
}
async function changed(stmt: D1PreparedStatement) {
  if ((await stmt.run()).meta.changes !== 1) throw new Error("Record unavailable or changed. Refresh and try again.");
  return { ok: true };
}
async function row(stmt: D1PreparedStatement) {
  const result = await stmt.first();
  if (!result) throw new Error("Record unavailable. Refresh and try again.");
  return result;
}

// All interpolated table names originate in this allowlist. Scoped DML also
// checks the parent project in the write, independent of the UI selection.
const states: Record<string, string[]> = {
  materials: ["expected", "received", "rejected"],
  safety: ["open", "resolved", "escalated"],
  punch: ["open", "in_progress", "resolved", "verified", "wont_fix"],
  permits: ["applied", "issued", "rejected", "expired", "renewal_due"],
  submittals: ["pending", "approved", "approved_w_comments", "rejected", "resubmit"],
  statutory_approvals: ["draft", "applied", "approved", "rejected", "expired"],
  inspections: ["pending", "pass", "fail", "conditional"],
  corrective_actions: ["open", "in_progress", "resolved", "verified"],
  attendance: ["present", "absent", "half_day", "leave", "on_site_late", "off_site"],
  tasks: ["todo", "in_progress", "done"],
  milestones: ["pending", "in_progress", "completed"],
  issues: ["open", "resolved"],
  worklogs: [], equipment: [], shift_roster: [],
};
const owned = "id = ? AND project_id IN (SELECT id FROM projects WHERE org_id = ?)";
function orgWide(ctx: SecurityContext) {
  return ctx.isAdmin || ["admin", "orgadmin", "superadmin"].includes(ctx.role);
}

async function projectRole(db: D1Database, ctx: SecurityContext, projectId: string) {
  await assertProjectOwnerOrg(db, ctx, projectId);
  if (orgWide(ctx)) return ctx;
  const membership = await db.prepare("SELECT role FROM project_members WHERE project_id=? AND profile_id=? AND removed_at IS NULL")
    .bind(projectId, ctx.userId).first<{ role: string }>();
  if (!membership) throw new TenantSecurityError("Project membership required.");
  return { ...ctx, role: membership.role };
}


async function editSiteRow(db: D1Database, ctx: SecurityContext, action: string, p: Input) {
  const table = required(p.table);
  if (!Object.hasOwn(states, table)) throw new Error("Unknown site record type.");
  const id = required(p.id);
  const scope = [id, ctx.orgId];
  const target = await db.prepare(`SELECT project_id FROM ${table} WHERE ${owned}`).bind(...scope).first<{ project_id: string }>();
  if (!target || (p.projectId != null && p.projectId !== target.project_id)) throw new TenantSecurityError("Record unavailable.");
  const member = await projectRole(db, ctx, target.project_id);
  if (["attendance", "milestones", "statutory_approvals"].includes(table) || (action === "delete" && table !== "worklogs")) {
    if (!manager(ctx)) requireManager(member);
  }
  if (action === "delete") {
    if (table === "worklogs" && !manager(ctx)) {
      return changed(db.prepare(`DELETE FROM worklogs WHERE ${owned} AND profile_id = ?`).bind(...scope, ctx.userId));
    }
    return changed(db.prepare(`DELETE FROM ${table} WHERE ${owned}`).bind(...scope));
  }
  const status = choice(p.status, states[table]);
  switch (table) {
    case "tasks":
    case "milestones":
    case "issues": {
      const expected = p.expectedVersion == null ? null : amount(p.expectedVersion);
      const args: unknown[] = [status];
      let extra = ", updated_at = datetime('now')";
      if (table === "milestones") {
        extra = ", completed_date = CASE WHEN ? = 'completed' THEN date('now') END";
        args.push(status);
      }
      if (table === "issues") {
        extra += ", resolved_by = ?, resolved_date = CASE WHEN ? = 'resolved' THEN date('now') END";
        args.push(status === "resolved" ? ctx.userId : null, status);
      }
      const projectId = optional(p.projectId);
      const write = await db.prepare(`UPDATE ${table} SET status = ?, version = version + 1 ${extra}
        WHERE ${owned} AND (? IS NULL OR version = ?) AND (? IS NULL OR project_id = ?)`)
        .bind(...args, ...scope, expected, expected, projectId, projectId).run();
      if (expected != null && !write.meta.changes) return { conflict: true };
      if (!write.meta.changes) throw new Error("Record unavailable.");
      return { ok: true };
    }
    case "inspections":
      return changed(db.prepare(`UPDATE inspections SET result = ?,
        conducted_date = CASE WHEN ? <> 'pending' THEN date('now') END,
        status = CASE WHEN ? = 'pending' THEN 'scheduled' ELSE 'completed' END WHERE ${owned}`)
        .bind(status, status, status, ...scope));
    case "corrective_actions": {
      const prior = states[table][states[table].indexOf(status) - 1];
      if (!prior) throw new Error("Invalid corrective action transition.");
      return changed(db.prepare(`UPDATE corrective_actions SET status = ?, updated_at = datetime('now'),
        verified_by = ?, verified_at = CASE WHEN ? = 'verified' THEN datetime('now') END
        WHERE ${owned} AND status = ?`).bind(status, status === "verified" ? ctx.userId : null, status, ...scope, prior));
    }
    case "submittals":
      return changed(db.prepare(`UPDATE submittals SET status = ?, reviewed_by = ?,
        reviewed_at = CASE WHEN ? <> 'pending' THEN datetime('now') END WHERE ${owned}`)
        .bind(status, status === "pending" ? null : ctx.userId, status, ...scope));
    default:
      return changed(db.prepare(`UPDATE ${table} SET status = ? WHERE ${owned}`).bind(status, ...scope));
  }
}

async function diary(db: D1Database, ctx: SecurityContext, action: string, p: Input) {
  if (action === "deleteUpdate") {
    const original = await row(db.prepare("SELECT project_id FROM site_updates WHERE id=?").bind(required(p.id)));
    const originalProject = String(original.project_id);
    const access = await assertProjectReadable(db, ctx, originalProject);
    if (access.isOwnerOrg) await projectRole(db,ctx,originalProject);
    return changed(db.prepare(`DELETE FROM site_updates WHERE id = ? AND
      ((project_id IN (SELECT id FROM projects WHERE org_id = ?) AND (author_id = ? OR ? = 1))
      OR (author_id = ? AND project_id IN (SELECT project_id FROM project_partner_orgs
        WHERE org_id = ? AND status = 'active' AND scope IN ('contributor','manager'))))`)
      .bind(required(p.id), ctx.orgId, ctx.userId, Number(manager(ctx)), ctx.userId, ctx.orgId));
  }
  const projectId = required(p.projectId);
  const access = await assertProjectReadable(db, ctx, projectId);
  if (access.isOwnerOrg) await projectRole(db, ctx, projectId);
  if (action === "listUpdates") {
    return (await db.prepare(`SELECT u.id, u.content AS notes, u.weather, u.labour_count AS workersCount,
      date(u.created_at) AS updateDate, a.full_name AS authorName FROM site_updates u
      LEFT JOIN users a ON a.id = u.author_id WHERE u.project_id = ? ORDER BY u.created_at DESC`)
      .bind(projectId).all()).results;
  }
  if (!access.isOwnerOrg && !await db.prepare(`SELECT 1 FROM project_partner_orgs WHERE project_id = ? AND org_id = ?
      AND status = 'active' AND scope IN ('contributor','manager')`).bind(projectId, ctx.orgId).first()) {
    throw new TenantSecurityError("Contributor access required.");
  }
  const id = crypto.randomUUID();
  const workersCount = p.workersCount == null ? null : amount(p.workersCount);
  if (workersCount != null && !Number.isInteger(workersCount)) throw new Error("Worker count must be a whole number.");
  await db.prepare("INSERT INTO site_updates (id,project_id,author_id,content,weather,labour_count) VALUES (?,?,?,?,?,?)")
    .bind(id, projectId, ctx.userId, required(p.notes), optional(p.weather), workersCount).run();
  return { id };
}

async function saveStatutory(db: D1Database, ctx: SecurityContext, p: Input) {
  const project = required(p.projectId);
  const member = await projectRole(db, ctx, project);
  if (!manager(ctx)) requireManager(member);
  const id = optional(p.id) ?? crypto.randomUUID();
  const args = [
    choice(p.kind ?? "other", ["fire","municipal","environment","electrical","labour","occupancy","other"]),
    required(p.title), optional(p.authority), optional(p.refNo), optional(p.appliedAt),
    choice(p.status ?? "draft", states.statutory_approvals), optional(p.decisionAt),
    optional(p.validUntil), amount(p.cost ?? 0), optional(p.notes), id, project,
  ];
  const sql = p.id
    ? `UPDATE statutory_approvals SET kind=?, title=?, authority=?, ref_no=?, applied_at=?, status=?,
       decision_at=?, valid_until=?, cost=?, notes=? WHERE id=? AND project_id=?`
    : `INSERT INTO statutory_approvals (kind,title,authority,ref_no,applied_at,status,decision_at,
       valid_until,cost,notes,id,project_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`;
  await changed(db.prepare(sql).bind(...args));
  return { id };
}

function clock(v: unknown) {
  const time = required(v);
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)) throw new Error("Invalid clock time.");
  return time;
}

async function attendance(db: D1Database, ctx: SecurityContext, action: string, p: Input) {
  if (action === "clockOut") {
    const record = await row(db.prepare(`SELECT project_id FROM attendance WHERE ${owned}`).bind(required(p.id),ctx.orgId));
    await projectRole(db, ctx, String(record.project_id));
    const time = clock(p.outTime);
    return changed(db.prepare(`UPDATE attendance SET out_time = ?, hours = ROUND(
      (strftime('%s', ?) - strftime('%s', in_time)) / 3600.0, 2)
      WHERE ${owned} AND source = 'kiosk' AND in_time IS NOT NULL AND out_time IS NULL
       AND time(?) >= time(in_time)`).bind(time, time, required(p.id), ctx.orgId, time));
  }
  const project = required(p.projectId);
  await projectRole(db, ctx, project);
  if (action === "listAttendance") {
    return (await db.prepare(`SELECT id, attendee_name AS attendeeName, attendee_kind AS kind,
      date, status, hours, overtime, location_id AS locationId FROM attendance
      WHERE project_id = ? ORDER BY date DESC, attendee_name`).bind(project).all()).results;
  }
  const date = optional(p.date) ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error("Invalid attendance date.");
  if (action === "kiosk") {
    const workers = await db.prepare("SELECT id, name, trade FROM labour_register WHERE project_id = ? ORDER BY name")
      .bind(project).all();
    const logs = await db.prepare(`SELECT a.id, a.labour_id AS labourId, a.attendee_name AS name, l.trade,
      a.in_time AS inTime, a.out_time AS outTime, a.hours FROM attendance a LEFT JOIN labour_register l
      ON l.id = a.labour_id AND l.project_id = a.project_id
      WHERE a.project_id = ? AND a.date = ? AND a.source = 'kiosk' ORDER BY a.in_time DESC`)
      .bind(project, date).all();
    return { workers: workers.results, logs: logs.results };
  }
  const kiosk = action === "clockIn";
  const id = crypto.randomUUID();
  const workerId = kiosk ? optional(p.workerId) : null;
  const kind = kiosk ? (workerId ? "labour" : "visitor") : choice(p.kind, ["staff", "labour", "visitor"]);
  const status = kiosk ? "present" : choice(p.status, states.attendance);
  const name = required(p.attendeeName);
  const location = optional(p.locationId);
  if (location && !await db.prepare(`SELECT 1 FROM sites s LEFT JOIN buildings b ON b.site_id = s.id
      LEFT JOIN spatial_floors f ON f.building_id = b.id LEFT JOIN zones z ON z.floor_id = f.id
      LEFT JOIN rooms r ON r.zone_id = z.id WHERE s.project_id = ? AND ? IN (s.id,b.id,f.id,z.id,r.id)`)
      .bind(project, location).first()) throw new Error("Location outside project.");
  let labour = null;
  let profile = null;
  if (kind === "labour") {
    const workers = await db.prepare(`SELECT id FROM labour_register WHERE project_id = ?
      AND name = ? COLLATE NOCASE AND (? IS NULL OR id = ?) LIMIT 2`).bind(project, name, workerId, workerId).all();
    if (workers.results.length !== 1) throw new Error("Use a unique registered labour name or select a worker in the kiosk.");
    labour = workers.results[0].id;
  } else if (kind === "staff") {
    const users = await db.prepare(`SELECT u.id FROM users u JOIN org_members m ON m.profile_id = u.id
      WHERE m.org_id = ? AND m.status = 'active' AND u.full_name = ? COLLATE NOCASE LIMIT 2`)
      .bind(ctx.orgId, name).all();
    if (users.results.length !== 1) throw new Error("Use a unique active staff member's full name.");
    profile = users.results[0].id;
  }
  const write = await db.prepare(`INSERT INTO attendance
    (id,project_id,attendee_kind,labour_id,profile_id,attendee_name,date,status,in_time,hours,overtime,location_id,source,recorded_by)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM attendance
      WHERE project_id = ? AND date = ? AND (labour_id = ? OR profile_id = ?))`)
    .bind(id, project, kind, labour, profile, name, date, status, kiosk ? clock(p.inTime) : null,
      kiosk || p.hours == null ? null : amount(p.hours, 24), kiosk || p.overtime == null ? null : amount(p.overtime, 24),
      location, kiosk ? "kiosk" : "manual", ctx.userId, project, date, labour, profile).run();
  if (!write.meta.changes) throw new Error("Already recorded for this date.");
  return { id };
}

// This branch uses the parent lead's organization to scope every child record.
// Quotation conversion copies the accepted amount in the same SQL statement.
const leadScope = "lead_id IN (SELECT id FROM leads WHERE org_id = ?)";
const quoteFields = `id, lead_id AS leadId, title, coalesce(amount,0) AS amount, status, valid_until AS validUntil,
  sent_at AS sentAt, created_by AS createdBy, created_at AS createdAt`;
const meetingFields = `id, lead_id AS leadId, scheduled_at AS scheduledAt, agenda, coalesce(outcome,'pending') AS outcome,
  notes, created_by AS createdBy, created_at AS createdAt`;
const agreementFields = `id, lead_id AS leadId, title, amount, status, signed_at AS signedAt, signed_by AS signedBy,
  notes, quotation_id AS quotationId, created_by AS createdBy, created_at AS createdAt`;

async function crm(db: D1Database, ctx: SecurityContext, action: string, p: Input) {
  const org = ctx.orgId;
  const id = crypto.randomUUID();
  if (!manager(ctx) && !["prospector", "sales", "sales_manager"].includes(ctx.role)) {
    throw new TenantSecurityError("CRM access required.");
  }
  switch (action) {
    case "listMeetings":
      return (await db.prepare(`SELECT ${meetingFields} FROM lead_meetings WHERE lead_id = ? AND ${leadScope}
        ORDER BY scheduled_at ASC`).bind(required(p.leadId), org).all()).results;
    case "listAgreements":
      return (await db.prepare(`SELECT ${agreementFields} FROM lead_agreements WHERE lead_id = ? AND ${leadScope}
        ORDER BY created_at DESC`).bind(required(p.leadId), org).all()).results;
    case "getQuotation":
      return db.prepare(`SELECT ${quoteFields} FROM lead_quotations WHERE id = ? AND ${leadScope}`)
        .bind(required(p.id), org).first();
    case "addMeeting":
      return row(db.prepare(`INSERT INTO lead_meetings (id,lead_id,scheduled_at,agenda,notes,outcome,created_by)
        SELECT ?,id,?,?,?,?,? FROM leads WHERE id = ? AND org_id = ? RETURNING ${meetingFields}`)
        .bind(id, required(p.scheduledAt), optional(p.agenda), optional(p.notes),
          choice(p.outcome, ["pending","done","cancelled","no_show"]), ctx.userId, required(p.leadId), org));
    case "setMeetingOutcome":
      return row(db.prepare(`UPDATE lead_meetings SET outcome = ? WHERE id = ? AND ${leadScope} RETURNING ${meetingFields}`)
        .bind(choice(p.outcome, ["pending","done","cancelled","no_show"]), required(p.id), org));
    case "addQuotation":
      return row(db.prepare(`INSERT INTO lead_quotations (id,lead_id,title,amount,valid_until,created_by)
        SELECT ?,id,?,?,?,? FROM leads WHERE id = ? AND org_id = ? RETURNING ${quoteFields}`)
        .bind(id, optional(p.title), amount(p.amount), optional(p.validUntil), ctx.userId, required(p.leadId), org));
    case "setQuoteStatus": {
      const status = choice(p.status, ["draft","sent","accepted","rejected","superseded"]);
      return row(db.prepare(`UPDATE lead_quotations SET status = ?,
        sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END
        WHERE id = ? AND ${leadScope} RETURNING ${quoteFields}`).bind(status, status, required(p.id), org));
    }
    case "addAgreement":
      if (p.quotationId) break;
      return row(db.prepare(`INSERT INTO lead_agreements (id,lead_id,title,amount,notes,created_by)
        SELECT ?,id,?,?,?,? FROM leads WHERE id = ? AND org_id = ? RETURNING ${agreementFields}`)
        .bind(id, optional(p.title), amount(p.amount), optional(p.notes), ctx.userId, required(p.leadId), org));
    case "acceptQuotation":
      break;
    case "setAgreementStatus": {
      const status = choice(p.status, ["pending","signed","rejected","cancelled"]);
      return row(db.prepare(`UPDATE lead_agreements SET status = ?,
        signed_at = CASE WHEN ? = 'signed' THEN datetime('now') END, signed_by = ?
        WHERE id = ? AND ${leadScope} RETURNING ${agreementFields}`)
        .bind(status, status, status === "signed" ? optional(p.signedBy) : null, required(p.id), org));
    }
    case "deleteLead":
      requireManager(ctx);
      await changed(db.prepare("DELETE FROM leads WHERE id = ? AND org_id = ?").bind(required(p.id), org));
      return null;
    case "deleteMeeting":
    case "deleteAgreement":
    case "deleteQuotation": {
      const table = action === "deleteMeeting" ? "lead_meetings" : action === "deleteAgreement" ? "lead_agreements" : "lead_quotations";
      await changed(db.prepare(`DELETE FROM ${table} WHERE id = ? AND ${leadScope}`).bind(required(p.id), org));
      return null;
    }
    case "convertLead": {
      if (!orgWide(ctx) && !["prospector", "pm"].includes(ctx.role)) throw new TenantSecurityError("Project creation access required.");
      if (p.orgId !== org) throw new TenantSecurityError("Organization mismatch.");
      const lead = required(p.leadId);
      const budget = amount(p.budget);
      const [created] = await db.batch([
        db.prepare(`INSERT INTO projects (id,org_id,name,type,budget) SELECT ?,org_id,?,?,? FROM leads
          WHERE id = ? AND org_id = ? AND converted_project_id IS NULL`)
          .bind(id, required(p.name), required(p.type), budget, lead, org),
        db.prepare(`UPDATE leads SET stage = 'won', won_amount = ?, converted_project_id = ?, updated_at = datetime('now')
          WHERE id = ? AND org_id = ? AND converted_project_id IS NULL AND EXISTS (SELECT 1 FROM projects WHERE id = ? AND org_id = ?)`)
          .bind(budget, id, lead, org, id, org),
        db.prepare(`INSERT INTO project_members(project_id,profile_id,role)
          SELECT id,?,? FROM projects WHERE id=? AND org_id=?`)
          .bind(ctx.userId,ctx.role === "pm" ? "pm" : "viewer",id,org),
      ]);
      if (!created.meta.changes) throw new Error("Lead unavailable or previously converted.");
      return { projectId: id };
    }
    default: throw new Error("Unknown site action.");
  }
  const quotation = required(p.quotationId);
  const lead = action === "addAgreement" ? required(p.leadId) : null;
  await db.prepare(`INSERT INTO lead_agreements (id,lead_id,title,amount,notes,created_by,quotation_id)
    SELECT ?,lead_id,title,amount,?,?,id FROM lead_quotations WHERE id = ? AND status = 'accepted'
      AND ${leadScope} AND (? IS NULL OR lead_id = ?)
      ON CONFLICT(quotation_id) WHERE quotation_id IS NOT NULL DO NOTHING`)
    .bind(id, optional(p.notes), ctx.userId, quotation, org, lead, lead).run();
  return row(db.prepare(`SELECT ${agreementFields} FROM lead_agreements WHERE quotation_id = ? AND ${leadScope}
    AND (? IS NULL OR lead_id = ?) AND quotation_id IN (SELECT id FROM lead_quotations WHERE status = 'accepted')`)
    .bind(quotation, org, lead, lead));
}

export async function site(db: D1Database, ctx: SecurityContext, action: string, input: Input): Promise<unknown> {
  if (!["listUpdates", "listAttendance", "listMeetings", "listAgreements", "getQuotation", "kiosk"].includes(action)) {
    assertWriteRole(ctx);
  }
  switch (action) {
    case "delete":
    case "status":
      return editSiteRow(db, ctx, action, input);
    case "saveStatutory":
      return saveStatutory(db, ctx, input);
    case "listUpdates":
    case "createUpdate":
    case "deleteUpdate":
      return diary(db, ctx, action, input);
    case "listAttendance":
    case "recordAttendance":
    case "kiosk":
    case "clockIn":
    case "clockOut":
      return attendance(db, ctx, action, input);
    case "createTask": {
      const projectId = required(input.projectId);
      await projectRole(db, ctx, projectId);
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO tasks (id,project_id,title,priority,due_date,assignee_name) VALUES (?,?,?,?,?,?)")
        .bind(id, projectId, required(input.title), choice(input.priority ?? "medium", ["low","medium","high"]),
          optional(input.dueDate), optional(input.assigneeName)).run();
      return { id };
    }
    default:
      return crm(db, ctx, action, input);
  }
}
