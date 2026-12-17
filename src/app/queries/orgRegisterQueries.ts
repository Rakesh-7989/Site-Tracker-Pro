// SiteTrack Pro — self-service org registration queries.

import type { CompanySegment } from "@/auth";
import type { BillingPeriod } from "@/features/marketing/plans";
import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { cloudflareAuth, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";
import { getSupabaseClient } from "../../lib/supabase/supabase";

export type RegisterPlan = "basic" | "pro" | "business";
export interface RegisterInput {
  email: string;
  password: string;
  firmName: string;
  contactName: string;
  phone?: string;
  /** Optional — the minimal identity screen omits this; the EF defaults to the Pro trial. */
  plan?: RegisterPlan;
  /** Billing cycle chosen at signup — "monthly" | "annual" (P-D unified flow). */
  billing?: BillingPeriod;
  /** What kind of company this org is (migration 134). Optional — set in onboarding. */
  segment?: CompanySegment;
  consentVersion?: string;
  /** Honeypot — bots autofill this hidden field; real users leave it empty. */
  website?: string;
}
export type RegisterResult =
  | { ok: true; orgId: string; emailSent: boolean; signedIn?: boolean; plan?: RegisterPlan; trialEndsAt?: string }
  | { ok: false; error: string };

async function getClient(): Promise<TypedSupabaseClient | null> {
  return (await getSupabaseClient()) as unknown as TypedSupabaseClient | null;
}

export async function registerOrg(
  input: RegisterInput,
  injectedClient?: TypedSupabaseClient,
): Promise<RegisterResult> {
  try {
    if (!injectedClient && isCloudflareBackendEnabled()) {
      if (input.website) return { ok: false, error: "Invalid registration." };
      const result = await cloudflareAuth.register({
        email: input.email.trim().toLowerCase(),
        password: input.password,
        fullName: input.contactName.trim(),
        orgName: input.firmName.trim(),
        orgSlug: "workspace-" + crypto.randomUUID(),
        consentVersion: input.consentVersion,
      });
      const orgId = result.session?.organizations[0]?.id;
      if (!result.ok || !orgId) {
        return { ok: false, error: result.error || "Could not create your workspace." };
      }
      return { ok: true, orgId, emailSent: false, signedIn: true };
    }
    const client = injectedClient ?? (await getClient());
    if (!client) return { ok: false, error: "Backend not configured." };
    const { data, error } = await client.functions.invoke("register_org", { body: input });
    if (error) {
      try {
        const ctx = (error as unknown as Record<string, unknown>).context as
          | { json?: () => Promise<Record<string, unknown>> }
          | undefined;
        const body = await ctx?.json?.();
        if (body?.message || body?.error) return { ok: false, error: String(body.message ?? body.error) };
      } catch { }
      return { ok: false, error: error.message || "Could not create your organization." };
    }
    if (data?.ok) return { ok: true, orgId: data.orgId, emailSent: data.emailSent ?? false, plan: data.plan, trialEndsAt: data.trialEndsAt };
    return { ok: false, error: data?.message || data?.error || "Could not create your organization." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type ResendResult = { ok: true; emailSent: boolean } | { ok: false; error: string };

export async function resendConfirmation(
  email: string,
  injectedClient?: TypedSupabaseClient,
): Promise<ResendResult> {
  try {
     
    if (!injectedClient && isCloudflareBackendEnabled()) {
      return { ok: false, error: "Confirmation email resend is not available in Cloudflare mode." };
    }
    const client = injectedClient ?? (await getClient());
    if (!client) {
      return {
        ok: false,
        error: isCloudflareBackendEnabled()
          ? "Confirmation email resend is not available in Cloudflare mode."
          : "Backend not configured.",
      };
    }
    const { data, error } = await client.functions.invoke("resend_confirmation", { body: { email } });
    if (error) {
      try {
        const ctx = (error as unknown as Record<string, unknown>).context as
          | { json?: () => Promise<Record<string, unknown>> }
          | undefined;
        const body = await ctx?.json?.();
        if (body?.message || body?.error) return { ok: false, error: String(body.message ?? body.error) };
      } catch { }
      return { ok: false, error: error.message || "Could not resend the confirmation email." };
    }
    if (data?.ok) return { ok: true, emailSent: data.emailSent ?? false };
    return { ok: false, error: data?.message || data?.error || "Could not resend the confirmation email." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
