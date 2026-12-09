// SiteTrack Pro — task queries (v3 port, Batch 1). DB-wired to `tasks`.

import { versionedUpdateOutcome, type VersionedUpdateOptions } from "@/lib/versionedUpdate";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type TaskStatus = "pending" | "in_progress" | "completed";
export type TaskPriority = "high" | "medium" | "low";

export interface Task {
  id: string;
  title: string;
  assigneeName: string | null;
  dueDate: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  /** Trigger-forced optimistic-concurrency counter (migration 238). */
  version: number;
}

export type TQResult<T> = { ok: true; data: T } | { ok: false; error: string; conflict?: boolean };

const ST: TaskStatus[] = ["pending", "in_progress", "completed"];
const PR: TaskPriority[] = ["high", "medium", "low"];
const asStatus = (v: unknown): TaskStatus => (ST.includes(v as TaskStatus) ? (v as TaskStatus) : "pending");
const mapCfTaskStatus = (v: unknown): TaskStatus => {
  if (v === "done" || v === "completed") return "completed";
  if (v === "in_progress" || v === "review") return "in_progress";
  return "pending";
};
const toCfTaskStatus = (s: TaskStatus): "todo" | "in_progress" | "done" =>
  s === "completed" ? "done" : s === "in_progress" ? "in_progress" : "todo";
const asPriority = (v: unknown): TaskPriority => (PR.includes(v as TaskPriority) ? (v as TaskPriority) : "medium");

export function nextTaskStatus(s: TaskStatus): TaskStatus {
  return s === "pending" ? "in_progress" : s === "in_progress" ? "completed" : "pending";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listTasks(client: any, projectId: string): Promise<TQResult<Task[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.listTasks(projectId);
      if (!cf.ok || !cf.data) return { ok: false, error: cf.error || "Failed to load tasks" };
      const rows = ((cf.data.tasks ?? []) as Array<Record<string, unknown>>).map(r => ({
        id: String(r.id),
        title: String(r.title ?? "Untitled"),
        assigneeName: r.assignee_name == null ? null : String(r.assignee_name),
        dueDate: r.due_date == null ? null : String(r.due_date),
        priority: r.priority === "critical" ? "high" : asPriority(r.priority),
        status: mapCfTaskStatus(r.status),
        version: typeof r.version === "number" ? r.version : 1,
      }));
      return { ok: true, data: rows };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client
      .from("tasks")
      .select("id, title, assignee_name, due_date, priority, status, version")
      .eq("project_id", projectId)
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: String(error.message ?? error) };
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id),
      title: String(r.title ?? "Untitled"),
      assigneeName: r.assignee_name == null ? null : String(r.assignee_name),
      dueDate: r.due_date == null ? null : String(r.due_date),
      priority: asPriority(r.priority),
      status: asStatus(r.status),
      version: typeof r.version === "number" ? r.version : 1,
    }));
    return { ok: true, data: rows };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function createTask(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  input: { projectId: string; title: string; assigneeName?: string; dueDate?: string | null; priority?: TaskPriority },
): Promise<TQResult<{ id: string }>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.createTask(input.projectId, {
        title: input.title,
        dueDate: input.dueDate ?? undefined,
        priority: input.priority,
      });
      if (!cf.ok || !cf.data) return { ok: false, error: cf.error || "Failed to create task" };
      return { ok: true, data: { id: String(cf.data.id) } };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const { data, error } = await client.from("tasks").insert({
      project_id: input.projectId,
      title: input.title,
      ...(input.assigneeName ? { assignee_name: input.assigneeName } : {}),
      ...(input.dueDate ? { due_date: input.dueDate } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
    }).select("id").single();
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data.id) } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

 
export async function setTaskStatus(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  id: string,
  status: TaskStatus,
  opts?: VersionedUpdateOptions & { projectId?: string },
): Promise<TQResult<{ ok: true }>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.updateTaskStatus(opts?.projectId ?? "", id, toCfTaskStatus(status));
      if (!cf.ok) return { ok: false, error: cf.error || "Failed to update task status" };
      return { ok: true, data: { ok: true } };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const q = client.from("tasks").update({ status }).eq("id", id);
    const guarded = opts?.expectedVersion != null;
    if (guarded) q.eq("version", opts.expectedVersion);
    const res = await (guarded ? q.select("id") : q);
    return versionedUpdateOutcome(res, guarded ? opts?.expectedVersion : undefined);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deleteTask(client: any, id: string, projectId?: string): Promise<TQResult<{ ok: true }>> {
  try {
    if (isCloudflareBackendEnabled() && projectId) {
      const cf = await cloudflareApi.deleteTask(projectId, id);
      if (!cf.ok) return { ok: false, error: cf.error || "Failed to delete task" };
      return { ok: true, data: { ok: true } };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const { error } = await client.from("tasks").delete().eq("id", id);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
