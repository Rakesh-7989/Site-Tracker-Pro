// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { TenantSecurityError, type SecurityContext } from "../workers/api/src/middleware/tenant";
import { SiteOpsExtendedRepository } from "../workers/api/src/repositories/siteOpsExtendedRepository";

interface MockState {
  projects: Array<{ id: string; org_id: string; name: string }>;
  partnerOrgs: Array<{ id: string; project_id: string; org_id: string; status: string }>;
  materialRequests: Array<{
    id: string;
    project_id: string;
    item: string;
    unit: string | null;
    qty: number;
    need_date: string | null;
    reason: string | null;
    requested_by: string;
    notes: string | null;
  }>;
  safety: Array<{
    id: string;
    project_id: string;
    incident_date: string;
    severity: string;
    category: string | null;
    description: string;
    location: string | null;
    reported_by: string;
    action_taken: string | null;
  }>;
  inspections: Array<{
    id: string;
    project_id: string;
    type: string;
    scheduled_date: string | null;
    inspector_name: string | null;
    inspector_id: string;
    scope: string | null;
    result: string;
    observations: string | null;
  }>;
  punch: Array<{
    id: string;
    project_id: string;
    unit_id: string | null;
    location: string;
    trade: string | null;
    defect: string;
    severity: string;
    reported_by: string;
    assigned_to: string | null;
    due_date: string | null;
  }>;
  measurementBook: Array<{
    id: string;
    project_id: string;
    mb_no: string;
    page_no: number | null;
    boq_item_id: string | null;
    description: string;
    location: string | null;
    block_id: string | null;
    floor_id: string | null;
    unit: string | null;
    length: number | null;
    breadth: number | null;
    depth: number | null;
    qty: number;
    rate: number | null;
    amount: number | null;
    measured_by: string;
    status: string;
    notes: string | null;
  }>;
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
          const isPartner = state.partnerOrgs.some(
            (po) => po.project_id === projectId && po.org_id === ctxOrg3 && po.status === "active"
          );
          if (project.org_id !== ctxOrg2 && !isPartner) return null;
          return { org_id: project.org_id, is_owner: project.org_id === ctxOrg1 ? 1 : 0 };
        }
        return null;
      };

      const executeAll = (): unknown[] => {
        const projectId = args[0] as string;
        if (q.startsWith("SELECT * FROM material_requests WHERE project_id = ?")) {
          return state.materialRequests.filter((r) => r.project_id === projectId);
        }
        if (q.startsWith("SELECT * FROM safety WHERE project_id = ?")) {
          return state.safety.filter((r) => r.project_id === projectId);
        }
        if (q.startsWith("SELECT * FROM inspections WHERE project_id = ?")) {
          return state.inspections.filter((r) => r.project_id === projectId);
        }
        if (q.startsWith("SELECT * FROM punch WHERE project_id = ?")) {
          return state.punch.filter((r) => r.project_id === projectId);
        }
        if (q.startsWith("SELECT * FROM measurement_book WHERE project_id = ?")) {
          return state.measurementBook.filter((r) => r.project_id === projectId);
        }
        return [];
      };

      const executeRun = (): number => {
        if (q.startsWith("INSERT INTO material_requests")) {
          const [id, project_id, item, unit, qty, need_date, reason, requested_by, notes] = args as [
            string,
            string,
            string,
            string | null,
            number,
            string | null,
            string | null,
            string,
            string | null,
          ];
          state.materialRequests.push({ id, project_id, item, unit, qty, need_date, reason, requested_by, notes });
          return 1;
        }
        if (q.startsWith("INSERT INTO safety")) {
          const [id, project_id, incident_date, severity, category, description, location, reported_by, action_taken] =
            args as [string, string, string | null, string, string | null, string, string | null, string, string | null];
          state.safety.push({
            id,
            project_id,
            incident_date: incident_date ?? "2026-12-08",
            severity,
            category,
            description,
            location,
            reported_by,
            action_taken,
          });
          return 1;
        }
        if (q.startsWith("INSERT INTO inspections")) {
          const [id, project_id, type, scheduled_date, inspector_name, inspector_id, scope, observations] = args as [
            string,
            string,
            string,
            string | null,
            string | null,
            string,
            string | null,
            string | null,
          ];
          state.inspections.push({
            id,
            project_id,
            type,
            scheduled_date,
            inspector_name,
            inspector_id,
            scope,
            result: "pending",
            observations,
          });
          return 1;
        }
        if (q.startsWith("INSERT INTO punch")) {
          const [id, project_id, unit_id, location, trade, defect, severity, reported_by, assigned_to, due_date] =
            args as [
              string,
              string,
              string | null,
              string,
              string | null,
              string,
              string,
              string,
              string | null,
              string | null,
            ];
          state.punch.push({
            id,
            project_id,
            unit_id,
            location,
            trade,
            defect,
            severity,
            reported_by,
            assigned_to,
            due_date,
          });
          return 1;
        }
        if (q.startsWith("INSERT INTO measurement_book")) {
          const [
            id,
            project_id,
            mb_no,
            page_no,
            boq_item_id,
            description,
            location,
            block_id,
            floor_id,
            unit,
            length,
            breadth,
            depth,
            qty,
            rate,
            amount,
            measured_by,
            notes,
          ] = args as [
            string,
            string,
            string,
            number | null,
            string | null,
            string,
            string | null,
            string | null,
            string | null,
            string | null,
            number | null,
            number | null,
            number | null,
            number,
            number | null,
            number | null,
            string,
            string | null,
          ];
          state.measurementBook.push({
            id,
            project_id,
            mb_no,
            page_no,
            boq_item_id,
            description,
            location,
            block_id,
            floor_id,
            unit,
            length,
            breadth,
            depth,
            qty,
            rate,
            amount,
            measured_by,
            status: "recorded",
            notes,
          });
          return 1;
        }
        return 0;
      };

      const statement = {
        bind(...params: unknown[]) {
          args = params;
          return statement;
        },
        async first<T = unknown>() {
          return executeFirst() as T | null;
        },
        async all<T = unknown>() {
          return { results: executeAll() as T[], success: true, meta: {} };
        },
        async run() {
          const changes = executeRun();
          return { success: true, meta: { changes } };
        },
      };

      return statement as unknown as D1PreparedStatement;
    },
    async batch() {
      return [];
    },
    async exec() {
      return { count: 0, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

describe("SiteOpsExtendedRepository — Tenant & Cross-Org Partner Security", () => {
  let state: MockState;
  let db: D1Database;
  let repo: SiteOpsExtendedRepository;

  const ownerCtx: SecurityContext = {
    userId: "user-owner",
    email: "owner@acme.in",
    orgId: "org-owner",
    role: "admin",
    isAdmin: true,
    partnerOrgIds: [],
  };

  const partnerCtx: SecurityContext = {
    userId: "user-partner",
    email: "partner@consult.in",
    orgId: "org-partner",
    role: "viewer",
    isAdmin: false,
    partnerOrgIds: ["org-owner"],
  };

  const unrelatedCtx: SecurityContext = {
    userId: "user-other",
    email: "stranger@other.in",
    orgId: "org-unrelated",
    role: "admin",
    isAdmin: true,
    partnerOrgIds: [],
  };

  beforeEach(() => {
    state = {
      projects: [{ id: "proj-1", org_id: "org-owner", name: "Tower A" }],
      partnerOrgs: [{ id: "ppo-1", project_id: "proj-1", org_id: "org-partner", status: "active" }],
      materialRequests: [],
      safety: [],
      inspections: [],
      punch: [],
      measurementBook: [],
    };
    db = createMockD1(state);
    repo = new SiteOpsExtendedRepository(db);
  });

  describe("Owner org CRUD", () => {
    it("creates and lists material requests", async () => {
      await repo.createMaterialRequest(ownerCtx, "proj-1", {
        id: "mr-1",
        item: "OPC 53 Cement",
        unit: "bags",
        qty: 250,
        needDate: "2026-12-15",
        reason: "Slab pour",
        notes: "Deliver to Gate 2",
      });

      const rows = await repo.listMaterialRequests(ownerCtx, "proj-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: "mr-1",
        project_id: "proj-1",
        item: "OPC 53 Cement",
        unit: "bags",
        qty: 250,
        requested_by: "user-owner",
      });
    });

    it("creates and lists safety incidents", async () => {
      await repo.createSafetyIncident(ownerCtx, "proj-1", {
        id: "saf-1",
        description: "Missing guardrail on Level 4",
        severity: "near_miss",
        category: "fall_hazard",
        location: "Block A - L4",
        actionTaken: "Installed temporary barrier",
        incidentDate: "2026-12-07",
      });

      const rows = await repo.listSafetyIncidents(ownerCtx, "proj-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: "saf-1",
        severity: "near_miss",
        description: "Missing guardrail on Level 4",
        reported_by: "user-owner",
      });
    });

    it("creates and lists inspections with default pending result", async () => {
      await repo.createInspection(ownerCtx, "proj-1", {
        id: "insp-1",
        type: "reinforcement",
        scope: "L3 Columns",
        scheduledDate: "2026-12-10",
        inspectorName: "R. Sharma",
        observations: "Verify stirrup spacing",
      });

      const rows = await repo.listInspections(ownerCtx, "proj-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: "insp-1",
        type: "reinforcement",
        result: "pending",
        inspector_id: "user-owner",
      });
    });

    it("creates and lists punch items with default medium severity", async () => {
      await repo.createPunchItem(ownerCtx, "proj-1", {
        id: "pun-1",
        location: "Flat 302 Kitchen",
        defect: "Tile lippage near sink",
        trade: "finishing",
        assignedTo: "contractor-1",
        dueDate: "2026-12-20",
      });

      const rows = await repo.listPunchItems(ownerCtx, "proj-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: "pun-1",
        location: "Flat 302 Kitchen",
        defect: "Tile lippage near sink",
        severity: "medium",
        reported_by: "user-owner",
      });
    });

    it("creates and lists measurement book entries and computes rounded amount", async () => {
      await repo.createMeasurementBookEntry(ownerCtx, "proj-1", {
        id: "mb-1",
        mbNo: "MB-01",
        pageNo: 12,
        description: "PCC 1:4:8 footing bed",
        unit: "cum",
        length: 10,
        breadth: 2,
        depth: 0.15,
        qty: 3.333,
        rate: 4500.5,
      });

      await repo.createMeasurementBookEntry(ownerCtx, "proj-1", {
        id: "mb-2",
        mbNo: "MB-01",
        description: "Brickwork unrated check",
        qty: 5,
      });

      const rows = await repo.listMeasurementBook(ownerCtx, "proj-1");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        id: "mb-1",
        mb_no: "MB-01",
        qty: 3.333,
        rate: 4500.5,
        amount: 15000.17,
        status: "recorded",
        measured_by: "user-owner",
      });
      expect(rows[1]).toMatchObject({
        id: "mb-2",
        rate: null,
        amount: null,
      });
    });
  });

  describe("Partner org read-only access", () => {
    beforeEach(async () => {
      await repo.createMaterialRequest(ownerCtx, "proj-1", { id: "mr-1", item: "TMT 16mm", qty: 10 });
      await repo.createSafetyIncident(ownerCtx, "proj-1", {
        id: "saf-1",
        description: "Helmet missing",
        severity: "minor",
      });
      await repo.createInspection(ownerCtx, "proj-1", { id: "insp-1", type: "concrete" });
      await repo.createPunchItem(ownerCtx, "proj-1", { id: "pun-1", location: "Lobby", defect: "Paint drip" });
      await repo.createMeasurementBookEntry(ownerCtx, "proj-1", {
        id: "mb-1",
        mbNo: "MB-02",
        description: "Excavation",
        qty: 12,
        rate: 250,
      });
    });

    it("allows active partner org to read all extended site ops resources", async () => {
      expect(await repo.listMaterialRequests(partnerCtx, "proj-1")).toHaveLength(1);
      expect(await repo.listSafetyIncidents(partnerCtx, "proj-1")).toHaveLength(1);
      expect(await repo.listInspections(partnerCtx, "proj-1")).toHaveLength(1);
      expect(await repo.listPunchItems(partnerCtx, "proj-1")).toHaveLength(1);
      expect(await repo.listMeasurementBook(partnerCtx, "proj-1")).toHaveLength(1);
    });

    it("blocks partner org from mutating any extended site ops resource", async () => {
      await expect(
        repo.createMaterialRequest(partnerCtx, "proj-1", { id: "mr-x", item: "Sand", qty: 5 })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createSafetyIncident(partnerCtx, "proj-1", {
          id: "saf-x",
          description: "Unauthorized report",
          severity: "minor",
        })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createInspection(partnerCtx, "proj-1", { id: "insp-x", type: "plumbing" })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createPunchItem(partnerCtx, "proj-1", { id: "pun-x", location: "Roof", defect: "Crack" })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createMeasurementBookEntry(partnerCtx, "proj-1", {
          id: "mb-x",
          mbNo: "MB-99",
          description: "Unauthorized entry",
          qty: 1,
        })
      ).rejects.toThrow(TenantSecurityError);
    });

    it("blocks revoked/inactive partner org from reading", async () => {
      state.partnerOrgs[0].status = "revoked";
      await expect(repo.listMaterialRequests(partnerCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listSafetyIncidents(partnerCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listInspections(partnerCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listPunchItems(partnerCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listMeasurementBook(partnerCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
    });
  });

  describe("Unrelated org isolation", () => {
    it("blocks unrelated org from reading any extended site ops resource", async () => {
      await expect(repo.listMaterialRequests(unrelatedCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listSafetyIncidents(unrelatedCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listInspections(unrelatedCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listPunchItems(unrelatedCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
      await expect(repo.listMeasurementBook(unrelatedCtx, "proj-1")).rejects.toThrow(TenantSecurityError);
    });

    it("blocks unrelated org from creating any extended site ops resource", async () => {
      await expect(
        repo.createMaterialRequest(unrelatedCtx, "proj-1", { id: "mr-u", item: "Bricks", qty: 100 })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createSafetyIncident(unrelatedCtx, "proj-1", {
          id: "saf-u",
          description: "Cross-tenant probe",
          severity: "near_miss",
        })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createInspection(unrelatedCtx, "proj-1", { id: "insp-u", type: "electrical" })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createPunchItem(unrelatedCtx, "proj-1", { id: "pun-u", location: "Gate", defect: "Rust" })
      ).rejects.toThrow(TenantSecurityError);

      await expect(
        repo.createMeasurementBookEntry(unrelatedCtx, "proj-1", {
          id: "mb-u",
          mbNo: "MB-00",
          description: "Cross-tenant MB",
          qty: 2,
        })
      ).rejects.toThrow(TenantSecurityError);
    });
  });
});
