// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { assertPlatformAdmin, TenantSecurityError } from "../workers/api/src/middleware/tenant";
import { Phase8SiteControlsRepository } from "../workers/api/src/repositories/phase8SiteControlsRepository";

interface PlatformAdminMockState {
  users: Array<{ id: string; email: string; is_platform_admin: number }>;
  organizations: Array<{ id: string; name: string; slug: string; plan: string; status: string; created_at: string }>;
  projects: Array<{ id: string; org_id: string; status: string }>;
  signupRequests: Array<{ id: string; firm_name: string; email: string; plan: string; status: string }>;
}

function createPlatformAdminMockD1(state: PlatformAdminMockState): D1Database {
  return {
    prepare(query: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first<T>() {
          const q = query.replace(/\s+/g, " ").trim();
          if (q.includes("is_platform_admin") && q.includes("FROM users")) {
            const [userId] = args as [string];
            const user = state.users.find((u) => u.id === userId);
            return (user ? { id: user.id, email: user.email, is_platform_admin: user.is_platform_admin } : null) as T;
          }
          if (q.includes("FROM organizations") && q.includes("COUNT")) {
            return { total: state.organizations.length, count: state.organizations.length } as T;
          }
          if (q.includes("FROM projects") && q.includes("COUNT")) {
            return { total: state.projects.length, count: state.projects.length } as T;
          }
          if (q.includes("FROM users") && q.includes("COUNT")) {
            return { total: state.users.length, count: state.users.length } as T;
          }
          if (q.includes("FROM signup_requests") && q.includes("COUNT")) {
            const pending = state.signupRequests.filter((r) => r.status === "pending").length;
            return { total: pending, count: pending, pending_signups: pending } as T;
          }
          if (q.includes("FROM signup_requests") && q.includes("WHERE id = ?")) {
            const [id] = args as [string];
            const req = state.signupRequests.find((r) => r.id === id);
            return (req ?? null) as T;
          }
          return {
            orgs: state.organizations.length,
            organizations: state.organizations.length,
            projects: state.projects.length,
            users: state.users.length,
            pending_signups: state.signupRequests.filter((r) => r.status === "pending").length,
          } as T;
        },
        async all() {
          const q = query.replace(/\s+/g, " ").trim();
          if (q.includes("FROM organizations")) {
            const limit = typeof args[0] === "number" ? args[0] : state.organizations.length;
            return { results: state.organizations.slice(0, limit), success: true, meta: {} };
          }
          if (q.includes("FROM signup_requests")) {
            return { results: state.signupRequests, success: true, meta: {} };
          }
          return { results: [], success: true, meta: {} };
        },
        async run() {
          const q = query.replace(/\s+/g, " ").trim();
          if (q.startsWith("UPDATE signup_requests")) {
            const status = String(args[0] ?? "");
            const requestId = String(args[args.length - 1] ?? "");
            const row = state.signupRequests.find((r) => r.id === requestId);
            if (row) {
              row.status = status;
            }
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;
}

describe("Cloudflare Platform Admin Guard & Repository", () => {
  let state: PlatformAdminMockState;
  let db: D1Database;
  let repo: Phase8SiteControlsRepository;

  beforeEach(() => {
    state = {
      users: [
        { id: "u_admin", email: "super@sitetrackpro.in", is_platform_admin: 1 },
        { id: "u_regular", email: "user@org.in", is_platform_admin: 0 },
      ],
      organizations: [
        { id: "org_1", name: "Apex Builders", slug: "apex", plan: "pro", status: "active", created_at: "2026-01-01T00:00:00Z" },
        { id: "org_2", name: "Zenith Infra", slug: "zenith", plan: "basic", status: "trial", created_at: "2026-01-02T00:00:00Z" },
      ],
      projects: [
        { id: "proj_1", org_id: "org_1", status: "active" },
      ],
      signupRequests: [
        { id: "req_1", firm_name: "Nova Build", email: "nova@example.com", plan: "pro", status: "pending" },
      ],
    };
    db = createPlatformAdminMockD1(state);
    repo = new Phase8SiteControlsRepository(db);
  });

  it("assertPlatformAdmin allows is_platform_admin = 1", async () => {
    await expect(assertPlatformAdmin(db, "u_admin")).resolves.not.toThrow();
  });

  it("assertPlatformAdmin throws TenantSecurityError when is_platform_admin = 0 or user missing", async () => {
    await expect(assertPlatformAdmin(db, "u_regular")).rejects.toThrow(TenantSecurityError);
    await expect(assertPlatformAdmin(db, "u_missing")).rejects.toThrow(TenantSecurityError);
  });

  it("listPlatformOverview returns platform overview metrics", async () => {
    const overview = await repo.listPlatformOverview();
    expect(overview).toBeTruthy();
    expect(typeof overview).toBe("object");
  });

  it("listPlatformOrgs returns organizations list", async () => {
    const orgs = await repo.listPlatformOrgs(10);
    expect(Array.isArray(orgs)).toBe(true);
    expect(orgs.length).toBeGreaterThanOrEqual(1);
  });

  it("reviewPlatformSignupRequest updates signup request status", async () => {
    const updated = await repo.reviewPlatformSignupRequest("req_1", "approved", "usr_admin");
    expect(updated).toBe(true);
    expect(state.signupRequests[0].status).toMatch(/approve/);

    const missing = await repo.reviewPlatformSignupRequest("req_missing", "rejected", "usr_admin");
    expect(missing).toBe(false);
  });
});
