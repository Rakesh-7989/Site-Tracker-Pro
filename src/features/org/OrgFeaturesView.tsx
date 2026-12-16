// SiteTrack Pro — Org Feature Toggles view (/org/features).
// Org admin panel for enabling/disabling per-org feature flags.

import { useCallback, useEffect, useState } from "react";
import { Card, Spinner, Icon } from "@/components/ui/atoms";
import { getOrgIdFromMember, listFeatureFlags, upsertFeatureFlag, type FeatureFlag } from "@/app/queries/featureFlagQueries";

import { getClient } from "@/lib/supabase/supabase";
import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";
const FEATURE_GROUPS: Array<{ id: string; label: string; desc: string; features: Array<{ key: string; label: string; plan: string }> }> = [
  { id: "nav", label: "Sidebar nav", desc: "Top-level views in navigation.", features: [
    { key: "hierarchy", label: "Hierarchy", plan: "basic" },
    { key: "calendar", label: "Calendar", plan: "basic" },
    { key: "vendors", label: "Vendors", plan: "basic" },
    { key: "po", label: "Purchase Orders", plan: "basic" },
    { key: "material_prices", label: "Material Prices", plan: "basic" },
    { key: "analytics", label: "Analytics", plan: "pro" },
    { key: "activity", label: "Activity", plan: "basic" },
    { key: "messages", label: "Messages", plan: "basic" },
  ]},
  { id: "tabs", label: "Project tabs", desc: "Sub-tabs inside each project.", features: [
    { key: "compliance", label: "Compliance", plan: "pro" },
    { key: "forecast", label: "Forecast", plan: "pro" },
    { key: "delegations", label: "Delegations", plan: "pro" },
    { key: "snapshot", label: "Daily Snapshot", plan: "pro" },
  ]},
  { id: "workflow", label: "Workflow features", desc: "Cross-cutting capabilities.", features: [
    { key: "kiosk_labour", label: "Labour Kiosk", plan: "pro" },
    { key: "kiosk_site", label: "Site Wall Kiosk", plan: "pro" },
    { key: "kiosk_ar", label: "AR Drawing Overlay", plan: "business" },
  ]},
];


export function OrgFeaturesView(): JSX.Element {
  const [flags, setFlags] = useState<Map<string, boolean>>(new Map());
  const [orgId, setOrgId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const client = await getClient();
    if (!client && !isCloudflareBackendEnabled()) { setError("Backend not configured."); setLoading(false); return; }
    const idRes = await getOrgIdFromMember(client as TypedSupabaseClient);
    if (!idRes.ok) { setError(idRes.error); setLoading(false); return; }
    setOrgId(idRes.data);
    const fRes = await listFeatureFlags(client as TypedSupabaseClient, idRes.data);
    if (fRes.ok) {
      const m = new Map<string, boolean>();
      fRes.data.forEach((r: FeatureFlag) => m.set(r.key, r.enabled));
      setFlags(m);
    } else { setError(fRes.error); }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (key: string, current: boolean) => {
    setSaving(key);
    setError(null);
    const next = !current;
    const client = await getClient();
    if (!client && !isCloudflareBackendEnabled()) return;
    const res = await upsertFeatureFlag(client as TypedSupabaseClient, orgId, key, next);
    if (res.ok) {
      setFlags(prev => { const m = new Map(prev); m.set(key, next); return m; });
    } else { setError(res.error); }
    setSaving(null);
  };

  if (loading) return (
    <div role="status" aria-label="Loading" aria-busy="true" className="space-y-4 p-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="bg-card rounded-2xl border border-default p-4 space-y-2">
            <div className="h-6 bg-elevated rounded animate-pulse w-3/4" />
            <div className="h-4 bg-elevated rounded animate-pulse w-1/2" />
          </div>
        ))}
      </div>
      <div className="h-40 bg-elevated rounded-2xl animate-pulse" />
      <div className="space-y-2">
        {[0, 1, 2].map(i => (
          <div key={i} className="h-12 bg-elevated rounded-xl animate-pulse" />
        ))}
      </div>
    </div>
  );
  if (error && !orgId) return <div className="p-8"><div className="bg-error-tint border border-error text-error rounded-xl p-4 text-sm">{error}</div></div>;

  const allFeatures = FEATURE_GROUPS.flatMap(g => g.features);

  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto">
      <div className="mb-6">
        <h1 className="text-xl md:text-2xl font-black text-fg-primary flex items-center gap-2">
          <Icon name="sliders" size={22} className="text-accent" />Feature Toggles
        </h1>
        <p className="text-fg-tertiary text-sm mt-1">Enable or disable features for your organisation</p>
      </div>

      {error && <div className="bg-error-tint border border-error text-error rounded-xl p-4 text-sm mb-4">{error}</div>}

      {FEATURE_GROUPS.map(g => {
        const features = g.features;
        return (
          <Card key={g.id} className="p-6 mb-5">
            <div className="text-[10px] font-bold tracking-widest uppercase text-accent mb-1">— {g.label}</div>
            <h2 className="font-bold text-lg text-fg-primary mb-1">{g.label}</h2>
            <p className="text-xs text-fg-secondary mb-4">{g.desc}</p>
            <div className="space-y-2">
              {features.map(f => {
                const enabled = flags.get(f.key) ?? true;
                const busy = saving === f.key;
                return (
                  <label key={f.key} className={`flex items-center gap-4 p-3 rounded-xl cursor-pointer transition-all ${enabled ? "bg-success-tint" : "bg-secondary/40"}`}>
                    <input
                      type="checkbox"
                      checked={enabled}
                      disabled={busy}
                      onChange={() => toggle(f.key, enabled)}
                      className="w-5 h-5 accent-[var(--st-accent)]"
                    />
                    <div className="flex-1">
                      <div className="font-semibold text-fg-primary text-sm">{f.label}</div>
                      <div className="text-xs text-fg-tertiary">Plan: {f.plan}</div>
                    </div>
                    {busy && <Spinner size={14} />}
                  </label>
                );
              })}
            </div>
          </Card>
        );
      })}

      <div className="text-xs text-fg-tertiary mt-4">
        {allFeatures.length} features · {Array.from(flags.values()).filter(Boolean).length} enabled
      </div>
    </div>
  );
}
