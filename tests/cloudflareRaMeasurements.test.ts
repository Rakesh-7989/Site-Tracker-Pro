import { setMbStatus } from "@/app/queries/siteOpsQueries";
import { describe, it, expect, vi, afterEach } from "vitest";
import { SiteOpsExtendedRepository } from "../workers/api/src/repositories/siteOpsExtendedRepository";
import { cloudflareApi } from "@/lib/api/cloudflareClient";
import { listUnlinkedMb, listMbForRa, sumMbForRa } from "@/app/queries/mbRaQueries";

const ctx = { userId: "u", email: "", orgId: "org", role: "admin", isAdmin: true, partnerOrgIds: [] };
const row = { id: "m", mb_no: "MB-1", qty: 3, amount: 12 };
const summary = { totalQty: 3, totalAmount: 12, rowCount: 1 };

function fixture(owner: boolean) {
  const prepare = vi.fn((sql: string) => ({
    bind: vi.fn(() => ({
      first: async () => sql.includes("sum(qty)") ? summary : owner ? { id: "p", project_id: "p" } : null,
      all: async () => ({ results: [row] }),
    })),
  }));
  const repo = new SiteOpsExtendedRepository({ prepare } as unknown as D1Database);
  return { repo, prepare };
}

describe("RA measurement reads", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("rejects foreign bills and projects before reading entries", async () => {
    const { repo, prepare } = fixture(false);
    await expect(repo.listUnlinkedMb(ctx, "p")).rejects.toThrow("Forbidden");
    await expect(repo.readRaMeasurements(ctx, "b", false)).rejects.toThrow("Forbidden");
    await expect(repo.readRaMeasurements(ctx, "b", true)).rejects.toThrow("Forbidden");
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(prepare.mock.results[1].value.bind).toHaveBeenCalledWith("b", "org");
  });

  it("filters before limiting and scopes linked rows and totals to the bill project", async () => {
    const { repo, prepare } = fixture(true);
    expect(await repo.listUnlinkedMb(ctx, "p")).toEqual([row]);
    expect(prepare.mock.calls[1][0]).toMatch(/project_id = \? AND ra_bill_id IS NULL AND status = 'verified' AND amount IS NOT NULL\s+ORDER BY .* LIMIT 200/);
    expect(await repo.readRaMeasurements(ctx, "b", false)).toEqual({ entries: [row] });
    expect(await repo.readRaMeasurements(ctx, "b", true)).toEqual({ summary });
    for (const i of [3, 5]) {
      expect(prepare.mock.calls[i][0]).toContain("project_id = ? AND ra_bill_id = ?");
      expect(prepare.mock.results[i].value.bind).toHaveBeenCalledWith("p", "b");
    }
  });

  it("maps D1 rows and reports errors instead of zero totals with a null Supabase client", async () => {
    vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
    vi.spyOn(cloudflareApi, "listUnlinkedMb").mockResolvedValue({ ok: true, data: { entries: [row] } });
    vi.spyOn(cloudflareApi, "listMbForRa").mockResolvedValue({ ok: true, data: { entries: [row] } });
    vi.spyOn(cloudflareApi, "sumMbForRa").mockResolvedValueOnce({ ok: true, data: { summary } })
      .mockResolvedValueOnce({ ok: false, error: "Forbidden" });
    for (const r of [await listUnlinkedMb(null, "p"), await listMbForRa(null, "b")]) {
      expect(r).toMatchObject({ ok: true, data: [{ mbNo: "MB-1", amount: 12 }] });
    }
    expect(await sumMbForRa(null, "b")).toEqual({ ok: true, data: summary });
    expect(await sumMbForRa(null, "b")).toEqual({ ok: false, error: "Forbidden" });
  });
});

describe("RA measurement verification", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  function verificationDb(assignment: string | null, changes = 1) {
    const prepare = vi.fn((sql: string) => ({
      bind: vi.fn(() => ({
        first: async () => sql.includes("project_members") ? assignment && { role: assignment } : { id: "p" },
        run: async () => ({ meta: { changes } }),
      })),
    }));
    return { prepare, repo: new SiteOpsExtendedRepository({ prepare } as unknown as D1Database) };
  }

  it("records verifier and timestamp only on unlinked recorded rows in the assigned project", async () => {
    const { repo, prepare } = verificationDb("pm");
    expect(await repo.verifyMeasurement({ ...ctx, isAdmin: false, role: "member" }, "p", "m")).toBe(true);
    expect(prepare.mock.calls[1][0]).toContain("removed_at IS NULL");
    expect(prepare.mock.calls[2][0]).toContain("verified_by = ?, verified_at = datetime('now')");
    expect(prepare.mock.calls[2][0]).toContain("status = 'recorded' AND ra_bill_id IS NULL");
    expect(prepare.mock.results[2].value.bind).toHaveBeenCalledWith("u", "m", "p");
  });

  it("denies foreign projects, non-management, read-only and removed assignments", async () => {
    await expect(fixture(false).repo.verifyMeasurement(ctx, "p", "m")).rejects.toThrow("Forbidden");
    for (const [role, assignment] of [["member", "site_engineer"], ["viewer", "pm"], ["pm", null]] as const) {
      const { repo, prepare } = verificationDb(assignment);
      await expect(repo.verifyMeasurement({ ...ctx, role, isAdmin: false }, "p", "m")).rejects.toThrow("Forbidden");
      expect(prepare.mock.calls.some(([sql]) => sql.includes("UPDATE"))).toBe(false);
    }
  });

  it("reports no change for a stale verification", async () => {
    expect(await verificationDb(null, 0).repo.verifyMeasurement(ctx, "p", "m")).toBe(false);
  });

  it("never sends billed status and only submits verification with a project", async () => {
    vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
    const verify = vi.spyOn(cloudflareApi, "verifyMeasurement").mockResolvedValue({ ok: true, data: { updated: true } });
    expect((await setMbStatus(null, "m", "billed", "p")).ok).toBe(false);
    expect((await setMbStatus(null, "m", "verified")).ok).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect((await setMbStatus(null, "m", "verified", "p")).ok).toBe(true);
    expect(verify).toHaveBeenCalledWith("p", "m");
  });
});
