/**
 * SiteTrack Pro — Cloudflare Native Client Adapter
 *
 * Provides a clean interface for Frontend components to consume Cloudflare Workers APIs
 * (Auth, D1, R2 Storage, Razorpay) with seamless fallback support.
 */

import { readActiveOrgId } from "@/auth/activeOrgStore";
import { isIdentityRole, isProjectTierRole, isProjectType, type IdentityRole, type ProjectTierRole, type ProjectType } from "@/auth/roles";
import { isCapability, type Capability } from "@/auth/capabilities";
import { isCompanySegment } from "@/auth/segmentConfig";

export const CLOUDFLARE_API_DEFAULT_URL = "https://sitetrack-api.boyapatirakesh-mahespaddy.workers.dev/api";
export const CF_AUTH_EVENT = "sitetrack-cf-auth-change";

const API_BASE =
  (import.meta.env?.VITE_CLOUDFLARE_API_URL as string) ||
  (import.meta.env?.VITE_BACKEND_PROVIDER === "cloudflare"
    ? (typeof window !== "undefined" ? "/api" : CLOUDFLARE_API_DEFAULT_URL)
    : "/api");

export function resolveCloudflareBackendEnabled(env: {
  VITE_BACKEND_PROVIDER?: string;
  VITE_BACKEND?: string;
  VITE_CLOUDFLARE_API_URL?: string;
}): boolean {
  const explicit = (env.VITE_BACKEND_PROVIDER || env.VITE_BACKEND || "").toLowerCase();
  if (explicit === "supabase" || explicit === "local") return false;
  if (explicit === "cloudflare") return true;
  return Boolean(env.VITE_CLOUDFLARE_API_URL);
}

export function isCloudflareBackendEnabled(): boolean {
  return resolveCloudflareBackendEnabled(
    (import.meta.env ?? {}) as {
      VITE_BACKEND_PROVIDER?: string;
      VITE_BACKEND?: string;
      VITE_CLOUDFLARE_API_URL?: string;
    }
  );
}

export interface CfUserPayload {
  id: string;
  email: string;
  fullName?: string;
  full_name?: string;
  is_platform_admin?: number | boolean;
  staff_tier?: string | null;
  staff_areas?: string[];
}

export interface CfOrgPayload {
  id: string;
  slug: string;
  name: string;
  plan: string;
  role: string;
  is_admin: boolean | number;
  segment?: string | null;
}

export interface CfProjectMembershipPayload {
  project_id?: string;
  projectId?: string;
  role?: string;
  project_name?: string;
  projectName?: string;
  project_type?: string;
  projectType?: string;
}

export interface CfCapabilityOverridePayload {
  org_id?: string | null;
  orgId?: string | null;
  role?: string;
  capability?: string;
  granted?: boolean | number;
  mode?: "grant" | "revoke";
}

export interface AuthSession {
  token: string;
  user: CfUserPayload;
  organizations: CfOrgPayload[];
}

function emitAuthChange(signedIn: boolean): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(CF_AUTH_EVENT, { detail: { signedIn } }));
  }
}

const TOKEN_KEY = "sitetrack_cf_token";

async function redeemAuthLink(path: "verify-magic-link" | "reset-password", body: { token: string; newPassword?: string }) {
  try {
    const response = await fetch(`${API_BASE}/auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json() as { ok?: boolean; token?: string; error?: string };
    if (!response.ok || data.ok !== true) return { ok: false, error: data.error || "Invalid or expired link" };
    if (path === "verify-magic-link") {
      if (!data.token) return { ok: false, error: "Missing session token" };
      cloudflareAuth.setToken(data.token);
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not verify this link. Please try again." };
  }
}

export const cloudflareAuth = {
  verifyMagicLink(token: string) {
    return redeemAuthLink("verify-magic-link", { token });
  },

  confirmPasswordReset(token: string, newPassword: string) {
    return redeemAuthLink("reset-password", { token, newPassword });
  },

  getToken(): string | null {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(TOKEN_KEY);
  },

  setToken(token: string): void {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TOKEN_KEY, token);
      emitAuthChange(true);
    }
  },

  clearToken(): void {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(TOKEN_KEY);
      emitAuthChange(false);
    }
  },

  async register(input: {
    email: string;
    password: string;
    fullName?: string;
    orgName: string;
    orgSlug: string;
    consentVersion?: string;
    orgType?: string;
  }): Promise<{ ok: boolean; session?: AuthSession; error?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (res.headers.get("content-type")?.includes("text/html")) {
        return { ok: false, error: "Registration service is unavailable. Please try again later." };
      }
      const data = (await res.json()) as {
        ok: boolean;
        token?: string;
        user?: AuthSession["user"];
        organization?: { id: string; slug: string; name: string };
        error?: string;
      };
      if (!res.ok || !data.ok || !data.token || !data.user?.id) {
        return { ok: false, error: data.error || "Registration failed" };
      }

      this.setToken(data.token);
      return {
        ok: true,
        session: {
          token: data.token,
          user: data.user!,
          organizations: data.organization
            ? [{ ...data.organization, plan: "basic", role: "admin", is_admin: true }]
            : [],
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async login(email: string, password: string): Promise<{ ok: boolean; session?: AuthSession; error?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json() as { ok: boolean; token?: string; user?: AuthSession["user"]; organizations?: AuthSession["organizations"]; error?: string };
      if (!res.ok || !data.ok || !data.token) {
        return { ok: false, error: data.error || "Login failed" };
      }

      this.setToken(data.token);
      return {
        ok: true,
        session: {
          token: data.token,
          user: data.user!,
          organizations: data.organizations || [],
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async me(): Promise<{
    ok: boolean;
    user?: AuthSession["user"];
    organizations?: AuthSession["organizations"];
    projectMemberships?: CfProjectMembershipPayload[];
    capabilityOverrides?: CfCapabilityOverridePayload[];
    error?: string;
  }> {
    const token = this.getToken();
    if (!token) return { ok: false, error: "No active session" };

    try {
      const res = await fetch(`${API_BASE}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json() as {
        ok: boolean;
        user?: AuthSession["user"];
        organizations?: AuthSession["organizations"];
        projectMemberships?: CfProjectMembershipPayload[];
        capabilityOverrides?: CfCapabilityOverridePayload[];
        error?: string;
      };
      if (!res.ok || !data.ok) return { ok: false, error: data.error || "Session invalid" };
      return {
        ok: true,
        user: data.user,
        organizations: data.organizations,
        projectMemberships: data.projectMemberships,
        capabilityOverrides: data.capabilityOverrides,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  logout(): void {
    const token = this.getToken();
    if (token) {
      fetch(`${API_BASE}/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    this.clearToken();
  },

  async requestMagicLink(email: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        return { ok: false, error: data.error || "Magic link request failed" };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async requestPasswordReset(email: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        return { ok: false, error: data.error || "Password reset request failed" };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

export function toAppAuthSession(
  user: CfUserPayload,
  organizations: CfOrgPayload[],
  preferredOrgId?: string | null,
  extras?: {
    projectMemberships?: CfProjectMembershipPayload[];
    capabilityOverrides?: CfCapabilityOverridePayload[];
  },
): import("@/auth/types").AuthSession {
  const isStaff = Boolean(user.is_platform_admin);
  const orgs: import("@/auth/types").OrgMembership[] = organizations.map((o) => ({
    orgId: o.id,
    orgName: o.name,
    orgSlug: o.slug,
    segment: isCompanySegment(o.segment) ? o.segment : null,
    isAdmin: Boolean(o.is_admin),
    joinedAt: new Date(0).toISOString(),
    status: "active",
  }));
  const activeOrgId =
    preferredOrgId && orgs.some((o) => o.orgId === preferredOrgId)
      ? preferredOrgId
      : (orgs[0]?.orgId ?? null);
  const activeRawOrg = organizations.find((o) => o.id === activeOrgId) ?? organizations[0];
  const activeRole = activeRawOrg?.role;
  const identityRole: IdentityRole = isStaff
    ? "superadmin"
    : activeRawOrg?.is_admin
      ? "orgadmin"
      : isIdentityRole(activeRole)
        ? activeRole
        : "pm";

  const projectMemberships: import("@/auth/types").ProjectMembership[] = (extras?.projectMemberships ?? [])
    .filter((pm) => Boolean(pm.projectId ?? pm.project_id))
    .map((pm) => {
      const projectId = (pm.projectId ?? pm.project_id)!;
      const role: ProjectTierRole = isProjectTierRole(pm.role) ? pm.role : "site_engineer";
      const rawType = pm.projectType ?? pm.project_type;
      const projectType: ProjectType = isProjectType(rawType) ? rawType : "construction";
      return {
        projectId,
        projectName: pm.projectName ?? pm.project_name ?? "",
        projectType,
        role,
        assignedAt: new Date(0).toISOString(),
        removedAt: null,
      };
    });

  const capabilityOverrides: import("@/auth/types").CapabilityOverride[] = (extras?.capabilityOverrides ?? [])
    .filter((co): co is CfCapabilityOverridePayload & { capability: Capability } => isCapability(co.capability))
    .map((co) => ({
      role: isIdentityRole(co.role) ? co.role : identityRole,
      capability: co.capability,
      mode: co.mode ?? (co.granted ? "grant" : "revoke"),
      orgId: co.orgId !== undefined ? co.orgId : (co.org_id !== undefined ? co.org_id : null),
    }));

  return {
    user: {
      id: user.id,
      email: user.email,
      identityRole,
      name: user.fullName || user.full_name || user.email.split("@")[0] || "User",
      avatarUrl: null,
      isStaff,
      staffTier: isStaff ? (user.staff_tier === "owner" || user.staff_tier === "head" ? user.staff_tier : "member") : null,
      staffAreas: isStaff ? user.staff_areas : undefined,
      profileCompleted: true,
      mustChangePassword: false,
    },
    orgs,
    activeOrgId,
    projectMemberships,
    capabilityOverrides,
  };
}

export const cloudflareStorage = {
  async upload(
    file: File | Blob,
    folder = "uploads",
    filename?: string,
    opts?: { projectId?: string; orgId?: string }
  ): Promise<{ ok: boolean; key?: string; url?: string; error?: string }> {
    const token = cloudflareAuth.getToken();
    const headers: Record<string, string> = {
      "Content-Type": file.type || "application/octet-stream",
      "x-folder": folder,
    };
    if (filename) headers["x-filename"] = filename;
    if (opts?.projectId) headers["x-project-id"] = opts.projectId;
    if (opts?.orgId) headers["X-Org-Id"] = opts.orgId;
    if (token) headers["Authorization"] = `Bearer ${token}`;

    try {
      const res = await fetch(`${API_BASE}/storage/upload`, {
        method: "POST",
        headers,
        body: file,
      });
      const data = await res.json() as { ok: boolean; key?: string; url?: string; error?: string };
      return data;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async getSignedFileUrl(key: string, orgId?: string): Promise<string | null> {
    const res = await cfRequest<{ signedPath: string }>("/storage/signed-url", {
      method: "POST",
      orgId,
      body: { key },
    });
    if (!res.ok || !res.data?.signedPath) return null;
    const baseWithoutApi = API_BASE.replace(/\/api$/, "");
    return `${baseWithoutApi}${res.data.signedPath}`;
  },

  getFileUrl(key: string): string {
    return `${API_BASE}/storage/files/${key}`;
  },

  async listFiles(opts: {
    projectId?: string;
    folder?: string;
    orgId?: string;
  }): Promise<{
    ok: boolean;
    files?: Array<{ key: string; name: string; size: number; uploadedAt: string | null }>;
    error?: string;
  }> {
    const params = new URLSearchParams();
    if (opts.projectId) params.set("project_id", opts.projectId);
    if (opts.folder) params.set("folder", opts.folder);
    const qs = params.toString();
    const res = await cfRequest<{
      files: Array<{ key: string; name: string; size: number; uploadedAt: string | null }>;
    }>(`/storage/list${qs ? `?${qs}` : ""}`, { orgId: opts.orgId });
    return res.ok
      ? { ok: true, files: res.data?.files ?? [] }
      : { ok: false, error: res.error };
  },

  async deleteFile(key: string, orgId?: string): Promise<{ ok: boolean; error?: string }> {
    const res = await cfRequest<{ deleted?: string }>(
      `/storage/files/${encodeURIComponent(key)}`,
      { method: "DELETE", orgId },
    );
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  },
};

async function cfRequest<T>(
  path: string,
  options: { method?: string; orgId?: string; body?: unknown } = {}
): Promise<{ ok: boolean; data?: T; error?: string }> {
  const token = cloudflareAuth.getToken();
  if (!token) return { ok: false, error: "authentication required" };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  const orgId = options.orgId || readActiveOrgId();
  if (orgId) headers["X-Org-Id"] = orgId;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: options.method || "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const json = (await res.json()) as { ok?: boolean; error?: string } & T;
    if (!res.ok || json.ok === false) {
      return { ok: false, error: json.error || `HTTP ${res.status}` };
    }
    return { ok: true, data: json };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

type ActionDomain = "finance" | "design" | "procurement" | "admin" | "site" | "reviews" | "communications" | "platform" | "orgInvite" | "orgJoin" | "staffJoin" | "subdomain" | "publicReviews" | "publicFinance";
type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function action<T>(
  domain: ActionDomain, verb: string, input: object = {}, orgId?: string,
): Promise<ActionResult<T>> {
  const path = `/actions/${domain}/${encodeURIComponent(verb)}`;
  if (["publicReviews", "publicFinance", "subdomain", "staffJoin", "orgJoin"].includes(domain)) {
    try {
      const res = await fetch(API_BASE + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      const result = await res.json() as ActionResult<T>;
      if (!res.ok || !result.ok) return { ok: false, error: result.ok ? `HTTP ${res.status}` : result.error };
      return result;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Network error" };
    }
  }
  const target = orgId ?? ("orgId" in input && typeof input.orgId === "string" ? input.orgId : undefined);
  const res = await cfRequest<{ data: T }>(path, { method: "POST", body: input, orgId: target });
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "Operation failed" };
  return { ok: true, data: res.data.data };
}

export const cloudflareApi = {
  action,
  publicReviews: <T>(verb: string, input: object) => action<T>("publicReviews", verb, input),
  publicFinance: <T>(verb: string, input: object) => action<T>("publicFinance", verb, input),
  listProjects: (orgId?: string) => cfRequest<{ projects: unknown[] }>("/projects", { orgId }),
  createProject: (input: { name: string; type?: string; budget?: number }, orgId?: string) =>
    cfRequest<{ id: string }>("/projects", { method: "POST", orgId, body: input }),
  getProject: (projectId: string, orgId?: string) =>
    cfRequest<{ project: unknown }>(`/projects/${projectId}`, { orgId }),

  listTasks: (projectId: string, orgId?: string) =>
    cfRequest<{ tasks: unknown[] }>(`/projects/${projectId}/tasks`, { orgId }),
  createTask: (projectId: string, input: { title: string; description?: string; milestoneId?: string; priority?: string; dueDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/tasks`, { method: "POST", orgId, body: input }),
  updateTaskStatus: (projectId: string, taskId: string, status: "todo" | "in_progress" | "review" | "done", orgId?: string) =>
    cfRequest<{ id: string; status: string }>(`/projects/${projectId}/tasks/${taskId}`, { method: "PATCH", orgId, body: { status } }),
  deleteTask: (projectId: string, taskId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/tasks/${taskId}`, { method: "DELETE", orgId }),

  listMilestones: (projectId: string, orgId?: string) =>
    cfRequest<{ milestones: unknown[] }>(`/projects/${projectId}/milestones`, { orgId }),
  createMilestone: (projectId: string, input: { title: string; description?: string; dueDate?: string; weight?: number; orderIndex?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/milestones`, { method: "POST", orgId, body: input }),
  updateMilestoneStatus: (projectId: string, milestoneId: string, status: "pending" | "in_progress" | "completed" | "blocked", orgId?: string) =>
    cfRequest<{ id: string; status: string }>(`/projects/${projectId}/milestones/${milestoneId}`, { method: "PATCH", orgId, body: { status } }),
  deleteMilestone: (projectId: string, milestoneId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/milestones/${milestoneId}`, { method: "DELETE", orgId }),

  listRiskSignals: (projectId: string, orgId?: string) =>
    cfRequest<{ signals: unknown[] }>(`/projects/${projectId}/risk-signals`, { orgId }),

  listMaterialRequests: (projectId: string, orgId?: string) =>
    cfRequest<{ materialRequests: unknown[] }>(`/projects/${projectId}/material-requests`, { orgId }),
  createMaterialRequest: (projectId: string, input: { item: string; unit?: string; qty: number; needDate?: string; reason?: string; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/material-requests`, { method: "POST", orgId, body: input }),

  listSafetyIncidents: (projectId: string, orgId?: string) =>
    cfRequest<{ incidents: unknown[] }>(`/projects/${projectId}/safety`, { orgId }),
  createSafetyIncident: (projectId: string, input: { description: string; severity: "near_miss" | "first_aid" | "minor" | "major" | "fatal"; category?: string; location?: string; actionTaken?: string; incidentDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/safety`, { method: "POST", orgId, body: input }),

  listInspections: (projectId: string, orgId?: string) =>
    cfRequest<{ inspections: unknown[] }>(`/projects/${projectId}/inspections`, { orgId }),
  createInspection: (projectId: string, input: { type: string; scope?: string; scheduledDate?: string; inspectorName?: string; observations?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/inspections`, { method: "POST", orgId, body: input }),

  listPunchItems: (projectId: string, orgId?: string) =>
    cfRequest<{ punchItems: unknown[] }>(`/projects/${projectId}/punch`, { orgId }),
  createPunchItem: (projectId: string, input: { location: string; defect: string; trade?: string; severity?: string; unitId?: string; assignedTo?: string; dueDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/punch`, { method: "POST", orgId, body: input }),

  verifyMeasurement: (projectId: string, entryId: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${encodeURIComponent(projectId)}/measurement-book/${encodeURIComponent(entryId)}`,
      { method: "PATCH", body: { status: "verified" } }),
  listUnlinkedMb: (projectId: string) =>
    cfRequest<{ entries: Record<string, unknown>[] }>(`/projects/${encodeURIComponent(projectId)}/measurement-book/unlinked`),
  listMbForRa: (billId: string) =>
    cfRequest<{ entries: Record<string, unknown>[] }>(`/ra-bills/${encodeURIComponent(billId)}/measurement-book`),
  sumMbForRa: (billId: string) =>
    cfRequest<{ summary: { totalQty: number; totalAmount: number; rowCount: number } }>(`/ra-bills/${encodeURIComponent(billId)}/measurement-book/summary`),
  listMeasurementBook: (projectId: string, orgId?: string) =>
    cfRequest<{ entries: unknown[] }>(`/projects/${projectId}/measurement-book`, { orgId }),
  createMeasurementBookEntry: (projectId: string, input: { mbNo: string; pageNo?: number; boqItemId?: string; description: string; location?: string; blockId?: string; floorId?: string; unit?: string; length?: number; breadth?: number; depth?: number; qty: number; rate?: number; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/measurement-book`, { method: "POST", orgId, body: input }),

  listLeads: (orgId?: string, stage?: string) =>
    cfRequest<{ leads: unknown[] }>(`/crm/leads${stage ? `?stage=${encodeURIComponent(stage)}` : ""}`, { orgId }),
  createLead: (input: { name: string; company?: string; phone?: string; email?: string; source?: string; budget?: number; stage?: string; notes?: string; ownerId?: string }, orgId?: string) =>
    cfRequest<{ id: string }>("/crm/leads", { method: "POST", orgId, body: input }),
  updateLead: (leadId: string, patch: { name?: string; company?: string | null; phone?: string | null; email?: string | null; source?: string | null; budget?: number | null; stage?: string; notes?: string | null; ownerId?: string | null; wonAmount?: number | null; lostReason?: string | null }, orgId?: string) =>
    cfRequest<{ id: string }>(`/crm/leads/${leadId}`, { method: "PATCH", orgId, body: patch }),

  listLeadQuotations: (leadId: string, orgId?: string) =>
    cfRequest<{ quotations: unknown[] }>(`/crm/leads/${leadId}/quotations`, { orgId }),
  createLeadQuotation: (leadId: string, input: { amount: number; status?: string; validUntil?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/crm/leads/${leadId}/quotations`, { method: "POST", orgId, body: input }),

  listShareLinks: (projectId: string, orgId?: string) =>
    cfRequest<{ shareLinks: unknown[] }>(`/projects/${projectId}/share-links`, { orgId }),
  createShareLink: (projectId: string, input: { label?: string; passwordHash?: string; expiresAt?: string; allowDownload?: boolean; maxViews?: number }, orgId?: string) =>
    cfRequest<{ id: string; token: string }>(`/projects/${projectId}/share-links`, { method: "POST", orgId, body: input }),

  listHandoverSignatures: (projectId: string, orgId?: string) =>
    cfRequest<{ signatures: unknown[] }>(`/projects/${projectId}/handover-signatures`, { orgId }),
  createHandoverSignature: (projectId: string, input: { signatureData: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/handover-signatures`, { method: "POST", orgId, body: input }),

  listDprs: (projectId: string, orgId?: string) =>
    cfRequest<{ dprs: unknown[] }>(`/projects/${projectId}/dpr`, { orgId }),
  createDpr: (projectId: string, input: { transcriptText?: string; voiceAudioUrl?: string; photoLat?: number; photoLon?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/dpr`, { method: "POST", orgId, body: input }),

  listAttendance: (projectId: string, date?: string, orgId?: string) =>
    cfRequest<{ records?: unknown[]; attendance?: unknown[] }>(`/projects/${projectId}/attendance${date ? `?date=${encodeURIComponent(date)}` : ""}`, { orgId }),
  recordAttendance: (projectId: string, input: { attendeeKind: "labour" | "staff" | "visitor"; labourId?: string; profileId?: string; attendeeName: string; date?: string; status?: string; hours?: number; inTime?: string; outTime?: string; source?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/attendance`, { method: "POST", orgId, body: input }),

  listLabourRegister: (projectId: string, orgId?: string) =>
    cfRequest<{ workers: unknown[] }>(`/projects/${projectId}/labour`, { orgId }),
  createLabourWorker: (projectId: string, input: { name: string; trade?: string; wage?: number; joined?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/labour`, { method: "POST", orgId, body: input }),

  listInvoices: (projectId: string, orgId?: string) =>
    cfRequest<{ invoices: unknown[] }>(`/projects/${projectId}/invoices`, { orgId }),
  createInvoice: (projectId: string, input: { invoiceNumber: string; issueDate: string; dueDate?: string; subtotal: number; gstRate?: number; tdsRate?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/invoices`, { method: "POST", orgId, body: input }),

  listExpenses: (projectId: string, orgId?: string) =>
    cfRequest<{ expenses: unknown[] }>(`/projects/${projectId}/expenses`, { orgId }),
  createExpense: (projectId: string, input: { category: string; description: string; amount: number; gst?: number; paidTo?: string; paidVia?: string; refNo?: string; expenseDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/expenses`, { method: "POST", orgId, body: input }),

  listOrgMembers: (orgId: string) =>
    cfRequest<{ members: unknown[] }>(`/orgs/${orgId}/members`, { orgId }),
  getOrgBilling: (orgId: string) =>
    cfRequest<{
      organization: {
        id: string;
        name: string;
        plan: string;
        billing_period?: string;
        trial_ends_at?: string | null;
      } | null;
      subscription: Record<string, unknown> | null;
      planPayments: unknown[];
      counts: { projects: number; members: number };
    }>(`/orgs/${orgId}/billing`, { orgId }),

  listVendors: (orgId?: string) => cfRequest<{ vendors: unknown[] }>("/vendors", { orgId }),
  createVendor: (input: { name: string; contactPerson?: string; phone?: string; email?: string; gstin?: string; category?: string }, orgId?: string) =>
    cfRequest<{ id: string }>("/vendors", { method: "POST", orgId, body: input }),

  listBoqItems: (projectId: string, orgId?: string) =>
    cfRequest<{ items: unknown[] }>(`/projects/${projectId}/boq`, { orgId }),
  createBoqItem: (projectId: string, input: { itemCode?: string; itemName: string; unit?: string; qty: number; rate: number }, orgId?: string) =>
    cfRequest<{ id: string; amount?: number }>(`/projects/${projectId}/boq`, { method: "POST", orgId, body: input }),
  updateBoqItemStatus: (projectId: string, itemId: string, status: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/boq/${itemId}`, { method: "PATCH", orgId, body: { status } }),

  listInventoryTransactions: (projectId: string, orgId?: string) =>
    cfRequest<{ transactions: unknown[] }>(`/projects/${projectId}/inventory`, { orgId }),
  recordInventoryTransaction: (projectId: string, input: { txnDate?: string; material: string; unit?: string; qty: number; direction: "inward" | "outward" | "return" | "wastage"; source?: string; refNo?: string; poId?: string; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/inventory`, { method: "POST", orgId, body: input }),

  listChatChannels: (orgId?: string) =>
    cfRequest<{ channels: unknown[] }>("/chat/channels", { orgId }),
  createChatChannel: (input: { name: string; description?: string }, orgId?: string) =>
    cfRequest<{ id: string; name: string }>("/chat/channels", { method: "POST", orgId, body: input }),
  listChatMessages: (channelId: string, orgId?: string) =>
    cfRequest<{ messages: unknown[] }>(`/chat/channels/${channelId}/messages`, { orgId }),
  postChatMessage: (channelId: string, input: { body: string; parentId?: string; senderName?: string; mentions?: string[] }, orgId?: string) =>
    cfRequest<{ id: string }>(`/chat/channels/${channelId}/messages`, { method: "POST", orgId, body: input }),

  listPurchaseOrders: (projectId: string, orgId?: string) =>
    cfRequest<{ purchaseOrders: unknown[] }>(`/projects/${projectId}/purchase-orders`, { orgId }),
  createPurchaseOrder: (projectId: string, input: { vendorId: string; poNumber: string; totalAmount: number; taxAmount?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/purchase-orders`, { method: "POST", orgId, body: input }),

  listDrawings: (projectId: string, orgId?: string) =>
    cfRequest<{ drawings: unknown[] }>(`/projects/${projectId}/drawings`, { orgId }),
  createDrawing: (projectId: string, input: { title: string; discipline?: string; drawingNumber: string; currentFileKey: string; fileFormat?: string; status?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/drawings`, { method: "POST", orgId, body: input }),

  listNotifications: (orgId?: string) => cfRequest<{ notifications: unknown[] }>("/notifications", { orgId }),
  markNotificationRead: (notificationId: string, orgId?: string) =>
    cfRequest<{ id: string; read: boolean }>(`/notifications/${notificationId}/read`, { method: "PATCH", orgId }),

  inviteOrgMember: (orgId: string, input: { email: string; role: string }) =>
    cfRequest<{ id: string; token: string }>(`/orgs/${orgId}/invitations`, { method: "POST", orgId, body: input }),
  removeOrgMember: (orgId: string, profileId: string) =>
    cfRequest<{ removed: string }>(`/orgs/${orgId}/members/${profileId}`, { method: "DELETE", orgId }),
  mintPlanPaymentLink: (input: { plan: "basic" | "pro" | "business"; period?: "monthly" | "annual" }, orgId?: string) =>
    cfRequest<{ linkId: string; shortUrl: string; amountPaise?: number }>("/payments/razorpay-plan-link", { method: "POST", orgId, body: input }),
  submitSignupRequest: async (input: { firmName: string; contactName: string; email: string; phone?: string; plan?: string; message?: string }): Promise<{ ok: boolean; data?: { id: string }; error?: string }> => {
    try {
      const res = await fetch(`${API_BASE}/public/signup-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json() as { ok?: boolean; id?: string; error?: string };
      if (!res.ok || data.ok === false || !data.id) {
        return { ok: false, error: data.error || `Request failed (${res.status})` };
      }
      return { ok: true, data: { id: data.id } };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  listRfis: (projectId: string, orgId?: string) =>
    cfRequest<{ rfis: unknown[] }>(`/projects/${projectId}/rfi`, { orgId }),
  createRfi: (projectId: string, input: { no: string; subject: string; question: string; category?: string; dueDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/rfi`, { method: "POST", orgId, body: input }),
  updateRfi: (projectId: string, rfiId: string, input: { status?: string; response?: string }, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/rfi/${rfiId}`, { method: "PATCH", orgId, body: input }),

  listChangeOrders: (projectId: string, orgId?: string) =>
    cfRequest<{ changeOrders: unknown[] }>(`/projects/${projectId}/change-orders`, { orgId }),
  createChangeOrder: (projectId: string, input: { no: string; description: string; scopeChange?: string; costImpact?: number; scheduleImpact?: number; reason?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/change-orders`, { method: "POST", orgId, body: input }),
  updateChangeOrderStatus: (projectId: string, coId: string, status: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/change-orders/${coId}`, { method: "PATCH", orgId, body: { status } }),

  listRaBills: (projectId: string, orgId?: string) =>
    cfRequest<{ raBills: unknown[] }>(`/projects/${projectId}/ra-bills`, { orgId }),
  createRaBill: (projectId: string, input: { no: string; subcontractor?: string; scope?: string; billAmount: number; cumulative?: number; retentionPct?: number; mbIds?: string[]; billDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/ra-bills`, { method: "POST", orgId, body: input }),
  updateRaBillStatus: (projectId: string, billId: string, input: { status: string; paidAmount?: number }, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/ra-bills/${billId}`, { method: "PATCH", orgId, body: input }),

  listCorrectiveActions: (projectId: string, orgId?: string) =>
    cfRequest<{ actions: unknown[] }>(`/projects/${projectId}/corrective-actions`, { orgId }),
  createCorrectiveAction: (projectId: string, input: { description: string; priority?: string; assignedTo?: string; dueDate?: string; inspectionId?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/corrective-actions`, { method: "POST", orgId, body: input }),
  updateCorrectiveActionStatus: (projectId: string, actionId: string, status: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/corrective-actions/${actionId}`, { method: "PATCH", orgId, body: { status } }),

  listShifts: (projectId: string, date?: string, orgId?: string) =>
    cfRequest<{ shifts: unknown[] }>(`/projects/${projectId}/shifts${date ? `?date=${encodeURIComponent(date)}` : ""}`, { orgId }),
  createShift: (projectId: string, input: { labourId?: string; workerName?: string; shiftDate?: string; shiftName?: string; startTime?: string; endTime?: string; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/shifts`, { method: "POST", orgId, body: input }),

  listIssues: (projectId: string, orgId?: string) =>
    cfRequest<{ issues: unknown[] }>(`/projects/${projectId}/issues`, { orgId }),
  createIssue: (projectId: string, input: { title: string; description?: string; severity?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/issues`, { method: "POST", orgId, body: input }),
  updateIssueStatus: (projectId: string, issueId: string, status: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/issues/${issueId}`, { method: "PATCH", orgId, body: { status } }),

  listDelegations: (orgId?: string) =>
    cfRequest<{ delegations: unknown[] }>("/delegations", { orgId }),
  createDelegation: (input: { toUser: string; resource: string; startAt: string; endAt: string; reason?: string }, orgId?: string) =>
    cfRequest<{ id: string }>("/delegations", { method: "POST", orgId, body: input }),
  revokeDelegation: (delegationId: string, orgId?: string) =>
    cfRequest<{ revoked: boolean }>(`/delegations/${delegationId}/revoke`, { method: "POST", orgId }),

  listTimeEntries: (projectId: string, orgId?: string) =>
    cfRequest<{ entries: unknown[] }>(`/projects/${projectId}/time-entries`, { orgId }),
  createTimeEntry: (projectId: string, input: { date?: string; activity: string; hours: number; billable?: boolean; rate?: number; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/time-entries`, { method: "POST", orgId, body: input }),

  listDeliverables: (projectId: string, orgId?: string) =>
    cfRequest<{ deliverables: unknown[] }>(`/projects/${projectId}/deliverables`, { orgId }),
  createDeliverable: (projectId: string, input: { phaseId?: string; title: string; docType: string; dueDate?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/deliverables`, { method: "POST", orgId, body: input }),
  updateDeliverableStatus: (projectId: string, deliverableId: string, status: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/deliverables/${deliverableId}`, { method: "PATCH", orgId, body: { status } }),

  addProjectMember: (projectId: string, profileId: string, role: string, orgId?: string) =>
    cfRequest<{ ok: boolean }>(`/projects/${projectId}/members`, { method: "POST", orgId, body: { profileId, role } }),
  removeProjectMember: (projectId: string, profileId: string, orgId?: string) =>
    cfRequest<{ removed: boolean }>(`/projects/${projectId}/members/${profileId}`, { method: "DELETE", orgId }),
  requestProjectAccess: (projectId: string, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/access-requests`, { method: "POST", orgId }),
  listPendingAccessRequests: (projectId: string, orgId?: string) =>
    cfRequest<{ requests: unknown[] }>(`/projects/${projectId}/access-requests`, { orgId }),
  approveAccessRequest: (requestId: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/access-requests/${requestId}/approve`, { method: "POST", orgId }),
  rejectAccessRequest: (requestId: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/access-requests/${requestId}/reject`, { method: "POST", orgId }),

  listDprMessages: (limit = 50, orgId?: string) =>
    cfRequest<{ messages: unknown[] }>(`/dpr?limit=${encodeURIComponent(String(limit))}`, { orgId }),
  getDprMessage: (id: string, orgId?: string) =>
    cfRequest<{ message: unknown | null }>(`/dpr/${id}`, { orgId }),
  listDprDeliveryLog: (dprMessageId: string, orgId?: string) =>
    cfRequest<{ logs: unknown[] }>(`/dpr/${dprMessageId}/delivery-log`, { orgId }),

  publishOutboxEvent: (input: { eventType: string; projectId?: string; payload?: Record<string, unknown> }, orgId?: string) =>
    cfRequest<{ id: string }>("/outbox", { method: "POST", orgId, body: input }),

  listSharedProjects: (orgId?: string) =>
    cfRequest<{ projects: unknown[] }>("/projects/shared", { orgId }),
  listProjectPartners: (projectId: string, orgId?: string) =>
    cfRequest<{ partners: unknown[] }>(`/projects/${projectId}/partners`, { orgId }),
  invitePartnerOrg: (projectId: string, scope: string, orgId?: string) =>
    cfRequest<{ partner: unknown }>(`/projects/${projectId}/partners`, { method: "POST", orgId, body: { scope } }),
  updatePartnerScope: (projectId: string, partnerId: string, scope: string, orgId?: string) =>
    cfRequest<{ updated: boolean }>(`/projects/${projectId}/partners/${partnerId}`, { method: "PATCH", orgId, body: { scope } }),
  revokePartnerOrg: (projectId: string, partnerId: string, orgId?: string) =>
    cfRequest<{ revoked: boolean }>(`/projects/${projectId}/partners/${partnerId}`, { method: "DELETE", orgId }),
  acceptPartnerInvite: (inviteCode: string, orgId?: string) =>
    cfRequest<{ projectId: string; scope: string }>("/partners/accept", { method: "POST", orgId, body: { inviteCode } }),

  listAuditLogs: (limit = 100, orgId?: string) =>
    cfRequest<{ logs: unknown[] }>(`/audit-logs?limit=${encodeURIComponent(String(limit))}`, { orgId }),
  listOrgFeatureFlags: (orgId: string) =>
    cfRequest<{ flags: unknown[] }>(`/orgs/${orgId}/feature-flags`, { orgId }),
  setOrgFeatureFlag: (orgId: string, flagKey: string, enabled: boolean) =>
    cfRequest<{ ok: boolean }>(`/orgs/${orgId}/feature-flags`, { method: "PATCH", orgId, body: { flagKey, enabled } }),
  getOrgBranding: (orgId: string) =>
    cfRequest<{ branding: Record<string, unknown> | null }>(`/orgs/${orgId}/branding`, { orgId }),
  updateOrgBranding: (orgId: string, patch: Record<string, unknown>) =>
    cfRequest<{ ok: boolean }>(`/orgs/${orgId}/branding`, { method: "PATCH", orgId, body: patch }),

  getProjectSpatialHierarchy: (projectId: string, orgId?: string) =>
    cfRequest<{
      hierarchy?: {
        sites?: unknown[];
        buildings?: unknown[];
        floors?: unknown[];
        zones?: unknown[];
        rooms?: unknown[];
      };
      sites?: unknown[];
      buildings?: unknown[];
      floors?: unknown[];
      zones?: unknown[];
      rooms?: unknown[];
    }>(`/projects/${projectId}/spatial-hierarchy`, { orgId }),
  createSpatialNode: (
    projectId: string,
    level: "site" | "building" | "floor" | "zone" | "room",
    input: Record<string, unknown>,
    orgId?: string,
  ) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/spatial/${level}`, {
      method: "POST",
      orgId,
      body: input,
    }),
  deleteSpatialNode: (
    projectId: string,
    level: "site" | "building" | "floor" | "zone" | "room",
    nodeId: string,
    orgId?: string,
  ) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/spatial/${level}/${nodeId}`, {
      method: "DELETE",
      orgId,
    }),

  getPlatformOverview: () =>
    cfRequest<{ overview: Record<string, unknown> }>("/platform/overview"),
  listPlatformOrgs: (limit = 100) =>
    cfRequest<{ orgs: unknown[] }>(`/platform/orgs?limit=${encodeURIComponent(String(limit))}`),
  listPlatformSignupRequests: (status?: string) =>
    cfRequest<{ requests: unknown[] }>(
      `/platform/signup-requests${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  reviewPlatformSignupRequest: (id: string, decision: "approve" | "reject") =>
    cfRequest<{ updated: boolean }>(`/platform/signup-requests/${id}/${decision}`, {
      method: "POST",
    }),
  fetchAiInsight: (prompt: string, system?: string, orgId?: string) =>
    cfRequest<{ text: string; provider: string }>("/ai/insight", {
      method: "POST",
      orgId,
      body: { prompt, system },
    }),

  // Phase B Parity APIs
  listMaterials: (projectId: string, orgId?: string) =>
    cfRequest<{ materials: unknown[] }>(`/projects/${projectId}/materials`, { orgId }),
  createMaterial: (projectId: string, input: { material: string; quantity?: string; supplier?: string; deliveryDate?: string | null }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/materials`, { method: "POST", orgId, body: input }),

  listSubmittals: (projectId: string, orgId?: string) =>
    cfRequest<{ submittals: unknown[] }>(`/projects/${projectId}/submittals`, { orgId }),
  createSubmittal: (projectId: string, input: { no: string; type: string; title: string; description?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/submittals`, { method: "POST", orgId, body: input }),

  listPermits: (projectId: string, orgId?: string) =>
    cfRequest<{ permits: unknown[] }>(`/projects/${projectId}/permits`, { orgId }),
  createPermit: (projectId: string, input: { kind: string; issuingAuthority?: string; refNo?: string; appliedAt?: string; cost?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/permits`, { method: "POST", orgId, body: input }),

  listWorklogs: (projectId: string, orgId?: string) =>
    cfRequest<{ worklogs: unknown[] }>(`/projects/${projectId}/worklogs`, { orgId }),
  createWorklog: (projectId: string, input: { profileId?: string; date: string; activity: string; hours: number; notes?: string; taskId?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/worklogs`, { method: "POST", orgId, body: input }),

  listEquipment: (projectId: string, orgId?: string) =>
    cfRequest<{ equipment: unknown[] }>(`/projects/${projectId}/equipment`, { orgId }),
  createEquipment: (projectId: string, input: { name: string; assetNo?: string; type?: string; ownership?: string; ratePerDay?: number; operatorName?: string; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/equipment`, { method: "POST", orgId, body: input }),

  updateInspectionResult: (projectId: string, inspectionId: string, result: string, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/inspections/${inspectionId}`, { method: "PATCH", orgId, body: { result } }),

  listPendingApprovals: (projectId: string, orgId?: string) =>
    cfRequest<{ approvals: unknown[] }>(`/projects/${projectId}/approvals`, { orgId }),
  decideApproval: (projectId: string, kind: "changeorder" | "rabill" | "po", id: string, decision: "approved" | "rejected", orgId?: string) =>
    cfRequest<{ ok: boolean }>(`/projects/${projectId}/approvals/decide`, { method: "POST", orgId, body: { kind, id, decision } }),

  updateShareLink: (projectId: string, id: string, patch: { label?: string | null; expiresAt?: string | null; allowDownload?: boolean; maxViews?: number | null; revokedAt?: string | null }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/share-links/${id}`, { method: "PATCH", orgId, body: patch }),

  getOrgAnalytics: (orgId: string) =>
    cfRequest<{ analytics: Record<string, unknown> }>(`/orgs/${orgId}/analytics`, { orgId }),
  getOrgCalendar: (orgId: string) =>
    cfRequest<{ items: unknown[] }>(`/orgs/${orgId}/calendar`, { orgId }),
  getOrgQuotas: (orgId: string) =>
    cfRequest<{ quotas: unknown[]; storage: unknown[] }>(`/orgs/${orgId}/quotas`, { orgId }),
  globalSearch: (query: string) =>
    cfRequest<{ hits: unknown[] }>(`/search?q=${encodeURIComponent(query)}`),

  // Phase C Parity APIs
  listRetainers: (projectId: string, orgId?: string) =>
    cfRequest<{ retainers: unknown[] }>(`/projects/${projectId}/retainers`, { orgId }),
  listOrgRetainers: (orgId: string) =>
    cfRequest<{ retainers: unknown[] }>(`/orgs/${orgId}/retainers`, { orgId }),
  createRetainer: (projectId: string, input: { title: string; monthlyAmount: number; startDate?: string; endDate?: string | null; billingDay?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/retainers`, { method: "POST", orgId, body: input }),
  updateRetainer: (projectId: string, id: string, patch: { title?: string; monthlyAmount?: number; status?: string; endDate?: string | null; billingDay?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/retainers/${id}`, { method: "PATCH", orgId, body: patch }),
  deleteRetainer: (projectId: string, id: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/retainers/${id}`, { method: "DELETE", orgId }),

  listRateCards: (projectId: string, orgId?: string) =>
    cfRequest<{ rateCards: unknown[] }>(`/projects/${projectId}/rate-cards`, { orgId }),
  upsertRateCard: (projectId: string, input: { profileId: string; rate: number; effectiveFrom: string; notes?: string | null }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/rate-cards`, { method: "POST", orgId, body: input }),
  deleteRateCard: (projectId: string, id: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/rate-cards/${id}`, { method: "DELETE", orgId }),

  listProjectPOReceipts: (projectId: string, orgId?: string) =>
    cfRequest<{ receipts: unknown[] }>(`/projects/${projectId}/po-receipts`, { orgId }),
  createPOReceipt: (projectId: string, input: { poId: string; receivedDate?: string; qty: number; unitPrice?: number; amount: number; notes?: string }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/po-receipts`, { method: "POST", orgId, body: input }),

  listVendorPerformance: (orgId: string, projectId?: string) =>
    cfRequest<{ performance: unknown[] }>(`/orgs/${orgId}/vendor-performance${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ""}`, { orgId }),

  listOrgQuotes: (orgId: string) =>
    cfRequest<{ quotes: unknown[] }>(`/orgs/${orgId}/quotes`, { orgId }),
  listProjectQuotes: (projectId: string, orgId?: string) =>
    cfRequest<{ quotes: unknown[] }>(`/projects/${projectId}/quotes`, { orgId }),
  upsertOrgQuote: (orgId: string, input: Record<string, unknown>) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/quotes`, { method: "POST", orgId, body: input }),
  setOrgQuoteStatus: (orgId: string, quoteId: string, status: string) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/quotes/${quoteId}`, { method: "PATCH", orgId, body: { status } }),
  deleteOrgQuote: (orgId: string, quoteId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/quotes/${quoteId}`, { method: "DELETE", orgId }),

  listOrgInvoices: (orgId: string) =>
    cfRequest<{ invoices: unknown[] }>(`/orgs/${orgId}/invoices`, { orgId }),
  listOrgPurchaseOrders: (orgId: string) =>
    cfRequest<{ purchaseOrders: unknown[] }>(`/orgs/${orgId}/purchase-orders`, { orgId }),
  listOrgRaBills: (orgId: string) =>
    cfRequest<{ raBills: unknown[] }>(`/orgs/${orgId}/ra-bills`, { orgId }),
  getOrgMonthlyStatement: (orgId: string) =>
    cfRequest<{ invoices: unknown[]; retainers: unknown[]; expenses: unknown[]; raBills: unknown[]; poReceipts: unknown[]; timeEntries: unknown[] }>(`/orgs/${orgId}/monthly-statement`, { orgId }),
  getProjectFinancialSummary: (projectId: string, orgId?: string) =>
    cfRequest<{ summary: Record<string, number> }>(`/projects/${projectId}/financial-summary`, { orgId }),

  listVendorPOs: (vendorId: string) =>
    cfRequest<{ purchaseOrders: unknown[] }>(`/vendors/${vendorId}/purchase-orders`),
  listMaterialPrices: (orgId: string) =>
    cfRequest<{ prices: unknown[] }>(`/orgs/${orgId}/material-prices`, { orgId }),

  // Phase D Parity APIs
  listFfeEntries: (projectId: string, orgId?: string) =>
    cfRequest<{ entries: unknown[] }>(`/projects/${projectId}/ffe`, { orgId }),
  listOrgFfe: (orgId: string) =>
    cfRequest<{ entries: unknown[] }>(`/orgs/${orgId}/ffe`, { orgId }),
  upsertFfeEntry: (projectId: string, input: Record<string, unknown>, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/ffe`, { method: "POST", orgId, body: input }),
  setFfeStatus: (projectId: string, entryId: string, status: string, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/ffe/${entryId}`, { method: "PATCH", orgId, body: { status } }),
  deleteFfeEntry: (projectId: string, entryId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/ffe/${entryId}`, { method: "DELETE", orgId }),

  listStatutoryApprovals: (projectId: string, orgId?: string) =>
    cfRequest<{ approvals: unknown[] }>(`/projects/${projectId}/statutory`, { orgId }),
  createStatutoryApproval: (projectId: string, input: Record<string, unknown>, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/statutory`, { method: "POST", orgId, body: input }),
  setStatutoryStatus: (projectId: string, itemId: string, status: string, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/statutory/${itemId}`, { method: "PATCH", orgId, body: { status } }),
  deleteStatutoryApproval: (projectId: string, itemId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/statutory/${itemId}`, { method: "DELETE", orgId }),

  listOrgTemplates: (orgId: string) =>
    cfRequest<{ templates: unknown[] }>(`/orgs/${orgId}/templates`, { orgId }),
  createOrgTemplate: (orgId: string, input: { kind: string; name: string; description?: string }) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/templates`, { method: "POST", orgId, body: input }),
  deleteOrgTemplate: (orgId: string, templateId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/templates/${templateId}`, { method: "DELETE", orgId }),

  listApprovalChains: (orgId: string) =>
    cfRequest<{ chains: unknown[] }>(`/orgs/${orgId}/approval-chains`, { orgId }),
  upsertApprovalChain: (orgId: string, input: { resource: string; name: string; rungs: unknown[] }) =>
    cfRequest<{ ok: boolean }>(`/orgs/${orgId}/approval-chains`, { method: "POST", orgId, body: input }),
  deleteApprovalChain: (orgId: string, resource: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/approval-chains/${resource}`, { method: "DELETE", orgId }),

  listNotifRules: (orgId: string) =>
    cfRequest<{ rules: unknown[] }>(`/orgs/${orgId}/notification-rules`, { orgId }),
  createNotifRule: (orgId: string, input: { trigger: string; channel: string }) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/notification-rules`, { method: "POST", orgId, body: input }),
  setNotifRuleEnabled: (orgId: string, ruleId: string, enabled: boolean) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/notification-rules/${ruleId}`, { method: "PATCH", orgId, body: { enabled } }),
  deleteNotifRule: (orgId: string, ruleId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/notification-rules/${ruleId}`, { method: "DELETE", orgId }),

  logDownloadEvent: (input: { projectId: string; register: string; refId: string; fileName: string; filePath: string; sizeBytes: number }) =>
    cfRequest<{ id: string }>("/download-events", { method: "POST", body: input }),
  listOrgDownloadEvents: (orgId: string, limit = 200) =>
    cfRequest<{ events: unknown[] }>(`/orgs/${orgId}/download-events?limit=${encodeURIComponent(String(limit))}`, { orgId }),

  listDigestSubscriptions: (orgId: string) =>
    cfRequest<{ subscriptions: unknown[] }>(`/orgs/${orgId}/digest-subscriptions`, { orgId }),

  listOpsToggles: () =>
    cfRequest<{ toggles: unknown[] }>("/platform/ops-toggles"),
  upsertOpsToggle: (key: string, enabled: boolean) =>
    cfRequest<{ ok: boolean }>("/platform/ops-toggles", { method: "POST", body: { key, enabled } }),

  listOrgCustomRoles: (orgId: string) =>
    cfRequest<{ roles: unknown[] }>(`/orgs/${orgId}/custom-roles`, { orgId }),
  createOrgCustomRole: (orgId: string, input: { key: string; label: string; description?: string; basedOn?: string | null; capabilities: string[] }) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/custom-roles`, { method: "POST", orgId, body: input }),
  deleteOrgCustomRole: (orgId: string, roleId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/custom-roles/${roleId}`, { method: "DELETE", orgId }),

  listCapabilityOverrides: (orgId: string | null) =>
    cfRequest<{ overrides: unknown[] }>(`/platform/capability-overrides${orgId ? `?org_id=${encodeURIComponent(orgId)}` : ""}`),
  setCapabilityOverride: (input: { orgId: string | null; role: string; capability: string; mode: "grant" | "revoke" }) =>
    cfRequest<{ id: string }>("/platform/capability-overrides", { method: "POST", body: input }),
  clearCapabilityOverride: (orgId: string | null, role: string, capability: string) =>
    cfRequest<{ ok: boolean }>(`/platform/capability-overrides?role=${encodeURIComponent(role)}&capability=${encodeURIComponent(capability)}${orgId ? `&org_id=${encodeURIComponent(orgId)}` : ""}`, { method: "DELETE" }),

  // Phase E Parity APIs
  getDesignWorkflow: (projectId: string, orgId?: string) =>
    cfRequest<{ workflow: Record<string, unknown> | null }>(`/projects/${projectId}/design-workflow`, { orgId }),
  upsertDesignWorkflow: (projectId: string, patch: { stageOrder?: number; reviewNote?: string | null; reviewedBy?: string | null; approvedBy?: string | null }, orgId?: string) =>
    cfRequest<{ ok: boolean }>(`/projects/${projectId}/design-workflow`, { method: "PUT", orgId, body: patch }),

  getIntegrationStatus: (orgId: string) =>
    cfRequest<{ status: { whatsapp: boolean; ai: boolean; razorpay: boolean } }>(`/orgs/${orgId}/integrations`, { orgId }),
  saveIntegrationProvider: (orgId: string, provider: "whatsapp" | "ai" | "razorpay", config: Record<string, string>) =>
    cfRequest<{ ok: boolean }>(`/orgs/${orgId}/integrations/${provider}`, { method: "POST", orgId, body: { config } }),
  clearIntegrationProvider: (orgId: string, provider: "whatsapp" | "ai" | "razorpay") =>
    cfRequest<{ ok: boolean }>(`/orgs/${orgId}/integrations/${provider}`, { method: "DELETE", orgId }),

  getMyProfile: () =>
    cfRequest<{ profile: { name: string; phone: string; company: string; jobTitle: string; city: string; language: string } }>("/profile"),
  updateMyProfile: (input: { name: string; phone?: string; language?: string }) =>
    cfRequest<{ ok: boolean }>("/profile", { method: "POST", body: input }),

  listPoReceiptsByPo: (poId: string) =>
    cfRequest<{ receipts: unknown[] }>(`/po/${poId}/receipts`),
  addPoReceiptByPo: (poId: string, input: { receivedDate?: string; qty: number; unitPrice: number; notes?: string | null }) =>
    cfRequest<{ id: string }>(`/po/${poId}/receipts`, { method: "POST", body: input }),

  // Phase F Parity APIs
  listFeePhases: (projectId: string, orgId?: string) =>
    cfRequest<{ phases: unknown[] }>(`/projects/${projectId}/fee-phases`, { orgId }),
  createFeePhase: (projectId: string, input: { title: string; scope?: string | null; feeAmount?: number; status?: string; dueDate?: string | null; sortOrder?: number }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/fee-phases`, { method: "POST", orgId, body: input }),
  updateFeePhase: (projectId: string, phaseId: string, patch: Record<string, unknown>, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/fee-phases/${phaseId}`, { method: "PATCH", orgId, body: patch }),
  deleteFeePhase: (projectId: string, phaseId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/fee-phases/${phaseId}`, { method: "DELETE", orgId }),

  getProjectIntelligence: (projectId: string, orgId?: string) =>
    cfRequest<{ costForecasts: unknown[]; labourMetrics: unknown[] }>(`/projects/${projectId}/intelligence`, { orgId }),

  listMoodBoards: (projectId: string, orgId?: string) =>
    cfRequest<{ moodBoards: unknown[] }>(`/projects/${projectId}/mood-boards`, { orgId }),
  upsertMoodBoard: (projectId: string, input: { id?: string | null; title: string; theme?: string | null; mediaUrl?: string | null; notes?: string | null }, orgId?: string) =>
    cfRequest<{ id: string }>(`/projects/${projectId}/mood-boards`, { method: "POST", orgId, body: input }),
  deleteMoodBoard: (projectId: string, boardId: string, orgId?: string) =>
    cfRequest<{ deleted: boolean }>(`/projects/${projectId}/mood-boards/${boardId}`, { method: "DELETE", orgId }),

  listResearchDocuments: (orgId: string) =>
    cfRequest<{ documents: unknown[] }>(`/orgs/${orgId}/research-documents`, { orgId }),
  createResearchDocument: (orgId: string, input: Record<string, unknown>) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/research-documents`, { method: "POST", orgId, body: input }),
  deleteResearchDocument: (orgId: string, docId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/research-documents/${docId}`, { method: "DELETE", orgId }),

  listResearchCollections: (orgId: string) =>
    cfRequest<{ collections: unknown[] }>(`/orgs/${orgId}/research-collections`, { orgId }),
  createResearchCollection: (orgId: string, input: { name: string; description?: string | null; isPublic?: boolean }) =>
    cfRequest<{ id: string }>(`/orgs/${orgId}/research-collections`, { method: "POST", orgId, body: input }),
  deleteResearchCollection: (orgId: string, colId: string) =>
    cfRequest<{ deleted: boolean }>(`/orgs/${orgId}/research-collections/${colId}`, { method: "DELETE", orgId }),

  getPaymentSettings: () =>
    cfRequest<{ settings: { upiId: string; payeeName: string } }>("/platform/payment-settings"),
  setPaymentSetting: (key: "upi_id" | "payee_name", value: string) =>
    cfRequest<{ ok: boolean }>("/platform/payment-settings", { method: "POST", body: { key, value } }),
};

