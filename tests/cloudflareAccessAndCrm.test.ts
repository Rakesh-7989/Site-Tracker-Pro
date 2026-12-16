// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { TenantSecurityError, type SecurityContext } from "../workers/api/src/middleware/tenant";
import { assertProjectOwnerOrg, assertProjectReadable } from "../workers/api/src/repositories/projectAccess";
import { CrmAndPortalRepository } from "../workers/api/src/repositories/crmAndPortalRepository";

interface MockProject {
  id: string;
  org_id: string;
}

interface MockPartnerOrg {
  id: string;
  project_id: string;
  org_id: string;
  status: string;
}

interface MockDrawing {
  id: string;
  project_id: string;
}

interface MockDrawingComment {
  id: string;
  drawing_id: string;
  parent_id: string | null;
  author_id: string;
  x: number | null;
  y: number | null;
  body: string;
  status: string;
  resolved_at: string | null;
}

interface MockHandoverSignature {
  id: string;
  project_id: string;
  signature_data: string;
  signed_by: string;
}

interface MockState {
  projects: MockProject[];
  partnerOrgs: MockPartnerOrg[];
  drawings: MockDrawing[];
  drawingComments: MockDrawingComment[];
  handoverSignatures: MockHandoverSignature[];
}

function createMockD1(state: MockState): D1Database {
  return {
    prepare(query: string) {
      let args: unknown[] = [];
      const q = query.replace(/\s+/g, " ").trim();

      const executeFirst = (): unknown => {
        if (q.includes("CASE WHEN p.org_id = ? THEN 1 ELSE 0 END AS is_owner")) {
          const [ctxOrg1, projectId, ctxOrg2, ctxOrg3] = args as [string, string, string, string];
          const project = state.projects.find((p) => p.id === projectId);
          if (!project) return null;
          const isActivePartner = state.partnerOrgs.some(
            (po) => po.project_id === projectId && po.org_id === ctxOrg3 && po.status === "active"
          );
          if (project.org_id !== ctxOrg2 && !isActivePartner) return null;
          return { org_id: project.org_id, is_owner: project.org_id === ctxOrg1 ? 1 : 0 };
        }
        if (q.startsWith("SELECT id FROM projects WHERE id = ? AND org_id = ?")) {
          const [projectId, orgId] = args as [string, string];
          const project = state.projects.find((p) => p.id === projectId && p.org_id === orgId);
          return project ? { id: project.id } : null;
        }
        if (q.startsWith("SELECT project_id FROM drawings WHERE id = ?")) {
          const [drawingId] = args as [string];
          const drawing = state.drawings.find((d) => d.id === drawingId);
          return drawing ? { project_id: drawing.project_id } : null;
        }
        return null;
      };

      const executeAll = (): unknown[] => {
        if (q.startsWith("SELECT * FROM drawing_comments WHERE drawing_id = ?")) {
          const [drawingId] = args as [string];
          return state.drawingComments.filter((c) => c.drawing_id === drawingId);
        }
        if (q.startsWith("SELECT * FROM handover_signatures WHERE project_id = ?")) {
          const [projectId] = args as [string];
          return state.handoverSignatures.filter((s) => s.project_id === projectId);
        }
        return [];
      };

      const executeRun = (): number => {
        if (q.startsWith("INSERT INTO drawing_comments")) {
          const [id, drawing_id, parent_id, author_id, x, y, body, status] = args as [
            string,
            string,
            string | null,
            string,
            number | null,
            number | null,
            string,
            string,
          ];
          state.drawingComments.push({
            id,
            drawing_id,
            parent_id,
            author_id,
            x,
            y,
            body,
            status,
            resolved_at: null,
          });
          return 1;
        }
        if (q.startsWith("UPDATE drawing_comments SET")) {
          const setClause = q.slice("UPDATE drawing_comments SET ".length, q.indexOf(" WHERE "));
          const hasAuthorFilter = q.includes("AND author_id = ?");
          const setParts = setClause.split(",").map((s) => s.trim());

          let idx = 0;
          let nextBody: string | undefined;
          let nextStatus: string | undefined;
          let nextResolvedAt: string | null | undefined;

          for (const part of setParts) {
            if (part === "body = ?") {
              nextBody = args[idx++] as string;
            } else if (part === "status = ?") {
              nextStatus = args[idx++] as string;
            } else if (part === "resolved_at = datetime('now')") {
              nextResolvedAt = "2026-12-08T00:00:00Z";
            } else if (part === "resolved_at = NULL") {
              nextResolvedAt = null;
            }
          }

          const commentId = args[idx++] as string;
          const drawingId = args[idx++] as string;
          const authorId = hasAuthorFilter ? (args[idx++] as string) : undefined;

          const comment = state.drawingComments.find(
            (c) =>
              c.id === commentId &&
              c.drawing_id === drawingId &&
              (!hasAuthorFilter || c.author_id === authorId)
          );
          if (!comment) return 0;

          if (nextBody !== undefined) comment.body = nextBody;
          if (nextStatus !== undefined) comment.status = nextStatus;
          if (nextResolvedAt !== undefined) comment.resolved_at = nextResolvedAt;
          return 1;
        }
        if (q.startsWith("INSERT INTO handover_signatures")) {
          const [id, project_id, signature_data, signed_by] = args as [string, string, string, string];
          state.handoverSignatures.push({ id, project_id, signature_data, signed_by });
          return 1;
        }
        return 0;
      };

      const stmt = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          return executeFirst() as T | null;
        },
        async all<T = Record<string, unknown>>() {
          return { results: executeAll() as T[], success: true, meta: {} };
        },
        async run() {
          return { success: true, meta: { changes: executeRun() } };
        },
      };

      return stmt as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;
}

function makeCtx(overrides: Partial<SecurityContext> = {}): SecurityContext {
  return {
    userId: "u_owner_member",
    email: "member@owner.in",
    orgId: "org_owner",
    role: "member",
    isAdmin: false,
    partnerOrgIds: [],
    ...overrides,
  };
}

describe("projectAccess & CrmAndPortalRepository (Cloudflare Workers)", () => {
  let state: MockState;
  let db: D1Database;
  let repo: CrmAndPortalRepository;

  const ownerCtx = makeCtx();
  const ownerAdminCtx = makeCtx({ userId: "u_owner_admin", email: "admin@owner.in", role: "admin", isAdmin: true });
  const ownerViewerCtx = makeCtx({ userId: "u_owner_viewer", email: "viewer@owner.in", role: "viewer", isAdmin: false });
  const activePartnerCtx = makeCtx({ userId: "u_partner", email: "arch@partner.in", orgId: "org_partner_active", role: "member", isAdmin: false });
  const revokedPartnerCtx = makeCtx({ userId: "u_revoked", email: "revoked@partner.in", orgId: "org_partner_revoked", role: "member", isAdmin: false });
  const unrelatedCtx = makeCtx({ userId: "u_unrelated", email: "outsider@other.in", orgId: "org_unrelated", role: "admin", isAdmin: true });

  beforeEach(() => {
    state = {
      projects: [{ id: "prj_1", org_id: "org_owner" }],
      partnerOrgs: [
        { id: "ppo_active", project_id: "prj_1", org_id: "org_partner_active", status: "active" },
        { id: "ppo_revoked", project_id: "prj_1", org_id: "org_partner_revoked", status: "revoked" },
      ],
      drawings: [{ id: "drw_1", project_id: "prj_1" }],
      drawingComments: [
        {
          id: "cmt_existing",
          drawing_id: "drw_1",
          parent_id: null,
          author_id: "u_owner_member",
          x: 10,
          y: 20,
          body: "Initial markup",
          status: "open",
          resolved_at: null,
        },
      ],
      handoverSignatures: [],
    };
    db = createMockD1(state);
    repo = new CrmAndPortalRepository(db);
  });

  describe("assertProjectReadable & assertProjectOwnerOrg", () => {
    it("allows owner org for both readable and owner-org assertions", async () => {
      const access = await assertProjectReadable(db, ownerCtx, "prj_1");
      expect(access).toEqual({ org_id: "org_owner", isOwnerOrg: true });
      await expect(assertProjectOwnerOrg(db, ownerCtx, "prj_1")).resolves.toBeUndefined();
    });

    it("allows active partner org to read with isOwnerOrg=false, but blocks owner-org assertion", async () => {
      const access = await assertProjectReadable(db, activePartnerCtx, "prj_1");
      expect(access).toEqual({ org_id: "org_owner", isOwnerOrg: false });
      await expect(assertProjectOwnerOrg(db, activePartnerCtx, "prj_1")).rejects.toThrow(TenantSecurityError);
    });

    it("blocks revoked partner org from both readable and owner-org assertions", async () => {
      await expect(assertProjectReadable(db, revokedPartnerCtx, "prj_1")).rejects.toThrow(TenantSecurityError);
      await expect(assertProjectOwnerOrg(db, revokedPartnerCtx, "prj_1")).rejects.toThrow(TenantSecurityError);
    });

    it("blocks unrelated org from both readable and owner-org assertions", async () => {
      await expect(assertProjectReadable(db, unrelatedCtx, "prj_1")).rejects.toThrow(TenantSecurityError);
      await expect(assertProjectOwnerOrg(db, unrelatedCtx, "prj_1")).rejects.toThrow(TenantSecurityError);
    });
  });

  describe("CrmAndPortalRepository.createDrawingComment & updateDrawingComment", () => {
    it("blocks viewer role from creating or updating drawing comments", async () => {
      await expect(
        repo.createDrawingComment(ownerViewerCtx, "drw_1", { id: "cmt_new", body: "Viewer note" })
      ).rejects.toThrow(TenantSecurityError);
      expect(state.drawingComments).toHaveLength(1);

      await expect(
        repo.updateDrawingComment(ownerViewerCtx, "drw_1", "cmt_existing", { body: "Edited by viewer" })
      ).rejects.toThrow(TenantSecurityError);
      expect(state.drawingComments[0].body).toBe("Initial markup");
    });

    it("allows write-capable org member to create a drawing comment", async () => {
      await repo.createDrawingComment(ownerCtx, "drw_1", {
        id: "cmt_new",
        body: "Check beam clearance",
        x: 42,
        y: 84,
      });
      expect(state.drawingComments).toHaveLength(2);
      expect(state.drawingComments[1]).toMatchObject({
        id: "cmt_new",
        drawing_id: "drw_1",
        author_id: "u_owner_member",
        body: "Check beam clearance",
        status: "open",
      });
    });

    it("blocks non-author non-admin user from editing another user's comment", async () => {
      const otherMemberCtx = makeCtx({ userId: "u_other_member", email: "other@owner.in", role: "member", isAdmin: false });
      const updated = await repo.updateDrawingComment(otherMemberCtx, "drw_1", "cmt_existing", {
        body: "Hijacked edit",
      });
      expect(updated).toBe(false);
      expect(state.drawingComments[0].body).toBe("Initial markup");
    });

    it("allows the original author to edit their own comment", async () => {
      const updated = await repo.updateDrawingComment(ownerCtx, "drw_1", "cmt_existing", {
        body: "Updated by author",
        status: "in_progress",
      });
      expect(updated).toBe(true);
      expect(state.drawingComments[0]).toMatchObject({
        body: "Updated by author",
        status: "in_progress",
        resolved_at: null,
      });
    });

    it("allows an admin to edit another user's comment and resolve it", async () => {
      const updated = await repo.updateDrawingComment(ownerAdminCtx, "drw_1", "cmt_existing", {
        body: "Approved by admin",
        status: "resolved",
      });
      expect(updated).toBe(true);
      expect(state.drawingComments[0].body).toBe("Approved by admin");
      expect(state.drawingComments[0].status).toBe("resolved");
      expect(state.drawingComments[0].resolved_at).not.toBeNull();
    });
  });

  describe("CrmAndPortalRepository.createHandoverSignature", () => {
    it("allows owner org write role to record a handover signature", async () => {
      await repo.createHandoverSignature(ownerCtx, "prj_1", {
        id: "sig_1",
        signatureData: "data:image/png;base64,AAA",
      });
      expect(state.handoverSignatures).toEqual([
        {
          id: "sig_1",
          project_id: "prj_1",
          signature_data: "data:image/png;base64,AAA",
          signed_by: "u_owner_member",
        },
      ]);
    });

    it("blocks active partner org from recording handover signatures", async () => {
      await expect(
        repo.createHandoverSignature(activePartnerCtx, "prj_1", {
          id: "sig_partner",
          signatureData: "data:image/png;base64,BBB",
        })
      ).rejects.toThrow(TenantSecurityError);
      expect(state.handoverSignatures).toHaveLength(0);
    });

    it("blocks viewer role in owner org from recording handover signatures", async () => {
      await expect(
        repo.createHandoverSignature(ownerViewerCtx, "prj_1", {
          id: "sig_viewer",
          signatureData: "data:image/png;base64,CCC",
        })
      ).rejects.toThrow(TenantSecurityError);
      expect(state.handoverSignatures).toHaveLength(0);
    });
  });
});
