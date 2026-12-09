// SiteTrack Pro — project Updates / daily diary tab (v3 port, Batch 1,
// DB-wired to `site_updates`).

import { useCallback, useEffect, useState } from "react";

import { useAuth, useCan, useOrgSwitcher } from "@/auth";
import { Card, Button, Spinner, Alert } from "@/components/ui/atoms";
import { Input, Textarea } from "@/components/ui/forms";
import { listUpdates, createUpdate, deleteUpdate, type SiteUpdate } from "@/app/queries/updateQueries";
import { useIsPartnerWriter } from "@/features/project/PartnerScopeContext";

import { useAction } from "@/hooks/useAction";

import { getClient } from "@/lib/supabase/supabase";
import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";
export function UpdatesTab({ projectId }: { projectId: string }): JSX.Element {
  const { session } = useAuth();
  const { activeOrg } = useOrgSwitcher();
  const canEditViaCap = useCan("update:add", { orgId: activeOrg?.orgId, projectId });
  const isPartnerWriter = useIsPartnerWriter();
  const canEdit = canEditViaCap || isPartnerWriter;

  const [rows, setRows] = useState<SiteUpdate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [weather, setWeather] = useState("");
  const [workers, setWorkers] = useState("");

  const reload = useCallback(async () => {
    setLoading(true); setError(null);
    const client = await getClient();
    if (!client && !isCloudflareBackendEnabled()) { setError("Backend not configured."); setLoading(false); return; }
    const res = await listUpdates(client as TypedSupabaseClient, projectId);
    if (res.ok) setRows(res.data); else setError(res.error);
    setLoading(false);
  }, [projectId]);
  useEffect(() => { void reload(); }, [reload]);

  const { busy, run } = useAction(reload, setError);

  const add = async () => {
    if (!notes.trim() || !session) return;
    const wc = workers.trim() ? Number(workers) : null;
    const tmpId = "tmp-" + Date.now();
    await run("add", c => createUpdate(c, { projectId, authorId: session.user.id, notes: notes.trim(), weather: weather.trim() || undefined, workersCount: Number.isFinite(wc) ? wc : null }), {
      apply: () => setRows(prev => [{ id: tmpId, notes: notes.trim(), weather: weather.trim() || null, workersCount: Number.isFinite(wc) ? wc : null, authorName: null, updateDate: new Date().toISOString().slice(0, 10) }, ...prev]),
      rollback: () => setRows(prev => prev.filter(x => x.id !== tmpId)),
    });
    setNotes(""); setWeather(""); setWorkers("");
  };

  return (
    <div className="space-y-4">
      <h2 className="font-display text-lg font-bold text-fg-primary">Site Updates</h2>
      {error && <Alert variant="danger">{error}</Alert>}

      {canEdit && (
        <Card className="p-3 space-y-2">
          <Textarea placeholder="Today's site notes..." value={notes} onChange={e => setNotes(e.target.value)} rows={2} />
          <div className="flex gap-2 flex-wrap items-center">
            <Input fit className="w-32" placeholder="Weather" value={weather} onChange={e => setWeather(e.target.value)} />
            <Input fit className="w-28" type="number" placeholder="Workers" value={workers} onChange={e => setWorkers(e.target.value)} />
            <Button className="ml-auto" onClick={() => void add()} disabled={busy === "add" || !notes.trim()}>{busy === "add" ? <Spinner size={14} /> : "Post update"}</Button>
          </div>
        </Card>
      )}

      {loading ? <div role="status" aria-label="Loading" aria-busy="true" className="space-y-2">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="bg-card rounded-2xl border border-default p-3 flex items-center gap-3">
              <div className="flex-1 space-y-2">
                <div className="h-3 bg-elevated rounded animate-pulse w-1/3" />
                <div className="h-3 bg-elevated rounded animate-pulse w-1/4" />
              </div>
              <div className="h-5 bg-elevated rounded-full animate-pulse w-16" />
              <div className="h-5 bg-elevated rounded-full animate-pulse w-16" />
            </div>
          ))}
        </div>
        : rows.length === 0 ? <div className="text-sm text-fg-secondary">No updates yet.</div>
        : <div className="space-y-2">
            {rows.map(u => (
              <Card key={u.id} className="p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm text-fg-primary whitespace-pre-wrap">{u.notes}</div>
                    <div className="text-[11px] text-fg-tertiary mt-1">
                      {u.updateDate}{u.authorName ? ` · ${u.authorName}` : ""}
                      {u.weather ? ` · ${u.weather}` : ""}{u.workersCount != null ? ` · ${u.workersCount} workers` : ""}
                    </div>
                  </div>
                  {canEdit && <Button size="sm" variant="ghost" onClick={() => void run(`d-${u.id}`, c => deleteUpdate(c, u.id), { apply: () => setRows(prev => prev.filter(x => x.id !== u.id)), rollback: () => setRows(prev => [...prev, u]) })}><span className="text-error">✕</span></Button>}
                </div>
              </Card>
            ))}
          </div>}
    </div>
  );
}
