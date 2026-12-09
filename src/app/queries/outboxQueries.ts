// SiteTrack Pro — VNext P1.3: event outbox query layer.
// Wraps the `publish_event` RPC (migration 208) behind a typed, testable
// helper. Business code publishes a durable event row in the same transaction
// as its domain write; the pg_cron worker `deliver_outbox_events` drains it
// into inboxes/notifications.
//
// This REPLACES the old ad-hoc broadcast path (`send_org_notification` RPC):
// OrgBroadcastView now publishes a `org.broadcast` outbox event instead of
// calling the RPC that fanned out synchronously.

import type { QueryResult } from "./queries";
import { generateBody, generateTitle, type NotificationType } from "./notificationTemplates";
import { fmtRupees } from "./financeQueries";
import type { TypedSupabaseClient } from "@/lib/supabase/db";
import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

/** Outbox event type constants — mirror the SQL `type` values (migration 208). */
export const OutboxEventType = {
  ORG_BROADCAST: "org.broadcast",
  INVOICE_GENERATED: "invoice.generated",
  QUOTE_ACCEPTED: "quote.accepted",
  CORRECTIVE_ACTION_OPENED: "corrective_action.opened",
} as const;

export type OutboxEventTypeKey = (typeof OutboxEventType)[keyof typeof OutboxEventType];

/** Payload shape understood by the delivery worker. */
export interface OutboxPayload {
  /** Notification kind (kind column on notifications); defaults to the event type. */
  kind?: string;
  title?: string;
  body?: string;
  /** In-app deep link for the notification. */
  link?: string;
  /** Explicit recipient list (delivered one notification each). */
  user_ids?: string[];
  /** Fan out to active members of this project. */
  project_id?: string;
  to_project_members?: boolean;
  /** Broadcast template type (org.broadcast only). */
  broadcast_type?: NotificationType;
}

export interface PublishEventInput {
  type: string;
  orgId: string;
  payload?: OutboxPayload;
  projectId?: string;
  entityType?: string;
  entityId?: string;
}

export interface PublishedEvent {
  eventId: string;
}

/** Publish a durable outbox event (transactional insert via the RPC). */
export async function publishEvent(
  client: TypedSupabaseClient,
  input: PublishEventInput,
): Promise<QueryResult<PublishedEvent>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const cf = await cloudflareApi.publishOutboxEvent(
        {
          eventType: input.type,
          projectId: input.projectId,
          payload: (input.payload ?? {}) as Record<string, unknown>,
        },
        input.orgId,
      );
      if (!cf.ok || !cf.data) return { ok: false, error: cf.error || "Failed to publish outbox event" };
      return { ok: true, data: { eventId: String(cf.data.id) } };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const { data, error } = await client.rpc("publish_event", {
      p_type: input.type,
      p_org_id: input.orgId,
      p_payload: (input.payload ?? {}) as never,
      p_project_id: (input.projectId ?? null) as never,
      p_entity_type: (input.entityType ?? null) as never,
      p_entity_id: (input.entityId ?? null) as never,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { eventId: String(data) } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Publish an org-wide broadcast as a durable outbox event. */
export async function publishOrgBroadcast(
  client: TypedSupabaseClient,
  orgId: string,
  type: NotificationType,
  placeholders?: Record<string, string>,
): Promise<QueryResult<PublishedEvent>> {
  return publishEvent(client, {
    type: OutboxEventType.ORG_BROADCAST,
    orgId,
    payload: {
      broadcast_type: type,
      title: (placeholders ?? {})["title"],
      body: (placeholders ?? {})["body"],
      link: (placeholders ?? {})["link"] ?? "#",
    },
  });
}

// ── Typed project-scoped domain-event publishers (VNext P2.3) ───────────────
// Business flows publish a durable outbox event after a successful domain
// write so the worker fans the notification out to active project members
// (`payload.project_id` + `to_project_members`). Publishing is best-effort:
// callers may discard the result — a publish failure must never fail the
// domain write it accompanies.

export interface PublishInvoiceGeneratedInput {
  orgId: string;
  projectId: string;
  invoiceId: string;
  invoiceNo: string;
  amount: number;
  projectLabel?: string;
}

/** Pure payload builder for an `invoice.generated` outbox event. */
export function invoiceGeneratedPayload(input: {
  projectId: string; invoiceNo: string; amount: number; projectLabel?: string;
}): OutboxPayload {
  const project = input.projectLabel ?? "project";
  return {
    title: generateTitle("invoice_generated", { inv: input.invoiceNo, project }),
    body: generateBody("invoice_generated", { inv: input.invoiceNo, project, amount: fmtRupees(input.amount) }),
    link: `/projects/${input.projectId}/invoices`,
    project_id: input.projectId,
    to_project_members: true,
  };
}

/** Publish `invoice.generated` to project members (best-effort). */
export function publishInvoiceGenerated(
  client: TypedSupabaseClient,
  input: PublishInvoiceGeneratedInput,
): Promise<QueryResult<PublishedEvent>> {
  return publishEvent(client, {
    type: OutboxEventType.INVOICE_GENERATED,
    orgId: input.orgId,
    projectId: input.projectId,
    entityType: "invoice",
    entityId: input.invoiceId,
    payload: invoiceGeneratedPayload(input),
  });
}

export interface PublishQuoteAcceptedInput {
  orgId: string;
  projectId: string;
  quoteId: string;
  itemName: string;
  vendorName?: string | null;
  amount: number;
}

/** Pure payload builder for a `quote.accepted` outbox event. */
export function quoteAcceptedPayload(input: {
  projectId: string; itemName: string; vendorName?: string | null; amount: number;
}): OutboxPayload {
  const item = input.itemName || "quote";
  const vendor = input.vendorName || "vendor";
  return {
    title: "Quote accepted",
    body: `Quote from ${vendor} for ${item} (${fmtRupees(input.amount)}) has been accepted — a PO has been raised.`,
    link: `/projects/${input.projectId}/ffe`,
    project_id: input.projectId,
    to_project_members: true,
  };
}

/** Publish `quote.accepted` to project members (best-effort). */
export function publishQuoteAccepted(
  client: TypedSupabaseClient,
  input: PublishQuoteAcceptedInput,
): Promise<QueryResult<PublishedEvent>> {
  return publishEvent(client, {
    type: OutboxEventType.QUOTE_ACCEPTED,
    orgId: input.orgId,
    projectId: input.projectId,
    entityType: "quote",
    entityId: input.quoteId,
    payload: quoteAcceptedPayload(input),
  });
}

export interface PublishCorrectiveActionOpenedInput {
  orgId: string;
  projectId: string;
  actionId: string;
  description: string;
  priority?: string;
}

/** Pure payload builder for a `corrective_action.opened` outbox event. */
export function correctiveActionOpenedPayload(input: {
  projectId: string; description: string; priority?: string;
}): OutboxPayload {
  return {
    title: "Corrective action opened",
    body: input.priority
      ? `${input.priority} priority corrective action: ${input.description}`
      : `A corrective action has been opened: ${input.description}`,
    link: `/projects/${input.projectId}/inspections`,
    project_id: input.projectId,
    to_project_members: true,
  };
}

/** Publish `corrective_action.opened` to project members (best-effort). */
export function publishCorrectiveActionOpened(
  client: TypedSupabaseClient,
  input: PublishCorrectiveActionOpenedInput,
): Promise<QueryResult<PublishedEvent>> {
  return publishEvent(client, {
    type: OutboxEventType.CORRECTIVE_ACTION_OPENED,
    orgId: input.orgId,
    projectId: input.projectId,
    entityType: "corrective_action",
    entityId: input.actionId,
    payload: correctiveActionOpenedPayload(input),
  });
}

// ── Pure helpers (unit-testable) ────────────────────────────────────────────

export type OutboxStatus = "pending" | "delivered" | "failed";

export const OUTBOX_STATUS_LABEL: Record<OutboxStatus, string> = {
  pending: "Pending",
  delivered: "Delivered",
  failed: "Failed",
};

export const OUTBOX_STATUS_TONE: Record<OutboxStatus, "neutral" | "success" | "danger"> = {
  pending: "neutral",
  delivered: "success",
  failed: "danger",
};

export function isOutboxStatus(v: unknown): v is OutboxStatus {
  return v === "pending" || v === "delivered" || v === "failed";
}

/** Coerce an unknown DB row value into a valid status (unknown → pending). */
export function outboxStatus(v: unknown): OutboxStatus {
  return isOutboxStatus(v) ? v : "pending";
}

export interface OutboxRow {
  id: string;
  type: string;
  orgId: string | null;
  projectId: string | null;
  entityType: string | null;
  entityId: string | null;
  status: OutboxStatus;
  attempts: number;
  error: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

/** Map a raw Postgres row into the typed shape (unknowns coerced safely). */
export function mapOutboxRow(r: Record<string, unknown>): OutboxRow {
  return {
    id: String(r.id),
    type: String(r.type),
    orgId: r.org_id === null ? null : String(r.org_id),
    projectId: r.project_id === null ? null : String(r.project_id),
    entityType: r.entity_type === null ? null : String(r.entity_type),
    entityId: r.entity_id === null ? null : String(r.entity_id),
    status: outboxStatus(r.status),
    attempts: Number(r.attempts ?? 0),
    error: r.error === null ? null : String(r.error),
    createdAt: String(r.created_at),
    deliveredAt: r.delivered_at === null ? null : String(r.delivered_at),
  };
}

export interface OutboxRollup {
  total: number;
  pending: number;
  delivered: number;
  failed: number;
  deliveryPct: number | null;
}

/** Aggregate rollup over outbox rows (null when total is 0). */
export function outboxRollup(rows: OutboxRow[]): OutboxRollup {
  const total = rows.length;
  const pending = rows.filter(r => r.status === "pending").length;
  const delivered = rows.filter(r => r.status === "delivered").length;
  const failed = rows.filter(r => r.status === "failed").length;
  return {
    total,
    pending,
    delivered,
    failed,
    deliveryPct: total === 0 ? null : Math.round((delivered / total) * 100),
  };
}
