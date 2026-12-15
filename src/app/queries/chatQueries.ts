// SiteTrack Pro — unified Chat (Cliq-style): project streams + org channels
// + DMs, with threads + @mentions. DB-wired to chat_channels / chat_messages /
// chat_channel_members (migrations 229 + 232). Threads are one level deep
// (parent_id NULL = top-level); reply_count is trigger-maintained. Mentions
// are resolved client-side against the org member list and stored as uuid[];
// the notify_chat_mentions trigger fans out /chat deep-link notifications.

import { cloudflareApi, isCloudflareBackendEnabled } from "@/lib/api/cloudflareClient";

export type CResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type ChatChannelKind = "channel" | "dm";
export type ChatChannelScope = "org" | "project";

export interface ChatChannel {
  id: string;
  name: string;
  description: string | null;
  isArchived: boolean;
  kind: ChatChannelKind;
  scope: ChatChannelScope;
  projectId: string | null;
  visibility: "open" | "managers" | "private";
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  channelId: string;
  parentId: string | null;
  senderId: string | null;
  senderName: string;
  body: string;
  mentions: string[];
  replyCount: number;
  createdAt: string;
  /** emoji -> reacting user ids (P2). */
  reactions: Record<string, string[]>;
}

const CHAT_SELECT = `id, channel_id, parent_id, sender_id, sender_name, body, mentions, reply_count, created_at,
  chat_message_reactions(user_id, emoji)`;

 
function mapMessage(r: Record<string, unknown>): ChatMessage {
  const reactions: Record<string, string[]> = Object.create(null);
  const array = (value: unknown): unknown[] => {
    try {
      const items: unknown = typeof value === "string" ? JSON.parse(value) : value;
      return Array.isArray(items) ? items : [];
    } catch { return []; }
  };
  for (const raw of array(r.chat_message_reactions) as Array<Record<string, unknown>>) {
      const emoji = String(raw.emoji ?? "");
      const uid = String(raw.user_id ?? "");
      if (!emoji || !uid) continue;
      (reactions[emoji] ??= []).push(uid);
  }
  return {
    id: String(r.id),
    channelId: String(r.channel_id ?? ""),
    parentId: r.parent_id == null ? null : String(r.parent_id),
    senderId: r.sender_id == null ? null : String(r.sender_id),
    senderName: String(r.sender_name ?? "Member"),
    body: String(r.body ?? ""),
    mentions: array(r.mentions).map(String),
    replyCount: Number(r.reply_count ?? 0),
    createdAt: String(r.created_at ?? ""),
    reactions,
  };
}

export async function listChannels(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  orgId: string,
): Promise<CResult<ChatChannel[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listChatChannels(orgId);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load channels" };
      return {
        ok: true,
        data: ((res.data?.channels ?? []) as Array<Record<string, unknown>>).map(r => ({
          id: String(r.id),
          name: String(r.name ?? ""),
          description: r.description == null ? null : String(r.description),
          isArchived: Boolean(r.is_archived),
          kind: (r.kind === "dm" ? "dm" : "channel") as ChatChannelKind,
          scope: (r.scope === "project" ? "project" : "org") as ChatChannelScope,
          projectId: r.project_id == null ? null : String(r.project_id),
          visibility: (["open", "managers", "private"].includes(String(r.visibility)) ? String(r.visibility) : "open") as ChatChannel["visibility"],
          createdAt: String(r.created_at ?? ""),
        })),
      };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.from("chat_channels")
      .select("id, name, description, is_archived, kind, scope, project_id, visibility, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id),
      name: String(r.name ?? ""),
      description: r.description == null ? null : String(r.description),
      isArchived: Boolean(r.is_archived),
      kind: (r.kind === "dm" ? "dm" : "channel") as ChatChannelKind,
      scope: (r.scope === "project" ? "project" : "org") as ChatChannelScope,
      projectId: r.project_id == null ? null : String(r.project_id),
      visibility: (["open","managers","private"].includes(String(r.visibility)) ? String(r.visibility) : "open") as ChatChannel["visibility"],
      createdAt: String(r.created_at ?? ""),
    })) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Resolve display names for DM channels (other participant per channel). */
export async function listDmPartnerNames(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  dmChannelIds: string[],
  myUserId: string,
): Promise<CResult<Record<string, string>>> {
  if (dmChannelIds.length === 0) return { ok: true, data: {} };
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "listDmPartnerNames", { dmChannelIds });
  if (!client) return { ok: true, data: {} };
  try {
    const { data: rows, error } = await client.from("chat_channel_members")
      .select("channel_id, profile_id")
      .in("channel_id", dmChannelIds);
    if (error) return { ok: false, error: String(error.message ?? error) };
    const partnerByChannel: Record<string, string> = {};
    const partnerIds = new Set<string>();
    for (const r of (rows ?? []) as Array<Record<string, unknown>>) {
      const pid = String(r.profile_id);
      if (pid === myUserId) continue;
      partnerByChannel[String(r.channel_id)] = pid;
      partnerIds.add(pid);
    }
    if (partnerIds.size === 0) return { ok: true, data: {} };
    const { data: profs, error: perr } = await client.from("profiles")
      .select("id, name").in("id", [...partnerIds]);
    if (perr) return { ok: false, error: String(perr.message ?? perr) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nameById = new Map(((profs ?? []) as any[]).map((p: any) => [String(p.id), String(p.name ?? "Member")]));
    const out: Record<string, string> = {};
    for (const [chanId, pid] of Object.entries(partnerByChannel)) {
      if (typeof pid !== "string") continue;
      out[chanId] = nameById.get(pid) ?? "Member";
    }
    return { ok: true, data: out };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Get-or-create the lazy main stream for a project (any member may call). */
export async function ensureProjectStream(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  projectId: string,
): Promise<CResult<{ id: string }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "ensureProjectStream", { projectId });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    const { data, error } = await client.rpc("chat_ensure_project_stream", { p_project_id: projectId });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data) } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Get-or-create a 1:1 DM with another org member. */
export async function openDm(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  orgId: string,
  otherUserId: string,
): Promise<CResult<{ id: string }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "openDm", { orgId, otherUserId });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    const { data, error } = await client.rpc("chat_open_dm", {
      p_org_id: orgId, p_other: otherUserId,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data) } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function createChannel(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  input: { orgId: string; name: string; description?: string; projectId?: string; visibility?: "open" | "managers" | "private" },
): Promise<CResult<{ id: string }>> {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Channel name is required." };
  try {
    if (isCloudflareBackendEnabled()) {
      return cloudflareApi.action("communications", "createChannel", { ...input, name });
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const isProject = !!input.projectId;
    const { data, error } = await client.from("chat_channels")
      .insert({
        org_id: input.orgId,
        name,
        ...(input.description && input.description.trim() ? { description: input.description.trim() } : {}),
        scope: isProject ? "project" : "org",
        project_id: input.projectId ?? null,
        visibility: input.visibility ?? "open",
        // created_by is filled by the DB default (auth.uid()).
      })
      .select("id")
      .single();
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data.id) } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function setChannelArchived(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  channelId: string,
  archived: boolean,
): Promise<CResult<{ ok: true }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "setChannelArchived", { channelId, archived });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    const { error } = await client.from("chat_channels").update({ is_archived: archived }).eq("id", channelId);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function deleteChannel(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  channelId: string,
): Promise<CResult<{ ok: true }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "deleteChannel", { channelId });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    const { error } = await client.from("chat_channels").delete().eq("id", channelId);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Top-level messages of a channel, oldest-first. */
export async function listChannelMessages(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  channelId: string,
  limit = 200,
): Promise<CResult<ChatMessage[]>> {
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.listChatMessages(channelId);
      if (!res.ok) return { ok: false, error: res.error || "Failed to load messages" };
      const all = ((res.data?.messages ?? []) as Array<Record<string, unknown>>).map(mapMessage);
      return { ok: true, data: all.filter(m => !m.parentId).slice(-limit) };
    }
    if (!client) return { ok: true, data: [] };
    const { data, error } = await client.from("chat_messages")
      .select(CHAT_SELECT)
      .eq("channel_id", channelId)
      .is("parent_id", null)
      .order("created_at", { ascending: true })
      .limit(limit);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(mapMessage) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

export async function postChannelMessage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  input: {
    orgId: string;
    channelId: string;
    parentId?: string | null;
    senderId: string | null;
    senderName: string;
    body: string;
    mentionIds?: string[];
  },
): Promise<CResult<{ id: string }>> {
  const body = input.body.trim();
  if (!body) return { ok: false, error: "Message cannot be empty." };
  try {
    if (isCloudflareBackendEnabled()) {
      const res = await cloudflareApi.postChatMessage(
        input.channelId,
        {
          body,
          ...(input.parentId ? { parentId: input.parentId } : {}),
          senderName: input.senderName,
          mentions: input.mentionIds ?? [],
        },
        input.orgId
      );
      if (!res.ok || !res.data?.id) return { ok: false, error: res.error || "Failed to post message" };
      return { ok: true, data: { id: res.data.id } };
    }
    if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
    const { data, error } = await client.from("chat_messages")
      .insert({
        org_id: input.orgId,
        channel_id: input.channelId,
        parent_id: input.parentId ?? null,
        sender_id: input.senderId,
        sender_name: input.senderName,
        body,
        mentions: input.mentionIds ?? [],
      })
      .select("id")
      .single();
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { id: String(data.id) } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Thread replies for a top-level message, oldest-first. */
export async function listThreadReplies(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  messageId: string,
): Promise<CResult<ChatMessage[]>> {
  if (isCloudflareBackendEnabled()) {
    const res = await cloudflareApi.action<Record<string, unknown>[]>("communications", "listThreadReplies", { messageId });
    return res.ok ? { ok: true, data: res.data.map(mapMessage) } : res;
  }
  if (!client) return { ok: true, data: [] };
  try {
    const { data, error } = await client.from("chat_messages")
      .select(CHAT_SELECT)
      .eq("parent_id", messageId)
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(mapMessage) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Fetch one message by id (deep-link / mention-notification targets). */
export async function getChatMessage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  messageId: string,
): Promise<CResult<ChatMessage | null>> {
  if (isCloudflareBackendEnabled()) {
    const res = await cloudflareApi.action<Record<string, unknown> | null>("communications", "getChatMessage", { messageId });
    return res.ok ? { ok: true, data: res.data ? mapMessage(res.data) : null } : res;
  }
  if (!client) return { ok: true, data: null };
  try {
    const { data, error } = await client.from("chat_messages")
      .select(CHAT_SELECT)
      .eq("id", messageId)
      .maybeSingle();
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: data ? mapMessage(data as Record<string, unknown>) : null };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Delete a message (own — or any, for managers; RLS enforces). */
export async function deleteChatMessage(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  messageId: string,
): Promise<CResult<{ ok: true }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "deleteChatMessage", { messageId });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    const { error } = await client.from("chat_messages").delete().eq("id", messageId);
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Toggle the caller's emoji reaction on a message. */
export async function toggleReaction(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  messageId: string,
  userId: string,
  emoji: string,
  currentlyMine: boolean,
): Promise<CResult<{ ok: true }>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "toggleReaction", { messageId, emoji, currentlyMine });
  if (!client) return { ok: false, error: "Not yet supported in Cloudflare mode." };
  try {
    if (currentlyMine) {
      const { error } = await client.from("chat_message_reactions")
        .delete()
        .eq("message_id", messageId).eq("user_id", userId).eq("emoji", emoji);
      if (error) return { ok: false, error: String(error.message ?? error) };
    } else {
      const { error } = await client.from("chat_message_reactions")
        .upsert({ message_id: messageId, user_id: userId, emoji });
      if (error) return { ok: false, error: String(error.message ?? error) };
    }
    return { ok: true, data: { ok: true } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Upsert my read cursor for a channel (drives unread badges). */
export async function markChannelRead(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  channelId: string,
  userId: string,
): Promise<void> {
  if (isCloudflareBackendEnabled()) { await cloudflareApi.action("communications", "markChannelRead", { channelId }); return; }
  if (!client) return;
  try {
    await client.from("chat_channel_reads").upsert({
      channel_id: channelId, user_id: userId, last_read_at: new Date().toISOString(),
    });
  } catch { /* best-effort */ }
}

/** channel_id -> unread count (messages after my cursor, not mine). */
export async function fetchUnreadCounts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
): Promise<CResult<Record<string, number>>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "fetchUnreadCounts", {  });
  if (!client) return { ok: true, data: {} };
  try {
    const { data, error } = await client.rpc("chat_unread_counts");
    if (error) return { ok: false, error: String(error.message ?? error) };
    const out: Record<string, number> = {};
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      out[String(r.channel_id)] = Number(r.unread ?? 0);
    }
    return { ok: true, data: out };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** Managers-only: every eligible @all recipient in a channel. */
export async function mentionAllIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  channelId: string,
): Promise<CResult<string[]>> {
  if (isCloudflareBackendEnabled()) return cloudflareApi.action("communications", "mentionAllIds", { channelId });
  if (!client) return { ok: true, data: [] };
  try {
    const { data, error } = await client.rpc("chat_mention_all_ids", { p_channel_id: channelId });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true, data: ((data ?? []) as Array<Record<string, unknown>>).map(r => String(r.profile_id)) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

// ─── Pure mention helpers ────────────────────────────────────────────────────

export interface MentionCandidate {
  profileId: string;
  name: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolve "@Name" tokens in `body` against the member list and return the
 * mentioned profile ids (unique, first-appearance order). Longest names win
 * when one name contains another ("@Ravi Kumar" beats "@Ravi"); overlapping
 * matches never double-count.
 */
export function extractMentionIds(body: string, members: MentionCandidate[]): string[] {
  const ids: string[] = [];
  if (!body || body.indexOf("@") === -1 || members.length === 0) return ids;
  const taken: Array<[number, number]> = [];
  const overlaps = (s: number, e: number) => taken.some(([ts, te]) => s < te && e > ts);
  const sorted = [...members]
    .map(m => ({ ...m, name: m.name.trim() }))
    .filter(m => m.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  for (const m of sorted) {
    const re = new RegExp("@" + escapeRegExp(m.name), "gi");
    let match: RegExpExecArray | null;
    while ((match = re.exec(body)) !== null) {
      if (match[0].length === 0) break; // zero-length guard
      const s = match.index;
      const e = s + match[0].length;
      if (!overlaps(s, e)) {
        taken.push([s, e]);
        if (!ids.includes(m.profileId)) ids.push(m.profileId);
      }
    }
  }
  return ids;
}

export interface MessagePart {
  text: string;
  /** Present when this segment is the "@Name" token itself. */
  mention?: string;
}

/**
 * Split a message body into plain-text and @mention segments for highlight
 * rendering. Longest-name-first, non-overlapping (mirrors extractMentionIds).
 */
export function splitOnMentions(body: string, names: string[]): MessagePart[] {
  if (!body || body.indexOf("@") === -1 || names.length === 0) {
    return body ? [{ text: body }] : [];
  }
  const hits: Array<{ start: number; end: number; token: string }> = [];
  const overlaps = (s: number, e: number) => hits.some(h => s < h.end && e > h.start);
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const re = new RegExp("@" + escapeRegExp(name), "gi");
    let match: RegExpExecArray | null;
    while ((match = re.exec(body)) !== null) {
      if (match[0].length === 0) break;
      const s = match.index;
      const e = s + match[0].length;
      if (!overlaps(s, e)) hits.push({ start: s, end: e, token: match[0] });
    }
  }
  if (hits.length === 0) return [{ text: body }];
  hits.sort((a, b) => a.start - b.start);
  const parts: MessagePart[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start > cursor) parts.push({ text: body.slice(cursor, h.start) });
    parts.push({ text: h.token, mention: h.token });
    cursor = h.end;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor) });
  return parts;
}
