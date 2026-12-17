/**
 * SiteTrack Pro — Cloudflare Workers API Gateway
 *
 * Implements Auth, Tenant Security, and Payment Services natively on Cloudflare Workers.
 */

import { hashPassword, verifyPassword, signJwt, verifyJwt } from "./services/authService";
import { mintRazorpayPaymentLink, verifyRazorpaySignature } from "./services/paymentService";
import { uploadToR2, getFromR2, deleteFromR2 } from "./services/storageService";
import { assertPlatformAdmin, assertTenantContext, assertWriteRole, TenantSecurityError, type SecurityContext } from "./middleware/tenant";
import {
  checkAuthRateLimit,
  consumeOneTimeToken,
  isTokenRevoked,
  issueOneTimeToken,
  revokeToken,
  verifySvixSignature,
} from "./middleware/authSecurity";
import {
  MAX_UPLOAD_BYTES,
  assertStorageDeleteAccess,
  assertStorageReadAccess,
  buildTenantStorageKey,
  isAllowedUploadFile,
  sanitizeSegment,
  signStorageUrlToken,
  verifyStorageUrlToken,
} from "./middleware/storageAuth";
import { assertProjectOwnerOrg, assertProjectReadable } from "./repositories/projectAccess";
import { PaymentSettlementRepository, type RazorpayWebhookPayload } from "./repositories/paymentSettlementRepository";
import { ProjectRepository } from "./repositories/projectRepository";
import { SiteOpsRepository } from "./repositories/siteOpsRepository";
import { FinanceRepository } from "./repositories/financeRepository";
import { ProcurementAndDesignRepository } from "./repositories/procurementAndDesignRepository";
import { OrgAdminRepository } from "./repositories/orgAdminRepository";
import { TaskAndMilestoneRepository } from "./repositories/taskAndMilestoneRepository";
import { SiteOpsExtendedRepository } from "./repositories/siteOpsExtendedRepository";
import { CrmAndPortalRepository } from "./repositories/crmAndPortalRepository";
import { Phase7OperationsRepository, type AttendanceKind, type AttendanceStatus, type BoqStatus, type InventoryDirection } from "./repositories/phase7OperationsRepository";
import { PhaseBParityRepository } from "./repositories/phaseBParityRepository";
import { PhaseCParityRepository } from "./repositories/phaseCParityRepository";
import { PhaseDParityRepository } from "./repositories/phaseDParityRepository";
import { PhaseFParityRepository } from "./repositories/phaseFParityRepository";
import {
  Phase8SiteControlsRepository,
  type ChangeOrderStatus,
  type CorrectivePriority,
  type CorrectiveStatus,
  type PartnerScope,
  type RaBillStatus,
  type RfiStatus,
  type ShiftName,
  type SpatialLevel,
} from "./repositories/phase8SiteControlsRepository";

import { admin, platform, subdomain, staffJoin, orgJoin, orgInvite } from "./actions/admin";
import { finance, publicFinance } from "./actions/finance";
import { reviews, publicReviews } from "./actions/reviews";
import { site } from "./actions/site";
import { procurement } from "./actions/procurement";
import { design } from "./actions/design";
import { communications, requireDigestAccess } from "./actions/communications";

type ActionHandler = (db: D1Database, ctx: SecurityContext, verb: string, input: Record<string, unknown>, env: Env) => Promise<unknown>;
const tenantActions: Record<string, ActionHandler> = { admin, finance, site, procurement, reviews, design, communications };
type PublicHandler = (db: D1Database, verb: string, input: Record<string, unknown>, env: Env) => Promise<unknown>;
const publicActions: Record<string, PublicHandler> = { subdomain, staffJoin, orgJoin, publicReviews, publicFinance };

export interface Env {
  DB: D1Database;
  STORAGE: R2Bucket;
  CACHE?: KVNamespace;
  NOTIFICATION_QUEUE?: Queue;
  JWT_SECRET?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  RESEND_WEBHOOK_SECRET?: string;
  EMAIL?: SendEmail;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  PUBLIC_SITE_URL?: string;
}

async function sendTransactionalEmail(
  env: Env,
  params: { to: string | string[]; subject: string; html?: string; text?: string }
): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
  if (!env.EMAIL) {
    if (env.NOTIFICATION_QUEUE) {
      await env.NOTIFICATION_QUEUE.send({ type: "transactional_email", ...params });
      return { ok: true, queued: true };
    }
    console.error("[Email Service] Neither EMAIL binding nor NOTIFICATION_QUEUE configured", {
      to: params.to,
      subject: params.subject,
    });
    return { ok: false, error: "email-transport-not-configured" };
  }
  await env.EMAIL.send({
    from: { email: "notifications@sitetrackpro.in", name: "SiteTrack Pro" },
    to: params.to,
    subject: params.subject,
    html: params.html,
    text: params.text,
  });
  return { ok: true };
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      ...extraHeaders,
    },
  });
}

async function parseJsonBody<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // 1. CORS Preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, X-Razorpay-Signature, X-Org-Id, X-Filename, X-Folder, X-Project-Id",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    // Fail-closed: JWT_SECRET must be configured; never fall back to a
    // hardcoded development value that an attacker could guess from source.
    if (!env.JWT_SECRET) {
      return json({ ok: false, error: "server misconfigured" }, 500);
    }
    const jwtSecret: string = env.JWT_SECRET;

    // ── Auth helpers ──────────────────────────────────────────────────────────

    async function authenticateRequest(req: Request): Promise<{
      sub: string;
      email: string;
      org_id: string | null;
      role: string;
    } | null> {
      const authHeader = req.headers.get("Authorization") || "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      if (!token) return null;
      if (await isTokenRevoked(env.CACHE, token)) return null;
      const claims = await verifyJwt(token, jwtSecret);
      if (!claims || !claims.sub) return null;
      return {
        sub: String(claims.sub),
        email: String(claims.email || ""),
        org_id: claims.org_id ? String(claims.org_id) : null,
        role: String(claims.role || "user"),
      };
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";

    // 2. Health & Status
    if (url.pathname === "/api/health" || url.pathname === "/health") {
      return json({
        status: "healthy",
        runtime: "cloudflare-workers",
        timestamp: new Date().toISOString(),
      });
    }

    // ── AUTHENTICATION ROUTES ────────────────────────────────────────────────

    // POST /api/auth/register
    if (url.pathname === "/api/auth/register" && request.method === "POST") {
      try {
        const rl = await checkAuthRateLimit(env.CACHE, `reg:${clientIp}`, 5, 600);
        if (!rl.allowed) {
          return json({ ok: false, error: "Too many registration attempts. Please try again later." }, 429);
        }
        const body = await parseJsonBody<{
          email?: string;
          password?: string;
          fullName?: string;
          orgName?: string;
          orgSlug?: string;
          orgType?: string;
        }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);

        if (!body.email || !body.password || !body.orgName || !body.orgSlug) {
          return json({ ok: false, error: "Missing required fields" }, 400);
        }

        const userId = `usr_${crypto.randomUUID()}`;
        const orgId = `org_${crypto.randomUUID()}`;
        const pwdHash = await hashPassword(body.password);
        const confirmToken = crypto.randomUUID().replace(/-/g, "");

        // Transactional creation in D1 - org starts as pending until email confirmed
        const batch = await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO users (id, email, password_hash, full_name) VALUES (?, ?, ?, ?)`
          ).bind(userId, body.email.toLowerCase().trim(), pwdHash, body.fullName || ""),
          env.DB.prepare(
            `INSERT INTO organizations (id, slug, name, org_type, status, email_confirmation_token) VALUES (?, ?, ?, ?, 'pending', ?)`
          ).bind(orgId, body.orgSlug.toLowerCase().trim(), body.orgName.trim(), body.orgType || "builder", confirmToken),
          env.DB.prepare(
            `INSERT INTO org_members (org_id, profile_id, role, is_admin) VALUES (?, ?, 'admin', 1)`
          ).bind(orgId, userId),
        ]);

        if (!batch.every((r) => r.success)) {
          return json({ ok: false, error: "Failed to persist registration" }, 500);
        }

        // Send confirmation email
        const confirmLink = `${(env.PUBLIC_SITE_URL || "https://sitetrackpro.in").replace(/\/+$/, "")}/confirm-email?token=${encodeURIComponent(confirmToken)}`;
        await sendTransactionalEmail(env, {
          to: body.email,
          subject: "Confirm your SiteTrack Pro workspace",
          html: `
            <h2>Welcome to SiteTrack Pro!</h2>
            <p>Hi ${body.fullName || body.email},</p>
            <p>Please confirm your workspace by clicking the link below:</p>
            <a href="${confirmLink}" style="display:inline-block;padding:12px 24px;background:#FF6B1A;color:#fff;text-decoration:none;border-radius:6px;">Confirm Workspace</a>
            <p>This link will expire in 24 hours.</p>
            <p>If you didn't sign up, please ignore this email.</p>
          `,
        });

        return json(
          {
            ok: true,
            message: "Organization created. Please check your email to confirm your workspace.",
            emailSent: true,
            email: body.email,
          },
          201
        );
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/auth/confirm-email/:token (confirm workspace registration)
    if (url.pathname.match(/^\/api\/auth\/confirm-email\/([^/]+)$/) && request.method === "GET") {
      const token = url.pathname.split("/").pop();
      if (!token) return json({ ok: false, error: "Invalid confirmation token" }, 400);

      // Find org by confirmation token
      const org = await env.DB.prepare(
        `SELECT id, slug, name, status FROM organizations WHERE email_confirmation_token = ? AND status = 'pending'`
      ).bind(token).first<{ id: string; slug: string; name: string; status: string }>();

      if (!org) {
        return json({ ok: false, error: "Invalid or expired confirmation token" }, 400);
      }

      // Activate organization
      await env.DB.prepare(
        `UPDATE organizations SET status = 'active', email_confirmation_token = NULL, updated_at = datetime('now') WHERE id = ?`
      ).bind(org.id).run();

      return json({
        ok: true,
        message: "Workspace confirmed successfully!",
        organization: { id: org.id, slug: org.slug, name: org.name },
      });
    }

    // POST /api/auth/login
    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      try {
        const body = await parseJsonBody<{ email?: string; password?: string }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        if (!body.email || !body.password) {
          return json({ ok: false, error: "Email and password required" }, 400);
        }
        const normalizedEmail = body.email.toLowerCase().trim();
        const rl = await checkAuthRateLimit(env.CACHE, `login:${clientIp}:${normalizedEmail}`, 10, 300);
        if (!rl.allowed) {
          return json({ ok: false, error: "Too many login attempts. Please try again in 5 minutes." }, 429);
        }

        const user = await env.DB.prepare(
          `SELECT id, email, password_hash, full_name, is_platform_admin FROM users WHERE email = ?`
        )
          .bind(normalizedEmail)
          .first<{ id: string; email: string; password_hash: string; full_name: string; is_platform_admin: number }>();

        if (!user || !user.password_hash) {
          return json({ ok: false, error: "Invalid email or password" }, 401);
        }

        const valid = await verifyPassword(body.password, user.password_hash);
        if (!valid) {
          return json({ ok: false, error: "Invalid email or password" }, 401);
        }

        // Fetch user's organizations (only active/confirmed ones)
        const orgs = await env.DB.prepare(
          `SELECT o.id, o.slug, o.name, o.plan, om.role, om.is_admin
           FROM organizations o
           JOIN org_members om ON om.org_id = o.id
           WHERE om.profile_id = ? AND om.status = 'active' AND o.status = 'active'`
        )
          .bind(user.id)
          .all();

        const primaryOrg = orgs.results?.[0] as { id: string; role: string } | undefined;
        const token = await signJwt(
          {
            sub: user.id,
            email: user.email,
            org_id: primaryOrg?.id || null,
            role: primaryOrg?.role || "user",
          },
          jwtSecret
        );

        return json({
          ok: true,
          user: { id: user.id, email: user.email, fullName: user.full_name, is_platform_admin: Boolean(user.is_platform_admin) },
          organizations: orgs.results || [],
          token,
        });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/auth/me
    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      const claims = await authenticateRequest(request);
      if (!claims) {
        return json({ ok: false, error: "Invalid or expired token" }, 401);
      }

      const user = await env.DB.prepare(
        `SELECT id, email, full_name, phone, is_platform_admin, staff_tier FROM users WHERE id = ?`
      )
        .bind(claims.sub)
        .first();

      if (!user) return json({ ok: false, error: "User not found" }, 404);

      const [orgs, projectMemberships, capabilityOverrides, staffAreas] = await Promise.all([
        env.DB.prepare(
          `SELECT o.id, o.slug, o.name, o.plan, om.role, om.is_admin
           FROM organizations o
           JOIN org_members om ON om.org_id = o.id
           WHERE om.profile_id = ? AND om.status = 'active'`
        )
          .bind(claims.sub)
          .all(),
        env.DB.prepare(
          `SELECT project_id, role
           FROM project_members
           WHERE profile_id = ? AND removed_at IS NULL`
        )
          .bind(claims.sub)
          .all(),
        env.DB.prepare(
          `SELECT id, org_id, role, capability, mode
           FROM role_capability_overrides
           WHERE org_id IS NULL
              OR org_id IN (SELECT org_id FROM org_members WHERE profile_id = ? AND status = 'active')`
        )
          .bind(claims.sub)
          .all(),
        user.is_platform_admin
          ? env.DB.prepare("SELECT area FROM staff_area_grants WHERE staff_id=? ORDER BY area").bind(claims.sub).all<{area:string}>()
          : null,
      ]);

      return json({
        ok: true,
        user: { ...user, staff_areas: staffAreas?.results.map(row => row.area) },
        organizations: orgs.results || [],
        projectMemberships: projectMemberships.results || [],
        capabilityOverrides: capabilityOverrides.results || [],
      });
    }

    // POST /api/auth/logout (revokes current JWT in KV)
    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      if (token) {
        await revokeToken(env.CACHE, token);
      }
      return json({ ok: true });
    }

    // POST /api/auth/magic-link (request single-use login link)
    if (url.pathname === "/api/auth/magic-link" && request.method === "POST") {
      try {
        const body = await parseJsonBody<{ email?: string; redirectTo?: string }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        const email = body.email?.toLowerCase().trim();
        if (!email) return json({ ok: false, error: "Email required" }, 400);

        const rl = await checkAuthRateLimit(env.CACHE, `magic:${clientIp}:${email}`, 5, 600);
        if (!rl.allowed) return json({ ok: false, error: "Too many requests" }, 429);

        const user = await env.DB.prepare(`SELECT id, email FROM users WHERE email = ?`)
          .bind(email)
          .first<{ id: string; email: string }>();

        if (user) {
          const token = await issueOneTimeToken(env.CACHE, "magic", { userId: user.id, email: user.email }, 900);
          const allowedOrigins = new Set(["https://sitetrackpro.in", "https://www.sitetrackpro.in", "http://localhost:5173"]);
          let origin = "https://sitetrackpro.in";
          if (body.redirectTo) {
            try {
              const parsedOrigin = new URL(body.redirectTo).origin;
              if (allowedOrigins.has(parsedOrigin)) origin = parsedOrigin;
            } catch { /* fallback to default */ }
          }
          const link = `${origin}/login?magic_token=${encodeURIComponent(token)}`;
          const sent = await sendTransactionalEmail(env, {
            to: user.email,
            subject: "Your SiteTrack Pro sign-in link",
            html: `<p>Click to sign in (valid for 15 minutes): <a href="${link}">${link}</a></p>`,
          });
          if (!sent.ok) {
            return json({ ok: false, error: sent.error || "Failed to send magic link" }, 503);
          }
        }
        return json({ ok: true, message: "If an account exists, a sign-in link has been sent." });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/auth/verify-magic-link
    if (url.pathname === "/api/auth/verify-magic-link" && request.method === "POST") {
      try {
        const rl = await checkAuthRateLimit(env.CACHE, `verify-ml:${clientIp}`, 10, 300);
        if (!rl.allowed) return json({ ok: false, error: "Too many verification attempts. Please try again later." }, 429);
        const body = await parseJsonBody<{ token?: string }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        if (!body.token) return json({ ok: false, error: "Token required" }, 400);

        const data = await consumeOneTimeToken<{ userId: string; email: string }>(env.CACHE, "magic", body.token);
        if (!data) return json({ ok: false, error: "Invalid or expired magic link" }, 401);

        const user = await env.DB.prepare(
          `SELECT id, email, full_name, is_platform_admin FROM users WHERE id = ?`
        )
          .bind(data.userId)
          .first<{ id: string; email: string; full_name: string; is_platform_admin: number }>();
        if (!user) return json({ ok: false, error: "User not found" }, 404);

        const orgs = await env.DB.prepare(
          `SELECT o.id, o.slug, o.name, o.plan, om.role, om.is_admin
           FROM organizations o
           JOIN org_members om ON om.org_id = o.id
           WHERE om.profile_id = ? AND om.status = 'active'`
        )
          .bind(user.id)
          .all();

        const primaryOrg = orgs.results?.[0] as { id: string; role: string } | undefined;
        const jwt = await signJwt(
          { sub: user.id, email: user.email, org_id: primaryOrg?.id || null, role: primaryOrg?.role || "user" },
          jwtSecret
        );
        return json({
          ok: true,
          user: { id: user.id, email: user.email, fullName: user.full_name, is_platform_admin: Boolean(user.is_platform_admin) },
          organizations: orgs.results || [],
          token: jwt,
        });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/auth/reset-password (request reset OR confirm with token + newPassword)
    if (url.pathname === "/api/auth/reset-password" && request.method === "POST") {
      try {
        const body = await parseJsonBody<{ email?: string; token?: string; newPassword?: string }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        if (body.token && body.newPassword) {
          const rlConfirm = await checkAuthRateLimit(env.CACHE, `reset-pw-confirm:${clientIp}`, 10, 300);
          if (!rlConfirm.allowed) return json({ ok: false, error: "Too many password reset attempts. Please try again later." }, 429);
          if (body.newPassword.length < 8) {
            return json({ ok: false, error: "Password must be at least 8 characters" }, 400);
          }
          const data = await consumeOneTimeToken<{ userId: string }>(env.CACHE, "reset", body.token);
          if (!data) return json({ ok: false, error: "Invalid or expired reset token" }, 401);
          const pwdHash = await hashPassword(body.newPassword);
          await env.DB.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`)
            .bind(pwdHash, data.userId)
            .run();
          return json({ ok: true });
        }

        const email = body.email?.toLowerCase().trim();
        if (!email) return json({ ok: false, error: "Email required" }, 400);
        const rl = await checkAuthRateLimit(env.CACHE, `reset:${clientIp}:${email}`, 5, 600);
        if (!rl.allowed) return json({ ok: false, error: "Too many requests" }, 429);

        const user = await env.DB.prepare(`SELECT id, email FROM users WHERE email = ?`)
          .bind(email)
          .first<{ id: string; email: string }>();
        if (user) {
          const token = await issueOneTimeToken(env.CACHE, "reset", { userId: user.id }, 900);
          const link = `https://sitetrackpro.in/reset-password?token=${encodeURIComponent(token)}`;
          const sent = await sendTransactionalEmail(env, {
            to: user.email,
            subject: "Reset your SiteTrack Pro password",
            html: `<p>Reset your password (valid for 15 minutes): <a href="${link}">${link}</a></p>`,
          });
          if (!sent.ok) {
            return json({ ok: false, error: sent.error || "Failed to send reset email" }, 503);
          }
        }
        return json({ ok: true, message: "If an account exists, a password reset link has been sent." });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PAYMENTS & WEBHOOKS (RAZORPAY) ───────────────────────────────────────

    // POST /api/payments/razorpay-link
    if (url.pathname === "/api/payments/razorpay-link" && request.method === "POST") {
      const auth = await authenticateRequest(request);
      if (!auth) {
        return json({ ok: false, error: "authentication required" }, 401);
      }
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        return json({ ok: false, error: "Razorpay credentials not configured in Workers environment" }, 500);
      }
      const orgId = request.headers.get("X-Org-Id") || auth.org_id;
      if (!orgId) {
        return json({ ok: false, error: "org_id required" }, 400);
      }
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        assertWriteRole(ctx);

        let body: {
          amountInPaisa?: number;
          description?: string;
          customer?: { name?: string; email?: string; contact?: string };
          invoiceId?: string;
          projectId?: string;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }

        if (
          typeof body.amountInPaisa !== "number" ||
          !Number.isFinite(body.amountInPaisa) ||
          body.amountInPaisa <= 0 ||
          !body.description?.trim()
        ) {
          return json({ ok: false, error: "Positive amountInPaisa and description required" }, 400);
        }

        const safeNotes: Record<string, string> = { org_id: ctx.orgId };
        if (body.invoiceId) safeNotes.sitetrack_invoice_id = String(body.invoiceId);
        if (body.projectId) safeNotes.sitetrack_project_id = String(body.projectId);

        const result = await mintRazorpayPaymentLink({
          keyId: env.RAZORPAY_KEY_ID,
          secret: env.RAZORPAY_KEY_SECRET,
          amountInPaisa: Math.round(body.amountInPaisa),
          description: body.description.trim(),
          customer: body.customer,
          notes: safeNotes,
        });

        return json(result, result.ok ? 200 : 400);
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/webhooks/razorpay
    if (url.pathname === "/api/webhooks/razorpay" && request.method === "POST") {
      if (!env.RAZORPAY_WEBHOOK_SECRET) {
        return json({ ok: false, error: "RAZORPAY_WEBHOOK_SECRET not configured" }, 500);
      }
      const rawBody = await request.text();
      const signature = request.headers.get("x-razorpay-signature") || "";
      const eventId = request.headers.get("x-razorpay-event-id") || "";

      if (!(await verifyRazorpaySignature({ rawBody, signature, secret: env.RAZORPAY_WEBHOOK_SECRET }))) {
        return json({ ok: false, error: "Invalid signature" }, 401);
      }

      let parsed: RazorpayWebhookPayload;
      try {
        parsed = JSON.parse(rawBody) as RazorpayWebhookPayload;
      } catch {
        return json({ ok: false, error: "Invalid JSON" }, 400);
      }

      const result = await new PaymentSettlementRepository(env.DB).settleWebhook(parsed, eventId);
      return json(result);
    }

    // POST /api/payments/razorpay-plan-link (ports razorpay-plan-link EF)
    if (url.pathname === "/api/payments/razorpay-plan-link" && request.method === "POST") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        return json({ ok: false, error: "Razorpay credentials not configured in Workers environment" }, 500);
      }
      const orgId = request.headers.get("X-Org-Id") || auth.org_id;
      if (!orgId) return json({ ok: false, error: "org_id required" }, 400);

      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        if (!ctx.isAdmin) {
          return json({ ok: false, error: "Forbidden: Only organization admins can initiate plan upgrades." }, 403);
        }
        const body = await parseJsonBody<{ plan?: "basic" | "pro" | "business"; period?: "monthly" | "annual" }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        const plan = body.plan;
        const period = body.period || "monthly";
        if (!plan || !["basic", "pro", "business"].includes(plan)) {
          return json({ ok: false, error: "Valid plan (basic|pro|business) required" }, 400);
        }
        const amountPaise = await new PaymentSettlementRepository(env.DB).resolvePlanAmountPaise(plan, period);
        const ppId = `pp_${crypto.randomUUID()}`;
        const result = await mintRazorpayPaymentLink({
          keyId: env.RAZORPAY_KEY_ID,
          secret: env.RAZORPAY_KEY_SECRET,
          amountInPaisa: amountPaise,
          description: `SiteTrack Pro ${plan.toUpperCase()} (${period})`,
          customer: { email: ctx.email },
          notes: { sitetrack_plan_payment_id: ppId, org_id: ctx.orgId, plan, period },
        });
        if (!result.ok || !result.id) return json(result, 400);

        await new OrgAdminRepository(env.DB).recordPlanPayment(ctx, {
          id: ppId,
          plan,
          period,
          amountPaise,
          linkId: result.id,
        });
        return json({ ok: true, linkId: result.id, shortUrl: result.shortUrl, amountPaise });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/webhooks/resend (ports resend-webhook EF)
    if (url.pathname === "/api/webhooks/resend" && request.method === "POST") {
      if (!env.RESEND_WEBHOOK_SECRET) {
        return json({ ok: false, error: "RESEND_WEBHOOK_SECRET not configured" }, 500);
      }
      try {
        const rawBody = await request.text();
        const valid = await verifySvixSignature({
          msgId: request.headers.get("svix-id") || "",
          timestamp: request.headers.get("svix-timestamp") || "",
          signature: request.headers.get("svix-signature") || "",
          rawBody,
          secret: env.RESEND_WEBHOOK_SECRET,
        });
        if (!valid) {
          return json({ ok: false, error: "Invalid webhook signature" }, 401);
        }
        const body = JSON.parse(rawBody) as {
          type?: string;
          data?: { email_id?: string; to?: string[]; subject?: string };
        };
        const rawType = body.type || "email.sent";
        const shortEvent = rawType.replace(/^email\./, "");
        await new OrgAdminRepository(env.DB).recordResendEvent({
          id: `rde_${crypto.randomUUID()}`,
          event: shortEvent,
          rawEvent: rawType,
          messageId: body.data?.email_id,
          toEmail: body.data?.to?.[0],
          subject: body.data?.subject,
          payload: body,
        });
        return json({ ok: true, received: true });
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/public/signup-requests (ports submit_signup_request EF)
    if (url.pathname === "/api/public/signup-requests" && request.method === "POST") {
      try {
        const rl = await checkAuthRateLimit(env.CACHE, `signup:${clientIp}`, 5, 600);
        if (!rl.allowed) {
          return json({ ok: false, error: "Too many signup requests. Please try again later." }, 429);
        }
        const body = await parseJsonBody<{
          firmName?: string;
          contactName?: string;
          email?: string;
          phone?: string;
          plan?: string;
          message?: string;
        }>(request);
        if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
        if (!body.firmName || !body.contactName || !body.email) {
          return json({ ok: false, error: "firmName, contactName, and email are required" }, 400);
        }
        const id = `sr_${crypto.randomUUID()}`;
        await new OrgAdminRepository(env.DB).submitSignupRequest({
          id,
          firmName: body.firmName,
          contactName: body.contactName,
          email: body.email,
          phone: body.phone,
          plan: body.plan,
          message: body.message,
        });
        return json({ ok: true, id }, 201);
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── STORAGE & MEDIA (CLOUDFLARE R2) ─────────────────────────────────────

    // POST /api/storage/upload
    if (url.pathname === "/api/storage/upload" && request.method === "POST") {
      const auth = await authenticateRequest(request);
      if (!auth) {
        return json({ ok: false, error: "authentication required" }, 401);
      }
      const orgId = request.headers.get("X-Org-Id") || url.searchParams.get("org_id") || auth.org_id;
      if (!orgId) {
        return json({ ok: false, error: "org_id required" }, 400);
      }
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        assertWriteRole(ctx);
        const projectId = request.headers.get("x-project-id") || url.searchParams.get("project_id");
        if (projectId) {
          await assertProjectOwnerOrg(env.DB, ctx, projectId, "Forbidden: Only the owner organization can upload project files.");
        }

        const contentType = request.headers.get("content-type") || "application/octet-stream";
        const filename = request.headers.get("x-filename") || `file_${crypto.randomUUID()}`;
        if (/(\.\.|\\|%2f|%2F)/i.test(filename)) {
          return json({ ok: false, error: "invalid filename" }, 400);
        }
        if (!isAllowedUploadFile(filename, contentType)) {
          return json({ ok: false, error: "Unsupported or unsafe file type" }, 415);
        }
        const arrayBuffer = await request.arrayBuffer();
        if (arrayBuffer.byteLength > MAX_UPLOAD_BYTES) {
          return json({ ok: false, error: "Payload too large (max 25 MB)" }, 413);
        }

        const folder = request.headers.get("x-folder") || "uploads";
        const key = buildTenantStorageKey({
          orgId: ctx.orgId,
          projectId,
          folder,
          filename,
        });

        const uploaded = await uploadToR2({
          bucket: env.STORAGE,
          key,
          data: arrayBuffer,
          contentType,
          metadata: {
            org_id: ctx.orgId,
            ...(projectId ? { project_id: projectId } : {}),
            uploaded_by: ctx.userId,
          },
        });

        return json({
          ok: true,
          key: uploaded.key,
          size: uploaded.size,
          url: `/api/storage/files/${uploaded.key}`,
        });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/storage/signed-url
    if (url.pathname === "/api/storage/signed-url" && request.method === "POST") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      const orgId = request.headers.get("X-Org-Id") || auth.org_id;
      if (!orgId) return json({ ok: false, error: "org_id required" }, 400);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        let body: { key?: string; ttlSeconds?: number };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        if (!body.key) return json({ ok: false, error: "key required" }, 400);
        await assertStorageReadAccess(env.DB, ctx, body.key);
        const ttl = Math.min(Math.max(60, Math.floor(body.ttlSeconds ?? 900)), 3600);
        const exp = Math.floor(Date.now() / 1000) + ttl;
        const sig = await signStorageUrlToken(jwtSecret, body.key, ctx.orgId, exp);
        const signedPath = `/api/storage/files/${encodeURIComponent(body.key)}?org_id=${encodeURIComponent(ctx.orgId)}&exp=${exp}&sig=${sig}`;
        return json({ ok: true, signedPath, exp });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/storage/list
    if (url.pathname === "/api/storage/list" && request.method === "GET") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      const orgId = request.headers.get("X-Org-Id") || url.searchParams.get("org_id") || auth.org_id;
      if (!orgId) return json({ ok: false, error: "org_id required" }, 400);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        const project_id = url.searchParams.get("project_id");
        const folder = url.searchParams.get("folder");
        if (project_id) {
          await assertProjectReadable(env.DB, ctx, project_id);
        }
        const prefix = `orgs/${ctx.orgId}/${project_id ? `projects/${sanitizeSegment(project_id, "project")}/` : ""}${folder ? `${sanitizeSegment(folder, "uploads")}/` : ""}`;
        const listed = await env.STORAGE.list({ prefix, limit: 100 });
        return json({
          ok: true,
          files: listed.objects.map((o) => ({
            key: o.key,
            name: o.key.split("/").pop() || o.key,
            size: o.size,
            uploadedAt: o.uploaded?.toISOString?.() ?? null,
          })),
        });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/storage/files/*
    if (url.pathname.startsWith("/api/storage/files/") && request.method === "GET") {
      let key: string;
      try {
        key = decodeURIComponent(url.pathname.replace(/^\/api\/storage\/files\//, ""));
      } catch {
        return json({ ok: false, error: "Invalid storage key encoding" }, 400);
      }

      const expParam = url.searchParams.get("exp");
      const sigParam = url.searchParams.get("sig");
      const orgParam = url.searchParams.get("org_id");

      try {
        if (expParam && sigParam && orgParam) {
          const validSig = await verifyStorageUrlToken(jwtSecret, key, orgParam, expParam, sigParam);
          if (!validSig) return json({ ok: false, error: "Invalid or expired signed URL" }, 401);
        } else {
          const auth = await authenticateRequest(request);
          if (!auth) {
            return json({ ok: false, error: "authentication required" }, 401);
          }
          const orgId = request.headers.get("X-Org-Id") || orgParam || auth.org_id;
          if (!orgId) {
            return json({ ok: false, error: "org_id required" }, 400);
          }
          const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
          await assertStorageReadAccess(env.DB, ctx, key);
        }

        const file = await getFromR2(env.STORAGE, key);
        if (!file) {
          return json({ ok: false, error: "File not found" }, 404);
        }

        const safeInlineTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"];
        const baseCt = file.contentType.split(";")[0].trim().toLowerCase();
        const disposition = safeInlineTypes.includes(baseCt) ? "inline" : "attachment";

        return new Response(file.body, {
          headers: {
            "Content-Type": file.contentType,
            "Content-Length": String(file.size),
            "Content-Disposition": disposition,
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "Access-Control-Allow-Origin": "*",
          },
        });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // DELETE /api/storage/files/*
    if (url.pathname.startsWith("/api/storage/files/") && request.method === "DELETE") {
      const auth = await authenticateRequest(request);
      if (!auth) {
        return json({ ok: false, error: "authentication required" }, 401);
      }
      const orgId = request.headers.get("X-Org-Id") || url.searchParams.get("org_id") || auth.org_id;
      if (!orgId) {
        return json({ ok: false, error: "org_id required" }, 400);
      }
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        assertWriteRole(ctx);
        let key: string;
        try {
          key = decodeURIComponent(url.pathname.replace(/^\/api\/storage\/files\//, ""));
        } catch {
          return json({ ok: false, error: "Invalid storage key encoding" }, 400);
        }
        await assertStorageDeleteAccess(env.DB, ctx, key);
        await deleteFromR2(env.STORAGE, key);
        return json({ ok: true, deleted: key });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── TENANT-SCOPED DOMAIN ROUTES (PROJECTS, SITE OPS, FINANCE) ────────────

    async function requireTenantContext(
      overrideOrgId?: string,
      allowReadOnly = false,
    ): Promise<{ ctx: SecurityContext } | { errorResponse: Response }> {
      const auth = await authenticateRequest(request);
      if (!auth) {
        return { errorResponse: json({ ok: false, error: "authentication required" }, 401) };
      }
      const orgId = overrideOrgId || request.headers.get("X-Org-Id") || url.searchParams.get("org_id") || auth.org_id;
      if (!orgId) {
        return { errorResponse: json({ ok: false, error: "org_id required" }, 400) };
      }
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgId);
        const allowViewerWrite =
          request.method === "POST" &&
          /^\/api\/projects\/[^/]+\/access-requests$/.test(url.pathname);
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS" && !allowViewerWrite && !allowReadOnly) {
          assertWriteRole(ctx);
        }
        return { ctx };
      } catch (err) {
        if (err instanceof TenantSecurityError) {
          return { errorResponse: json({ ok: false, error: err.message }, 403) };
        }
        throw err;
      }
    }

    // Explicit domain handlers keep SQL, authorization and data shaping on the Worker.
    const route = /^\/api\/actions\/([a-zA-Z]+)\/([a-zA-Z][a-zA-Z0-9_-]{0,79})$/.exec(url.pathname);
    if (route) {
      if (request.method !== "POST") return json({ ok: false, error: "POST required" }, 405);
      const [, domain, verb] = route;
      const input = await parseJsonBody<Record<string, unknown>>(request);
      if (!input || typeof input !== "object" || Array.isArray(input)) return json({ ok: false, error: "Invalid input" }, 400);
      try {
        let data: unknown;
        if (Object.hasOwn(publicActions, domain)) {
          if (!env.CACHE) return json({ ok: false, error: "Public service unavailable" }, 503);
          const rate = await checkAuthRateLimit(env.CACHE, `action:${domain}:${clientIp}`, ["staffJoin", "orgJoin"].includes(domain) ? 8 : 40, 60);
          if (!rate.allowed) return json({ ok: false, error: "Too many requests" }, 429);
          data = await publicActions[domain](env.DB, verb, input, env);
        } else if (domain === "platform" || domain === "orgInvite") {
          const auth = await authenticateRequest(request);
          if (!auth) return json({ ok: false, error: "authentication required" }, 401);
          data = domain === "orgInvite"
            ? await orgInvite(env.DB, auth.sub, verb, input)
            : await platform(env.DB, auth.sub, verb, input, env);
        } else if (Object.hasOwn(tenantActions, domain)) {
          const clientReview = domain === "reviews" && ["approveDrawing", "rejectDrawing", "addDrawingComment"].includes(verb);
          const resolved = await requireTenantContext(undefined, /^(list|get|fetch)[A-Z]/.test(verb) || clientReview || (domain === "design" && verb === "searchDocuments"));
          if ("errorResponse" in resolved) return resolved.errorResponse;
          data = await tenantActions[domain](env.DB, resolved.ctx, verb, input, env);
        } else {
          return json({ ok: false, error: "Unknown domain" }, 404);
        }
        return json({ ok: true, data: data ?? null }, 200, { "Cache-Control": "no-store" });
      } catch (e) {
        if (e instanceof TenantSecurityError) return json({ ok: false, error: e.message }, 403);
        if (e instanceof Error && e.constructor === Error && !/D1_|SQLITE|constraint failed|no such |syntax error/i.test(e.message)) {
          return json({ ok: false, error: e.message }, 400);
        }
        return json({ ok: false, error: "Operation failed" }, 500);
      }
    }

    // GET /api/projects & POST /api/projects
    if (url.pathname === "/api/projects") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const repo = new ProjectRepository(env.DB);

      if (request.method === "GET") {
        const projects = await repo.listProjects(resolved.ctx);
        return json({ ok: true, projects });
      }
      if (request.method === "POST") {
        try {
          assertWriteRole(resolved.ctx);
          const body = await parseJsonBody<{ name?: string; type?: string; budget?: number }>(request);
          if (!body) return json({ ok: false, error: "Invalid JSON body" }, 400);
          if (!body.name) return json({ ok: false, error: "name is required" }, 400);
          const id = `prj_${crypto.randomUUID()}`;
          await repo.createProject(resolved.ctx, { id, name: body.name, type: body.type || "construction", budget: body.budget });
          return json({ ok: true, id }, 201);
        } catch (err) {
          if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }
    }

    // GET /api/vendors & POST /api/vendors
    if (url.pathname === "/api/vendors") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const procurement = new ProcurementAndDesignRepository(env.DB);
      if (request.method === "GET") {
        return json({ ok: true, vendors: await procurement.listVendors(resolved.ctx) });
      }
      if (request.method === "POST") {
        try {
          assertWriteRole(resolved.ctx);
          const body = (await request.json()) as {
            name?: string;
            contactPerson?: string;
            phone?: string;
            email?: string;
            gstin?: string;
            category?: string;
          };
          if (!body.name) return json({ ok: false, error: "name is required" }, 400);
          const id = `vnd_${crypto.randomUUID()}`;
          await procurement.createVendor(resolved.ctx, { id, name: body.name, ...body });
          return json({ ok: true, id }, 201);
        } catch (err) {
          if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }
    }

    // GET /api/notifications & PATCH /api/notifications/:id/read
    if (url.pathname === "/api/notifications" && request.method === "GET") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const procurement = new ProcurementAndDesignRepository(env.DB);
      return json({ ok: true, notifications: await procurement.listNotifications(resolved.ctx) });
    }
    const notifReadMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
    if (notifReadMatch && request.method === "PATCH") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const procurement = new ProcurementAndDesignRepository(env.DB);
      const ok = await procurement.markNotificationRead(resolved.ctx, notifReadMatch[1]);
      if (!ok) return json({ ok: false, error: "Notification not found" }, 404);
      return json({ ok: true, id: notifReadMatch[1], read: true });
    }

    // POST /api/outbox
    if (url.pathname === "/api/outbox" && request.method === "POST") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const body = await parseJsonBody<{
        eventType?: string;
        projectId?: string;
        payload?: Record<string, unknown>;
      }>(request);
      const eventType = typeof body?.eventType === "string" ? body.eventType.trim() : "";
      if (!eventType) {
        return json({ ok: false, error: "eventType is required" }, 400);
      }
      const id = `evt_${crypto.randomUUID()}`;
      await env.DB.prepare(
        `INSERT INTO event_outbox (id, type, org_id, project_id, payload, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`
      )
        .bind(id, eventType, resolved.ctx.orgId, body?.projectId ?? null, JSON.stringify(body?.payload ?? {}))
        .run();
      return json({ ok: true, id }, 201);
    }

    // GET/POST /api/drawings/:drawingId/comments & PATCH /api/drawings/:drawingId/comments/:commentId
    const drawingCommentsMatch = url.pathname.match(/^\/api\/drawings\/([^/]+)\/comments(?:\/([^/]+))?$/);
    if (drawingCommentsMatch) {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const [, drawingId, commentId] = drawingCommentsMatch;
      const crmAndPortal = new CrmAndPortalRepository(env.DB);
      try {
        if (!commentId && request.method === "GET") {
          return json({ ok: true, comments: await crmAndPortal.listDrawingComments(resolved.ctx, drawingId) });
        }
        if (!commentId && request.method === "POST") {
          const body = (await request.json()) as {
            parentId?: string;
            x?: number;
            y?: number;
            body?: string;
            status?: "open" | "in_progress" | "resolved" | "closed";
          };
          if (!body.body) return json({ ok: false, error: "body is required" }, 400);
          const id = `dcm_${crypto.randomUUID()}`;
          await crmAndPortal.createDrawingComment(resolved.ctx, drawingId, {
            id,
            parentId: body.parentId,
            x: body.x,
            y: body.y,
            body: body.body,
            status: body.status,
          });
          return json({ ok: true, id }, 201);
        }
        if (commentId && request.method === "PATCH") {
          const body = (await request.json()) as {
            body?: string;
            status?: "open" | "in_progress" | "resolved" | "closed";
          };
          const updated = await crmAndPortal.updateDrawingComment(resolved.ctx, drawingId, commentId, body);
          if (!updated) return json({ ok: false, error: "Drawing comment not found" }, 404);
          return json({ ok: true, id: commentId });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET/POST /api/crm/leads
    if (url.pathname === "/api/crm/leads") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const crmAndPortal = new CrmAndPortalRepository(env.DB);
      try {
        if (request.method === "GET") {
          const stage = url.searchParams.get("stage") || undefined;
          return json({ ok: true, leads: await crmAndPortal.listLeads(resolved.ctx, stage) });
        }
        if (request.method === "POST") {
          const body = (await request.json()) as {
            name?: string;
            company?: string;
            phone?: string;
            email?: string;
            source?: string;
            budget?: number;
            stage?: string;
            notes?: string;
            ownerId?: string;
          };
          if (!body.name) return json({ ok: false, error: "name is required" }, 400);
          const id = `led_${crypto.randomUUID()}`;
          await crmAndPortal.createLead(resolved.ctx, {
            id,
            name: body.name,
            company: body.company,
            phone: body.phone,
            email: body.email,
            source: body.source,
            budget: body.budget,
            stage: body.stage,
            notes: body.notes,
            ownerId: body.ownerId,
          });
          return json({ ok: true, id }, 201);
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // PATCH /api/crm/leads/:leadId
    const crmLeadMatch = url.pathname.match(/^\/api\/crm\/leads\/([^/]+)$/);
    if (crmLeadMatch && request.method === "PATCH") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const crmAndPortal = new CrmAndPortalRepository(env.DB);
      try {
        const body = (await request.json()) as {
          name?: string;
          company?: string | null;
          phone?: string | null;
          email?: string | null;
          source?: string | null;
          budget?: number | null;
          stage?: string;
          notes?: string | null;
          ownerId?: string | null;
          wonAmount?: number | null;
          lostReason?: string | null;
        };
        const updated = await crmAndPortal.updateLead(resolved.ctx, crmLeadMatch[1], body);
        if (!updated) return json({ ok: false, error: "Lead not found" }, 404);
        return json({ ok: true, id: crmLeadMatch[1] });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET/POST /api/crm/leads/:leadId/quotations & PATCH /api/crm/leads/:leadId/quotations/:quotationId
    const crmQuotationsMatch = url.pathname.match(/^\/api\/crm\/leads\/([^/]+)\/quotations(?:\/([^/]+))?$/);
    if (crmQuotationsMatch) {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const [, leadId, quotationId] = crmQuotationsMatch;
      const crmAndPortal = new CrmAndPortalRepository(env.DB);
      try {
        if (!quotationId && request.method === "GET") {
          return json({ ok: true, quotations: await crmAndPortal.listLeadQuotations(resolved.ctx, leadId) });
        }
        if (!quotationId && request.method === "POST") {
          const body = (await request.json()) as {
            amount?: number;
            status?: string;
            validUntil?: string;
          };
          if (typeof body.amount !== "number") return json({ ok: false, error: "amount is required" }, 400);
          const id = `qtn_${crypto.randomUUID()}`;
          await crmAndPortal.createLeadQuotation(resolved.ctx, leadId, {
            id,
            amount: body.amount,
            status: body.status,
            validUntil: body.validUntil,
          });
          return json({ ok: true, id }, 201);
        }
        if (quotationId && request.method === "PATCH") {
          const body = (await request.json()) as {
            amount?: number;
            status?: string;
            validUntil?: string | null;
          };
          const updated = await crmAndPortal.updateLeadQuotation(resolved.ctx, leadId, quotationId, body);
          if (!updated) return json({ ok: false, error: "Quotation not found" }, 404);
          return json({ ok: true, id: quotationId });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/orgs/:orgId/billing
    const orgBillingMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/billing$/);
    if (orgBillingMatch && request.method === "GET") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgBillingMatch[1]);
        const [organization, subscription, planPaymentsRes, projectCountRow, memberCountRow] = await Promise.all([
          env.DB.prepare(
            `SELECT id, slug, name, plan, org_type, billing_period, contact_email, created_at, updated_at
             FROM organizations WHERE id = ?`
          )
            .bind(ctx.orgId)
            .first(),
          env.DB.prepare(
            `SELECT id, org_id, plan, status, provider, billing_period, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at
             FROM subscriptions WHERE org_id = ? ORDER BY created_at DESC LIMIT 1`
          )
            .bind(ctx.orgId)
            .first(),
          env.DB.prepare(
            `SELECT id, org_id, plan, period, amount_paise, link_id, status, paid_at, created_at
             FROM plan_payments WHERE org_id = ? ORDER BY created_at DESC LIMIT 25`
          )
            .bind(ctx.orgId)
            .all(),
          env.DB.prepare(`SELECT COUNT(*) AS count FROM projects WHERE org_id = ?`)
            .bind(ctx.orgId)
            .first<{ count: number }>(),
          env.DB.prepare(`SELECT COUNT(*) AS count FROM org_members WHERE org_id = ? AND status != 'removed'`)
            .bind(ctx.orgId)
            .first<{ count: number }>(),
        ]);

        return json({
          ok: true,
          organization: organization || null,
          subscription: subscription || null,
          planPayments: planPaymentsRes.results || [],
          counts: {
            projects: Number(projectCountRow?.count ?? 0),
            members: Number(memberCountRow?.count ?? 0),
          },
        });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/orgs/:orgId/members
    const orgMembersMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/members$/);
    if (orgMembersMatch && request.method === "GET") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgMembersMatch[1]);
        const { results } = await env.DB.prepare(
          `SELECT om.org_id, om.profile_id, om.role, om.is_admin, om.status, u.email, u.full_name, om.joined_at, om.removed_at,
             (SELECT json_group_array(r.label) FROM org_member_roles a JOIN org_roles r
              ON r.id=a.org_role_id AND r.org_id=a.org_id
              WHERE a.org_id=om.org_id AND a.profile_id=om.profile_id AND a.removed_at IS NULL) custom_roles
           FROM org_members om
           JOIN users u ON u.id = om.profile_id
           WHERE om.org_id = ? AND om.status != 'removed'
           ORDER BY om.is_admin DESC, u.full_name ASC`
        )
          .bind(ctx.orgId)
          .all();
        return json({ ok: true, members: results.map(r => ({ ...r, custom_roles: JSON.parse(String(r.custom_roles || "[]")) })) });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/orgs/:orgId/invitations (ports invite_org_member EF)
    const orgInviteMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/invitations$/);
    if (orgInviteMatch && request.method === "POST") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgInviteMatch[1]);
        const body = (await request.json()) as { email?: string; role?: string };
        if (!body.email || !body.role) return json({ ok: false, error: "email and role are required" }, 400);
        const id = `invt_${crypto.randomUUID()}`;
        const token = crypto.randomUUID().replace(/-/g, "");
        await new OrgAdminRepository(env.DB).inviteOrgMember(ctx, { id, email: body.email, role: body.role, token });
        return json({ ok: true, id, token }, 201);
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // DELETE /api/orgs/:orgId/members/:profileId (ports remove_org_member EF)
    const orgMemberRemoveMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/members\/([^/]+)$/);
    if (orgMemberRemoveMatch && request.method === "DELETE") {
      const auth = await authenticateRequest(request);
      if (!auth) return json({ ok: false, error: "authentication required" }, 401);
      try {
        const ctx = await assertTenantContext(env.DB, auth.sub, orgMemberRemoveMatch[1]);
        const removed = await new OrgAdminRepository(env.DB).removeOrgMember(ctx, orgMemberRemoveMatch[2]);
        if (!removed) return json({ ok: false, error: "Member not found" }, 404);
        return json({ ok: true, removed: orgMemberRemoveMatch[2] });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET /api/audit-logs
    if (url.pathname === "/api/audit-logs" && request.method === "GET") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      try {
        const limitParam = Number(url.searchParams.get("limit") || "100");
        const limit = Number.isFinite(limitParam) ? limitParam : 100;
        const sc8 = new Phase8SiteControlsRepository(env.DB);
        return json({ ok: true, logs: await sc8.listAuditLogs(resolved.ctx, limit) });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET / PATCH /api/orgs/:orgId/feature-flags
    const orgFeatureFlagsMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/feature-flags$/);
    if (orgFeatureFlagsMatch && (request.method === "GET" || request.method === "PATCH")) {
      const resolved = await requireTenantContext(orgFeatureFlagsMatch[1]);
      if ("errorResponse" in resolved) return resolved.errorResponse;
      try {
        const sc8 = new Phase8SiteControlsRepository(env.DB);
        if (request.method === "GET") {
          return json({ ok: true, flags: await sc8.listOrgFeatureFlags(resolved.ctx) });
        }
        const body = await parseJsonBody<{ key?: string; flagKey?: string; enabled?: boolean }>(request);
        const flagKey = (body?.key ?? body?.flagKey)?.trim();
        if (!flagKey || typeof body?.enabled !== "boolean") {
          return json({ ok: false, error: "key (or flagKey) and boolean enabled are required" }, 400);
        }
        const flag = await sc8.setOrgFeatureFlag(resolved.ctx, flagKey, body.enabled);
        return json({ ok: true, flag });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // GET / PATCH /api/orgs/:orgId/branding
    const orgBrandingMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/branding$/);
    if (orgBrandingMatch && (request.method === "GET" || request.method === "PATCH")) {
      const resolved = await requireTenantContext(orgBrandingMatch[1]);
      if ("errorResponse" in resolved) return resolved.errorResponse;
      try {
        const sc8 = new Phase8SiteControlsRepository(env.DB);
        if (request.method === "GET") {
          return json({ ok: true, branding: await sc8.getOrgBranding(resolved.ctx) });
        }
        const body = await parseJsonBody<Record<string, unknown>>(request);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json({ ok: false, error: "branding patch object is required" }, 400);
        }
        const branding = await sc8.updateOrgBranding(resolved.ctx, body);
        return json({ ok: true, branding });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/projects/shared" && request.method === "GET") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      try {
        const sc8 = new Phase8SiteControlsRepository(env.DB);
        return json({ ok: true, projects: await sc8.listSharedProjects(resolved.ctx) });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/partners/accept" && request.method === "POST") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const body = await parseJsonBody<{ inviteCode?: string }>(request);
      if (!body?.inviteCode?.trim()) {
        return json({ ok: false, error: "inviteCode required" }, 400);
      }
      try {
        const sc8 = new Phase8SiteControlsRepository(env.DB);
        const accepted = await sc8.acceptPartnerInvite(resolved.ctx, body.inviteCode);
        return json({ ok: true, ...accepted });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const raMeasurements = url.pathname.match(/^\/api\/ra-bills\/([^/]+)\/measurement-book(\/summary)?$/);
    if (raMeasurements && request.method === "GET") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      try {
        const repo = new SiteOpsExtendedRepository(env.DB);
        const result = await repo.readRaMeasurements(resolved.ctx, raMeasurements[1], Boolean(raMeasurements[2]));
        return json({ ok: true, ...result });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: "Failed to load RA measurements" }, 500);
      }
    }

    // Project-scoped routes: /api/projects/:projectId[/subresource[/id]]
    const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/);
    if (projectMatch) {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const ctx = resolved.ctx;
      const [, projectId, subresource, itemId] = projectMatch;

      try {
        const projectRepo = new ProjectRepository(env.DB);
        const siteOps = new SiteOpsRepository(env.DB);
        const finance = new FinanceRepository(env.DB);
        const procurement = new ProcurementAndDesignRepository(env.DB);
        const taskAndMilestone = new TaskAndMilestoneRepository(env.DB);
        const siteOpsExtended = new SiteOpsExtendedRepository(env.DB);
        const crmAndPortal = new CrmAndPortalRepository(env.DB);

        if (!subresource && request.method === "GET") {
          const project = await projectRepo.getProjectById(ctx, projectId);
          if (!project) return json({ ok: false, error: "Project not found" }, 404);
          return json({ ok: true, project });
        }

        if (subresource === "tasks") {
          if (request.method === "GET") {
            return json({ ok: true, tasks: await taskAndMilestone.listTasks(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              title?: string;
              description?: string;
              milestoneId?: string;
              assigneeId?: string;
              priority?: "low" | "medium" | "high" | "critical";
              dueDate?: string;
            };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = `tsk_${crypto.randomUUID()}`;
            await taskAndMilestone.createTask(ctx, projectId, {
              id,
              title: body.title,
              description: body.description,
              milestoneId: body.milestoneId,
              assigneeId: body.assigneeId,
              priority: body.priority,
              dueDate: body.dueDate,
            });
            return json({ ok: true, id }, 201);
          }
          if (request.method === "PATCH" && itemId) {
            const body = (await request.json()) as { status?: "todo" | "in_progress" | "review" | "done" };
            if (!body.status) return json({ ok: false, error: "status is required" }, 400);
            const updated = await taskAndMilestone.updateTaskStatus(ctx, projectId, itemId, body.status);
            if (!updated) return json({ ok: false, error: "Task not found" }, 404);
            return json({ ok: true, id: itemId, status: body.status });
          }
          if (request.method === "DELETE" && itemId) {
            const deleted = await taskAndMilestone.deleteTask(ctx, projectId, itemId);
            return json({ ok: true, deleted });
          }
        }

        if (subresource === "milestones") {
          if (request.method === "GET") {
            return json({ ok: true, milestones: await taskAndMilestone.listMilestones(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              title?: string;
              description?: string;
              dueDate?: string;
              weight?: number;
              orderIndex?: number;
            };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = `mst_${crypto.randomUUID()}`;
            await taskAndMilestone.createMilestone(ctx, projectId, {
              id,
              title: body.title,
              description: body.description,
              dueDate: body.dueDate,
              weight: body.weight,
              orderIndex: body.orderIndex,
            });
            return json({ ok: true, id }, 201);
          }
          if (request.method === "PATCH" && itemId) {
            const body = (await request.json()) as { status?: "pending" | "in_progress" | "completed" | "blocked" };
            if (!body.status) return json({ ok: false, error: "status is required" }, 400);
            const updated = await taskAndMilestone.updateMilestoneStatus(ctx, projectId, itemId, body.status);
            if (!updated) return json({ ok: false, error: "Milestone not found" }, 404);
            return json({ ok: true, id: itemId, status: body.status });
          }
          if (request.method === "DELETE" && itemId) {
            const deleted = await taskAndMilestone.deleteMilestone(ctx, projectId, itemId);
            return json({ ok: true, deleted });
          }
        }

        if (subresource === "risk-signals" && request.method === "GET") {
          const signals = await taskAndMilestone.listRiskSignals(ctx, projectId);
          return json({ ok: true, signals, riskSignals: signals });
        }

        if (subresource === "material-requests") {
          if (request.method === "GET") {
            return json({ ok: true, materialRequests: await siteOpsExtended.listMaterialRequests(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              item?: string;
              unit?: string;
              qty?: number;
              needDate?: string;
              reason?: string;
              notes?: string;
            };
            if (!body.item || typeof body.qty !== "number") {
              return json({ ok: false, error: "item and qty are required" }, 400);
            }
            const id = `mrq_${crypto.randomUUID()}`;
            await siteOpsExtended.createMaterialRequest(ctx, projectId, {
              id,
              item: body.item,
              unit: body.unit,
              qty: body.qty,
              needDate: body.needDate,
              reason: body.reason,
              notes: body.notes,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "safety") {
          if (request.method === "GET") {
            return json({ ok: true, incidents: await siteOpsExtended.listSafetyIncidents(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              description?: string;
              severity?: "near_miss" | "first_aid" | "minor" | "major" | "fatal";
              category?: string;
              location?: string;
              actionTaken?: string;
              incidentDate?: string;
            };
            if (!body.description || !body.severity) {
              return json({ ok: false, error: "description and severity are required" }, 400);
            }
            const id = `saf_${crypto.randomUUID()}`;
            await siteOpsExtended.createSafetyIncident(ctx, projectId, {
              id,
              description: body.description,
              severity: body.severity,
              category: body.category,
              location: body.location,
              actionTaken: body.actionTaken,
              incidentDate: body.incidentDate,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "inspections") {
          if (request.method === "GET") {
            return json({ ok: true, inspections: await siteOpsExtended.listInspections(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              type?: string;
              scope?: string;
              scheduledDate?: string;
              inspectorName?: string;
              observations?: string;
            };
            if (!body.type) return json({ ok: false, error: "type is required" }, 400);
            const id = `ins_${crypto.randomUUID()}`;
            await siteOpsExtended.createInspection(ctx, projectId, {
              id,
              type: body.type,
              scope: body.scope,
              scheduledDate: body.scheduledDate,
              inspectorName: body.inspectorName,
              observations: body.observations,
            });
            return json({ ok: true, id }, 201);
          }
          if (request.method === "PATCH" && itemId) {
            const body = (await request.json()) as { result?: string };
            if (!body.result) return json({ ok: false, error: "result is required" }, 400);
            const phaseB = new PhaseBParityRepository(env.DB);
            const updated = await phaseB.updateInspectionResult(ctx, projectId, itemId, body.result);
            if (!updated) return json({ ok: false, error: "Inspection not found" }, 404);
            return json({ ok: true, id: itemId });
          }
        }

        if (subresource === "punch") {
          if (request.method === "GET") {
            return json({ ok: true, punchItems: await siteOpsExtended.listPunchItems(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              location?: string;
              defect?: string;
              trade?: string;
              severity?: string;
              unitId?: string;
              assignedTo?: string;
              dueDate?: string;
            };
            if (!body.location || !body.defect) {
              return json({ ok: false, error: "location and defect are required" }, 400);
            }
            const id = `pnc_${crypto.randomUUID()}`;
            await siteOpsExtended.createPunchItem(ctx, projectId, {
              id,
              location: body.location,
              defect: body.defect,
              trade: body.trade,
              severity: body.severity,
              unitId: body.unitId,
              assignedTo: body.assignedTo,
              dueDate: body.dueDate,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "measurement-book") {
          if (request.method === "PATCH" && itemId) {
            const body = await request.json().catch(() => null) as { status?: unknown } | null;
            if (body?.status !== "verified") {
              return json({ ok: false, error: "Only verification is supported." }, 400);
            }
            const updated = await siteOpsExtended.verifyMeasurement(ctx, projectId, itemId);
            if (!updated) return json({ ok: false, error: "Entry unavailable or no longer recorded." }, 409);
            return json({ ok: true, updated });
          }
          if (request.method === "GET") {
            if (itemId === "unlinked") {
              return json({ ok: true, entries: await siteOpsExtended.listUnlinkedMb(ctx, projectId) });
            }
            return json({ ok: true, entries: await siteOpsExtended.listMeasurementBook(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              mbNo?: string;
              pageNo?: number;
              boqItemId?: string;
              description?: string;
              location?: string;
              blockId?: string;
              floorId?: string;
              unit?: string;
              length?: number;
              breadth?: number;
              depth?: number;
              qty?: number;
              rate?: number;
              notes?: string;
            };
            if (!body.mbNo || !body.description || typeof body.qty !== "number") {
              return json({ ok: false, error: "mbNo, description, and qty are required" }, 400);
            }
            const id = `mb_${crypto.randomUUID()}`;
            await siteOpsExtended.createMeasurementBookEntry(ctx, projectId, {
              id,
              mbNo: body.mbNo,
              pageNo: body.pageNo,
              boqItemId: body.boqItemId,
              description: body.description,
              location: body.location,
              blockId: body.blockId,
              floorId: body.floorId,
              unit: body.unit,
              length: body.length,
              breadth: body.breadth,
              depth: body.depth,
              qty: body.qty,
              rate: body.rate,
              notes: body.notes,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "share-links") {
          if (request.method === "GET") {
            return json({ ok: true, shareLinks: await crmAndPortal.listShareLinks(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              token?: string;
              label?: string;
              passwordHash?: string;
              expiresAt?: string;
              allowDownload?: boolean;
              maxViews?: number;
            };
            const id = `shl_${crypto.randomUUID()}`;
            const token = body.token || crypto.randomUUID().replace(/-/g, "");
            await crmAndPortal.createShareLink(ctx, projectId, {
              id,
              token,
              label: body.label,
              passwordHash: body.passwordHash,
              expiresAt: body.expiresAt,
              allowDownload: body.allowDownload,
              maxViews: body.maxViews,
            });
            return json({ ok: true, id, token }, 201);
          }
          if (request.method === "PATCH" && itemId) {
            const body = (await request.json()) as {
              label?: string | null;
              expiresAt?: string | null;
              allowDownload?: boolean;
              maxViews?: number | null;
              revokedAt?: string | null;
            };
            const updated = await crmAndPortal.updateShareLink(ctx, projectId, itemId, body);
            if (!updated) return json({ ok: false, error: "Share link not found" }, 404);
            return json({ ok: true, id: itemId });
          }
        }

        if (subresource === "handover-signatures") {
          if (request.method === "GET") {
            return json({ ok: true, signatures: await crmAndPortal.listHandoverSignatures(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { signatureData?: string };
            if (!body.signatureData) return json({ ok: false, error: "signatureData is required" }, 400);
            const id = `hnd_${crypto.randomUUID()}`;
            await crmAndPortal.createHandoverSignature(ctx, projectId, { id, signatureData: body.signatureData });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "dpr") {
          if (request.method === "GET") {
            return json({ ok: true, dprs: await siteOps.listDprMessages(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { transcriptText?: string; voiceAudioUrl?: string; photoLat?: number; photoLon?: number };
            const id = `dpr_${crypto.randomUUID()}`;
            await siteOps.createDprMessage(ctx, projectId, { id, ...body });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "invoices") {
          if (request.method === "GET") {
            return json({ ok: true, invoices: await finance.listInvoices(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              invoiceNumber?: string;
              issueDate?: string;
              dueDate?: string;
              subtotal?: number;
              gstRate?: number;
              tdsRate?: number;
            };
            if (!body.invoiceNumber || !body.issueDate || typeof body.subtotal !== "number") {
              return json({ ok: false, error: "invoiceNumber, issueDate, and subtotal are required" }, 400);
            }
            const id = `inv_${crypto.randomUUID()}`;
            await finance.createInvoice(ctx, projectId, {
              id,
              invoiceNumber: body.invoiceNumber,
              issueDate: body.issueDate,
              dueDate: body.dueDate,
              subtotal: body.subtotal,
              gstRate: body.gstRate,
              tdsRate: body.tdsRate,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "expenses") {
          if (request.method === "GET") {
            return json({ ok: true, expenses: await finance.listExpenses(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              category?: string;
              description?: string;
              amount?: number;
              gst?: number;
              paidTo?: string;
              paidVia?: string;
              refNo?: string;
              expenseDate?: string;
            };
            if (!body.category || !body.description || typeof body.amount !== "number") {
              return json({ ok: false, error: "category, description, and amount are required" }, 400);
            }
            const id = `exp_${crypto.randomUUID()}`;
            await finance.createExpense(ctx, projectId, {
              id,
              category: body.category,
              description: body.description,
              amount: body.amount,
              gst: body.gst,
              paidTo: body.paidTo,
              paidVia: body.paidVia,
              refNo: body.refNo,
              expenseDate: body.expenseDate,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "purchase-orders") {
          if (request.method === "GET") {
            return json({ ok: true, purchaseOrders: await procurement.listPurchaseOrders(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { vendorId?: string; poNumber?: string; totalAmount?: number; taxAmount?: number };
            if (!body.vendorId || !body.poNumber || typeof body.totalAmount !== "number") {
              return json({ ok: false, error: "vendorId, poNumber, and totalAmount are required" }, 400);
            }
            const id = `po_${crypto.randomUUID()}`;
            await procurement.createPurchaseOrder(ctx, projectId, {
              id,
              vendorId: body.vendorId,
              poNumber: body.poNumber,
              totalAmount: body.totalAmount,
              taxAmount: body.taxAmount,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "drawings") {
          if (request.method === "GET") {
            return json({ ok: true, drawings: await procurement.listDrawings(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              title?: string;
              discipline?: string;
              drawingNumber?: string;
              currentFileKey?: string;
              fileFormat?: string;
              status?: string;
            };
            if (!body.title || !body.drawingNumber || !body.currentFileKey) {
              return json({ ok: false, error: "title, drawingNumber, and currentFileKey are required" }, 400);
            }
            const id = `drw_${crypto.randomUUID()}`;
            await procurement.createDrawing(ctx, projectId, {
              id,
              title: body.title,
              discipline: body.discipline,
              drawingNumber: body.drawingNumber,
              currentFileKey: body.currentFileKey,
              fileFormat: body.fileFormat,
              status: body.status,
            });
            return json({ ok: true, id }, 201);
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE 7 OPERATIONS ROUTES (BOQ, INVENTORY, LABOUR, ATTENDANCE, CHAT) ─

    if (
      url.pathname.startsWith("/api/chat/") ||
      /^\/api\/projects\/[^/]+\/(boq|inventory|labour|attendance)(\/|$)/.test(url.pathname)
    ) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const ops7 = new Phase7OperationsRepository(env.DB);

      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }
        if (url.pathname === "/api/chat/channels") {
          if (request.method === "GET") {
            return json({ ok: true, channels: await ops7.listChatChannels(ctx) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { name?: string; description?: string };
            if (!body.name) return json({ ok: false, error: "name required" }, 400);
            const created = await ops7.createChatChannel(ctx, {
              id: `ch_${crypto.randomUUID()}`,
              name: body.name,
              description: body.description,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const chatMsgMatch = url.pathname.match(/^\/api\/chat\/channels\/([^/]+)\/messages$/);
        if (chatMsgMatch) {
          const channelId = chatMsgMatch[1];
          if (request.method === "GET") {
            return json({ ok: true, messages: await ops7.listChatMessages(ctx, channelId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { body?: string; parentId?: string; senderName?: string; mentions?: string[] };
            if (!body.body) return json({ ok: false, error: "body required" }, 400);
            const posted = await ops7.postChatMessage(ctx, channelId, {
              id: `msg_${crypto.randomUUID()}`,
              body: body.body,
              parentId: body.parentId,
              senderName: body.senderName,
              mentions: body.mentions,
            });
            return json({ ok: true, ...posted }, 201);
          }
        }

        const boqMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/boq(?:\/([^/]+))?$/);
        if (boqMatch) {
          const [, projectId, itemId] = boqMatch;
          if (!itemId && request.method === "GET") {
            return json({ ok: true, items: await ops7.listBoqItems(ctx, projectId) });
          }
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { itemCode?: string; itemName?: string; unit?: string; qty?: number; rate?: number; status?: BoqStatus };
            if (!body.itemName || body.qty === undefined || body.rate === undefined) {
              return json({ ok: false, error: "itemName, qty, and rate required" }, 400);
            }
            const created = await ops7.createBoqItem(ctx, projectId, {
              id: `boq_${crypto.randomUUID()}`,
              itemCode: body.itemCode,
              itemName: body.itemName,
              unit: body.unit,
              qty: Number(body.qty),
              rate: Number(body.rate),
              status: body.status,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: BoqStatus };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await ops7.updateBoqItemStatus(ctx, projectId, itemId, body.status);
            return json({ ok: true, updated });
          }
        }

        const invMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/inventory$/);
        if (invMatch) {
          const projectId = invMatch[1];
          if (request.method === "GET") {
            return json({ ok: true, transactions: await ops7.listInventoryTransactions(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              txnDate?: string;
              material?: string;
              unit?: string;
              qty?: number;
              direction?: InventoryDirection;
              source?: string;
              refNo?: string;
              poId?: string;
              notes?: string;
            };
            if (!body.material || !body.qty || !body.direction) {
              return json({ ok: false, error: "material, qty, and direction required" }, 400);
            }
            const created = await ops7.recordInventoryTransaction(ctx, projectId, {
              id: `invtx_${crypto.randomUUID()}`,
              txnDate: body.txnDate,
              material: body.material,
              unit: body.unit,
              qty: Number(body.qty),
              direction: body.direction,
              source: body.source,
              refNo: body.refNo,
              poId: body.poId,
              notes: body.notes,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const labMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/labour$/);
        if (labMatch) {
          const projectId = labMatch[1];
          if (request.method === "GET") {
            return json({ ok: true, workers: await ops7.listLabourRegister(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { name?: string; trade?: string; wage?: number; joined?: string };
            if (!body.name) return json({ ok: false, error: "name required" }, 400);
            const created = await ops7.createLabourWorker(ctx, projectId, {
              id: `lab_${crypto.randomUUID()}`,
              name: body.name,
              trade: body.trade,
              wage: body.wage,
              joined: body.joined,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const attMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/attendance$/);
        if (attMatch) {
          const projectId = attMatch[1];
          if (request.method === "GET") {
            const date = url.searchParams.get("date") || undefined;
            return json({ ok: true, records: await ops7.listAttendance(ctx, projectId, date) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as {
              attendeeKind?: AttendanceKind;
              labourId?: string;
              profileId?: string;
              attendeeName?: string;
              date?: string;
              status?: AttendanceStatus;
              inTime?: string;
              outTime?: string;
              hours?: number;
              source?: string;
            };
            if (!body.attendeeKind || !body.attendeeName) {
              return json({ ok: false, error: "attendeeKind and attendeeName required" }, 400);
            }
            const created = await ops7.recordAttendance(ctx, projectId, {
              id: `att_${crypto.randomUUID()}`,
              attendeeKind: body.attendeeKind,
              labourId: body.labourId,
              profileId: body.profileId,
              attendeeName: body.attendeeName,
              date: body.date,
              status: body.status,
              inTime: body.inTime,
              outTime: body.outTime,
              hours: body.hours,
              source: body.source,
            });
            return json({ ok: true, ...created }, 201);
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE 8 SITE CONTROLS ROUTES (RFI, CHANGE ORDERS, RA BILLS) ─────────

    if (
      url.pathname === "/api/delegations" ||
      /^\/api\/delegations\/[^/]+\/revoke$/.test(url.pathname) ||
      /^\/api\/access-requests\/[^/]+\/(approve|reject)$/.test(url.pathname) ||
      url.pathname === "/api/dpr" ||
      /^\/api\/dpr\/[^/]+(\/delivery-log)?$/.test(url.pathname) ||
      /^\/api\/projects\/[^/]+\/(rfi|change-orders|ra-bills|corrective-actions|shifts|issues|time-entries|deliverables|members|access-requests|partners|spatial)(\/|$)/.test(url.pathname)
    ) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const sc8 = new Phase8SiteControlsRepository(env.DB);

      try {
        const isAccessRequestPost =
          request.method === "POST" &&
          /^\/api\/projects\/[^/]+\/access-requests$/.test(url.pathname);
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS" && !isAccessRequestPost) {
          assertWriteRole(ctx);
        }

        if (url.pathname === "/api/delegations") {
          if (request.method === "GET") {
            return json({ ok: true, delegations: await sc8.listDelegations(ctx) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { toUser?: string; resource?: string; startAt?: string; endAt?: string; reason?: string };
            if (!body.toUser || !body.resource || !body.startAt || !body.endAt) {
              return json({ ok: false, error: "toUser, resource, startAt, and endAt required" }, 400);
            }
            const created = await sc8.createDelegation(ctx, {
              id: `dlg_${crypto.randomUUID()}`,
              toUser: body.toUser,
              resource: body.resource,
              startAt: body.startAt,
              endAt: body.endAt,
              reason: body.reason,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const dlgRevokeMatch = url.pathname.match(/^\/api\/delegations\/([^/]+)\/revoke$/);
        if (dlgRevokeMatch && request.method === "POST") {
          const revoked = await sc8.revokeDelegation(ctx, dlgRevokeMatch[1]);
          return json({ ok: true, revoked });
        }

        const rfiMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/rfi(?:\/([^/]+))?$/);
        if (rfiMatch) {
          const [, projectId, rfiId] = rfiMatch;
          if (!rfiId && request.method === "GET") {
            return json({ ok: true, rfis: await sc8.listRfis(ctx, projectId) });
          }
          if (!rfiId && request.method === "POST") {
            const body = (await request.json()) as { no?: string; subject?: string; question?: string; category?: string; dueDate?: string };
            if (!body.no || !body.subject || !body.question) {
              return json({ ok: false, error: "no, subject, and question required" }, 400);
            }
            const created = await sc8.createRfi(ctx, projectId, {
              id: `rfi_${crypto.randomUUID()}`,
              no: body.no,
              subject: body.subject,
              question: body.question,
              category: body.category,
              dueDate: body.dueDate,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (rfiId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: RfiStatus; response?: string };
            const updated = await sc8.updateRfi(ctx, projectId, rfiId, body);
            return json({ ok: true, updated });
          }
        }

        const coMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/change-orders(?:\/([^/]+))?$/);
        if (coMatch) {
          const [, projectId, coId] = coMatch;
          if (!coId && request.method === "GET") {
            return json({ ok: true, changeOrders: await sc8.listChangeOrders(ctx, projectId) });
          }
          if (!coId && request.method === "POST") {
            const body = (await request.json()) as { no?: string; description?: string; scopeChange?: string; costImpact?: number; scheduleImpact?: number; reason?: string };
            if (!body.no || !body.description) {
              return json({ ok: false, error: "no and description required" }, 400);
            }
            const created = await sc8.createChangeOrder(ctx, projectId, {
              id: `co_${crypto.randomUUID()}`,
              no: body.no,
              description: body.description,
              scopeChange: body.scopeChange,
              costImpact: body.costImpact,
              scheduleImpact: body.scheduleImpact,
              reason: body.reason,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (coId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: ChangeOrderStatus };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await sc8.updateChangeOrderStatus(ctx, projectId, coId, body.status);
            return json({ ok: true, updated });
          }
        }

        const raMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/ra-bills(?:\/([^/]+))?$/);
        if (raMatch) {
          const [, projectId, billId] = raMatch;
          if (!billId && request.method === "GET") {
            return json({ ok: true, raBills: await sc8.listRaBills(ctx, projectId) });
          }
          if (!billId && request.method === "POST") {
            const body = (await request.json()) as { no?: string; subcontractor?: string; scope?: string; billAmount?: number; cumulative?: number; retentionPct?: number; mbIds?: string[]; billDate?: string };
            if (!body.no || typeof body.billAmount !== "number") {
              return json({ ok: false, error: "no and billAmount required" }, 400);
            }
            const created = await sc8.createRaBill(ctx, projectId, {
              id: `ra_${crypto.randomUUID()}`,
              mbIds: body.mbIds,
              no: body.no,
              subcontractor: body.subcontractor,
              scope: body.scope,
              billAmount: body.billAmount,
              cumulative: body.cumulative,
              retentionPct: body.retentionPct,
              billDate: body.billDate,
            });
            if ("error" in created) return json({ ok: false, error: created.error }, created.status);
            return json({ ok: true, ...created }, 201);
          }
          if (billId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: RaBillStatus; paidAmount?: number };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await sc8.updateRaBillStatus(ctx, projectId, billId, {
              status: body.status,
              paidAmount: body.paidAmount,
            });
            return json({ ok: true, updated });
          }
        }

        const caMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/corrective-actions(?:\/([^/]+))?$/);
        if (caMatch) {
          const [, projectId, actionId] = caMatch;
          if (!actionId && request.method === "GET") {
            return json({ ok: true, actions: await sc8.listCorrectiveActions(ctx, projectId) });
          }
          if (!actionId && request.method === "POST") {
            const body = (await request.json()) as { description?: string; priority?: CorrectivePriority; assignedTo?: string; dueDate?: string; inspectionId?: string };
            if (!body.description) return json({ ok: false, error: "description required" }, 400);
            const created = await sc8.createCorrectiveAction(ctx, projectId, {
              id: `ca_${crypto.randomUUID()}`,
              description: body.description,
              priority: body.priority,
              assignedTo: body.assignedTo,
              dueDate: body.dueDate,
              inspectionId: body.inspectionId,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (actionId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: CorrectiveStatus };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await sc8.updateCorrectiveActionStatus(ctx, projectId, actionId, body.status);
            return json({ ok: true, updated });
          }
        }

        const shiftMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/shifts$/);
        if (shiftMatch) {
          const projectId = shiftMatch[1];
          if (request.method === "GET") {
            const date = url.searchParams.get("date") || undefined;
            return json({ ok: true, shifts: await sc8.listShifts(ctx, projectId, date) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { labourId?: string; workerName?: string; shiftDate?: string; shiftName?: ShiftName; startTime?: string; endTime?: string; notes?: string };
            const created = await sc8.createShift(ctx, projectId, {
              id: `shf_${crypto.randomUUID()}`,
              labourId: body.labourId,
              workerName: body.workerName,
              shiftDate: body.shiftDate,
              shiftName: body.shiftName,
              startTime: body.startTime,
              endTime: body.endTime,
              notes: body.notes,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const issueMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/issues(?:\/([^/]+))?$/);
        if (issueMatch) {
          const [, projectId, issueId] = issueMatch;
          if (!issueId && request.method === "GET") {
            return json({ ok: true, issues: await sc8.listIssues(ctx, projectId) });
          }
          if (!issueId && request.method === "POST") {
            const body = (await request.json()) as { title?: string; description?: string; severity?: string };
            if (!body.title) return json({ ok: false, error: "title required" }, 400);
            const created = await sc8.createIssue(ctx, projectId, {
              id: `iss_${crypto.randomUUID()}`,
              title: body.title,
              description: body.description,
              severity: body.severity,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (issueId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: string };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await sc8.updateIssueStatus(ctx, projectId, issueId, body.status);
            return json({ ok: true, updated });
          }
        }

        const timeMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/time-entries$/);
        if (timeMatch) {
          const projectId = timeMatch[1];
          if (request.method === "GET") {
            return json({ ok: true, entries: await sc8.listTimeEntries(ctx, projectId) });
          }
          if (request.method === "POST") {
            const body = (await request.json()) as { date?: string; activity?: string; hours?: number; billable?: boolean; rate?: number; notes?: string };
            if (!body.activity || typeof body.hours !== "number") {
              return json({ ok: false, error: "activity and hours required" }, 400);
            }
            const created = await sc8.createTimeEntry(ctx, projectId, {
              id: `te_${crypto.randomUUID()}`,
              date: body.date,
              activity: body.activity,
              hours: body.hours,
              billable: body.billable,
              rate: body.rate,
              notes: body.notes,
            });
            return json({ ok: true, ...created }, 201);
          }
        }

        const delivMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/deliverables(?:\/([^/]+))?$/);
        if (delivMatch) {
          const [, projectId, delivId] = delivMatch;
          if (!delivId && request.method === "GET") {
            return json({ ok: true, deliverables: await sc8.listDeliverables(ctx, projectId) });
          }
          if (!delivId && request.method === "POST") {
            const body = (await request.json()) as { phaseId?: string; title?: string; docType?: string; dueDate?: string };
            if (!body.title || !body.docType) {
              return json({ ok: false, error: "title and docType required" }, 400);
            }
            const created = await sc8.createDeliverable(ctx, projectId, {
              id: `dlv_${crypto.randomUUID()}`,
              phaseId: body.phaseId,
              title: body.title,
              docType: body.docType,
              dueDate: body.dueDate,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (delivId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: string };
            if (!body.status) return json({ ok: false, error: "status required" }, 400);
            const updated = await sc8.updateDeliverableStatus(ctx, projectId, delivId, body.status);
            return json({ ok: true, updated });
          }
        }

        const membersMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/members(?:\/([^/]+))?$/);
        if (membersMatch) {
          const [, projectId, profileId] = membersMatch;
          if (!profileId && request.method === "POST") {
            const body = (await request.json()) as { profileId?: string; role?: string };
            if (!body.profileId || !body.role) {
              return json({ ok: false, error: "profileId and role required" }, 400);
            }
            await sc8.addProjectMember(ctx, projectId, body.profileId, body.role);
            return json({ ok: true }, 201);
          }
          if (profileId && request.method === "DELETE") {
            const removed = await sc8.removeProjectMember(ctx, projectId, profileId);
            return json({ ok: true, removed });
          }
        }

        const accessReqMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/access-requests$/);
        if (accessReqMatch) {
          const [, projectId] = accessReqMatch;
          if (request.method === "GET") {
            return json({ ok: true, requests: await sc8.listPendingAccessRequests(ctx, projectId) });
          }
          if (request.method === "POST") {
            const id = `par_${crypto.randomUUID()}`;
            await sc8.requestProjectAccess(ctx, projectId, id);
            return json({ ok: true, id }, 201);
          }
        }

        const partnerMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/partners(?:\/([^/]+))?$/);
        if (partnerMatch) {
          const [, projectId, partnerId] = partnerMatch;
          if (!partnerId && request.method === "GET") {
            return json({ ok: true, partners: await sc8.listProjectPartners(ctx, projectId) });
          }
          if (!partnerId && request.method === "POST") {
            const body = await parseJsonBody<{ scope?: PartnerScope; inviteCode?: string }>(request);
            const scope: PartnerScope =
              body?.scope === "contributor" || body?.scope === "manager" ? body.scope : "viewer";
            const inviteCode =
              body?.inviteCode?.trim() || crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
            const created = await sc8.invitePartnerOrg(ctx, projectId, {
              id: `ppo_${crypto.randomUUID()}`,
              scope,
              inviteCode,
            });
            return json({ ok: true, ...created }, 201);
          }
          if (partnerId && request.method === "PATCH") {
            const body = await parseJsonBody<{ scope?: PartnerScope }>(request);
            if (body?.scope !== "viewer" && body?.scope !== "contributor" && body?.scope !== "manager") {
              return json({ ok: false, error: "valid scope (viewer, contributor, manager) required" }, 400);
            }
            const updated = await sc8.updatePartnerScope(ctx, projectId, partnerId, body.scope);
            return json({ ok: true, updated });
          }
          if (partnerId && request.method === "DELETE") {
            const revoked = await sc8.revokePartnerOrg(ctx, projectId, partnerId);
            return json({ ok: true, revoked });
          }
        }

        const spatialMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/spatial(?:\/([^/]+)\/([^/]+))?$/);
        if (spatialMatch) {
          const [, projectId, levelRaw, nodeId] = spatialMatch;
          const isValidSpatialLevel = (val: unknown): val is SpatialLevel =>
            val === "site" || val === "building" || val === "floor" || val === "zone" || val === "room";

          if (!levelRaw && !nodeId && request.method === "GET") {
            return json({ ok: true, ...(await sc8.getProjectSpatialHierarchy(ctx, projectId)) });
          }
          if (!levelRaw && !nodeId && request.method === "POST") {
            const body = await parseJsonBody<Record<string, unknown>>(request);
            if (!body || !isValidSpatialLevel(body.level)) {
              return json({ ok: false, error: "valid level (site, building, floor, zone, room) required" }, 400);
            }
            const created = await sc8.createSpatialNode(ctx, projectId, body.level, body);
            return json({ ok: true, ...created }, 201);
          }
          if (levelRaw && nodeId && request.method === "DELETE") {
            if (!isValidSpatialLevel(levelRaw)) {
              return json({ ok: false, error: "valid level (site, building, floor, zone, room) required" }, 400);
            }
            const deleted = await sc8.deleteSpatialNode(ctx, projectId, levelRaw, nodeId);
            return json({ ok: true, deleted });
          }
        }

        const reviewAccessMatch = url.pathname.match(/^\/api\/access-requests\/([^/]+)\/(approve|reject)$/);
        if (reviewAccessMatch && request.method === "POST") {
          const [, requestId, action] = reviewAccessMatch;
          const updated = await sc8.reviewAccessRequest(ctx, requestId, action === "approve" ? "approved" : "rejected");
          return json({ ok: true, updated });
        }

        if (url.pathname === "/api/dpr" && request.method === "GET") {
          const limit = Number(url.searchParams.get("limit") || "50");
          return json({ ok: true, messages: await sc8.listDprMessages(ctx, Number.isFinite(limit) ? limit : 50) });
        }

        const dprLogMatch = url.pathname.match(/^\/api\/dpr\/([^/]+)\/delivery-log$/);
        if (dprLogMatch && request.method === "GET") {
          return json({ ok: true, logs: await sc8.listDprDeliveryLog(ctx, dprLogMatch[1]) });
        }

        const dprGetMatch = url.pathname.match(/^\/api\/dpr\/([^/]+)$/);
        if (dprGetMatch && request.method === "GET") {
          return json({ ok: true, message: await sc8.getDprMessage(ctx, dprGetMatch[1]) });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PLATFORM ADMIN ROUTES ────────────────────────────────────────────────

    if (url.pathname.startsWith("/api/platform/")) {
      const auth = await authenticateRequest(request);
      if (!auth) {
        return json({ ok: false, error: "authentication required" }, 401);
      }
      try {
        await assertPlatformAdmin(env.DB, auth.sub);
        const platformRepo = new Phase8SiteControlsRepository(env.DB);

        if (url.pathname === "/api/platform/overview" && request.method === "GET") {
          const overview = await platformRepo.listPlatformOverview();
          return json({ ok: true, overview });
        }

        if (url.pathname === "/api/platform/orgs" && request.method === "GET") {
          const rawLimit = Number(url.searchParams.get("limit") || "100");
          const orgs = await platformRepo.listPlatformOrgs(Number.isFinite(rawLimit) ? rawLimit : 100);
          return json({ ok: true, orgs });
        }

        if (url.pathname === "/api/platform/signup-requests" && request.method === "GET") {
          const status = url.searchParams.get("status") || undefined;
          const requests = await platformRepo.listPlatformSignupRequests(status);
          return json({ ok: true, requests });
        }

        const signupReviewMatch = url.pathname.match(/^\/api\/platform\/signup-requests\/([^/]+)\/(approve|reject)$/);
        if (signupReviewMatch && request.method === "POST") {
          const [, requestId, action] = signupReviewMatch;
          const decision = action === "approve" ? "approved" : "rejected";
          const updated = await platformRepo.reviewPlatformSignupRequest(requestId, decision, auth.sub);
          if (!updated) {
            return json({ ok: false, error: "Signup request not found or already reviewed" }, 404);
          }
          return json({ ok: true, id: requestId, status: decision });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE B PARITY ROUTES (SITE OPS, APPROVALS, ANALYTICS, CALENDAR, SEARCH, QUOTAS) ─

    const phaseBProjMatch = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/(materials|submittals|permits|worklogs|equipment|approvals)(?:\/(decide))?$/
    );
    if (phaseBProjMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const [, projectId, subresource, action] = phaseBProjMatch;
      const phaseB = new PhaseBParityRepository(env.DB);

      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }

        if (subresource === "materials") {
          if (request.method === "GET") return json({ ok: true, materials: await phaseB.listMaterials(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { material?: string; quantity?: string; supplier?: string; deliveryDate?: string | null };
            if (!body.material) return json({ ok: false, error: "material is required" }, 400);
            const id = `mat_${crypto.randomUUID()}`;
            await phaseB.createMaterial(ctx, projectId, { id, material: body.material, quantity: body.quantity, supplier: body.supplier, deliveryDate: body.deliveryDate });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "submittals") {
          if (request.method === "GET") return json({ ok: true, submittals: await phaseB.listSubmittals(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { no?: string; type?: string; title?: string; description?: string };
            if (!body.no || !body.type || !body.title) return json({ ok: false, error: "no, type, and title are required" }, 400);
            const id = `sub_${crypto.randomUUID()}`;
            await phaseB.createSubmittal(ctx, projectId, { id, no: body.no, type: body.type, title: body.title, description: body.description });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "permits") {
          if (request.method === "GET") return json({ ok: true, permits: await phaseB.listPermits(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { kind?: string; issuingAuthority?: string; refNo?: string; appliedAt?: string; cost?: number };
            if (!body.kind) return json({ ok: false, error: "kind is required" }, 400);
            const id = `prm_${crypto.randomUUID()}`;
            await phaseB.createPermit(ctx, projectId, { id, kind: body.kind, issuingAuthority: body.issuingAuthority, refNo: body.refNo, appliedAt: body.appliedAt, cost: body.cost });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "worklogs") {
          if (request.method === "GET") return json({ ok: true, worklogs: await phaseB.listWorklogs(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { profileId?: string; date?: string; activity?: string; hours?: number; notes?: string; taskId?: string };
            if (!body.date || !body.activity || typeof body.hours !== "number") {
              return json({ ok: false, error: "date, activity, and hours are required" }, 400);
            }
            const id = `wrk_${crypto.randomUUID()}`;
            await phaseB.createWorklog(ctx, projectId, { id, profileId: body.profileId, date: body.date, activity: body.activity, hours: body.hours, notes: body.notes, taskId: body.taskId });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "equipment") {
          if (request.method === "GET") return json({ ok: true, equipment: await phaseB.listEquipment(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { name?: string; assetNo?: string; type?: string; ownership?: string; ratePerDay?: number; operatorName?: string; notes?: string };
            if (!body.name) return json({ ok: false, error: "name is required" }, 400);
            const id = `eqp_${crypto.randomUUID()}`;
            await phaseB.createEquipment(ctx, projectId, { id, name: body.name, assetNo: body.assetNo, type: body.type, ownership: body.ownership, ratePerDay: body.ratePerDay, operatorName: body.operatorName, notes: body.notes });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "approvals") {
          if (!action && request.method === "GET") {
            return json({ ok: true, approvals: await phaseB.listPendingApprovals(ctx, projectId) });
          }
          if (action === "decide" && request.method === "POST") {
            const body = (await request.json()) as { kind?: "changeorder" | "rabill" | "po"; id?: string; decision?: "approved" | "rejected" };
            if (!body.kind || !body.id || !body.decision) {
              return json({ ok: false, error: "kind, id, and decision are required" }, 400);
            }
            const ok = await phaseB.decideApproval(ctx, projectId, body.kind, body.id, body.decision);
            if (!ok) return json({ ok: false, error: "Approval item not found" }, 404);
            return json({ ok: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const phaseBOrgMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/(analytics|calendar|quotas)$/);
    if (phaseBOrgMatch && request.method === "GET") {
      const [, orgId, kind] = phaseBOrgMatch;
      const tenant = await requireTenantContext(orgId);
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseB = new PhaseBParityRepository(env.DB);
      try {
        if (kind === "analytics") return json({ ok: true, analytics: await phaseB.getOrgAnalytics(tenant.ctx, orgId) });
        if (kind === "calendar") return json({ ok: true, items: await phaseB.getOrgCalendar(tenant.ctx, orgId) });
        if (kind === "quotas") {
          const data = await phaseB.getOrgQuotas(tenant.ctx, orgId);
          return json({ ok: true, ...data });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/search" && request.method === "GET") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) return json({ ok: true, hits: [] });
      const phaseB = new PhaseBParityRepository(env.DB);
      try {
        return json({ ok: true, hits: await phaseB.globalSearch(tenant.ctx, q) });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE C PARITY ROUTES (FINANCE, PROCUREMENT & CONSULTANCY) ────────────

    const phaseCProjMatch = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/(retainers|rate-cards|po-receipts|quotes|financial-summary)(?:\/([^/]+))?$/
    );
    if (phaseCProjMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const [, projectId, subresource, itemId] = phaseCProjMatch;
      const phaseC = new PhaseCParityRepository(env.DB);
      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }

        if (subresource === "retainers") {
          if (!itemId && request.method === "GET") return json({ ok: true, retainers: await phaseC.listRetainers(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { title?: string; monthlyAmount?: number; startDate?: string; endDate?: string | null; billingDay?: number };
            if (!body.title || typeof body.monthlyAmount !== "number") return json({ ok: false, error: "title and monthlyAmount are required" }, 400);
            const id = `ret_${crypto.randomUUID()}`;
            await phaseC.createRetainer(ctx, projectId, { id, title: body.title, monthlyAmount: body.monthlyAmount, startDate: body.startDate, endDate: body.endDate, billingDay: body.billingDay });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { title?: string; monthlyAmount?: number; status?: string; endDate?: string | null; billingDay?: number };
            const ok = await phaseC.updateRetainer(ctx, projectId, itemId, body);
            if (!ok) return json({ ok: false, error: "Retainer not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseC.deleteRetainer(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "Retainer not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }

        if (subresource === "rate-cards") {
          if (!itemId && request.method === "GET") return json({ ok: true, rateCards: await phaseC.listRateCards(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { profileId?: string; rate?: number; effectiveFrom?: string; notes?: string | null };
            if (!body.profileId || typeof body.rate !== "number" || !body.effectiveFrom) {
              return json({ ok: false, error: "profileId, rate, and effectiveFrom are required" }, 400);
            }
            const id = `rc_${crypto.randomUUID()}`;
            await phaseC.upsertRateCard(ctx, projectId, { id, profileId: body.profileId, rate: body.rate, effectiveFrom: body.effectiveFrom, notes: body.notes });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseC.deleteRateCard(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "Rate card not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }

        if (subresource === "po-receipts") {
          if (request.method === "GET") return json({ ok: true, receipts: await phaseC.listProjectPOReceipts(ctx, projectId) });
          if (request.method === "POST") {
            const body = (await request.json()) as { poId?: string; receivedDate?: string; qty?: number; unitPrice?: number; amount?: number; notes?: string };
            if (!body.poId || typeof body.qty !== "number" || typeof body.amount !== "number") {
              return json({ ok: false, error: "poId, qty, and amount are required" }, 400);
            }
            const id = `por_${crypto.randomUUID()}`;
            await phaseC.createPOReceipt(ctx, projectId, {
              id, poId: body.poId, receivedDate: body.receivedDate, qty: body.qty, unitPrice: body.unitPrice ?? 0, amount: body.amount, notes: body.notes,
            });
            return json({ ok: true, id }, 201);
          }
        }

        if (subresource === "quotes" && request.method === "GET") {
          return json({ ok: true, quotes: await phaseC.listProjectQuotes(ctx, projectId) });
        }

        if (subresource === "financial-summary" && request.method === "GET") {
          return json({ ok: true, summary: await phaseC.getProjectFinancialSummary(ctx, projectId) });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const phaseCOrgMatch = url.pathname.match(
      /^\/api\/orgs\/([^/]+)\/(retainers|invoices|purchase-orders|ra-bills|monthly-statement|vendor-performance|quotes|material-prices)(?:\/([^/]+))?$/
    );
    if (phaseCOrgMatch) {
      const [, orgId, kind, itemId] = phaseCOrgMatch;
      const tenant = await requireTenantContext(orgId);
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const phaseC = new PhaseCParityRepository(env.DB);
      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }
        if (kind === "retainers" && request.method === "GET") return json({ ok: true, retainers: await phaseC.listOrgRetainers(ctx, orgId) });
        if (kind === "invoices" && request.method === "GET") return json({ ok: true, invoices: await phaseC.listOrgInvoices(ctx, orgId) });
        if (kind === "purchase-orders" && request.method === "GET") return json({ ok: true, purchaseOrders: await phaseC.listOrgPurchaseOrders(ctx, orgId) });
        if (kind === "ra-bills" && request.method === "GET") return json({ ok: true, raBills: await phaseC.listOrgRaBills(ctx, orgId) });
        if (kind === "monthly-statement" && request.method === "GET") return json({ ok: true, ...(await phaseC.getOrgMonthlyStatementData(ctx, orgId)) });
        if (kind === "vendor-performance" && request.method === "GET") {
          const projectId = url.searchParams.get("project_id") || undefined;
          return json({ ok: true, performance: await phaseC.listVendorPerformance(ctx, orgId, projectId) });
        }
        if (kind === "material-prices" && request.method === "GET") {
          return json({ ok: true, prices: await phaseC.listMaterialPrices(ctx, orgId) });
        }
        if (kind === "quotes") {
          if (!itemId && request.method === "GET") return json({ ok: true, quotes: await phaseC.listOrgQuotes(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as {
              id?: string; projectId?: string | null; ffeEntryId?: string | null; vendorId?: string | null;
              itemName?: string | null; unitPrice?: number; qty?: number; leadDays?: number | null;
              validUntil?: string | null; status?: string; notes?: string | null;
            };
            const id = await phaseC.upsertQuote(ctx, orgId, {
              id: body.id, projectId: body.projectId, ffeEntryId: body.ffeEntryId, vendorId: body.vendorId,
              itemName: body.itemName, unitPrice: body.unitPrice ?? 0, qty: body.qty ?? 1,
              leadDays: body.leadDays, validUntil: body.validUntil, status: body.status, notes: body.notes,
            });
            return json({ ok: true, id }, body.id ? 200 : 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: string };
            if (!body.status) return json({ ok: false, error: "status is required" }, 400);
            const ok = await phaseC.setQuoteStatus(ctx, orgId, itemId, body.status);
            if (!ok) return json({ ok: false, error: "Quote not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseC.deleteQuote(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Quote not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const vendorPoMatch = url.pathname.match(/^\/api\/vendors\/([^/]+)\/purchase-orders$/);
    if (vendorPoMatch && request.method === "GET") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseC = new PhaseCParityRepository(env.DB);
      try {
        return json({ ok: true, purchaseOrders: await phaseC.listVendorPOs(tenant.ctx, vendorPoMatch[1]) });
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE D PARITY ROUTES (FF&E, STATUTORY, ORG CONFIG, GOVERNANCE, PLATFORM) ─

    const phaseDProjMatch = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/(ffe|statutory)(?:\/([^/]+))?$/
    );
    if (phaseDProjMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const [, projectId, subresource, itemId] = phaseDProjMatch;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }

        if (subresource === "ffe") {
          if (!itemId && request.method === "GET") return json({ ok: true, entries: await phaseD.listFfeEntries(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as {
              id?: string | null; code?: string; category?: string; name?: string;
              spaceOrRoom?: string | null; manufacturer?: string | null; model?: string | null;
              finish?: string | null; dimensions?: string | null; qty?: number; unitCost?: number;
              status?: string; notes?: string | null;
            };
            if (!body.code || !body.name) return json({ ok: false, error: "code and name are required" }, 400);
            const id = await phaseD.upsertFfeEntry(ctx, projectId, {
              id: body.id, code: body.code, category: body.category || "furniture", name: body.name,
              spaceOrRoom: body.spaceOrRoom, manufacturer: body.manufacturer, model: body.model,
              finish: body.finish, dimensions: body.dimensions, qty: body.qty, unitCost: body.unitCost,
              status: body.status, notes: body.notes,
            });
            return json({ ok: true, id }, body.id ? 200 : 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: string };
            if (!body.status) return json({ ok: false, error: "status is required" }, 400);
            const ok = await phaseD.setFfeStatus(ctx, projectId, itemId, body.status);
            if (!ok) return json({ ok: false, error: "FF&E entry not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteFfeEntry(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "FF&E entry not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }

        if (subresource === "statutory") {
          if (!itemId && request.method === "GET") return json({ ok: true, approvals: await phaseD.listStatutoryApprovals(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as {
              kind?: string; title?: string; authority?: string | null; refNo?: string | null;
              appliedAt?: string | null; validUntil?: string | null; cost?: number; notes?: string | null;
            };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = `stat_${crypto.randomUUID()}`;
            await phaseD.createStatutoryApproval(ctx, projectId, {
              id, kind: body.kind || "other", title: body.title, authority: body.authority,
              refNo: body.refNo, appliedAt: body.appliedAt, validUntil: body.validUntil,
              cost: body.cost, notes: body.notes,
            });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { status?: string };
            if (!body.status) return json({ ok: false, error: "status is required" }, 400);
            const ok = await phaseD.setStatutoryStatus(ctx, projectId, itemId, body.status);
            if (!ok) return json({ ok: false, error: "Statutory approval not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteStatutoryApproval(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "Statutory approval not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const phaseDOrgMatch = url.pathname.match(
      /^\/api\/orgs\/([^/]+)\/(ffe|templates|approval-chains|notification-rules|download-events|digest-subscriptions|custom-roles)(?:\/([^/]+))?$/
    );
    if (phaseDOrgMatch) {
      const [, orgId, kind, itemId] = phaseDOrgMatch;
      const tenant = await requireTenantContext(orgId);
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (kind === "ffe" && request.method === "GET") {
          return json({ ok: true, entries: await phaseD.listOrgFfe(ctx, orgId) });
        }
        if (kind === "templates") {
          if (!itemId && request.method === "GET") return json({ ok: true, templates: await phaseD.listTemplates(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { kind?: string; name?: string; description?: string };
            if (!body.kind || !body.name) return json({ ok: false, error: "kind and name are required" }, 400);
            const id = `tpl_${crypto.randomUUID()}`;
            await phaseD.createTemplate(ctx, orgId, { id, kind: body.kind, name: body.name, description: body.description });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteTemplate(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Template not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
        if (kind === "approval-chains") {
          if (!itemId && request.method === "GET") return json({ ok: true, chains: await phaseD.listChains(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { resource?: string; name?: string; rungs?: unknown[] };
            if (!body.resource || !body.name) return json({ ok: false, error: "resource and name are required" }, 400);
            await phaseD.upsertChain(ctx, orgId, { resource: body.resource, name: body.name, rungs: body.rungs ?? [] });
            return json({ ok: true });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteChain(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Approval chain not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
        if (kind === "notification-rules") {
          if (!itemId && request.method === "GET") return json({ ok: true, rules: await phaseD.listRules(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { trigger?: string; channel?: string };
            if (!body.trigger || !body.channel) return json({ ok: false, error: "trigger and channel are required" }, 400);
            const id = `nrl_${crypto.randomUUID()}`;
            await phaseD.createRule(ctx, orgId, { id, trigger: body.trigger, channel: body.channel });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { enabled?: boolean };
            const ok = await phaseD.setRuleEnabled(ctx, orgId, itemId, body.enabled !== false);
            if (!ok) return json({ ok: false, error: "Notification rule not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteRule(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Notification rule not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
        if (kind === "download-events" && request.method === "GET") {
          const limit = Number(url.searchParams.get("limit") || "200");
          return json({ ok: true, events: await phaseD.listOrgDownloadEvents(ctx, orgId, limit) });
        }
        if (kind === "digest-subscriptions" && request.method === "GET") {
          requireDigestAccess(ctx);
          return json({ ok: true, subscriptions: await phaseD.listDigestSubscriptions(ctx, orgId) });
        }
        if (kind === "custom-roles") {
          if (!itemId && request.method === "GET") return json({ ok: true, roles: await phaseD.listOrgRoles(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { key?: string; label?: string; description?: string; basedOn?: string | null; capabilities?: string[] };
            if (!body.key || !body.label) return json({ ok: false, error: "key and label are required" }, 400);
            const id = `orl_${crypto.randomUUID()}`;
            await phaseD.createOrgRole(ctx, orgId, {
              id, key: body.key, label: body.label, description: body.description, basedOn: body.basedOn, capabilities: body.capabilities ?? [],
            });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseD.deleteOrgRole(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Custom role not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/download-events" && request.method === "POST") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const body = (await request.json()) as {
        projectId?: string; register?: string; refId?: string; fileName?: string; filePath?: string; sizeBytes?: number;
      };
      if (!body.projectId || !body.register || !body.refId || !body.fileName || !body.filePath) {
        return json({ ok: false, error: "projectId, register, refId, fileName, and filePath are required" }, 400);
      }
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        const id = `dl_${crypto.randomUUID()}`;
        await phaseD.logDownloadEvent(tenant.ctx, {
          id, projectId: body.projectId, register: body.register, refId: body.refId,
          fileName: body.fileName, filePath: body.filePath, sizeBytes: body.sizeBytes ?? 0,
        });
        return json({ ok: true, id }, 201);
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/platform/ops-toggles") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method === "GET") return json({ ok: true, toggles: await phaseD.listOpsToggles(tenant.ctx) });
        if (request.method === "POST") {
          const body = (await request.json()) as { key?: string; enabled?: boolean };
          if (!body.key) return json({ ok: false, error: "key is required" }, 400);
          await phaseD.upsertOpsToggle(tenant.ctx, body.key, body.enabled === true);
          return json({ ok: true });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/platform/capability-overrides") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method === "GET") {
          const orgId = url.searchParams.get("org_id");
          return json({ ok: true, overrides: await phaseD.listCapabilityOverrides(tenant.ctx, orgId || null) });
        }
        if (request.method === "POST") {
          const body = (await request.json()) as { orgId?: string | null; role?: string; capability?: string; mode?: "grant" | "revoke" };
          if (!body.role || !body.capability || !body.mode) return json({ ok: false, error: "role, capability, and mode are required" }, 400);
          const id = `rco_${crypto.randomUUID()}`;
          await phaseD.setCapabilityOverride(tenant.ctx, { id, orgId: body.orgId ?? null, role: body.role, capability: body.capability, mode: body.mode });
          return json({ ok: true, id }, 201);
        }
        if (request.method === "DELETE") {
          const orgId = url.searchParams.get("org_id");
          const role = url.searchParams.get("role") || "";
          const capability = url.searchParams.get("capability") || "";
          await phaseD.clearCapabilityOverride(tenant.ctx, orgId || null, role, capability);
          return json({ ok: true });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE E PARITY ROUTES (DESIGN WORKFLOW, INTEGRATIONS, PROFILE, PO RECEIPTS) ─

    const dwfMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/design-workflow$/);
    if (dwfMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method === "GET") return json({ ok: true, workflow: await phaseD.getDesignWorkflow(tenant.ctx, dwfMatch[1]) });
        if (request.method === "PUT") {
          assertWriteRole(tenant.ctx);
          const body = (await request.json()) as { stageOrder?: number; reviewNote?: string | null; reviewedBy?: string | null; approvedBy?: string | null };
          await phaseD.upsertDesignWorkflow(tenant.ctx, dwfMatch[1], body);
          return json({ ok: true });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const orgIntMatch = url.pathname.match(/^\/api\/orgs\/([^/]+)\/integrations(?:\/(whatsapp|ai|razorpay))?$/);
    if (orgIntMatch) {
      const [, orgId, provider] = orgIntMatch;
      const tenant = await requireTenantContext(orgId);
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (!provider && request.method === "GET") {
          return json({ ok: true, status: await phaseD.getIntegrationStatus(tenant.ctx, orgId) });
        }
        if (provider && request.method === "POST") {
          const body = (await request.json()) as { config?: Record<string, string> };
          await phaseD.saveIntegrationProvider(tenant.ctx, orgId, provider as "whatsapp" | "ai" | "razorpay", body.config ?? {});
          return json({ ok: true });
        }
        if (provider && request.method === "DELETE") {
          await phaseD.saveIntegrationProvider(tenant.ctx, orgId, provider as "whatsapp" | "ai" | "razorpay", {});
          return json({ ok: true });
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/profile") {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method === "GET") return json({ ok: true, profile: await phaseD.getMyProfile(tenant.ctx) });
        if (request.method === "POST") {
          const body = (await request.json()) as { name?: string; phone?: string; language?: string };
          if (!body.name) return json({ ok: false, error: "name is required" }, 400);
          await phaseD.updateMyProfile(tenant.ctx, { name: body.name, phone: body.phone, language: body.language });
          return json({ ok: true });
        }
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const poReceiptsMatch = url.pathname.match(/^\/api\/po\/([^/]+)\/receipts$/);
    if (poReceiptsMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const phaseD = new PhaseDParityRepository(env.DB);
      try {
        if (request.method === "GET") return json({ ok: true, receipts: await phaseD.listPoReceiptsByPo(tenant.ctx, poReceiptsMatch[1]) });
        if (request.method === "POST") {
          assertWriteRole(tenant.ctx);
          const body = (await request.json()) as { receivedDate?: string; qty?: number; unitPrice?: number; notes?: string | null };
          const id = `por_${crypto.randomUUID()}`;
          await phaseD.addPoReceiptByPo(tenant.ctx, {
            id, poId: poReceiptsMatch[1], receivedDate: body.receivedDate, qty: body.qty ?? 1, unitPrice: body.unitPrice ?? 0, notes: body.notes,
          });
          return json({ ok: true, id }, 201);
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // ── PHASE F PARITY ROUTES (FEE PHASES, INTELLIGENCE, RESEARCH, MOOD BOARDS, PAYMENT SETTINGS) ─

    const phaseFProjMatch = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/(fee-phases|intelligence|mood-boards)(?:\/([^/]+))?$/
    );
    if (phaseFProjMatch) {
      const tenant = await requireTenantContext();
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const [, projectId, subresource, itemId] = phaseFProjMatch;
      const phaseF = new PhaseFParityRepository(env.DB);
      try {
        if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
          assertWriteRole(ctx);
        }

        if (subresource === "fee-phases") {
          if (!itemId && request.method === "GET") return json({ ok: true, phases: await phaseF.listFeePhases(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { title?: string; scope?: string | null; feeAmount?: number; status?: string; dueDate?: string | null; sortOrder?: number };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = `ph_${crypto.randomUUID()}`;
            await phaseF.createFeePhase(ctx, projectId, {
              id, title: body.title, scope: body.scope, feeAmount: body.feeAmount, status: body.status, dueDate: body.dueDate, sortOrder: body.sortOrder,
            });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "PATCH") {
            const body = (await request.json()) as { title?: string; scope?: string | null; feeAmount?: number; status?: string; dueDate?: string | null; completedDate?: string | null; sortOrder?: number };
            const ok = await phaseF.updateFeePhase(ctx, projectId, itemId, body);
            if (!ok) return json({ ok: false, error: "Fee phase not found" }, 404);
            return json({ ok: true, id: itemId });
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseF.deleteFeePhase(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "Fee phase not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }

        if (subresource === "intelligence" && request.method === "GET") {
          const [costForecasts, labourMetrics] = await Promise.all([
            phaseF.listCostForecasts(ctx, projectId),
            phaseF.listLabourMetrics(ctx, projectId),
          ]);
          return json({ ok: true, costForecasts, labourMetrics });
        }

        if (subresource === "mood-boards") {
          if (!itemId && request.method === "GET") return json({ ok: true, moodBoards: await phaseF.listMoodBoards(ctx, projectId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { id?: string | null; title?: string; theme?: string | null; mediaUrl?: string | null; notes?: string | null };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = await phaseF.upsertMoodBoard(ctx, projectId, { id: body.id, title: body.title, theme: body.theme, mediaUrl: body.mediaUrl, notes: body.notes });
            return json({ ok: true, id }, body.id ? 200 : 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseF.deleteMoodBoard(ctx, projectId, itemId);
            if (!ok) return json({ ok: false, error: "Mood board not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    const phaseFOrgMatch = url.pathname.match(
      /^\/api\/orgs\/([^/]+)\/(research-documents|research-collections)(?:\/([^/]+))?$/
    );
    if (phaseFOrgMatch) {
      const [, orgId, kind, itemId] = phaseFOrgMatch;
      const tenant = await requireTenantContext(orgId);
      if ("errorResponse" in tenant) return tenant.errorResponse;
      const { ctx } = tenant;
      const phaseF = new PhaseFParityRepository(env.DB);
      try {
        if (kind === "research-documents") {
          if (!itemId && request.method === "GET") return json({ ok: true, documents: await phaseF.listDocuments(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as {
              projectId?: string | null; title?: string; abstract?: string | null; sourceType?: string;
              sourceUrl?: string | null; documentType?: string; category?: string; tags?: string[];
              authors?: string[]; publicationYear?: number | null; publisher?: string | null;
            };
            if (!body.title) return json({ ok: false, error: "title is required" }, 400);
            const id = await phaseF.createDocument(ctx, orgId, {
              projectId: body.projectId, title: body.title, abstract: body.abstract,
              sourceType: body.sourceType || "other", sourceUrl: body.sourceUrl,
              documentType: body.documentType || "pdf", category: body.category || "other",
              tags: body.tags, authors: body.authors, publicationYear: body.publicationYear, publisher: body.publisher,
            });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseF.deleteDocument(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Document not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
        if (kind === "research-collections") {
          if (!itemId && request.method === "GET") return json({ ok: true, collections: await phaseF.listCollections(ctx, orgId) });
          if (!itemId && request.method === "POST") {
            const body = (await request.json()) as { name?: string; description?: string | null; isPublic?: boolean };
            if (!body.name) return json({ ok: false, error: "name is required" }, 400);
            const id = `rcol_${crypto.randomUUID()}`;
            await phaseF.createCollection(ctx, orgId, { id, name: body.name, description: body.description, isPublic: body.isPublic });
            return json({ ok: true, id }, 201);
          }
          if (itemId && request.method === "DELETE") {
            const ok = await phaseF.deleteCollection(ctx, orgId, itemId);
            if (!ok) return json({ ok: false, error: "Collection not found" }, 404);
            return json({ ok: true, deleted: true });
          }
        }
      } catch (err) {
        if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (url.pathname === "/api/platform/payment-settings") {
      const phaseF = new PhaseFParityRepository(env.DB);
      if (request.method === "GET") {
        try {
          return json({ ok: true, settings: await phaseF.getPaymentSettings() });
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }
      if (request.method === "POST") {
        const tenant = await requireTenantContext();
        if ("errorResponse" in tenant) return tenant.errorResponse;
        try {
          const body = (await request.json()) as { key?: "upi_id" | "payee_name"; value?: string };
          if (!body.key || typeof body.value !== "string") return json({ ok: false, error: "key and value are required" }, 400);
          await phaseF.setPaymentSetting(tenant.ctx, body.key, body.value);
          return json({ ok: true });
        } catch (err) {
          if (err instanceof TenantSecurityError) return json({ ok: false, error: err.message }, 403);
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }
    }

    // ── AI INSIGHT PROXY ─────────────────────────────────────────────────────

    if (url.pathname === "/api/ai/insight" && request.method === "POST") {
      const resolved = await requireTenantContext();
      if ("errorResponse" in resolved) return resolved.errorResponse;
      const body = await parseJsonBody<{ prompt?: string; system?: string }>(request);
      if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
        return json({ ok: false, error: "prompt is required" }, 400);
      }
      const prompt = body.prompt.trim();
      const systemPrompt =
        typeof body.system === "string" && body.system.trim()
          ? body.system.trim()
          : "You are a concise construction and real-estate project operations assistant for SiteTrack Pro.";

      try {
        if (env.ANTHROPIC_API_KEY) {
          const aiRes = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-api-key": env.ANTHROPIC_API_KEY,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: "claude-3-5-haiku-latest",
              max_tokens: 1024,
              system: systemPrompt,
              messages: [{ role: "user", content: prompt }],
            }),
          });
          if (!aiRes.ok) {
            const errText = await aiRes.text();
            return json({ ok: false, error: `Anthropic API error (${aiRes.status}): ${errText.slice(0, 300)}` }, 502);
          }
          const data = (await aiRes.json()) as { content?: Array<{ type?: string; text?: string }> };
          const text = data.content?.find((c) => c.type === "text")?.text || "";
          return json({ ok: true, provider: "anthropic", insight: text });
        }

        if (env.OPENAI_API_KEY) {
          const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${env.OPENAI_API_KEY}`,
            },
            body: JSON.stringify({
              model: "gpt-4o-mini",
              max_tokens: 1024,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: prompt },
              ],
            }),
          });
          if (!aiRes.ok) {
            const errText = await aiRes.text();
            return json({ ok: false, error: `OpenAI API error (${aiRes.status}): ${errText.slice(0, 300)}` }, 502);
          }
          const data = (await aiRes.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = data.choices?.[0]?.message?.content || "";
          return json({ ok: true, provider: "openai", insight: text });
        }

        return json({ ok: false, error: "AI provider key not configured on server" }, 503);
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // 404 Fallback
    return json({ error: "not_found", path: url.pathname }, 404);
  },

  async queue(
    batch: MessageBatch<
      | {
        type?: "notification";
        userId: string;
        orgId?: string;
        projectId?: string;
        kind: string;
        title: string;
        body: string;
        link?: string;
        toEmail?: string;
      }
      | {
        type: "transactional_email";
        to: string | string[];
        subject: string;
        html?: string;
        text?: string;
      }
    >,
    env: Env
  ): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const p = msg.body;
        if (p.type === "transactional_email") {
          if (env.EMAIL) {
            await env.EMAIL.send({
              from: { email: "notifications@sitetrackpro.in", name: "SiteTrack Pro" },
              to: p.to,
              subject: p.subject,
              html: p.html,
              text: p.text,
            });
          } else {
            console.warn("[Queue Consumer] EMAIL binding missing; dropping queued email", { to: p.to, subject: p.subject });
          }
          msg.ack();
          continue;
        }
        await env.DB.prepare(
          `INSERT INTO notifications (id, user_id, project_id, org_id, kind, title, body, link, delivered_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        )
          .bind(
            `ntf_${crypto.randomUUID()}`,
            p.userId,
            p.projectId || null,
            p.orgId || null,
            p.kind,
            p.title,
            p.body,
            p.link || null
          )
          .run();
        if (p.toEmail) {
          await sendTransactionalEmail(env, {
            to: p.toEmail,
            subject: p.title,
            html: `<p>${p.body}</p>`,
            text: p.body,
          });
        }
        msg.ack();
      } catch (err) {
        console.error("[Queue Consumer] Failed to process notification:", err);
        msg.retry();
      }
    }
  },

  async scheduled(event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    console.log(`[Cron Trigger] Executing scheduled task at ${new Date(event.scheduledTime).toISOString()}`);
    const pending = await env.DB.prepare(
      `SELECT id, type, org_id, project_id, payload FROM event_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT 25`
    ).all<{ id: string; type: string; org_id: string | null; project_id: string | null; payload: string }>();

    for (const row of pending.results || []) {
      if (!env.NOTIFICATION_QUEUE || !row.payload) {
        console.warn("[Cron Trigger] Skipping outbox row: queue binding or payload missing", { id: row.id });
        continue;
      }
      try {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        if (!parsed.userId && !parsed.to) {
          console.warn("[Cron Trigger] Skipping outbox row without target recipient", { id: row.id, type: row.type });
          continue;
        }
        await env.NOTIFICATION_QUEUE.send({
          ...parsed,
          orgId: row.org_id || undefined,
          projectId: row.project_id || undefined,
        });
        await env.DB.prepare(`UPDATE event_outbox SET status = 'delivered', delivered_at = datetime('now') WHERE id = ?`)
          .bind(row.id)
          .run();
      } catch (err) {
        console.warn("[Cron Trigger] Failed to enqueue outbox row", { id: row.id, err: String(err) });
      }
    }

    await new OrgAdminRepository(env.DB).refreshDailyUsageRollup();
  },
};
