// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, orgInvite, orgJoin, subdomain } from "../workers/api/src/actions/admin";
import { assertTenantContext } from "../workers/api/src/middleware/tenant";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const migrations = "cloudflare/database/migrations";
const password = "Local test password!";
const denied = /Forbidden/;
const unchanged = /No matching record/;

describe.skipIf(!sqlite)("Cloudflare administration on migrated SQLite", () => {
  let sql, env, manager;
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      const bind = (...args) => ({
        first: () => statement.get(...args) ?? null,
        all: () => ({ results: statement.all(...args) }),
        run: () => ({ meta: statement.run(...args) }),
      });
      return { bind, ...bind() };
    },
    batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(s => s.run());
        sql.exec("COMMIT");
        return results;
      } catch (err) {
        sql.exec("ROLLBACK");
        throw err;
      }
    },
  };
  const tenant = (userId, orgId = "org") => assertTenantContext(db, userId, orgId);
  const run = (action, input = {}, ctx = manager, bindings = env) => admin(db, ctx, action, input, bindings);
  const lastToken = () => new URL(env.EMAIL.send.mock.lastCall[0].text.split("\n").at(-1)).searchParams.get("token");
  const one = (query, ...args) => sql.prepare(query).get(...args);

  beforeEach(async () => {
    sql = new sqlite.DatabaseSync(":memory:");
    for (const file of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
      sql.exec(readFileSync(migrations + "/" + file, "utf8"));
    }
    sql.exec(`
      INSERT INTO users(id,email,full_name,is_platform_admin,staff_tier) VALUES
        ('owner','owner@example.org','Owner',1,'owner'), ('head','head@example.org','Head',1,'head'),
        ('staff','staff@example.org','Specialist',1,'member'), ('admin','admin@example.org','Admin',0,NULL),
        ('pm','pm@example.org','PM',0,NULL), ('engineer','engineer@example.org','Engineer',0,NULL),
        ('guest','guest@example.org','Guest',0,NULL), ('client','client@example.org','Client',0,NULL);
      INSERT INTO organizations(id,slug,name,org_type,plan) VALUES
        ('org','alpha','Alpha','builder','basic'), ('other','beta','Beta','builder','pro');
      INSERT INTO projects(id,org_id,name,type) VALUES
        ('p','org','Foundation','construction'), ('q','other','Tower','construction');
      INSERT INTO org_members(org_id,profile_id,role,is_admin) VALUES
        ('org','admin','orgadmin',1), ('org','pm','pm',0), ('org','engineer','site_engineer',0),
        ('org','client','client',0), ('other','guest','orgadmin',1);
      INSERT INTO org_roles(id,org_id,key,label) VALUES
        ('role','org','safety','Safety'), ('foreign','other','qa','Quality');
    `);
    env = { EMAIL: { send: vi.fn().mockResolvedValue(undefined) } };
    manager = await tenant("admin");
  });
  afterEach(() => sql.close());

  it("resolves only a valid, unique public organization subdomain and its global branding", async () => {
    sql.exec(`INSERT INTO branding(id,org_id,project_id,tagline) VALUES
      ('company','org',NULL,'Build well'), ('site','org','p','Project only')`);
    const resolve = sub => subdomain(db, "resolveOrgBySubdomain", { subdomain: sub });
    for (const sub of ["www", "APP", "api", "a.b", "-alpha", "a".repeat(64), " "]) {
      await expect(resolve(sub)).rejects.toThrow(/Invalid subdomain|missing or invalid/);
    }
    await run("setOrgSubdomain", { subdomain: " Alpha-1 " });
    expect(await run("getOrgSubdomain", {}, await tenant("client"))).toBe("alpha-1");
    expect(await resolve("ALPHA-1")).toMatchObject({ orgId: "org", orgSlug: "alpha", tagline: "Build well" });
    await expect(run("setOrgSubdomain", { subdomain: "alpha-1" }, await tenant("guest", "other"))).rejects.toThrow(/unavailable/);
    await run("setOrgSubdomain", { subdomain: "" });
    expect(await resolve("alpha-1")).toBeNull();
    expect(await run("getOrgSubdomain")).toBeNull();
  });

  it("limits membership edits to the active org admin and excludes platform users", async () => {
    await expect(run("listOrgMembers", { orgId: "other" })).rejects.toThrow(denied);
    await expect(run("addOrgMember", { profileId: "guest", role: "orgadmin" }, await tenant("pm"))).rejects.toThrow(denied);
    await expect(run("updateMember", { profileId: "admin", active: false })).rejects.toThrow(denied);
    await expect(run("updateMember", { profileId: "pm", active: 0 })).rejects.toThrow(denied);
    for (const role of ["superadmin", "invented"]) {
      await expect(run("setIdentityRole", { profileId: "engineer", role })).rejects.toThrow(denied);
    }
    await expect(run("addOrgMember", { profileId: "staff", role: "client" })).rejects.toThrow(unchanged);
    expect(await run("lookupUserForInvite", { email: "STAFF@example.org" })).toBeNull();
    expect(await run("lookupUserForInvite", { email: " Guest@Example.org " })).toEqual({
      profileId: "guest", name: "Guest", identityRole: "client",
    });
    await run("addOrgMember", { profileId: "guest", role: "admin" });
    expect(await tenant("guest")).toMatchObject({ role: "orgadmin", isAdmin: true });
    await run("setIdentityRole", { profileId: "guest", identityRole: "architect" });
    expect(await tenant("guest")).toMatchObject({ role: "architect", isAdmin: false });
    expect(await tenant("guest", "other")).toMatchObject({ role: "orgadmin", isAdmin: true });
  });

  it("restricts custom roles by organization and member status, including suspension and reinstatement", async () => {
    const assignment = { profileId: "engineer", orgRoleId: "role" };
    const engineer = async () => (await run("listOrgMembers")).find(m => m.profileId === "engineer");
    await expect(run("assignCustomRole", { ...assignment, orgRoleId: "foreign" })).rejects.toThrow(unchanged);
    await run("assignCustomRole", assignment);
    await run("assignCustomRole", assignment);
    expect(await engineer()).toMatchObject({ isAdmin: false, active: true, customRoles: ["Safety"] });
    await run("unassignCustomRole", assignment);
    await run("updateMember", { profileId: "engineer", active: false });
    expect(await engineer()).toMatchObject({ active: false, status: "suspended", customRoles: [] });
    await expect(run("assignCustomRole", assignment)).rejects.toThrow(unchanged);
    await expect(run("setIdentityRole", { profileId: "engineer", role: "pm" })).rejects.toThrow(unchanged);
    await run("updateMember", { profileId: "engineer", active: true });
    expect(await tenant("engineer")).toMatchObject({ role: "site_engineer" });
  });

  it("accepts an existing account invitation once, using the session email and stored role", async () => {
    sql.exec("INSERT INTO org_members(org_id,profile_id,role,status) VALUES ('org','guest','client','invited')");
    await run("inviteExistingOrgMember", { profileId: "guest", email: "other@example.org", identityRole: "pm" });
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: "guest@example.org" }));
    const token = lastToken();
    const accept = id => orgInvite(db, id, "acceptOrgInvitation", { token, role: "orgadmin" });
    await expect(accept("owner")).rejects.toThrow(denied);
    await expect(accept("client")).rejects.toThrow(/unavailable/);
    await expect(orgJoin(db, "registerFromInvite", { token, email: "guest@example.org", password, name: "New" }))
      .rejects.toThrow(/unavailable/);
    expect(one("SELECT password_hash FROM users WHERE id='guest'").password_hash).toBeNull();
    expect(await accept("guest")).toEqual({ orgId: "org", role: "pm" });
    expect(await tenant("guest")).toMatchObject({ role: "pm", isAdmin: false });
    expect(one("SELECT status,accepted_by FROM org_invitations")).toEqual({ status: "accepted", accepted_by: "guest" });
    await expect(accept("guest")).rejects.toThrow(/unavailable/);
  });

  it("creates the invited user, profile and membership atomically under competing redemptions", async () => {
    const email = "new@example.org";
    await run("inviteNewOrgMember", { email, role: "orgadmin" });
    const join = changes => orgJoin(db, "registerFromInvite", { email, token: lastToken(), name: "New", password, ...changes });
    await expect(join({ password: "short" })).rejects.toThrow(/password length/);
    await expect(join({ email: "different@example.org" })).rejects.toThrow(/unavailable/);
    const results = await Promise.allSettled([join(), join()]);
    expect(results.filter(r => r.status === "fulfilled").map(r => r.value)).toEqual([{ orgId: "org", role: "orgadmin" }]);
    expect(results.find(r => r.status === "rejected").reason.message).toMatch(/unavailable/);
    const row = one(`SELECT u.id,u.password_hash,p.role,p.profile_completed FROM users u JOIN profiles p ON u.id=p.id
      JOIN org_invitations i ON i.accepted_by=u.id WHERE u.email=?`, email);
    expect(row).toMatchObject({ role: "orgadmin", profile_completed: 1, password_hash: expect.any(String) });
    expect(row.password_hash).not.toBe(password);
    expect(await tenant(row.id)).toMatchObject({ isAdmin: true });
  });

  it("cancels undelivered invitations and rechecks expiration and the inviter's authority", async () => {
    const input = { email: "guest@example.org" };
    await expect(run("inviteNewOrgMember", input, manager, {})).rejects.toThrow(/delivery is unavailable/);
    await expect(run("inviteNewOrgMember", { ...input, role: "superadmin" })).rejects.toThrow(/invitation role/);
    await expect(run("inviteNewOrgMember", { email: "invalid" })).rejects.toThrow(/Invalid email/);
    await expect(run("inviteExistingOrgMember", { profileId: "pm" })).rejects.toThrow(unchanged);
    env.EMAIL.send.mockRejectedValueOnce(new Error("offline"));
    await expect(run("inviteNewOrgMember", input)).rejects.toThrow(/Unable to send/);
    expect(one("SELECT status FROM org_invitations").status).toBe("cancelled");
    const accept = () => orgInvite(db, "guest", "acceptOrgInvitation", { token: lastToken() });
    await expect(accept()).rejects.toThrow(/unavailable/);
    await run("inviteNewOrgMember", input);
    sql.exec("UPDATE org_members SET is_admin=0 WHERE profile_id='admin'");
    await expect(accept()).rejects.toThrow(/unavailable/);
    sql.exec("UPDATE org_members SET is_admin=1 WHERE profile_id='admin'; UPDATE org_invitations SET expires_at='2000-01-01'");
    await expect(accept()).rejects.toThrow(/unavailable/);
  });
});
