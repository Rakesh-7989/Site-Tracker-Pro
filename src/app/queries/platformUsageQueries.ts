// SiteTrack Pro — platform usage analytics queries.

import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type PResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface UsageStats { orgs: number; users: number; projects: number; dau: number; wau: number; mau: number; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- orgs is a VIEW not in the generated Database types
type ViewFrom = { from(table: string): any };

export async function getUsageStats(client: TypedSupabaseClient): Promise<PResult<UsageStats>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.getPlatformOverview();
      if (!res.ok) return { ok: false, error: res.error || "Failed to load usage stats." };
      const r = (res.data?.overview ?? {}) as Record<string, unknown>;
      const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
      return {
        ok: true,
        data: {
          orgs: num(r.orgs ?? r.orgCount ?? r.org_count),
          users: num(r.users ?? r.userCount ?? r.user_count),
          projects: num(r.projects ?? r.projectCount ?? r.project_count),
          dau: num(r.dau),
          wau: num(r.wau),
          mau: num(r.mau),
        },
      };
    }
    const v = client as unknown as ViewFrom;
    const [orgRes, userRes, projRes] = await Promise.all([
      v.from("orgs").select("id", { count: "exact", head: true }),
      client.from("org_members").select("profile_id", { count: "exact", head: true }),
      client.from("projects").select("id", { count: "exact", head: true }),
    ]);
    return {
      ok: true,
      data: {
        orgs: orgRes.count ?? 0,
        users: userRes.count ?? 0,
        projects: projRes.count ?? 0,
        dau: 0, wau: 0, mau: 0,
      },
    };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export interface PlanCount { plan: string; count: number }

/** Platform-wide org headcount per plan (for the usage plan-mix chart). */
export async function listUsagePlanCounts(client: TypedSupabaseClient): Promise<PResult<PlanCount[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listPlatformOrgs(500);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load plan counts." };
      const counts = new Map<string, number>();
      for (const raw of res.data?.orgs ?? []) {
        const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const p = typeof r.plan === "string" && r.plan ? r.plan : "basic";
        counts.set(p, (counts.get(p) ?? 0) + 1);
      }
      return { ok: true, data: Array.from(counts, ([plan, count]) => ({ plan, count })) };
    }
    const { data, error } = await (client as unknown as ViewFrom).from("orgs").select("plan");
    if (error) return { ok: false, error: String(error.message ?? error) };
    const counts = new Map<string, number>();
    for (const r of (data ?? []) as Array<{ plan?: string | null }>) {
      const p = r.plan || "basic";
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    return { ok: true, data: Array.from(counts, ([plan, count]) => ({ plan, count })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
