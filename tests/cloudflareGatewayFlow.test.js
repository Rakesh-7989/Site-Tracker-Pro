// @vitest-environment node
import { expect, it, vi } from "vitest";
import frontend from "../workers/frontend/index.mjs";
import { hashPassword } from "../workers/api/src/services/authService";
import { createWorkerHarness } from "./helpers/workerHarness";

const origin = "https://app.example.org/api";
const credentials = { email: "admin@example.com", password: "Local password!" };

function login(env) {
  return frontend.fetch(new Request(origin + "/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  }), env);
}

it("forwards password login and enforces tenant boundaries through the frontend Worker", async () => {
  const api = createWorkerHarness();
  const env = { API: { fetch: api.fetch }, ASSETS: { fetch: vi.fn() } };
  try {
    api.sql.prepare("UPDATE users SET password_hash = ? WHERE id = 'admin'")
      .run(await hashPassword(credentials.password));
    const session = await login(env);
    expect(session.status).toBe(200);
    const { token } = await session.json();
    expect(token).toBeTruthy();
    const request = (path, headers = {}, method = "GET") => frontend.fetch(new Request(origin + path, {
      method, headers: { Authorization: "Bearer " + token, ...headers },
    }), env);

    const list = await request("/projects");
    expect(list.status).toBe(200);
    expect((await list.json()).projects.map(project => project.id)).toEqual(["p"]);
    expect((await request("/projects/q")).status).toBe(404);
    expect((await request("/projects?org_id=x")).status).toBe(403);
    expect((await request("/projects", { "X-Org-Id": "x" })).status).toBe(403);
    expect((await request("/auth/logout", {}, "POST")).status).toBe(200);
    expect((await request("/projects")).status).toBe(401);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  } finally {
    api.close();
  }
});

it("rejects login without an API binding and never sends credentials to assets", async () => {
  const env = { ASSETS: { fetch: vi.fn() } };
  const response = await login(env);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false });
  expect(env.ASSETS.fetch).not.toHaveBeenCalled();
});
