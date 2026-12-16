// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
} from "../workers/api/src/services/authService";
import { verifyRazorpaySignature } from "../workers/api/src/services/paymentService";
import {
  isAllowedUploadFile,
  buildTenantStorageKey,
  signStorageUrlToken,
  verifyStorageUrlToken,
} from "../workers/api/src/middleware/storageAuth";

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("Cloudflare Workers authService", () => {
  it("hashes and verifies matching passwords, rejects wrong or malformed hashes", async () => {
    const hash = await hashPassword("S3cur3P@ssw0rd!");
    expect(hash).toContain(":");

    expect(await verifyPassword("S3cur3P@ssw0rd!", hash)).toBe(true);
    expect(await verifyPassword("WrongPassword", hash)).toBe(false);
    expect(await verifyPassword("S3cur3P@ssw0rd!", "malformed-hash")).toBe(false);
  });

  it("signs and verifies valid JWTs, rejects wrong secret, tampered, expired, or malformed tokens", async () => {
    const secret = "super-secret-jwt-key-123";
    const token = await signJwt(
      { sub: "usr_123", email: "user@example.com", org_id: "org_456", role: "admin" },
      secret,
      3600
    );

    const claims = await verifyJwt(token, secret);
    expect(claims).not.toBeNull();
    expect(claims?.sub).toBe("usr_123");
    expect(claims?.org_id).toBe("org_456");
    expect(claims?.role).toBe("admin");

    expect(await verifyJwt(token, "wrong-secret")).toBeNull();

    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.tamperedsig`;
    expect(await verifyJwt(tampered, secret)).toBeNull();

    const expiredToken = await signJwt({ sub: "usr_123" }, secret, -10);
    expect(await verifyJwt(expiredToken, secret)).toBeNull();

    expect(await verifyJwt("not.a.valid.jwt.token", secret)).toBeNull();
  });
});

describe("Cloudflare Workers paymentService", () => {
  it("verifies valid Razorpay HMAC-SHA256 webhook signatures and rejects tampered payloads/signatures", async () => {
    const secret = "rzp_webhook_secret_test";
    const rawBody = JSON.stringify({ event: "payment_link.paid", payload: { id: "plink_123" } });
    const validSig = await hmacSha256Hex(secret, rawBody);

    expect(
      await verifyRazorpaySignature({ rawBody, signature: validSig, secret })
    ).toBe(true);

    expect(
      await verifyRazorpaySignature({
        rawBody: rawBody.replace("plink_123", "plink_999"),
        signature: validSig,
        secret,
      })
    ).toBe(false);

    const tamperedSig =
      (validSig[0] === "a" ? "b" : "a") + validSig.slice(1);
    expect(
      await verifyRazorpaySignature({ rawBody, signature: tamperedSig, secret })
    ).toBe(false);

    expect(
      await verifyRazorpaySignature({ rawBody, signature: validSig, secret: "wrong-secret" })
    ).toBe(false);

    expect(
      await verifyRazorpaySignature({ rawBody: "", signature: validSig, secret })
    ).toBe(false);
  });
});

describe("Cloudflare Workers storageAuth", () => {
  it("allows .pdf and .png uploads and blocks .html, .svg, and .js", () => {
    expect(isAllowedUploadFile("blueprint.pdf", "application/pdf")).toBe(true);
    expect(isAllowedUploadFile("site-photo.png", "image/png")).toBe(true);

    expect(isAllowedUploadFile("payload.html", "text/html")).toBe(false);
    expect(isAllowedUploadFile("vector.svg", "image/svg+xml")).toBe(false);
    expect(isAllowedUploadFile("script.js", "application/javascript")).toBe(false);
    expect(isAllowedUploadFile("sneaky.pdf", "text/html; charset=utf-8")).toBe(false);
    expect(isAllowedUploadFile("sneaky.svg", "application/octet-stream")).toBe(false);
  });

  it("builds tenant-scoped storage keys and sanitizes segments", () => {
    const projectKey = buildTenantStorageKey({
      orgId: "org_123",
      projectId: "prj_456",
      folder: "drawings",
      filename: "floor plan.pdf",
    });
    expect(projectKey).toMatch(/^orgs\/org_123\/projects\/prj_456\/drawings\/[0-9a-f-]+_floor_plan\.pdf$/);

    const generalKey = buildTenantStorageKey({
      orgId: "org_123",
      filename: "../evil..name.png",
    });
    expect(generalKey).toMatch(/^orgs\/org_123\/general\/uploads\/[0-9a-f-]+__/);
    expect(generalKey).not.toContain("..");
  });

  it("signs and verifies storage URL tokens and rejects expired or tampered tokens", async () => {
    const secret = "storage-signing-secret";
    const key = "orgs/org_123/projects/prj_456/drawings/uuid_plan.pdf";
    const orgId = "org_123";
    const futureExp = Math.floor(Date.now() / 1000) + 300;

    const sig = await signStorageUrlToken(secret, key, orgId, futureExp);
    expect(await verifyStorageUrlToken(secret, key, orgId, String(futureExp), sig)).toBe(true);

    // Tampered signature
    const badSig = (sig[0] === "0" ? "1" : "0") + sig.slice(1);
    expect(await verifyStorageUrlToken(secret, key, orgId, String(futureExp), badSig)).toBe(false);

    // Tampered key or orgId
    expect(await verifyStorageUrlToken(secret, `${key}.bak`, orgId, String(futureExp), sig)).toBe(false);
    expect(await verifyStorageUrlToken(secret, key, "org_other", String(futureExp), sig)).toBe(false);

    // Expired token
    const pastExp = Math.floor(Date.now() / 1000) - 60;
    const expiredSig = await signStorageUrlToken(secret, key, orgId, pastExp);
    expect(await verifyStorageUrlToken(secret, key, orgId, String(pastExp), expiredSig)).toBe(false);
  });
});
