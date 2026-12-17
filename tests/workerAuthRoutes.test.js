// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerHarness } from "./helpers/workerHarness";

describe("Worker sign-in and recovery with local D1 and KV", () => {
  let h;
  const email = "admin@example.com";
  const post = (path, body) => h.request("POST", "/auth/" + path, body, { user: null });
  const me = token => h.request("GET", "/auth/me", undefined, { user: null, token });
  const link = send => new URL(send.mock.calls[0][0].html.match(/href="([^"]+)"/)[1]);
  beforeEach(() => { h = createWorkerHarness(); });
  afterEach(() => h.close());

  it.each(["register", "login", "magic-link", "verify-magic-link", "reset-password"])(
    "rejects missing fields and malformed JSON on %s", async path => {
      for (const body of [{}, "{"]) {
        expect(await post(path, body)).toMatchObject({ status: 400, body: { ok: false } });
      }
    },
  );

  it("registers an organization and revokes a subsequent password session", async () => {
    const credentials = { email: "New@example.com", password: "Local password!" };
    const created = await post("register", { ...credentials, orgName: "Builders", orgSlug: "builders" });
    expect(created.status, JSON.stringify(created.body.error)).toBe(201);
    expect((await me()).status).toBe(401);
    expect((await post("login", { ...credentials, password: "wrong" })).status).toBe(401);
    const login = await post("login", credentials);
    expect(login.body.user).toMatchObject({ id: created.body.user.id, email: "new@example.com" });
    const { token } = login.body;
    expect((await me(token)).body.user.id).toBe(created.body.user.id);
    expect((await h.request("POST", "/auth/logout", {}, { token })).status).toBe(200);
    expect((await me(token)).status).toBe(401);
  });

  it("queues a one-use link for a known account only", async () => {
    const send = vi.fn();
    h.env.NOTIFICATION_QUEUE = { send };
    const unknown = await post("magic-link", { email: "absent@example.com" });
    expect(send).not.toHaveBeenCalled();
    const known = await post("magic-link", { email, redirectTo: "https://example.org" });
    expect(known.body).toEqual(unknown.body);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: email, type: "transactional_email" }));
    expect(link(send).hostname).toBe("sitetrackpro.in");
    const payload = { token: link(send).searchParams.get("magic_token") };
    expect((await post("verify-magic-link", payload)).body.user.id).toBe("admin");
    expect((await post("verify-magic-link", payload)).status).toBe(401);
  });

  it("keeps the reset link valid until a suitable password is supplied", async () => {
    const send = vi.fn();
    h.env.EMAIL = { send };
    expect((await post("reset-password", { email })).status).toBe(200);
    const token = link(send).searchParams.get("token");
    const newPassword = "Changed password!";
    expect((await post("reset-password", { token, newPassword: "short" })).status).toBe(400);
    expect((await post("reset-password", { token, newPassword })).status).toBe(200);
    expect((await post("reset-password", { token, newPassword })).status).toBe(401);
    expect((await post("login", { email, password: newPassword })).body.user.id).toBe("admin");
  });
});
