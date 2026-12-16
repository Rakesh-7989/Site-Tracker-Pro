// @vitest-environment node
import { expect, it, vi } from "vitest";
import frontend from "../workers/frontend/index.mjs";
import { createWorkerHarness } from "./helpers/workerHarness";

it("routes health and login through the API without falling back to the app shell", async () => {
  const h = createWorkerHarness();
  const assets = vi.fn();
  const env = { ASSETS: { fetch: assets }, API: { fetch: async req => {
    const url = new URL(req.url);
    return (await h.request(req.method, url.pathname + url.search, await req.text() || undefined, {user:null})).response;
  } } };
  try {
    const health = await frontend.fetch(new Request("https://example.org/api/health"), env);
    expect(await health.json()).toMatchObject({ status: "healthy", runtime: "cloudflare-workers" });
    const login = await frontend.fetch(new Request("https://example.org/api/auth/login", {
      method: "POST", body: JSON.stringify({email:"missing@example.org",password:"sample"}),
    }), env);
    expect(login.status).toBe(401);
    expect(await login.json()).toMatchObject({ok:false});
    expect(assets).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it("keeps API errors separate from navigation and preserves asset headers", async () => {
  const env = { ASSETS: { fetch: vi.fn(async () => new Response(null, {headers: {etag:"abc"}})) } };
  const response = await frontend.fetch(new Request("https://example.org/api"), env);
  expect(response.status).toBe(503);
  expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  const asset = await frontend.fetch(new Request("https://example.org/api-docs/index.js"), env);
  expect(asset.headers.get("content-type")).toContain("javascript");
  expect(asset.headers.get("etag")).toBe("abc");
});

it("uses Workers SPA fallback without a recursive index.html rewrite", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  expect(config.assets.not_found_handling).toBe("single-page-application");
  // Preview must not inherit the production API binding.
  expect(config.previews).toEqual({});
  if (existsSync("public/_redirects")) {
    expect(readFileSync("public/_redirects", "utf8"))
      .not.toMatch(/^\s*\/\*\s+\/index(?:\.html)?\s+200\b/m);
  }
});
