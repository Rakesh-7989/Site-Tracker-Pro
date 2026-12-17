// SiteTrack Pro — platform support tickets queries.

import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type PResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface Ticket {
  id: string; subject: string; body: string; from: string; email: string;
  status: string; created: string; org_id: string;
  messages?: Array<{ id: string; by: string; text: string; time: string }>;
  replied_at?: string; closed_at?: string;
}

export interface OrgBrief { id: string; name: string; }

// support_tickets and orgs are not in the generated Database types (orgs is a view)
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped platform tables
type UntypedFrom = { from(table: string): any };

export async function listSupportTickets(client: TypedSupabaseClient): Promise<PResult<Ticket[]>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("platform", "listSupportTickets");
  if (!client) return { ok: true, data: [] };
  try {
    const { data, error } = await (client as unknown as UntypedFrom).from("support_tickets").select("*").order("created", { ascending: false });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: (data ?? []) as unknown as Ticket[] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function listOrgsBrief(client: TypedSupabaseClient): Promise<PResult<OrgBrief[]>> {
  if (isCloudflareBackendEnabled()) {
    try {
      const res = await cloudflareApi.listPlatformOrgs(200);
      if (!res.ok) return { ok: false, error: res.error ?? "Failed to load orgs" };
      const orgs = (res.data?.orgs ?? []) as Array<{ id?: unknown; name?: unknown }>;
      return { ok: true, data: orgs.map((o) => ({ id: String(o.id ?? ""), name: String(o.name ?? "") })) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (!client) return { ok: true, data: [] };
  try {
    const { data, error } = await (client as unknown as UntypedFrom).from("orgs").select("id, name");
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: (data ?? []) as unknown as OrgBrief[] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function updateSupportTicket(
  client: TypedSupabaseClient, id: string, updates: Partial<Ticket>,
): Promise<PResult<void>> {
  if (isCloudflareBackendEnabled()) {
    const res = await cloudflareApi.action("platform", "updateSupportTicket", {
      id, status: updates.status, reply: updates.messages?.at(-1)?.text,
    });
    return res.ok ? { ok: true, data: undefined } : res;
  }
  if (!client) return { ok: false, error: "Backend unavailable." };
  try {
    const { error } = await (client as unknown as UntypedFrom).from("support_tickets").update(updates).eq("id", id);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: undefined };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
