// SiteTrack Pro — self-service profile completion (migration 102).

import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type PCResult = { ok: true } | { ok: false; error: string };

export interface ProfileInput {
  name: string;
  phone: string;
  company: string;
  jobTitle?: string;
  city?: string;
  language?: string;
}

export interface MyProfile { name: string; phone: string; company: string; jobTitle: string; city: string; language: string; }

/** Load the signed-in user's editable profile fields (RLS: self-read). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getMyProfile(client: any, userId: string): Promise<{ ok: true; data: MyProfile } | { ok: false; error: string }> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.getMyProfile();
      if (!res.ok) return { ok: false, error: res.error ?? "Failed to load profile" };
      const p = res.data?.profile;
      return {
        ok: true,
        data: {
          name: String(p?.name ?? ""),
          phone: String(p?.phone ?? ""),
          company: String(p?.company ?? ""),
          jobTitle: String(p?.jobTitle ?? ""),
          city: String(p?.city ?? ""),
          language: String(p?.language ?? "en"),
        },
      };
    }
    if (!client) return { ok: true, data: { name: "", phone: "", company: "", jobTitle: "", city: "", language: "en" } };
    const { data, error } = await client.from("profiles").select("name, phone, company, job_title, city, pref_language").eq("id", userId).maybeSingle();
    if (error) return { ok: false, error: String(error.message ?? error) };
    const r = (data ?? {}) as Record<string, unknown>;
    return { ok: true, data: {
      name: String(r.name ?? ""), phone: String(r.phone ?? ""), company: String(r.company ?? ""),
      jobTitle: String(r.job_title ?? ""), city: String(r.city ?? ""), language: String(r.pref_language ?? "en"),
    } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Save the signed-in user's own profile + mark it complete. RPC complete_my_profile. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function completeMyProfile(client: any, p: ProfileInput): Promise<PCResult> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.updateMyProfile({
        name: p.name.trim(),
        phone: p.phone.trim(),
        language: p.language || "en",
      });
      if (!res.ok) return { ok: false, error: res.error ?? "Failed to update profile" };
      return { ok: true };
    }
    if (!client) return { ok: false, error: "This action is being migrated to Cloudflare." };
    const { error } = await client.rpc("complete_my_profile", {
      p_name: p.name.trim(),
      p_phone: p.phone.trim(),
      p_company: p.company.trim(),
      p_job_title: p.jobTitle?.trim() || null,
      p_city: p.city?.trim() || null,
      p_language: p.language || "en",
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
