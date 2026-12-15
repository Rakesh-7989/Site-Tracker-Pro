// Explicitly separate public, platform-wide, and tenant-scoped actions.
// Only use identities resolved from the session and roles persisted in D1.
import type { Env } from "../index";
import { assertPlatformAdmin, assertWriteRole, TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg } from "../repositories/projectAccess";
import { hashPassword } from "../services/authService";
import { isIdentityRole } from "../../../../src/auth/roles";
import { isCapability } from "../../../../src/auth/capabilities";

type Fields = Record<string, unknown>;
const staffAreas = ["signups", "orgs", "users", "roles", "upgrades"];
function text(value: unknown, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("A required value is missing or invalid.");
  return value.trim();
}
function optional(value: unknown, max = 512): string | null {
  return value == null || value === "" ? null : text(value, max);
}
function choice(value: unknown, allowed: string[]): string {
  if (typeof value !== "string" || !allowed.includes(value)) throw new Error("Invalid selection.");
  return value;
}
function emailAddress(value: unknown) {
  const email = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Invalid email.");
  return email;
}
function requireChange(result: D1Result) {
  if (!result.meta.changes) throw new Error("No matching record or status changed.");
  return { ok: true };
}
function allowed(ok: boolean) {
  if (!ok) throw new TenantSecurityError("Forbidden: Not authorized for this action.");
}
function label(v: unknown) {
  const s = text(v, 63).toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s) || ["www","app","api"].includes(s)) throw new Error("Invalid subdomain.");
  return s;
}

export async function subdomain(db: D1Database, action: string, p: Fields) {
  if (action !== "resolveOrgBySubdomain") throw new Error("Invalid lookup.");
  return db.prepare(`SELECT o.id orgId,o.name orgName,o.slug orgSlug,b.logo_url logoUrl,b.tagline,b.accent,b.theme
     FROM organizations o LEFT JOIN branding b ON b.org_id=o.id AND b.project_id IS NULL
     WHERE o.subdomain=? LIMIT 1`).bind(label(p.subdomain)).first();
}

const inviteFields = "id,token,email,tier,used_at usedAt,revoked_at revokedAt,expires_at expiresAt,created_at createdAt";
async function invite(db: D1Database, env: Env, userId: string, owner: boolean, p: Fields, send: boolean) {
  const email = send || p.email ? emailAddress(p.email) : null;
  const tier = choice(p.tier ?? "member", ["member","head"]);
  allowed(tier === "member" || owner);
  const token = crypto.randomUUID() + crypto.randomUUID();
  const result = await db.prepare(`INSERT INTO staff_invites(id,token,email,tier,created_by,expires_at)
     VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now','+7 days')) RETURNING ${inviteFields}`)
    .bind(crypto.randomUUID(), token, email, tier, userId).first();
  if (!result) throw new Error("Invite creation failed.");
  if (!send || !email) return result;
  const message = { to: email, subject: "Join SiteTrack Pro staff", text:
    "Use this single-use link within seven days to join SiteTrack Pro staff.\nhttps://sitetrackpro.in/staff/join?token=" + token };
  try {
    if (env.EMAIL) {
      await env.EMAIL.send({ from: { email: "notifications@sitetrackpro.in", name: "SiteTrack Pro" }, ...message });
      return { token, emailSent: true };
    }
    if (env.NOTIFICATION_QUEUE) await env.NOTIFICATION_QUEUE.send({ type: "transactional_email", ...message });
  } catch { /* The admin can copy the already-created invitation. */ }
  return { token, emailSent: false };
}

// The link itself is the bearer invitation. Never reset or elevate an existing account.
// D1 batches roll back together. Repeating eligibility inside INSERT closes the race
// between validating an invite and hashing the new account's password.
export async function staffJoin(db: D1Database, action: string, p: Fields) {
  if (action !== "redeemStaffInvite") throw new Error("Invalid action.");
  const email = emailAddress(p.email), name = text(p.name, 160), token = text(p.token);
  if (typeof p.password !== "string" || p.password.length < 8 || p.password.length > 256) throw new Error("Invalid password length.");
  const eligible = `FROM staff_invites i JOIN users u ON u.id=i.created_by WHERE token=? AND i.used_at IS NULL
    AND i.revoked_at IS NULL AND datetime(i.expires_at)>datetime('now') AND (i.email IS NULL OR lower(i.email)=?)
    AND u.is_platform_admin=1 AND (u.staff_tier='owner' OR (u.staff_tier='head' AND i.tier='member'))
    AND i.tier IN ('member','head') AND NOT EXISTS(SELECT 1 FROM users WHERE lower(email)=?)`;
  const invalid = "Invitation unavailable or email already registered.";
  if (!await db.prepare("SELECT i.id " + eligible).bind(token,email,email).first()) throw new Error(invalid);
  const id = crypto.randomUUID(), hash = await hashPassword(p.password);
  const results = await db.batch([
    db.prepare(`INSERT INTO users(id,email,password_hash,full_name,is_platform_admin,staff_tier,staff_manager_id)
       SELECT ?,?,?,?,1,i.tier,i.created_by ${eligible}`).bind(id,email,hash,name,token,email,email),
    db.prepare(`UPDATE staff_invites SET used_at=datetime('now'),used_by=? WHERE token=? AND used_at IS NULL
      AND EXISTS(SELECT 1 FROM users WHERE id=?)`).bind(id,token,id),
    db.prepare(`INSERT INTO profiles(id,name,is_staff,role,staff_tier,staff_manager_id,profile_completed)
      SELECT id,full_name,1,'superadmin',staff_tier,staff_manager_id,1 FROM users WHERE id=?`).bind(id),
  ]);
  if (!results[0].meta.changes) throw new Error(invalid);
  return { email };
}

export async function platform(db: D1Database, userId: string, action: string, p: Fields, env: Env): Promise<unknown> {
  await assertPlatformAdmin(db, userId);
  const row = await db.prepare("SELECT staff_tier FROM users WHERE id=?").bind(userId).first();
  const owner = row?.staff_tier === "owner";
  const manager = owner || row?.staff_tier === "head";
  const grants = manager ? [] : (await db.prepare("SELECT area FROM staff_area_grants WHERE staff_id=?").bind(userId).all()).results;
  const canAccess = (area: string) => manager || !grants.length || grants.some(r => r.area === area);
  if (action === "listUpgradeRequests" || action === "setUpgradeStatus") {
    allowed(canAccess("upgrades"));
    if (action === "listUpgradeRequests") {
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(p.limit) || 100)));
      const offset = Math.max(0, Math.trunc(Number(p.offset) || 0));
      return (await db.prepare(`SELECT r.id,r.org_id orgId,o.name orgName,u.email requesterEmail,r.current_plan currentPlan,
        r.desired_plan desiredPlan,r.note,r.status,r.assigned_staff_id assignedStaffId,a.email assignedEmail,
        r.resolution_note resolutionNote,r.created_at createdAt,r.updated_at updatedAt
        FROM plan_upgrade_requests r JOIN organizations o ON o.id=r.org_id LEFT JOIN users u ON u.id=r.requested_by
        LEFT JOIN users a ON a.id=r.assigned_staff_id WHERE (?=1 OR r.assigned_staff_id=?)
        ORDER BY r.created_at DESC,r.id LIMIT ? OFFSET ?`).bind(+manager,userId,limit,offset).all()).results;
    }
    requireChange(await db.prepare(`UPDATE plan_upgrade_requests SET status=?,resolution_note=coalesce(?,resolution_note),
      updated_at=datetime('now') WHERE id=? AND (?=1 OR assigned_staff_id=?)`)
      .bind(choice(p.status,["open","in_progress","closed"]),optional(p.note,4096),text(p.requestId),+manager,userId).run());
    return true;
  }
  if (action === "listSupportTickets") {
    const rows = (await db.prepare('SELECT * FROM support_tickets ORDER BY created DESC').all()).results;
    return rows.map(r => ({ ...r, messages: JSON.parse(String(r.messages)) }));
  }
  if (action === "updateSupportTicket") {
    const status = choice(p.status, ["replied","closed"]);
    const id = text(p.id);
    if (status === "closed") {
      requireChange(await db.prepare("UPDATE support_tickets SET status='closed',closed_at=datetime('now') WHERE id=?").bind(id).run());
    } else {
      // Only append the new reply. Never overwrite concurrent messages.
      const message = { id: crypto.randomUUID(), by: "admin", text: text(p.reply,8192), time: new Date().toISOString() };
      requireChange(await db.prepare(`UPDATE support_tickets SET status='replied',replied_at=?,closed_at=NULL,
        messages=json_insert(messages,'$[#]',json(?)) WHERE id=? AND status!='closed'`).bind(message.time,JSON.stringify(message),id).run());
    }
    return null;
  }
  if (action === "clearCapabilityOverride") {
    allowed(canAccess("roles"));
    await db.prepare("DELETE FROM role_capability_overrides WHERE org_id IS ? AND role=? AND capability=?")
      .bind(p.orgId === null ? null : text(p.orgId),text(p.role),text(p.capability)).run();
    return { ok: true };
  }
  if (["setOrgRoleCapabilities","updateOrgRole","deleteOrgRole"].includes(action)) {
    allowed(canAccess("roles"));
    const id = text(p.orgRoleId);
    if (action === "deleteOrgRole") return requireChange(await db.prepare("DELETE FROM org_roles WHERE id=?").bind(id).run());
    if (action === "updateOrgRole") {
      return requireChange(await db.prepare(`UPDATE org_roles SET label=coalesce(?,label),
         description=CASE WHEN ?=1 THEN ? ELSE description END WHERE id=?`)
        .bind(p.label === undefined ? null : text(p.label), +(p.description !== undefined), optional(p.description),id).run());
    }
    if (!Array.isArray(p.capabilities) || !p.capabilities.every(isCapability)) throw new Error("Invalid capabilities.");
    if (!await db.prepare("SELECT id FROM org_roles WHERE id=?").bind(id).first()) throw new Error("Role not found.");
    await db.batch([
      db.prepare("DELETE FROM org_role_capabilities WHERE org_role_id=?").bind(id),
      db.prepare("INSERT INTO org_role_capabilities(org_role_id,capability) SELECT ?,value FROM json_each(?)")
        .bind(id,JSON.stringify([...new Set(p.capabilities)])),
    ]);
    return { ok: true };
  }
  allowed(manager);
  switch (action) {
    case "createStaffInvite":
    case "sendStaffInvite":
      return invite(db,env,userId,owner,p,action === "sendStaffInvite");
    case "listStaff":
      return (await db.prepare(`SELECT u.id,u.email,u.full_name name,coalesce(u.staff_tier,'member') tier,
        m.email managerEmail,u.created_at createdAt,(SELECT count(*) FROM organizations o WHERE o.created_by_staff=u.id) managedOrgs
        FROM users u LEFT JOIN users m ON m.id=u.staff_manager_id WHERE u.is_platform_admin=1 ORDER BY u.full_name`).all()).results;
    case "listStaffInvites":
      return (await db.prepare(`SELECT ${inviteFields} FROM staff_invites WHERE (?=1 OR tier='member') ORDER BY created_at DESC LIMIT 50`).bind(+owner).all()).results;
    case "revokeStaffInvite":
      requireChange(await db.prepare(`UPDATE staff_invites SET revoked_at=datetime('now') WHERE id=? AND used_at IS NULL
        AND revoked_at IS NULL AND (?=1 OR tier='member')`).bind(text(p.id),+owner).run());
      return true;
    case "assignSignupRequest":
    case "assignUpgradeRequest": {
      const id = p.staffId === null ? null : text(p.staffId);
      if (id && !await db.prepare("SELECT id FROM users WHERE is_platform_admin=1 AND id=?").bind(id).first()) throw new Error("Invalid staff member.");
      const sql = action === "assignSignupRequest"
        ? "UPDATE signup_requests SET assigned_staff_id=? WHERE id=?"
        : "UPDATE plan_upgrade_requests SET assigned_staff_id=?,updated_at=datetime('now') WHERE id=?";
      requireChange(await db.prepare(sql).bind(id,text(p.requestId)).run());
      return true;
    }
    case "listStaffAreas":
      return (await db.prepare("SELECT area FROM staff_area_grants WHERE staff_id=?").bind(text(p.staffId)).all()).results.map(r => r.area);
    case "listAllStaffAreas":
      return (await db.prepare("SELECT staff_id,area FROM staff_area_grants ORDER BY staff_id,area").all()).results;
    case "setStaffAreas": {
      const id = text(p.staffId);
      if (!Array.isArray(p.areas) || !p.areas.every(a => staffAreas.includes(a))) throw new Error("Invalid areas.");
      allowed(!!await db.prepare("SELECT id FROM users WHERE is_platform_admin=1 AND staff_tier='member' AND id=?").bind(id).first());
      await db.batch([
        db.prepare("DELETE FROM staff_area_grants WHERE staff_id=?").bind(id),
        db.prepare("INSERT INTO staff_area_grants(staff_id,area,granted_by) SELECT ?,value,? FROM json_each(?)")
          .bind(id,userId,JSON.stringify([...new Set(p.areas)])),
      ]);
      return true;
    }
    default: throw new Error("Unknown platform action.");
  }
}

const siteTables = ["labour_register","worklogs","boq_items","compliance"];
async function site(db:D1Database, ctx:SecurityContext, action:string, p:Fields) {
  assertWriteRole(ctx);
  const manager = ctx.isAdmin || ["orgadmin","pm","project_admin","project_head"].includes(ctx.role);
  if (action === "deleteSiteRecord" || action === "setComplianceStatus") {
    const table = action === "setComplianceStatus" ? "compliance" : choice(p.table, siteTables);
    allowed(table === "worklogs" || manager);
    // table is allow-listed above. Every mutation also checks the project owner.
    const owner = "project_id IN (SELECT id FROM projects WHERE org_id=?)";
    if (action === "setComplianceStatus") {
      const status = choice(p.status,["pending","filed","accepted","rejected","expired","renewal_due"]);
      return requireChange(await db.prepare(`UPDATE compliance SET status=?,updated_at=datetime('now')
        WHERE id=? AND org_id=? AND ${owner}`).bind(status,text(p.id),ctx.orgId,ctx.orgId).run());
    }
    const filter = !manager ? " AND profile_id=?" : "";
    const args = manager ? [] : [ctx.userId];
    return requireChange(await db.prepare(`DELETE FROM ${table} WHERE id=? AND ${owner}${filter}`).bind(text(p.id),ctx.orgId,...args).run());
  }
  const projectId = text(p.projectId);
  await assertProjectOwnerOrg(db,ctx,projectId);
  const id = crypto.randomUUID();
  switch (action) {
    case "listLabour":
      allowed(manager || ctx.role === "site_engineer");
      return (await db.prepare(`SELECT id,name,trade,wage,joined,epf,esi,
        CASE WHEN aadhaar IS NOT NULL THEN '•••• •••• ' || substr(replace(aadhaar,' ',''),-4) END aadhaarMasked
        FROM labour_register WHERE project_id=? ORDER BY joined DESC`).bind(projectId).all()).results;
    case "createLabour": {
      allowed(manager || ctx.role === "site_engineer");
      if (p.wage != null && (typeof p.wage !== "number" || !Number.isFinite(p.wage) || p.wage < 0)) throw new Error("Invalid wage.");
      const lastFour = optional(p.aadhaar)?.replace(/\s/g,"").slice(-4) ?? null;
      await db.prepare("INSERT INTO labour_register(id,project_id,name,trade,wage,joined,aadhaar,epf,esi) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(id,projectId,text(p.name),optional(p.trade),p.wage??null,optional(p.joined),lastFour,optional(p.epf),optional(p.esi)).run();
      return {id};
    }
    case "listCompliance":
      return (await db.prepare(`SELECT id,kind,ref_no refNo,stage,status,expires_at expiresAt,notes FROM compliance
        WHERE org_id=? AND project_id=? ORDER BY created_at DESC`).bind(ctx.orgId,projectId).all()).results;
    case "createCompliance":
      allowed(manager);
      await db.prepare(`INSERT INTO compliance(id,org_id,project_id,kind,ref_no,stage,status,filed_by)
        VALUES(?,?,?,?,?,?,'pending',?)`).bind(id,ctx.orgId,projectId,choice(p.kind,["rera","gst","epfo","pan","other"]),
          optional(p.refNo),optional(p.stage),ctx.userId).run();
      return {id};
    case "listWorklogs":
      return (await db.prepare("SELECT id,date,activity,hours,notes FROM worklogs WHERE project_id=? ORDER BY date DESC")
        .bind(projectId).all()).results;
    case "createWorklog":
      if (typeof p.hours !== "number" || !Number.isFinite(p.hours) || p.hours < 0 || p.hours > 24) throw new Error("Invalid hours.");
      await db.prepare(`INSERT INTO worklogs(id,project_id,profile_id,date,activity,hours,notes)
        VALUES(?,?,?,coalesce(?,date('now')),?,?,?)`)
        .bind(id,projectId,ctx.userId,optional(p.date,10),text(p.activity,1024),p.hours,optional(p.notes,4096)).run();
      return {id};
    default: throw new Error("Unknown site action.");
  }
}

export async function admin(db:D1Database, ctx:SecurityContext, action:string, p:Fields, env:Env):Promise<unknown> {
  const {orgId,userId} = ctx;
  if (p.orgId !== undefined) allowed(p.orgId === orgId);
  if (["listLabour","createLabour","listCompliance","createCompliance","setComplianceStatus",
       "listWorklogs","createWorklog","deleteSiteRecord"].includes(action)) return site(db,ctx,action,p);
  if (action === "getOrgSubdomain") {
    const row = await db.prepare("SELECT subdomain FROM organizations WHERE id=?").bind(orgId).first();
    return row?.subdomain ?? null;
  }
  allowed(ctx.isAdmin);
  switch (action) {
    case "setOrgSubdomain": {
      const sub = p.subdomain === "" ? null : label(p.subdomain);
      const res = await db.prepare("UPDATE OR IGNORE organizations SET subdomain=?,updated_at=datetime('now') WHERE id=?")
        .bind(sub,orgId).run();
      if (!res.meta.changes) throw new Error("Subdomain unavailable.");
      return null;
    }
    case "requestPlanUpgrade":
      requireChange(await db.prepare(`INSERT INTO plan_upgrade_requests(id,org_id,requested_by,current_plan,desired_plan,note)
        SELECT ?,id,?,plan,?,? FROM organizations WHERE id=?`).bind(crypto.randomUUID(),userId,text(p.desiredPlan,100),optional(p.note,4096),orgId).run());
      return true;
    case "lookupUserForInvite":
      return db.prepare(`SELECT id profileId,full_name name,coalesce((SELECT role FROM org_members
        WHERE org_id=? AND profile_id=u.id),'client') identityRole FROM users u WHERE email=? AND is_platform_admin=0`)
        .bind(orgId,emailAddress(p.email)).first();
    case "listOrgMembers": {
      const records = await db.prepare(`SELECT m.profile_id profileId,u.full_name name,m.role identityRole,m.is_admin isAdmin,
        m.joined_at joinedAt,m.status,(SELECT json_group_array(r.label) FROM org_member_roles a JOIN org_roles r
        ON r.id=a.org_role_id AND r.org_id=a.org_id WHERE a.org_id=m.org_id AND a.profile_id=m.profile_id
        AND a.removed_at IS NULL) customRoles FROM org_members m JOIN users u ON u.id=m.profile_id WHERE m.org_id=?
        AND m.status!='removed' ORDER BY m.is_admin DESC,u.full_name`).bind(orgId).all();
      return records.results.map(r => ({ ...r,isAdmin:!!r.isAdmin,active:r.status==="active",customRoles:JSON.parse(String(r.customRoles)) }));
    }
    case "inviteNewOrgMember":
    case "inviteExistingOrgMember":
      return sendOrgInvite(db,ctx,p,env);
    case "addOrgMember":
    case "setIdentityRole": {
      const id = text(p.profileId);
      const key = p.identityRole ?? p.role;
      const role = key === "admin" ? "orgadmin" : key;
      allowed(id !== userId && isIdentityRole(role) && role !== "superadmin");
      const isAdmin = +(role === "orgadmin");
      if (action === "setIdentityRole") {
        return requireChange(await db.prepare("UPDATE org_members SET role=?,is_admin=? WHERE org_id=? AND profile_id=? AND status='active'")
          .bind(role,isAdmin,orgId,id).run());
      }
      const status = "active";
      return requireChange(await db.prepare(`INSERT INTO org_members(org_id,profile_id,role,is_admin,status,invited_by,invited_at)
        SELECT ?,id,?,?,?,?,datetime('now') FROM users WHERE id=? AND is_platform_admin=0
        ON CONFLICT(org_id,profile_id) DO UPDATE SET role=excluded.role,is_admin=excluded.is_admin,status=excluded.status,
        invited_by=excluded.invited_by,invited_at=excluded.invited_at,removed_at=NULL
        WHERE excluded.status='active' OR org_members.status!='active'`).bind(orgId,role,isAdmin,status,userId,id).run());
    }
    case "updateMember": {
      const id = text(p.profileId);
      allowed(id !== userId && typeof p.active === "boolean");
      const status = p.active ? "active" : "suspended";
      return requireChange(await db.prepare(`UPDATE org_members SET status=?,
        removed_at=CASE WHEN ?='active' THEN NULL ELSE datetime('now') END
        WHERE org_id=? AND profile_id=? AND status IN ('active','suspended')`).bind(status,status,orgId,id).run());
    }
    case "assignCustomRole":
    case "unassignCustomRole": {
      const id = text(p.profileId), role = text(p.orgRoleId);
      if (action === "unassignCustomRole") {
        return requireChange(await db.prepare("DELETE FROM org_member_roles WHERE org_id=? AND profile_id=? AND org_role_id=?")
          .bind(orgId,id,role).run());
      }
      return requireChange(await db.prepare(`INSERT INTO org_member_roles(org_id,profile_id,org_role_id,assigned_by)
        SELECT m.org_id,m.profile_id,r.id,? FROM org_members m JOIN org_roles r ON r.org_id=m.org_id
        WHERE m.org_id=? AND m.profile_id=? AND m.status='active' AND r.id=?
        ON CONFLICT(org_id,profile_id,org_role_id) DO UPDATE SET removed_at=NULL,assigned_by=excluded.assigned_by`)
        .bind(userId,orgId,id,role).run());
    }
    default: throw new Error("Unknown organization action.");
  }
}

// A pending organization invitation is bound to its recipient, an active
// inviting admin and the stored role. A token cannot reset an existing user.
const inviteScope = `FROM org_invitations i
  JOIN org_members inviter ON inviter.org_id=i.org_id AND inviter.profile_id=i.invited_by
    AND inviter.status='active' AND inviter.is_admin=1
  WHERE i.token=? AND lower(i.email)=? AND i.status='pending'
    AND datetime(i.expires_at)>datetime('now')`;

async function redeemOrgInvite(db:D1Database, token:string, email:string, userId:string, signup?:Fields) {
  const error = "This invitation is unavailable for the supplied account.";
  const row = await db.prepare("SELECT i.org_id, i.role " + inviteScope)
    .bind(token,email).first<{ org_id:string; role:string }>();
  if (!row || !isIdentityRole(row.role) || row.role === "superadmin") throw new Error(error);
  const values = [token,email,row.org_id,row.role];
  const scope = inviteScope + " AND i.org_id=? AND i.role=?";
  const statements = [];
  if (signup) {
    const { password } = signup;
    if (typeof password !== "string" || password.length < 8 || password.length > 256) throw new Error("Invalid password length.");
    const name = text(signup.name,160);
    const hash = await hashPassword(password);
    statements.push(
      db.prepare(`INSERT INTO users(id,email,full_name,password_hash)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 ${scope}) AND NOT EXISTS(SELECT 1 FROM users WHERE lower(email)=?)`)
        .bind(userId,email,name,hash,...values,email),
      db.prepare(`INSERT INTO profiles(id,name,role,profile_completed)
        SELECT id,full_name,?,1 FROM users WHERE id=?`).bind(row.role,userId)
    );
  }
  const memberIndex = statements.length;
  statements.push(
    db.prepare(`INSERT INTO org_members(org_id,profile_id,role,is_admin,invited_by,invited_at,status,accepted_at)
      SELECT i.org_id,?,i.role,i.role='orgadmin',i.invited_by,i.created_at,'active',datetime('now') ${scope}
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND lower(email)=? AND is_platform_admin=0)
      ON CONFLICT(org_id,profile_id) DO UPDATE SET status='active',removed_at=NULL,accepted_at=excluded.accepted_at,
        role=excluded.role,is_admin=excluded.is_admin,invited_at=excluded.invited_at,invited_by=excluded.invited_by
      WHERE org_members.status='invited'`).bind(userId,...values,userId,email),
    db.prepare(`UPDATE org_invitations SET accepted_at=datetime('now'),accepted_by=?,status='accepted'
      WHERE token=? AND status='pending' AND changes()=1`).bind(userId, token),
  );
  const results = await db.batch(statements);
  if (!results[memberIndex].meta.changes) throw new Error(error);
  return { orgId: row.org_id, role:row.role };
}

export async function orgJoin(db:D1Database, action:string, input:Fields) {
  if (action !== "registerFromInvite") throw new Error("Unknown registration action.");
  return redeemOrgInvite(db,text(input.token),emailAddress(input.email),crypto.randomUUID(),input);
}

export async function orgInvite(db:D1Database, userId:string, action:string, input:Fields) {
  if (action !== "acceptOrgInvitation") throw new Error("Unknown invitation action.");
  const user = await db.prepare("SELECT email FROM users WHERE id=? AND is_platform_admin=0").bind(userId).first();
  allowed(!!user);
  return redeemOrgInvite(db,text(input.token),emailAddress(user?.email),userId);
}

async function sendOrgInvite(db:D1Database, ctx:SecurityContext, p:Fields, env:Env) {
  if (!env.EMAIL) throw new Error("Email delivery is unavailable.");
  const existing = p.profileId
    ? await db.prepare("SELECT email FROM users WHERE id=? AND is_platform_admin=0").bind(text(p.profileId)).first()
    : null;
  const email = emailAddress(p.profileId ? existing?.email : p.email);
  const role = p.identityRole ?? p.role ?? "client";
  if (!isIdentityRole(role) || role === "superadmin") throw new Error("Invalid invitation role.");
  const id = crypto.randomUUID(), token = crypto.randomUUID() + crypto.randomUUID();
  const result = await db.prepare(`INSERT INTO org_invitations(id,org_id,email,role,invited_by,token)
     SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
       SELECT 1 FROM users u LEFT JOIN org_members m ON m.profile_id=u.id AND m.org_id=?
       WHERE lower(u.email)=? AND (u.is_platform_admin=1 OR m.status IN ('active','suspended','removed')))`)
    .bind(id,ctx.orgId,email,role,ctx.userId,token,ctx.orgId,email).run();
  requireChange(result);
  try {
    await env.EMAIL.send({
      from: { email:"notifications@sitetrackpro.in", name:"SiteTrack Pro" }, to:email,
      subject:"Join an organization in SiteTrack Pro",
      text:"Open this link within 48 hours to accept your invitation with this email address.\nhttps://sitetrackpro.in/accept-invite?token=" + token,
    });
  } catch {
    await db.prepare("UPDATE org_invitations SET status='cancelled' WHERE id=? AND status='pending'").bind(id).run();
    throw new Error("Unable to send the invitation.");
  }
  return { ok:true, invited:true, emailSent:true };
}
