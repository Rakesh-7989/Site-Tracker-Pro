import { registerOrg } from "@/app/queries/orgRegisterQueries";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage, writeActiveOrgId } from "@/auth/activeOrgStore";
import { CF_AUTH_EVENT, cloudflareAuth, toAppAuthSession } from "@/lib/api/cloudflareClient";
import * as auth from "@/lib/supabase/supabase";

const fetchMock = vi.fn<typeof fetch>();
const user = { id: "u1", email: "anu@example.test" };
const organization = { id: "org1", slug: "south", name: "South" };
const credentials = { email: user.email, password: " test password " };
const registration = { ...credentials, orgName: organization.name, orgSlug: organization.slug };
const invitation = { ...credentials, token: "invite", name: "Anu" };

function reply(data: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(Response.json(data, { status }));
}

function expectPublicPost(path: string, body: unknown) {
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: expect.any(String),
  });
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(body);
}

beforeEach(() => {
  vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Worker auth session lifecycle", () => {
  it("registers the owner with an admin membership and announces the stored session", async () => {
    const dispatch = vi.spyOn(window, "dispatchEvent");
    reply({ ok: true, token: "session", user, organization }, 201);
    const result = await cloudflareAuth.register(registration);
    expectPublicPost("auth/register", registration);
    expect(result).toEqual({
      ok: true,
      session: {
        token: "session", user,
        organizations: [{ ...organization, plan: "basic", role: "admin", is_admin: true }],
      },
    });
    expect(cloudflareAuth.getToken()).toBe("session");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: CF_AUTH_EVENT, detail: { signedIn: true },
    }));
    expect(toAppAuthSession(user, result.session!.organizations)).toMatchObject({
      activeOrgId: "org1", user: { identityRole: "orgadmin" },
    });
  });

  it("keeps an account with no organization unscoped", async () => {
    reply({ ok: true, token: "session", user });
    const result = await cloudflareAuth.register(registration);
    expect(result.session?.organizations).toEqual([]);
    expect(toAppAuthSession(user, result.session!.organizations)).toMatchObject({
      activeOrgId: null, user: { name: "anu", isStaff: false },
    });
  });

  it("hydrates memberships and overrides from /me, ignoring malformed and unknown entries", async () => {
    const organizations = [{ ...organization, role: "architect", plan: "pro", is_admin: 0 }];
    reply({ ok: true, token: "session", user, organizations });
    const result = await cloudflareAuth.login(user.email, credentials.password);
    expect(result.session).toEqual({ token: "session", user, organizations });
    const payload = {
      ok: true, user, organizations,
      projectMemberships: [
        { role: "pm" },
        { project_id: "p1", project_name: "South", role: "former", project_type: "unknown" },
        { projectId: "p2", projectName: "West", role: "architect", projectType: "design" },
      ],
      capabilityOverrides: [
        { orgId: null, org_id: "other", role: "retired", capability: "dpr:approve", mode: "revoke", granted: 1 },
        { org_id: "org1", role: "pm", capability: "project:archive", granted: 1 },
        { capability: "unknown", granted: 1 },
      ],
    };
    reply(payload);
    const me = await cloudflareAuth.me();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/auth/me", { headers: { Authorization: "Bearer session" } });
    expect(me).toEqual(payload);
    const session = toAppAuthSession(me.user!, me.organizations!, "former-org", me);
    expect(session.activeOrgId).toBe("org1");
    expect(session.projectMemberships).toMatchObject([
      { projectId: "p1", projectName: "South", role: "site_engineer", projectType: "construction" },
      { projectId: "p2", projectName: "West", role: "architect", projectType: "design" },
    ]);
    expect(session.capabilityOverrides).toEqual([
      { role: "architect", capability: "dpr:approve", mode: "revoke", orgId: null },
      { role: "pm", capability: "project:archive", mode: "grant", orgId: "org1" },
    ]);
  });

  it("rejects anonymous session lookups and does not request logout without credentials", async () => {
    expect(await cloudflareAuth.me()).toEqual({ ok: false, error: "No active session" });
    cloudflareAuth.logout();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not attempt browser persistence in a non-browser environment", () => {
    vi.stubGlobal("localStorage", undefined);
    cloudflareAuth.setToken("session");
    expect(cloudflareAuth.getToken()).toBeNull();
    cloudflareAuth.clearToken();
  });

  it.each([
    ["register", () => cloudflareAuth.register(registration), "Registration failed"],
    ["login", () => auth.signInWithPassword(user.email, credentials.password), "Login failed"],
    ["me", () => cloudflareAuth.me(), "Session invalid"],
    ["magic link", () => auth.signInWithMagicLink(user.email), "Magic link request failed"],
    ["password recovery", () => auth.resetPassword(user.email), "Password reset request failed"],
  ] as const)("surfaces Worker and network errors for %s without replacing the session", async (_, request, fallback) => {
    cloudflareAuth.setToken("previous");
    reply({ ok: false, error: "blocked", token: "invalid" });
    expect(await request()).toEqual({ ok: false, error: "blocked" });
    reply({ ok: true, token: "invalid" }, 503);
    expect(await request()).toEqual({ ok: false, error: fallback });
    fetchMock.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce("disconnected");
    expect(await request()).toEqual({ ok: false, error: "offline" });
    expect(await request()).toEqual({ ok: false, error: "disconnected" });
    expect(cloudflareAuth.getToken()).toBe("previous");
  });

  it("requires an issued token for password authentication and registration", async () => {
    reply({ ok: true, user });
    reply({ ok: true, user });
    expect(await cloudflareAuth.register(registration)).toEqual({ ok: false, error: "Registration failed" });
    expect(await cloudflareAuth.login(user.email, credentials.password)).toEqual({ ok: false, error: "Login failed" });
    expect(cloudflareAuth.getToken()).toBeNull();
  });
});

describe("Cloudflare through the shared auth API", () => {
  it("uses Worker password login, trims only the address, and exposes only the public identity", async () => {
    reply({ ok: true, token: "session", user: { ...user, staff_areas: ["billing"] } });
    expect(await auth.signInWithPassword(` ${user.email} `, credentials.password)).toEqual({ ok: true, user });
    expectPublicPost("auth/login", credentials);
    expect(cloudflareAuth.getToken()).toBe("session");
  });

  it.each([
    ["auth/magic-link", auth.signInWithMagicLink],
    ["auth/reset-password", auth.resetPassword],
  ] as const)("posts a trimmed address to %s without the existing account's credentials", async (path, request) => {
    cloudflareAuth.setToken("session");
    writeActiveOrgId("org1");
    reply({ ok: true });
    expect(await request(` ${user.email} `)).toEqual({ ok: true });
    expectPublicPost(path, { email: user.email });
  });

  it("clears local authentication even when the logout endpoint is offline", async () => {
    cloudflareAuth.setToken("session");
    const dispatch = vi.spyOn(window, "dispatchEvent");
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await auth.signOut();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/auth/logout", {
      method: "POST", headers: { Authorization: "Bearer session" },
    });
    expect(cloudflareAuth.getToken()).toBeNull();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: CF_AUTH_EVENT, detail: { signedIn: false },
    }));
  });

  it("redeems staff invitations publicly and propagates expired invitation errors", async () => {
    reply({ ok: true, data: { email: user.email } });
    expect(await auth.redeemStaffInvite(invitation)).toEqual({ ok: true, email: user.email });
    expectPublicPost("actions/staffJoin/redeemStaffInvite", invitation);
    reply({ ok: false, error: "expired" }, 410);
    expect(await auth.redeemStaffInvite(invitation)).toEqual({ ok: false, error: "expired" });
  });

  it("requires a session to accept an organization invitation and returns the joined role", async () => {
    expect(await auth.acceptOrgInvitation("invite")).toEqual({ ok: false, error: "authentication required" });
    expect(fetchMock).not.toHaveBeenCalled();
    cloudflareAuth.setToken("session");
    const data = { orgId: "org2", role: "architect" };
    reply({ ok: true, data });
    expect(await auth.acceptOrgInvitation("invite")).toEqual({ ok: true, ...data });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/actions/orgInvite/acceptOrgInvitation", {
      method: "POST", headers: { Authorization: "Bearer session", "Content-Type": "application/json" },
      body: JSON.stringify({ token: "invite" }),
    });
  });

  it("keeps legacy Supabase calls disabled even when Cloudflare auth is available", async () => {
    expect(auth.isAuthAvailable()).toBe(true);
    expect(auth.isSupabaseEnabled()).toBe(false);
    expect(await auth.getClient()).toBeNull();
    expect(await auth.getCurrentUser()).toBeNull();
    const disabled = { ok: false, error: "backend-disabled" };
    expect(await auth.verifyEmailOtp(user.email, "123456")).toEqual(disabled);
    expect(await auth.updatePassword("new password")).toEqual(disabled);
    expect(await auth.createOrgInvitation(user.email, "client")).toEqual(disabled);
    expect(await auth.fetchPublicPlans()).toEqual({ ...disabled, plans: [] });
    expect(await auth.fetchOrgQuotaSnapshot("org1")).toEqual({ ...disabled, quotas: [] });
    expect(await auth.loadKey("tasks", [])).toEqual([]);
    await auth.saveKey("tasks", [{ id: "t1" }]);
    await expect(auth.migrateLocalToBackend()).rejects.toThrow("Supabase is not enabled.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks Worker health and treats non-success and network failures as offline", async () => {
    reply({ ok: true });
    reply({}, 502);
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect(await auth.probeConnection()).toEqual({ state: "live", detail: "cloudflare-workers" });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/health");
    const offline = { state: "offline", detail: "cloudflare health check failed" };
    expect(await auth.probeConnection()).toEqual(offline);
    expect(await auth.probeConnection()).toEqual(offline);
  });
});

describe("Cloudflare workspace signup", () => {
  const input = { ...credentials, firmName: "South", contactName: "Anu", consentVersion: "2026-06-06" };

  it("uses the Worker session instead of waiting for verification email", async () => {
    vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
    reply({ ok: true, token: "session", user, organization }, 201);
    expect(await registerOrg(input)).toEqual({ ok: true, orgId: organization.id, signedIn: true, emailSent: false });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      ...credentials, fullName: "Anu", orgName: "South", orgSlug: expect.stringMatching(/^workspace-/),
      consentVersion: input.consentVersion,
    });
    expectPublicPost("auth/register", body);
    expect(cloudflareAuth.getToken()).toBe("session");
  });

  it("handles a missing API route without treating SPA HTML as a session", async () => {
    vi.stubEnv("VITE_BACKEND_PROVIDER", "cloudflare");
    fetchMock.mockResolvedValueOnce(new Response("<html>", { headers: { "Content-Type": "text/html" } }));
    expect(await registerOrg(input)).toMatchObject({ ok: false, error: expect.stringContaining("unavailable") });
    expect(cloudflareAuth.getToken()).toBeNull();
  });
});
