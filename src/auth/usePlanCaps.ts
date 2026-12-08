// SiteTrack Pro — usePlanCaps hook + useCanByPlan.
//
// Loads the active org's plan + feature_caps and exposes a per-feature check.
// Fail-closed (SEC-05): while loading OR if the fetch errors, `can` returns
// false — a feature is only available once its plan caps are positively known.
// The gate components (PlanGate/QuotaGate) render a loading placeholder while
// caps fetch, so there is no "access denied" flicker and no accidental grant
// on a transient miss. Hard enforcement for dangerous/paid actions stays
// server-side (planCheck.ts, also fail-closed after SEC-05).

import { useEffect, useState } from "react";

import { useOrgSwitcher } from "./useOrgSwitcher";
import {
  FEATURE_MIN_PLAN,
  PLAN_RANK,
  hasPlanCap,
  planLimit,
  type PlanFeature,
  type PlanLimit,
  type PlanCaps,
} from "./planCaps";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

const PLAN_LIMITS_BY_TIER: Record<string, Record<PlanLimit, number | null>> = {
  free: { users_max: 5, projects_max: 5, projects_ceiling: 5, storage_gb: 5, audit_days: 0 },
  basic: { users_max: 5, projects_max: 5, projects_ceiling: 5, storage_gb: 5, audit_days: 0 },
  pro: { users_max: 20, projects_max: null, projects_ceiling: 50, storage_gb: 50, audit_days: 30 },
  business: { users_max: 100, projects_max: null, projects_ceiling: 200, storage_gb: 250, audit_days: 365 },
  enterprise: { users_max: null, projects_max: null, projects_ceiling: null, storage_gb: null, audit_days: 3650 },
  custom: { users_max: null, projects_max: null, projects_ceiling: null, storage_gb: null, audit_days: 3650 },
};

/** Resolve PlanCaps from an org plan + optional subscription/trial metadata. */
export function buildPlanCapsFromPlan(
  orgPlan: string,
  sub?: { status?: unknown; trial_ends_at?: unknown } | null,
): PlanCaps {
  const subBrief =
    sub && typeof sub.status === "string"
      ? {
          status: sub.status,
          trial_ends_at: typeof sub.trial_ends_at === "string" ? sub.trial_ends_at : null,
        }
      : null;
  const trialActive =
    !!subBrief &&
    subBrief.status === "trial" &&
    !!subBrief.trial_ends_at &&
    Number.isFinite(new Date(subBrief.trial_ends_at).getTime()) &&
    new Date(subBrief.trial_ends_at).getTime() > Date.now();
  const effectivePlan = (trialActive ? "pro" : orgPlan || "basic").toLowerCase();
  const effectiveRank = PLAN_RANK[effectivePlan] ?? PLAN_RANK.basic;
  const limits = PLAN_LIMITS_BY_TIER[effectivePlan] ?? PLAN_LIMITS_BY_TIER.basic;
  const caps: Record<string, unknown> = { ...limits };
  for (const [feature, minPlan] of Object.entries(FEATURE_MIN_PLAN)) {
    caps[feature] = effectiveRank >= (PLAN_RANK[minPlan] ?? PLAN_RANK.basic);
  }
  return {
    plan: effectivePlan,
    caps,
    trialActive,
    trialEndsAt: trialActive ? (subBrief?.trial_ends_at ?? null) : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getClient(): Promise<any | null> {
  const mod = await import("../lib/supabase/supabase");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (mod as any).getSupabaseClient();
}

export interface UsePlanCapsReturn {
  plan: string | null;
  caps: Record<string, unknown> | null;
  loading: boolean;
  /** Does the active org's plan unlock this feature? Unknown (loading/error) → false (fail-closed). */
  can: (feature: PlanFeature) => boolean;
  /** Numeric limit (null = unlimited / unknown). */
  limit: (key: PlanLimit) => number | null;
  /** True while the org is inside an active Pro trial (subscriptions.status='trial', not expired). */
  trialActive: boolean;
  /** ISO timestamp of trial end (null when not in trial / unknown). */
  trialEndsAt: string | null;
}

export function usePlanCaps(): UsePlanCapsReturn {
  const { activeOrg } = useOrgSwitcher();
  const orgId = activeOrg?.orgId ?? null;
  const [state, setState] = useState<PlanCaps | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    if (!orgId) { setState(null); setLoading(false); return; }
    setLoading(true);
    void (async () => {
      try {
        if (isCloudflareBackendEnabled()) {
          const res = await cloudflareApi.getOrgBilling(orgId);
          if (cancelled) return;
          if (!res.ok || !res.data?.organization) {
            setState(null);
            setLoading(false);
            return;
          }
          const sub = res.data.subscription as { status?: unknown; trial_ends_at?: unknown } | null;
          const trialFallback = res.data.organization.trial_ends_at
            ? { status: "trial", trial_ends_at: res.data.organization.trial_ends_at }
            : null;
          setState(buildPlanCapsFromPlan(res.data.organization.plan || "basic", sub ?? trialFallback));
          setLoading(false);
          return;
        }
        const client = await getClient();
        if (!client) { if (!cancelled) { setState(null); setLoading(false); } return; }
        const { getPlanCaps } = await import("@/app/queries/planCapsQueries");
        const res = await getPlanCaps(client, orgId);
        if (cancelled) return;
        setState(res.ok ? res.data : null);
        setLoading(false);
      } catch { if (!cancelled) { setState(null); setLoading(false); } }
    })();
    return () => { cancelled = true; };
  }, [orgId]);

  return {
    plan: state?.plan ?? null,
    caps: state?.caps ?? null,
    loading,
    // Fail-closed (SEC-05): only grants when plan caps are positively known.
    // `state` is null while loading AND after a fetch failure, so both deny.
    can: (feature: PlanFeature) => !!state && hasPlanCap(state.caps, feature),
    limit: (key: PlanLimit) => planLimit(state?.caps, key),
    trialActive: !!state?.trialActive,
    trialEndsAt: state?.trialEndsAt ?? null,
  };
}

/** Convenience: just the boolean for one feature. */
export function useCanByPlan(feature: PlanFeature): boolean {
  return usePlanCaps().can(feature);
}
