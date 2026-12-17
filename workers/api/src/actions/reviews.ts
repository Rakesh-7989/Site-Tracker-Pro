import type { Env } from "../index";
import { assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { sanitizeSegment, signStorageUrlToken } from "../middleware/storageAuth";
import { hashPassword, verifyPassword } from "../services/authService";
import { CrmAndPortalRepository } from "../repositories/crmAndPortalRepository";
import { assertProjectOwnerOrg } from "../repositories/projectAccess";

type Input = Record<string, unknown>;
const ok = { ok: true };
function required(value: unknown, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Invalid review field");
  return value.trim();
}
function optional(value: unknown, max = 256) {
  return value == null || value === "" ? null : required(value, max);
}
function changed(result: D1Result<unknown>) {
  if (result.meta.changes !== 1) throw new Error("Review unavailable or already updated");
  return ok;
}
function forbidden(): never {
  throw new TenantSecurityError("Forbidden: review access required.");
}

const managers = ["orgadmin", "superadmin", "pm", "project_admin", "design_head", "consultant_head"];
const approvers = [...managers, "architect", "senior_architect"];
const uploaders = [...approvers, "junior_architect", "design_architect_interior", "designer", "mep_consultant", "structural_consultant"];
const commenters = [...uploaders, "site_engineer", "consultant"];
const released = "d.status <> 'superseded' AND EXISTS (SELECT 1 FROM json_each(d.released_to) WHERE value = 'client')";

async function projectAccess(db: D1Database, ctx: SecurityContext, projectId: string, roles: string[]) {
  await assertProjectOwnerOrg(db, ctx, projectId);
  if (ctx.isAdmin || ctx.role === "orgadmin" || ctx.role === "superadmin") return;
  const member = await db.prepare("SELECT role FROM project_members WHERE project_id=? AND profile_id=? AND removed_at IS NULL")
    .bind(projectId, ctx.userId).first<{ role: string }>();
  if (!member || (!roles.includes(ctx.role) && !roles.includes(member.role))) forbidden();
}

async function drawingAccess(db: D1Database, ctx: SecurityContext, id: string, roles: string[], clientAllowed = false) {
  const row = await db.prepare(`SELECT d.project_id, p.client_email, (${released}) AS released
    FROM drawings d JOIN projects p ON p.id=d.project_id WHERE d.id=? AND p.org_id=?`)
    .bind(id, ctx.orgId).first<{ project_id: string; client_email: string | null; released: number }>();
  if (!row) forbidden();
  if (ctx.role === "client") {
    if (!clientAllowed || !row.released || !ctx.email || row.client_email?.toLowerCase() !== ctx.email.toLowerCase()) forbidden();
  } else {
    assertWriteRole(ctx);
    await projectAccess(db, ctx, row.project_id, roles);
  }
  return row.project_id;
}

async function register(db: D1Database, ctx: SecurityContext, input: Input, org: boolean) {
  const projectId = org ? null : required(input.projectId);
  const ids = org && input.projectIds != null ? input.projectIds : null;
  if (org && input.orgId !== ctx.orgId) forbidden();
  if (ids && (!Array.isArray(ids) || ids.some(x => typeof x !== "string"))) throw new Error("Invalid project selection");
  const client = ctx.role === "client";
  const allProjects = ctx.isAdmin || ["orgadmin", "superadmin"].includes(ctx.role);
  const result = await db.prepare(`SELECT d.id, d.project_id AS projectId, d.title, d.discipline AS type,
      d.current_revision AS revision, CASE WHEN d.status='superseded' THEN 'superseded' ELSE 'current' END AS status,
      d.created_at AS releaseDate, NULLIF(d.current_file_key,'') AS storagePath, d.preview_url AS previewUrl,
      d.design_stage AS designStage, d.parent_id AS parentId, d.change_note AS changeNote, d.approval_status AS approvalStatus,
      COALESCE(u.full_name,d.approver_name) AS approvedByName, d.approved_at AS approvedAt,
      s.drawing_id IS NOT NULL AS hasSignature, p.name AS projectName, p.type AS projectType
    FROM drawings d JOIN projects p ON p.id=d.project_id LEFT JOIN users u ON u.id=d.approved_by
    LEFT JOIN drawing_signatures s ON s.drawing_id=d.id
    WHERE p.org_id=? AND (? IS NULL OR p.id=?) AND (? IS NULL OR p.id IN (SELECT value FROM json_each(?)))
      AND ${client ? `p.client_email=? COLLATE NOCASE AND ${released}`
        : "(?=1 OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.profile_id=? AND m.removed_at IS NULL))"}
    ORDER BY d.created_at DESC`).bind(ctx.orgId, projectId, projectId,
      ids == null ? null : 1, JSON.stringify(ids), ...(client ? [ctx.email] : [Number(allProjects),ctx.userId])).all();
  return result.results.map(r => ({ ...r, hasSignature: !!r.hasSignature }));
}

const validLink = "revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at)>datetime('now'))";
const validGrant = `EXISTS(SELECT 1 FROM share_links l JOIN share_review_grants g ON g.share_id=l.id
  WHERE l.token=? AND g.id=? AND l.project_id=d.project_id AND l.revoked_at IS NULL
    AND (l.expires_at IS NULL OR datetime(l.expires_at)>datetime('now')) AND g.expires_at>datetime('now'))`;

async function decide(db: D1Database, input: Input, status: "approved" | "rejected", actor: SecurityContext | null) {
  const drawingId = required(input.drawingId);
  const signature = status === "approved" ? optional(input.signature, 500000) : null;
  if (!actor && status === "approved" && !signature) throw new Error("Signature required");
  const decision = crypto.randomUUID();
  const token = actor ? null : required(input.token);
  const scoped = actor
    ? "d.approval_status='pending' AND d.project_id IN (SELECT id FROM projects WHERE org_id=?)"
    : `${released} AND d.approval_status IN ('pending','not_requested','rejected') AND d.approval_status<>? AND ${validGrant}`;
  const update = db.prepare(`UPDATE drawings AS d SET approval_status=?, approved_at=datetime('now'), approved_by=?,
    approver_name=?, decision_id=?, updated_at=datetime('now') WHERE d.id=? AND d.status<>'superseded' AND ${scoped}`)
    .bind(status, actor?.userId ?? null, actor ? null : optional(input.approverName), decision, drawingId,
      ...(actor ? [actor.orgId] : [status, token, required(input.grant)]));
  // Bind the signature to this specific successful decision, even if another
  // reviewer wins the race. No signature data is projected by the register.
  const statements = [update];
  if (signature) statements.push(db.prepare(`INSERT INTO drawing_signatures(drawing_id,signature,share_id)
    SELECT id,?,(SELECT id FROM share_links WHERE token=?) FROM drawings WHERE id=? AND decision_id=?`)
    .bind(signature, token, drawingId, decision));
  changed((await db.batch(statements))[0]);
  return actor ? ok : { drawingId, newStatus: status };
}

async function revise(db: D1Database, ctx: SecurityContext, input: Input) {
  const parent = required(input.parentId);
  const project = await drawingAccess(db, ctx, parent, uploaders);
  if (project !== input.projectId) forbidden();
  const id = crypto.randomUUID();
  const [insert] = await db.batch([
    db.prepare(`INSERT INTO drawings(id,project_id,parent_id,title,discipline,drawing_number,current_revision,
        current_file_key,file_format,status,uploaded_by,change_note,design_stage)
      SELECT ?,project_id,id,?,discipline,?,?, '',file_format,'preliminary',?,?,design_stage FROM drawings
      WHERE id=? AND project_id=? AND status<>'superseded' AND approval_status<>'locked' AND current_revision<>?`)
      .bind(id, required(input.title), id, required(input.revision), ctx.userId, optional(input.changeNote,4000), parent, project, input.revision),
    db.prepare(`UPDATE drawings SET status='superseded',updated_at=datetime('now')
      WHERE id=? AND EXISTS(SELECT 1 FROM drawings WHERE id=? AND parent_id=?)`).bind(parent,id,parent),
  ]);
  changed(insert);
  return { id };
}

async function comments(db: D1Database, ctx: SecurityContext, action: string, input: Input) {
  if (action === "listDrawingComments" || action === "addDrawingComment") {
    const drawingId = required(input.drawingId);
    await drawingAccess(db, ctx, drawingId, commenters, true);
    if (action === "listDrawingComments") {
      return (await db.prepare(`SELECT c.id,c.drawing_id AS drawingId,c.parent_id AS parentId,c.author_id AS authorId,
        u.full_name AS authorName,c.x,c.y,c.body,c.status,c.resolved_at AS resolvedAt,c.created_at AS createdAt
        FROM drawing_comments c LEFT JOIN users u ON u.id=c.author_id WHERE c.drawing_id=? ORDER BY c.created_at`)
        .bind(drawingId).all()).results;
    }
    const { x = null, y = null } = input;
    if ((x === null) !== (y === null) || [x,y].some(n => n !== null && (typeof n !== "number" || n < 0 || n > 1))) {
      throw new Error("Invalid comment location");
    }
    const id = crypto.randomUUID();
    const parent = optional(input.parentId);
    changed(await db.prepare(`INSERT INTO drawing_comments(id,drawing_id,parent_id,author_id,x,y,body)
      SELECT ?,?,?,?,?,?,? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM drawing_comments WHERE id=? AND drawing_id=? AND parent_id IS NULL)`)
      .bind(id,drawingId,parent,ctx.userId,x,y,required(input.body,10000),parent,parent,drawingId).run());
    return { id };
  }
  const id = required(input.commentId);
  const comment = await db.prepare("SELECT drawing_id FROM drawing_comments WHERE id=?").bind(id).first<{ drawing_id:string }>();
  if (!comment) forbidden();
  await drawingAccess(db, ctx, comment.drawing_id, approvers);
  if (action === "deleteDrawingComment") {
    return changed(await db.prepare("DELETE FROM drawing_comments WHERE id=? AND drawing_id=?").bind(id,comment.drawing_id).run());
  }
  const status = required(input.status);
  if (!["open","in_progress","resolved","closed"].includes(status)) throw new Error("Invalid comment status");
  return changed(await db.prepare(`UPDATE drawing_comments SET status=?,resolved_at=CASE WHEN ? IN ('resolved','closed')
    THEN datetime('now') END WHERE id=? AND drawing_id=?`).bind(status,status,id,comment.drawing_id).run());
}

function linkOptions(input: Input) {
  const expiresAt = optional(input.expiresAt);
  if (expiresAt && !Number.isFinite(Date.parse(expiresAt))) throw new Error("Invalid expiry");
  const maxViews = input.maxViews ?? null;
  if (maxViews != null && (typeof maxViews !== "number" || !Number.isSafeInteger(maxViews) || maxViews < 1)) throw new Error("Invalid view limit");
  if (input.allowDownload != null && typeof input.allowDownload !== "boolean") throw new Error("Invalid download setting");
  return {
    label: optional(input.label), expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    maxViews, allowDownload: input.allowDownload !== false,
  };
}

async function shareLink(db: D1Database, ctx: SecurityContext, action: string, input: Input) {
  const repo = new CrmAndPortalRepository(db);
  if (action === "createShareLink") {
    const projectId = required(input.projectId);
    await repo.assertShareManager(ctx, projectId);
    const opts = linkOptions(input);
    const id = crypto.randomUUID();
    const token = crypto.randomUUID().replace(/-/g,"");
    const password = optional(input.password, 512);
    const otp = input.needOtp ? String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0") : null;
    const [passwordHash, otpHash] = await Promise.all([password ? hashPassword(password) : null, otp ? hashPassword(otp) : null]);
    await db.prepare(`INSERT INTO share_links(id,project_id,token,label,password_hash,otp,otp_expires_at,expires_at,allow_download,max_views,created_by)
      VALUES (?,?,?,?,?,?,CASE WHEN ?=1 THEN datetime('now','+15 minutes') END,?,?,?,?)`)
      .bind(id,projectId,token,opts.label,passwordHash,otpHash,Number(!!otp),opts.expiresAt,Number(opts.allowDownload),opts.maxViews,ctx.userId).run();
    return { id, token, otp };
  }
  const id = required(input.id);
  const row = await db.prepare("SELECT project_id FROM share_links WHERE id=?").bind(id).first<{ project_id: string }>();
  if (!row) forbidden();
  if (action === "setShareLinkRevoked" && typeof input.revoked !== "boolean") throw new Error("Invalid revocation setting");
  const patch = action === "setShareLinkRevoked" ? { revokedAt: input.revoked ? new Date().toISOString() : null } : linkOptions(input);
  if (!await repo.updateShareLink(ctx, row.project_id, id, patch)) throw new Error("Share link not updated");
  return ok;
}

type Link = {
  id:string; project_id:string; org_id:string; password_hash:string|null; otp:string|null;
  label:string|null; allow_download:number; expires_at:string|null; max_views:number|null; views:number;
};

const available = `${validLink} AND (max_views IS NULL OR views<max_views)
  AND (otp IS NULL OR datetime(otp_expires_at)>datetime('now'))`;

async function publicPayload(db:D1Database, link:Link, grant: string, env:Env) {
  const [project, milestones, updates, drawings] = await Promise.all([
    db.prepare(`SELECT id,name,type,status,location,start_date,description,progress,expected_end_date,client_name
      FROM projects WHERE id=? AND org_id=?`).bind(link.project_id,link.org_id).first(),
    db.prepare(`SELECT id,title,status,due_date,completed_date FROM milestones WHERE project_id=? ORDER BY order_index,due_date`).bind(link.project_id).all(),
    db.prepare(`SELECT id,date(created_at) AS update_date,content AS notes,weather,labour_count AS workers_count
      FROM site_updates WHERE project_id=? ORDER BY created_at DESC LIMIT 15`).bind(link.project_id).all(),
    db.prepare(`SELECT d.id,d.title,d.discipline AS type,d.current_revision AS revision,d.created_at AS date,
      d.status,d.change_note AS notes,d.approval_status,d.current_file_key
      FROM drawings d WHERE d.project_id=? AND ${released} ORDER BY d.created_at DESC`).bind(link.project_id).all(),
  ]);
  if (!project) forbidden();
  const entries = await Promise.all(drawings.results.map(async r => {
    const { current_file_key: key, ...row } = r;
    let preview_url: string | null = null;
    // Sign only a reviewed drawing in its own R2 folder. Never expose internal
    // storage keys or user-supplied preview URLs on a public link.
    const folder = sanitizeSegment(link.project_id + "/" + String(row.id), "drawings");
    const prefix = "orgs/" + sanitizeSegment(link.org_id,"org") + "/projects/" + sanitizeSegment(link.project_id,"project") + "/" + folder + "/";
    if (link.allow_download && env.JWT_SECRET && ["approved","locked"].includes(String(row.approval_status))
        && typeof key === "string" && key.startsWith(prefix) && !key.includes("..")) {
      const exp = Math.min(Math.floor(Date.now()/1000)+300,link.expires_at ? Math.floor(Date.parse(link.expires_at)/1000) : Infinity);
      const sig = await signStorageUrlToken(env.JWT_SECRET,key,link.org_id,exp);
      preview_url = "/api/storage/files/" + encodeURIComponent(key) + "?" + new URLSearchParams({ org_id:link.org_id,exp:String(exp),sig });
    }
    return { ...row, preview_url, download_allowed:Boolean(link.allow_download) };
  }));
  return { grant, project, milestones:milestones.results, updates:updates.results, drawings:entries };
}

export async function publicReviews(db:D1Database, action:string, input:Input, env:Env) {
  const token = required(input.token);
  if (action === "approveViaShareLink") {
    if (input.decision !== "approved" && input.decision !== "rejected") throw new Error("Invalid decision");
    return decide(db,input,input.decision,null);
  }
  if (action !== "validateShareLink" && action !== "fetchSharePayload") throw new Error("Unknown share operation");
  const link = await db.prepare(`SELECT s.*,p.org_id FROM share_links s JOIN projects p ON p.id=s.project_id
    WHERE s.token=? AND ${available}`).bind(token).first<Link>();
  if (action === "validateShareLink") {
    return {
      valid:!!link, reason:link ? "ok" : "unavailable", projectId:null, label:null, allowDownload:!!link?.allow_download,
      expiresAt:link?.expires_at ?? null, revokedAt:null, views:link?.views ?? 0, maxViews:link?.max_views ?? null,
      requiresPassword:!!link?.password_hash, requiresOtp:!!link?.otp,
    };
  }
  if (!link) forbidden();
  if (link.password_hash && !await verifyPassword(required(input.password,512),link.password_hash)) forbidden();
  if (link.otp && !await verifyPassword(required(input.otp,6),link.otp)) forbidden();
  const grant = crypto.randomUUID();
  // Only a grant minted by this atomic batch may consume a view or OTP.
  const [created] = await db.batch([
    db.prepare(`INSERT INTO share_review_grants(id,share_id,expires_at)
      SELECT ?,id,datetime('now','+30 minutes') FROM share_links WHERE id=? AND token=?
      AND password_hash IS ? AND otp IS ? AND ${available}`).bind(grant,link.id,token,link.password_hash,link.otp),
    db.prepare(`UPDATE share_links SET views=views+1,otp_expires_at=CASE WHEN otp IS NOT NULL THEN datetime('now') END
      WHERE id=? AND EXISTS(SELECT 1 FROM share_review_grants WHERE id=? AND share_id=?)`).bind(link.id,grant,link.id),
    db.prepare("DELETE FROM share_review_grants WHERE share_id=? AND expires_at<=datetime('now')").bind(link.id),
  ]);
  changed(created);
  return publicPayload(db,link,grant,env);
}

async function clientPortal(db:D1Database, ctx:SecurityContext, action:string, input:Input) {
  if (!ctx.email) forbidden();
  if (action === "listClientProjects") {
    return (await db.prepare(`SELECT id,name,location,status,COALESCE(progress,0) AS progress,client_email,type FROM projects
      WHERE org_id=? AND client_email=? COLLATE NOCASE ORDER BY name`).bind(ctx.orgId,ctx.email).all()).results;
  }
  const id = required(input.projectId);
  const project = await db.prepare(`SELECT id,name,type,status,location,COALESCE(progress,0) AS progress,client_name AS clientName,
    description,expected_end_date AS expectedEndDate,start_date AS startDate FROM projects
    WHERE id=? AND org_id=? AND client_email=? COLLATE NOCASE`).bind(id,ctx.orgId,ctx.email).first();
  if (!project) forbidden();
  switch (action) {
    case "getClientProject": return project;
    case "getClientShareData": {
      const [milestones,updates,drawings] = await Promise.all([
        db.prepare("SELECT id,title,status,due_date AS dueDate,completed_date AS completedDate FROM milestones WHERE project_id=? ORDER BY order_index,due_date").bind(id).all(),
        db.prepare("SELECT id,date(created_at) AS updateDate,content AS notes,weather,labour_count AS workersCount FROM site_updates WHERE project_id=? ORDER BY created_at DESC LIMIT 15").bind(id).all(),
        db.prepare(`SELECT d.id,d.title,d.discipline AS type,d.current_revision AS revision,d.change_note AS notes,d.created_at AS date,
          d.status,NULL AS files FROM drawings d WHERE d.project_id=? AND ${released} ORDER BY d.created_at DESC`).bind(id).all(),
      ]);
      return { project, milestones:milestones.results, updates:updates.results, drawings:drawings.results };
    }
    case "listClientInvoices": {
      const [invoices, payments] = await Promise.all([
        db.prepare(`SELECT id,invoice_number AS no,subtotal AS amount,gst_rate AS gst,tds_rate AS tds,issue_date AS issuedDate,
          due_date AS dueDate,total_amount AS netReceivable,CASE WHEN status='void' THEN 'cancelled' WHEN status='paid' THEN 'paid'
          WHEN due_date<date('now') THEN 'overdue' ELSE 'sent' END AS status FROM invoices
          WHERE project_id=? AND status<>'draft' AND (client_id IS NULL OR client_id=?) ORDER BY issue_date DESC`).bind(id,ctx.userId).all(),
        db.prepare(`SELECT p.id,p.invoice_id,p.amount,p.payment_date AS receivedOn,p.method,p.reference_number AS reference FROM payments p
          JOIN invoices i ON p.invoice_id=i.id WHERE i.project_id=? AND i.status<>'draft' AND (i.client_id IS NULL OR i.client_id=?)`).bind(id,ctx.userId).all(),
      ]);
      const byInvoice = new Map<unknown, Input[]>();
      for (const p of payments.results) {
        const items = byInvoice.get(p.invoice_id) ?? [];
        items.push(p);
        byInvoice.set(p.invoice_id,items);
      }
      return invoices.results.map(r => ({ ...r, payments:byInvoice.get(r.id) ?? [] }));
    }
    case "listClientUpdates":
      return (await db.prepare(`SELECT s.id,date(s.created_at) AS updateDate,s.content AS notes,s.weather,s.labour_count AS workersCount,
        u.full_name AS authorName,s.created_at AS createdAt FROM site_updates s LEFT JOIN users u ON u.id=s.author_id
        WHERE s.project_id=? ORDER BY s.created_at DESC LIMIT 15`).bind(id).all()).results;
    case "listClientActivity":
      return (await db.prepare(`SELECT id,action,detail,by_name AS byName,created_at AS createdAt FROM activity_log
        WHERE project_id=? AND type IN ('milestone','drawing','site_update') ORDER BY created_at DESC LIMIT 30`).bind(id).all()).results;
    case "listClientMilestones":
      return (await db.prepare(`SELECT id,title,status,due_date AS dueDate,completed_date AS completedDate FROM milestones
        WHERE project_id=? ORDER BY order_index,due_date`).bind(id).all()).results;
    case "listClientDrawings":
      return (await db.prepare(`SELECT d.id,d.title,d.discipline AS type,d.current_revision AS revision,d.change_note AS notes,
        d.created_at AS releaseDate,d.approval_status AS approvalStatus,d.preview_url AS previewUrl
        FROM drawings d WHERE d.project_id=? AND ${released} ORDER BY d.created_at DESC`).bind(id).all()).results;
    default: throw new Error("Unknown client operation");
  }
}

export async function reviews(db:D1Database,ctx:SecurityContext,action:string,input:Input):Promise<unknown> {
  switch (action) {
    case "listApprovalDrawings": return register(db,ctx,input,false);
    case "listOrgApprovalDrawings": return register(db,ctx,input,true);
    case "listClientProjects": case "getClientProject": case "getClientShareData": case "listClientInvoices": case "listClientUpdates":
    case "listClientMilestones": case "listClientDrawings": case "listClientActivity":
      return clientPortal(db,ctx,action,input);
    case "createShareLink": case "updateShareLink": case "setShareLinkRevoked":
      return shareLink(db,ctx,action,input);
    case "listDrawingComments": case "addDrawingComment": case "deleteDrawingComment": case "setCommentStatus":
      return comments(db,ctx,action,input);
    case "createRevision": return revise(db,ctx,input);
    case "requestApproval": {
      const id = required(input.drawingId);
      await drawingAccess(db,ctx,id,approvers);
      return changed(await db.prepare(`UPDATE drawings SET approval_status='pending',approved_by=NULL,approved_at=NULL,
        approver_name=NULL,decision_id=NULL,updated_at=datetime('now'),released_to=CASE
        WHEN EXISTS (SELECT 1 FROM json_each(released_to) WHERE value='client') THEN released_to
        ELSE json_insert(released_to,'$[#]','client') END
        WHERE id=? AND status<>'superseded' AND approval_status IN ('not_requested','rejected')`).bind(id).run());
    }
    case "approveDrawing": case "rejectDrawing":
      await drawingAccess(db,ctx,required(input.drawingId),approvers,true);
      return decide(db,input,action === "approveDrawing" ? "approved" : "rejected",ctx);
    case "lockDrawing": {
      const id = required(input.drawingId);
      await drawingAccess(db,ctx,id,approvers);
      return changed(await db.prepare(`UPDATE drawings SET approval_status='locked',updated_at=datetime('now')
        WHERE id=? AND status<>'superseded' AND approval_status='approved'`).bind(id).run());
    }
    default: throw new Error("Unknown review action");
  }
}
