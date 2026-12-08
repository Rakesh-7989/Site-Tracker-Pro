/**
 * SiteTrack Pro — Tenant-Scoped R2 Storage Key & Access Guard
 *
 * Ensures every R2 object key is scoped under `orgs/<orgId>/...` and verifies
 * org/project ownership on read and delete so authenticated callers can never
 * read or delete another tenant's files.
 */

import { TenantSecurityError, type SecurityContext } from "./tenant";
import { assertProjectOwnerOrg, assertProjectReadable } from "../repositories/projectAccess";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  "pdf", "dwg", "dxf", "png", "jpg", "jpeg", "webp", "gif",
  "doc", "docx", "xls", "xlsx", "csv", "txt",
  "mp3", "wav", "ogg", "webm", "m4a", "mp4",
]);

const BLOCKED_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/x-msdownload",
]);

export function isAllowedUploadFile(filename: string, contentType: string): boolean {
  const baseCt = contentType.split(";")[0].trim().toLowerCase();
  if (BLOCKED_CONTENT_TYPES.has(baseCt)) return false;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = filename.slice(dot + 1).toLowerCase();
  return ALLOWED_UPLOAD_EXTENSIONS.has(ext);
}

export async function signStorageUrlToken(
  secret: string,
  key: string,
  orgId: string,
  expUnixSec: number
): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${key}:${orgId}:${expUnixSec}`));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyStorageUrlToken(
  secret: string,
  key: string,
  orgId: string,
  expStr: string,
  sigHex: string
): Promise<boolean> {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!/^[a-f0-9]{64}$/i.test(sigHex)) return false;
  const expected = await signStorageUrlToken(secret, key, orgId, exp);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sigHex.toLowerCase().charCodeAt(i);
  }
  return diff === 0;
}

export function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, "_");
  return cleaned || fallback;
}

export function buildTenantStorageKey(opts: {
  orgId: string;
  projectId?: string | null;
  folder?: string | null;
  filename: string;
}): string {
  const safeOrg = sanitizeSegment(opts.orgId, "org");
  const safeFolder = sanitizeSegment(opts.folder || "uploads", "uploads");
  const safeFile = sanitizeSegment(opts.filename, `file_${crypto.randomUUID()}`);
  const scope = opts.projectId
    ? `projects/${sanitizeSegment(opts.projectId, "project")}`
    : "general";
  return `orgs/${safeOrg}/${scope}/${safeFolder}/${crypto.randomUUID()}_${safeFile}`;
}

export async function assertStorageReadAccess(
  db: D1Database,
  ctx: SecurityContext,
  key: string
): Promise<void> {
  if (!key || key.includes("..") || key.includes("\\")) {
    throw new TenantSecurityError("Forbidden: Invalid storage key.");
  }
  if (key.startsWith(`orgs/${ctx.orgId}/`)) {
    return;
  }
  const projectMatch = key.match(/^orgs\/[^/]+\/projects\/([^/]+)\//);
  if (projectMatch?.[1]) {
    await assertProjectReadable(db, ctx, projectMatch[1]);
    return;
  }
  throw new TenantSecurityError("Forbidden: Storage object is outside tenant scope.");
}

export async function assertStorageDeleteAccess(
  db: D1Database,
  ctx: SecurityContext,
  key: string
): Promise<void> {
  if (!key || key.includes("..") || key.includes("\\")) {
    throw new TenantSecurityError("Forbidden: Invalid storage key.");
  }
  if (!key.startsWith(`orgs/${ctx.orgId}/`)) {
    throw new TenantSecurityError("Forbidden: Cannot delete storage objects owned by another organization.");
  }
  const projectMatch = key.match(/^orgs\/[^/]+\/projects\/([^/]+)\//);
  if (projectMatch?.[1]) {
    await assertProjectOwnerOrg(db, ctx, projectMatch[1], "Forbidden: Only the owner organization can delete project files.");
  }
}
