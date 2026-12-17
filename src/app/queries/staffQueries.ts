import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";
// SiteTrack Pro — platform staff hierarchy queries (migration 99/100).
// Owner+Head only (enforced server-side by the RPCs + staff_invites RLS).

export type SResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type StaffTier = "owner" | "head" | "member";

export interface StaffMember {
  id: string;
  email: string | null;
  name: string;
  tier: StaffTier;
  managerEmail: string | null;
  managedOrgs: number;
  createdAt: string;
}

export interface StaffInvite {
  id: string;
  token: string;
  email: string | null;
  tier: StaffTier;
  usedAt: string | null;
  revokedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

/** Build the shareable join link for an invite token. */
export function staffJoinUrl(token: string): string {
  const origin = typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "https://sitetrackpro.in";
  return `${origin}/staff/join?token=${encodeURIComponent(token)}`;
}

/** Owner+Head: mint a single-use staff invite. RPC create_staff_invite (mig 99). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function createStaffInvite(client: any, opts: { email?: string; tier?: StaffTier } = {}): Promise<SResult<StaffInvite>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "createStaffInvite", opts);
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { data, error } = await client.rpc("create_staff_invite", {
      p_email: opts.email?.trim() || null,
      p_tier: opts.tier ?? "member",
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    const r = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    if (!r) return { ok: false, error: "No invite returned." };
    return { ok: true, data: rowToInvite(r) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner+Head: mint an invite AND email the join link via the send-staff-invite EF. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendStaffInvite(client: any, opts: { email: string; tier?: StaffTier }): Promise<SResult<{ token: string; emailSent: boolean }>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "sendStaffInvite", opts);
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { data, error } = await client.functions.invoke("send-staff-invite", { body: { email: opts.email.trim().toLowerCase(), tier: opts.tier ?? "member" } });
    if (error) {
      let msg = String(error.message ?? "Invite failed.");
      try { const b = await error.context.json(); msg = b.error || b.message || msg; } catch { /* ignore */ }
      return { ok: false, error: msg };
    }
    return data?.ok ? { ok: true, data: { token: String(data.token), emailSent: !!data.emailSent } } : { ok: false, error: String(data?.error ?? "Invite failed.") };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner/Head/superadmin: route a (enterprise) signup request to a staff member. RPC assign_signup_to_staff (mig 101). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function assignSignupRequest(client: any, requestId: string, staffId: string | null): Promise<SResult<true>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "assignSignupRequest", { requestId, staffId });
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { error } = await client.rpc("assign_signup_to_staff", { p_request: requestId, p_staff: staffId });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner+Head: the staff roster with emails. RPC list_platform_staff (mig 100). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listStaff(client: any): Promise<SResult<StaffMember[]>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "listStaff", {});
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.rpc("list_platform_staff");
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id),
      email: r.email ? String(r.email) : null,
      name: String(r.name ?? ""),
      tier: (r.staff_tier as StaffTier) ?? "member",
      managerEmail: r.manager_email ? String(r.manager_email) : null,
      managedOrgs: Number(r.managed_orgs ?? 0),
      createdAt: String(r.created_at ?? ""),
    })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner+Head: list invites (RLS-gated). Newest first. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listStaffInvites(client: any): Promise<SResult<StaffInvite[]>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "listStaffInvites", {});
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client
      .from("staff_invites")
      .select("id, token, email, tier, used_at, revoked_at, expires_at, created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(rowToInvite) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner+Head: revoke a pending invite (RLS-gated write). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function revokeStaffInvite(client: any, id: string): Promise<SResult<true>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "revokeStaffInvite", { id });
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { error } = await client.from("staff_invites").update({ revoked_at: new Date().toISOString() }).eq("id", id);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export const STAFF_AREAS = ["signups", "orgs", "users", "roles", "upgrades"] as const;
export const STAFF_AREA_LABEL: Record<string, string> = { signups: "Signups", orgs: "Organizations", users: "Users", roles: "Role permissions", upgrades: "Upgrade requests" };

/** Owner/head: a staff member's currently-granted admin areas. RPC list_staff_areas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listStaffAreas(client: any, staffId: string): Promise<SResult<string[]>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "listStaffAreas", { staffId });
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.rpc("list_staff_areas", { p_staff: staffId });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => String(r.area)) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/**
 * Owner/head: every staff member's granted areas in ONE call (RPC
 * list_all_staff_areas, mig 107). Returns a Map<staffId, areas[]> so the staff
 * list can render each member's access without firing a query per row.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listAllStaffAreas(client: any): Promise<SResult<Map<string, string[]>>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.action<Array<{ staff_id: string; area: string }>>("platform", "listAllStaffAreas");
      if (!res.ok) return res;
      const map = new Map<string, string[]>();
      for (const r of res.data) map.set(r.staff_id, [...(map.get(r.staff_id) ?? []), r.area]);
      return { ok: true, data: map };
    }
    if (!client) return { ok: true, data: new Map() };
    const { data, error } = await client.rpc("list_all_staff_areas");
    if (error) return { ok: false, error: String(error.message ?? error) };
    const map = new Map<string, string[]>();
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const id = String(r.staff_id); const area = String(r.area);
      map.set(id, [...(map.get(id) ?? []), area]);
    }
    return { ok: true, data: map };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Owner/head: replace a staff member's admin areas (empty → full access). RPC set_staff_areas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function setStaffAreas(client: any, staffId: string, areas: string[]): Promise<SResult<true>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "setStaffAreas", { staffId, areas });
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { error } = await client.rpc("set_staff_areas", { p_staff: staffId, p_areas: areas });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Live status of an invite for display. */
export function inviteStatus(inv: StaffInvite): "used" | "revoked" | "expired" | "active" {
  if (inv.usedAt) return "used";
  if (inv.revokedAt) return "revoked";
  if (new Date(inv.expiresAt).getTime() < Date.now()) return "expired";
  return "active";
}

function rowToInvite(r: Record<string, unknown>): StaffInvite {
  return {
    id: String(r.id),
    token: String(r.token ?? ""),
    email: r.email ? String(r.email) : null,
    tier: (r.tier as StaffTier) ?? "member",
    usedAt: r.used_at ? String(r.used_at) : null,
    revokedAt: r.revoked_at ? String(r.revoked_at) : null,
    expiresAt: String(r.expires_at ?? ""),
    createdAt: String(r.created_at ?? ""),
  };
}
