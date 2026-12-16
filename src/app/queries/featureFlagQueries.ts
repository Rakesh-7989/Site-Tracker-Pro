// SiteTrack Pro — org feature flag queries.

import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { readActiveOrgId } from "@/auth/activeOrgStore";
import { cloudflareApi, cloudflareAuth, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type PResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface FeatureFlag { key: string; enabled: boolean; }

export async function getOrgIdFromMember(client: TypedSupabaseClient): Promise<PResult<string>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const me = await cloudflareAuth.me();
      if (!me.ok) return { ok: false, error: me.error || "Not authenticated." };
      const selected = readActiveOrgId();
      const orgId = me.organizations?.find(org => org.id === selected)?.id ?? me.organizations?.[0]?.id;
      if (!orgId) return { ok: false, error: "No org membership found." };
      return { ok: true, data: orgId };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const user = await client.auth.getUser();
    const uid = user?.data?.user?.id;
    if (!uid) return { ok: false, error: "Not authenticated." };
    const { data, error } = await client.from("org_members").select("org_id").eq("profile_id", uid).limit(1).maybeSingle();
    if (error) return { ok: false, error: String(error.message ?? error) };
    if (!data?.org_id) return { ok: false, error: "No org membership found." };
    return { ok: true, data: data.org_id };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function listFeatureFlags(client: TypedSupabaseClient, orgId: string): Promise<PResult<FeatureFlag[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listOrgFeatureFlags(orgId);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load feature flags" };
      const rows = (res.data?.flags ?? []) as Array<Record<string, unknown>>;
      return {
        ok: true,
        data: rows.map((r) => ({
          key: String(r.key ?? r.flag_key ?? r.flagKey ?? ""),
          enabled: Boolean(r.enabled),
        })),
      };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.from("org_feature_flags").select("key, enabled").eq("org_id", orgId);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: data ?? [] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function upsertFeatureFlag(client: TypedSupabaseClient, orgId: string, key: string, enabled: boolean): Promise<PResult<void>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.setOrgFeatureFlag(orgId, key, enabled);
      if (!res.ok) return { ok: false, error: res.error || "Failed to update feature flag" };
      return { ok: true, data: undefined };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const { error } = await client.from("org_feature_flags").upsert(
      { org_id: orgId, key, enabled },
      { onConflict: "org_id, key" },
    );
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: undefined };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
