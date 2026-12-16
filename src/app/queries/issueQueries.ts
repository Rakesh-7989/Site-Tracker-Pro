// SiteTrack Pro — issue queries (v3 port, Batch 1). DB-wired to `issues`.

import { versionedUpdateOutcome, type VersionedUpdateOptions } from "@/lib/versionedUpdate";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type IssueSeverity = "high" | "medium" | "low";
export type IssueStatus = "open" | "resolved";

export interface Issue {
  id: string;
  title: string;
  description: string | null;
  severity: IssueSeverity;
  status: IssueStatus;
  reportedDate: string | null;
  resolvedDate: string | null;
  /** Trigger-forced optimistic-concurrency counter (migration 238). */
  version: number;
}

export type IQResult<T> = { ok: true; data: T } | { ok: false; error: string; conflict?: boolean };

const SEV: IssueSeverity[] = ["high", "medium", "low"];
const asSeverity = (v: unknown): IssueSeverity => (SEV.includes(v as IssueSeverity) ? (v as IssueSeverity) : "medium");
const asStatus = (v: unknown): IssueStatus => (v === "resolved" ? "resolved" : "open");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listIssues(client: any, projectId: string): Promise<IQResult<Issue[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listIssues(projectId);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load issues" };
      const rows = ((res.data?.issues ?? []) as Array<Record<string, unknown>>).map(r => ({
        id: String(r.id),
        title: String(r.title ?? "Untitled"),
        description: r.description == null ? null : String(r.description),
        severity: asSeverity(r.severity),
        status: asStatus(r.status),
        reportedDate: r.reported_date == null ? null : String(r.reported_date),
        resolvedDate: r.resolved_date == null ? null : String(r.resolved_date),
        version: typeof r.version === "number" ? r.version : 1,
      }));
      return { ok: true, data: rows };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client
      .from("issues")
      .select("id, title, description, severity, status, reported_date, resolved_date, version")
      .eq("project_id", projectId)
      .order("reported_date", { ascending: false });
    if (error) return { ok: false, error: String(error.message ?? error) };
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id),
      title: String(r.title ?? "Untitled"),
      description: r.description == null ? null : String(r.description),
      severity: asSeverity(r.severity),
      status: asStatus(r.status),
      reportedDate: r.reported_date == null ? null : String(r.reported_date),
      resolvedDate: r.resolved_date == null ? null : String(r.resolved_date),
      version: typeof r.version === "number" ? r.version : 1,
    }));
    return { ok: true, data: rows };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function createIssue(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  input: { projectId: string; title: string; description?: string; severity?: IssueSeverity; reportedBy: string },
): Promise<IQResult<{ id: string }>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.createIssue(input.projectId, {
        title: input.title,
        description: input.description,
        severity: input.severity,
      });
      if (!res.ok || !res.data?.id) return { ok: false, error: res.error || "Failed to create issue" };
      return { ok: true, data: { id: res.data.id } };
    }
    if (!client) return { ok: false, error: "Backend not configured." };
    const { data, error } = await client.from("issues").insert({
      project_id: input.projectId,
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      ...(input.severity ? { severity: input.severity } : {}),
      reported_by: input.reportedBy,
    }).select("id").single();
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data.id) } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Resolve or reopen an issue. */
export async function setIssueResolved(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  id: string,
  resolved: boolean,
  resolverId: string,
  opts?: VersionedUpdateOptions,
): Promise<IQResult<{ ok: true }>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const result = await cloudflareApi.action<{ ok: true } | { conflict: true }>("site", "status", { table: "issues", id, status: resolved ? "resolved" : "open", ...opts });
      if (!result.ok) return result;
      if ("conflict" in result.data) return versionedUpdateOutcome({ data: [], error: null }, opts?.expectedVersion);
      return { ok: true, data: result.data };
    }
    if (!client) return { ok: false, error: "Backend not configured." };
    const patch = resolved
      ? { status: "resolved", resolved_date: new Date().toISOString().slice(0, 10), resolved_by: resolverId }
      : { status: "open", resolved_date: null, resolved_by: null };
    const q = client.from("issues").update(patch).eq("id", id);
    const guarded = opts?.expectedVersion != null;
    if (guarded) q.eq("version", opts.expectedVersion);
    const res = await (guarded ? q.select("id") : q);
    return versionedUpdateOutcome(res, guarded ? opts?.expectedVersion : undefined);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deleteIssue(client: any, id: string): Promise<IQResult<{ ok: true }>> {
  try {
    if (isCloudflareBackendEnabled()) return cloudflareApi.action<{ ok: true }>("site", "delete", { table: "issues", id });
    if (!client) return { ok: false, error: "Backend not configured." };
    const { error } = await client.from("issues").delete().eq("id", id);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
