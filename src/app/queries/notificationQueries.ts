// SiteTrack Pro — notifications inbox queries. RLS scopes every row to the
// current user (migration 89 GRANT). The unread badge uses an RPC.

import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type NResult<T> = { ok: true; data: T } | { ok: false; error: string };
export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listNotifications(client: any, limit = 50): Promise<NResult<Notification[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.listNotifications();
      if (!cf.ok || !cf.data) return { ok: false, error: cf.error || "Failed to load notifications" };
      const rows = ((cf.data.notifications ?? []) as Array<Record<string, unknown>>).slice(0, limit);
      return { ok: true, data: rows.map(r => ({
        id: String(r.id), kind: String(r.kind ?? ""), title: String(r.title ?? ""),
        body: r.body == null ? null : String(r.body), link: r.link == null ? null : String(r.link),
        readAt: r.read_at == null ? null : String(r.read_at), createdAt: String(r.created_at ?? ""),
      })) };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.from("notifications")
      .select("id, kind, title, body, link, read_at, created_at")
      .order("created_at", { ascending: false }).limit(limit);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id), kind: String(r.kind ?? ""), title: String(r.title ?? ""),
      body: r.body == null ? null : String(r.body), link: r.link == null ? null : String(r.link),
      readAt: r.read_at == null ? null : String(r.read_at), createdAt: String(r.created_at ?? ""),
    })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function markRead(client: any, id: string): Promise<NResult<{ ok: true }>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.markNotificationRead(id);
      if (!cf.ok) return { ok: false, error: cf.error || "Failed to mark notification read" };
      return { ok: true, data: { ok: true } };
    }
    if (!client) return { ok: false, error: "Database client unavailable." };
    const { error } = await client.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", id); if (error) return { ok: false, error: String(error.message ?? error) }; return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function markAllRead(client: any): Promise<NResult<{ ok: true }>> {
  try {
    if (!client) return { ok: false, error: "Mark all read is not yet wired for Cloudflare." };
    const { error } = await client.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function unreadCount(client: any): Promise<number> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.listNotifications();
      if (!cf.ok || !cf.data) return 0;
      return ((cf.data.notifications ?? []) as Array<Record<string, unknown>>).filter(r => r.read_at == null).length;
    }
    if (!client) return 0;
    const { data, error } = await client.rpc("unread_notification_count"); if (error) return 0; return Number(data) || 0;
  } catch { return 0; }
}

// Payment notification kinds
export const PAYMENT_NOTIFICATION_KINDS = [
  "payment_received",
  "payment_overdue",
  "invoice_paid",
  "ra_bill_paid",
  "status_changed",
] as const;
export type PaymentNotificationKind = typeof PAYMENT_NOTIFICATION_KINDS[number];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listPaymentNotifications(client: any, limit = 50): Promise<NResult<Notification[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await listNotifications(client, limit);
      if (!res.ok) return res;
      const kinds = new Set<string>(PAYMENT_NOTIFICATION_KINDS);
      return { ok: true, data: res.data.filter(n => kinds.has(n.kind)) };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.from("notifications")
      .select("id, kind, title, body, link, read_at, created_at")
      .in("kind", PAYMENT_NOTIFICATION_KINDS)
      .order("created_at", { ascending: false }).limit(limit);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id), kind: String(r.kind ?? ""), title: String(r.title ?? ""),
      body: r.body == null ? null : String(r.body), link: r.link == null ? null : String(r.link),
      readAt: r.read_at == null ? null : String(r.read_at), createdAt: String(r.created_at ?? ""),
    })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function checkOverduePayments(client: any): Promise<NResult<{ ok: true }>> {
  try {
    if (!client) return { ok: false, error: "Overdue payment check is not yet wired for Cloudflare." };
    const { error } = await client.rpc("check_overdue_payments");
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}
