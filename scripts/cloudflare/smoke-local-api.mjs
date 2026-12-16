// Only run against a disposable local Wrangler instance with local bindings.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const origin = "http://127.0.0.1:8871";
const id = randomUUID();
const credentials = { email: id + "@example.test", password: randomUUID() };
let token;
async function call(path, status, method = "GET", body, headers = {}, auth = true) {
  assert.ok(path.startsWith("/api/"));
  const response = await fetch(origin + path, {
    method, body, redirect: "error",
    headers: { "Content-Type": "application/json", ...headers,
      ...(auth && token ? { Authorization: "Bearer " + token } : {}) },
  });
  assert.equal(response.status, status, method + " " + path.split("?")[0] + " returned " + response.status);
  return response;
}
assert.equal((await (await call("/api/health", 200)).json()).runtime, "cloudflare-workers");
await call("/api/auth/register", 201, "POST", JSON.stringify({
  ...credentials, orgName: "Local smoke", orgSlug: "local-" + id,
}));
const login = await (await call("/api/auth/login", 200, "POST", JSON.stringify(credentials))).json();
assert.ok(login.token);
token = login.token;
await call("/api/auth/me", 200);
const bytes = Buffer.from("Local fixture " + id);
const upload = await (await call("/api/storage/upload", 200, "POST", bytes,
  { "Content-Type": "application/pdf", "X-Filename": "fixture.pdf" })).json();
assert.ok(upload.key && upload.url);
const { signedPath } = await (await call("/api/storage/signed-url", 200, "POST",
  JSON.stringify({ key: upload.key }))).json();
const read = await call(signedPath, 200, "GET", undefined, {}, false);
assert.deepEqual(Buffer.from(await read.arrayBuffer()), bytes);
await call(upload.url, 200, "DELETE");
await call(upload.url, 404);
await call("/api/auth/logout", 200, "POST", "{}");
await call("/api/auth/me", 401);
console.log("Local API passed registration, login, signed storage round trip, deletion and logout.");
