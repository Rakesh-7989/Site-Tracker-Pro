import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudflareApi, cloudflareStorage } from "@/lib/api/cloudflareClient";

function createLocalStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function mockJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("cloudflareClient API & Storage", () => {
  const fetchMock = vi.fn<typeof fetch>();
  let storageMock: ReturnType<typeof createLocalStorageMock>;

  beforeEach(() => {
    storageMock = createLocalStorageMock();
    vi.stubGlobal("localStorage", storageMock);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("cloudflareApi.listProjects", () => {
    it("returns authentication required when no JWT is stored", async () => {
      const res = await cloudflareApi.listProjects("org_1");
      expect(res).toEqual({ ok: false, error: "authentication required" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends Bearer token and X-Org-Id and returns projects", async () => {
      storageMock.setItem("sitetrack_cf_token", "jwt_test_123");
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({ ok: true, projects: [{ id: "proj_1", name: "Tower A" }] }),
      );

      const res = await cloudflareApi.listProjects("org_42");
      expect(res).toEqual({
        ok: true,
        data: { ok: true, projects: [{ id: "proj_1", name: "Tower A" }] },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/projects");
      expect(init?.method).toBe("GET");
      expect(init?.headers).toEqual({
        Authorization: "Bearer jwt_test_123",
        "X-Org-Id": "org_42",
      });
    });
  });

  describe("cloudflareApi.submitSignupRequest", () => {
    it("works without a JWT and posts to /api/public/signup-requests", async () => {
      fetchMock.mockResolvedValueOnce(mockJsonResponse({ ok: true, id: "req_99" }));

      const payload = {
        firmName: "Apex Builders",
        contactName: "Ravi",
        email: "ravi@apex.in",
        plan: "pro",
      };
      const res = await cloudflareApi.submitSignupRequest(payload);

      expect(res).toEqual({ ok: true, data: { id: "req_99" } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/public/signup-requests");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({ "Content-Type": "application/json" });
      expect(JSON.parse(String(init?.body))).toEqual(payload);
    });

    it("returns error when signup request fails", async () => {
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({ ok: false, error: "rate limited" }, 429),
      );

      const res = await cloudflareApi.submitSignupRequest({
        firmName: "Apex Builders",
        contactName: "Ravi",
        email: "ravi@apex.in",
      });
      expect(res).toEqual({ ok: false, error: "rate limited" });
    });
  });

  describe("cloudflareApi.listTimeEntries", () => {
    it("requests /projects/:id/time-entries with auth and org headers", async () => {
      storageMock.setItem("sitetrack_cf_token", "jwt_time");
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({ ok: true, entries: [{ id: "te_1", hours: 4.5 }] }),
      );

      const res = await cloudflareApi.listTimeEntries("proj_7", "org_7");
      expect(res.ok).toBe(true);
      expect(res.data?.entries).toHaveLength(1);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/projects/proj_7/time-entries");
      expect(init?.method).toBe("GET");
      expect(init?.headers).toEqual({
        Authorization: "Bearer jwt_time",
        "X-Org-Id": "org_7",
      });
    });
  });

  describe("cloudflareApi.listDeliverables", () => {
    it("requests /projects/:id/deliverables with auth and org headers", async () => {
      storageMock.setItem("sitetrack_cf_token", "jwt_deliv");
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({ ok: true, deliverables: [{ id: "del_1", title: "BOQ Rev 2" }] }),
      );

      const res = await cloudflareApi.listDeliverables("proj_8", "org_8");
      expect(res.ok).toBe(true);
      expect(res.data?.deliverables).toHaveLength(1);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/projects/proj_8/deliverables");
      expect(init?.method).toBe("GET");
      expect(init?.headers).toEqual({
        Authorization: "Bearer jwt_deliv",
        "X-Org-Id": "org_8",
      });
    });
  });

  describe("cloudflareStorage.upload", () => {
    it("sends x-project-id and X-Org-Id headers along with file metadata", async () => {
      storageMock.setItem("sitetrack_cf_token", "jwt_upload");
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({
          ok: true,
          key: "drawings/plan.pdf",
          url: "/api/storage/files/drawings/plan.pdf",
        }),
      );

      const blob = new Blob(["%PDF-1.4"], { type: "application/pdf" });
      const res = await cloudflareStorage.upload(blob, "drawings", "plan.pdf", {
        projectId: "proj_99",
        orgId: "org_99",
      });

      expect(res).toEqual({
        ok: true,
        key: "drawings/plan.pdf",
        url: "/api/storage/files/drawings/plan.pdf",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("/api/storage/upload");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({
        "Content-Type": "application/pdf",
        "x-folder": "drawings",
        "x-filename": "plan.pdf",
        "x-project-id": "proj_99",
        "X-Org-Id": "org_99",
        Authorization: "Bearer jwt_upload",
      });
      expect(init?.body).toBe(blob);
    });
  });
});
