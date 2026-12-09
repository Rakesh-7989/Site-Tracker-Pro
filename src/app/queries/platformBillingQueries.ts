// SiteTrack Pro — platform billing & MRR queries.

import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type PResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface OrgBillingRow { id: string; name: string; plan: string; status: string; mrr: number; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- orgs is a VIEW not in the generated Database types
type ViewFrom = { from(table: string): any };

export async function listOrgBillingRows(client: TypedSupabaseClient): Promise<PResult<OrgBillingRow[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listPlatformOrgs(200);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load org billing rows." };
      const rows: OrgBillingRow[] = (res.data?.orgs ?? []).map((raw) => {
        const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return {
          id: String(r.id ?? ""),
          name: String(r.name ?? ""),
          plan: String(r.plan ?? "basic"),
          status: String(r.status ?? r.subscription_status ?? "active"),
          mrr: Number.isFinite(Number(r.mrr)) ? Number(r.mrr) : 0,
        };
      });
      rows.sort((a, b) => b.mrr - a.mrr);
      return { ok: true, data: rows };
    }
    const { data, error } = await (client as unknown as ViewFrom).from("orgs").select("id, name, plan, status, mrr").order("mrr", { ascending: false });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: (data ?? []) as unknown as OrgBillingRow[] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
