// @vitest-environment node
import { describe, expect, it } from "vitest";
import worker, { type Env } from "../workers/api/src/index";

function makeMockEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    STORAGE: {} as R2Bucket,
    JWT_SECRET: "test-jwt-secret",
    ...overrides,
  };
}

const mockCtx = {} as ExecutionContext;

describe("Cloudflare Workers router", () => {
  it("handles OPTIONS CORS preflight including X-Filename, X-Folder, and X-Project-Id", async () => {
    const req = new Request("https://api.example.com/api/projects", { method: "OPTIONS" });
    const res = await worker.fetch(req, makeMockEnv(), mockCtx);

    expect(res.status).toBe(200);
    const allowHeaders = res.headers.get("Access-Control-Allow-Headers") || "";
    expect(allowHeaders).toContain("X-Filename");
    expect(allowHeaders).toContain("X-Folder");
    expect(allowHeaders).toContain("X-Project-Id");
  });

  it("returns 200 healthy status on GET /api/health", async () => {
    const req = new Request("https://api.example.com/api/health", { method: "GET" });
    const res = await worker.fetch(req, makeMockEnv(), mockCtx);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { status?: string; runtime?: string };
    expect(body.status).toBe("healthy");
    expect(body.runtime).toBe("cloudflare-workers");
  });

  it("returns 401 on GET /api/projects without Authorization header", async () => {
    const req = new Request("https://api.example.com/api/projects", { method: "GET" });
    const res = await worker.fetch(req, makeMockEnv(), mockCtx);

    expect(res.status).toBe(401);
    const body = (await res.json()) as { ok?: boolean; error?: string };
    expect(body.ok).toBe(false);
  });

  it("returns 500 fail-closed on POST /api/webhooks/resend without RESEND_WEBHOOK_SECRET", async () => {
    const req = new Request("https://api.example.com/api/webhooks/resend", {
      method: "POST",
      body: JSON.stringify({ type: "email.sent" }),
    });
    const res = await worker.fetch(req, makeMockEnv({ RESEND_WEBHOOK_SECRET: undefined }), mockCtx);

    expect(res.status).toBe(500);
    const body = (await res.json()) as { ok?: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("RESEND_WEBHOOK_SECRET");
  });

  it("returns 500 fail-closed on POST /api/webhooks/razorpay without RAZORPAY_WEBHOOK_SECRET", async () => {
    const req = new Request("https://api.example.com/api/webhooks/razorpay", {
      method: "POST",
      body: JSON.stringify({ event: "payment_link.paid" }),
    });
    const res = await worker.fetch(req, makeMockEnv({ RAZORPAY_WEBHOOK_SECRET: undefined }), mockCtx);

    expect(res.status).toBe(500);
    const body = (await res.json()) as { ok?: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("RAZORPAY_WEBHOOK_SECRET");
  });
});
