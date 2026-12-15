import { TenantSecurityError, type SecurityContext } from "../middleware/tenant";
import { assertProjectOwnerOrg } from "../repositories/projectAccess";

type Params = Record<string, unknown>;
const manager = (ctx: SecurityContext) => ctx.isAdmin || ["orgadmin", "superadmin", "project_admin", "pm"].includes(ctx.role);

function requireAccess(allowed: unknown): asserts allowed {
  if (!allowed) throw new TenantSecurityError("Access denied.");
}

function field(value: unknown, max = 160): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Invalid input.");
  return value.trim();
}

export function requireDigestAccess(ctx: SecurityContext) {
  requireAccess(ctx.isAdmin || ["orgadmin", "superadmin", "promoter", "pm"].includes(ctx.role));
}

async function digest(db: D1Database, ctx: SecurityContext, verb: string, input: Params) {
  requireDigestAccess(ctx);
  if (verb === "listDigestDispatches") {
    return (await db.prepare(`SELECT d.id,d.sent_for_date AS sentForDate,d.dispatched_at AS dispatchedAt,
      d.outcome,d.meta_message_id AS metaMessageId,d.failure_reason AS failureReason
      FROM digest_dispatches d JOIN digest_subscriptions s ON s.id=d.subscription_id
      WHERE s.org_id=? AND s.id=? ORDER BY d.sent_for_date DESC LIMIT 30`)
      .bind(ctx.orgId, field(input.subscriptionId)).all()).results;
  }
  const { hourLocal, language, status, promoterName } = input;
  if (hourLocal !== undefined && (typeof hourLocal !== "number" || !Number.isInteger(hourLocal) || hourLocal < 0 || hourLocal > 23)) throw new Error("Invalid hour.");
  if (language !== undefined && !["te", "hi", "en"].includes(field(language))) throw new Error("Invalid language.");
  if (status !== undefined && !["active", "paused", "cancelled"].includes(field(status))) throw new Error("Invalid status.");
  if (promoterName !== undefined && (typeof promoterName !== "string" || promoterName.length > 160)) throw new Error("Invalid name.");
  if (verb === "createDigestSubscription") {
    const phone = field(input.promoterPhoneE164);
    if (!/^\+\d{10,15}$/.test(phone)) throw new Error("Expected E.164 phone number.");
    const projectId = input.projectId ? field(input.projectId) : null;
    if (projectId) await assertProjectOwnerOrg(db, ctx, projectId);
    // Match both project subscriptions and org-wide subscriptions with a null project.
    const match = "org_id=? AND project_id IS ? AND promoter_phone_e164=?";
    const keys = [ctx.orgId, projectId, phone];
    const [updated, inserted] = await db.batch([
      db.prepare(`UPDATE digest_subscriptions SET promoter_name=COALESCE(?,promoter_name),language=?,hour_local=?,
        status='active',paused_until=NULL,updated_at=datetime('now') WHERE ${match} RETURNING id`)
        .bind(promoterName ?? null, language ?? "en", hourLocal ?? 7, ...keys),
      db.prepare(`INSERT INTO digest_subscriptions (id,org_id,project_id,promoter_phone_e164,promoter_name,language,hour_local)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM digest_subscriptions WHERE ${match}) RETURNING id`)
        .bind(crypto.randomUUID(), ...keys, promoterName ?? null, language ?? "en", hourLocal ?? 7, ...keys),
    ]);
    return updated.results[0] ?? inserted.results[0];
  }
  if (verb === "updateDigestSubscription") {
    const res = await db.prepare(`UPDATE digest_subscriptions SET status=COALESCE(?,status),
      language=COALESCE(?,language),hour_local=COALESCE(?,hour_local),promoter_name=COALESCE(?,promoter_name),
      updated_at=datetime('now') WHERE id=? AND org_id=?`)
      .bind(status ?? null, language ?? null, hourLocal ?? null, promoterName ?? null, field(input.id), ctx.orgId).run();
    requireAccess(res.meta.changes);
    return { ok: true };
  }
  throw new Error("Unknown digest operation.");
}

// The same predicate protects channel listings, legacy message routes, deep links and badges.
// Bind the principal once via a single-row CTE in the visibility subquery.
export const channelAccess = `id IN (
  SELECT c.id FROM chat_channels c
  JOIN org_members om ON om.org_id=c.org_id AND om.profile_id=? AND om.status='active'
  LEFT JOIN chat_channel_members cm ON cm.channel_id=c.id AND cm.profile_id=om.profile_id
  LEFT JOIN project_members pm ON pm.project_id=c.project_id AND pm.profile_id=om.profile_id AND pm.removed_at IS NULL
  WHERE (c.scope='org' OR pm.profile_id IS NOT NULL OR om.is_admin=1 OR om.role IN ('orgadmin','superadmin'))
  AND CASE
    WHEN c.kind='dm' OR c.visibility='private' THEN cm.profile_id IS NOT NULL
    WHEN c.visibility='managers' THEN om.is_admin=1 OR om.role IN ('orgadmin','superadmin','pm','project_admin') OR pm.role IN ('pm','project_admin')
    WHEN c.scope='org' THEN om.role NOT IN ('client','guest')
    ELSE 1 END)`;

export const chatColumns = `m.id,m.channel_id,m.parent_id,m.sender_id,m.sender_name,m.body,m.mentions,m.reply_count,m.created_at,
  (SELECT json_group_array(json_object('user_id',r.user_id,'emoji',r.emoji))
   FROM chat_message_reactions r WHERE r.message_id=m.id) AS chat_message_reactions`;

async function stream(db: D1Database, ctx: SecurityContext, verb: string, input: Params) {
  const dm = verb === "openDm";
  const main = verb === "ensureProjectStream";
  const projectId = !dm && (main || input.projectId) ? field(input.projectId) : null;
  const other = dm ? field(input.otherUserId) : null;
  const visibility = main ? "open" : dm ? "private" : field(input.visibility ?? "open");
  if (!["open","private","managers"].includes(visibility)) throw new Error("Unknown visibility.");
  if (other) {
    requireAccess(other !== ctx.userId && await db.prepare("SELECT 1 FROM org_members WHERE org_id=? AND profile_id=? AND status='active'").bind(ctx.orgId, other).first());
  }
  if (projectId) {
    await assertProjectOwnerOrg(db, ctx, projectId);
    if (!ctx.isAdmin && !["orgadmin", "superadmin"].includes(ctx.role)) {
      requireAccess(await db.prepare("SELECT 1 FROM project_members WHERE project_id=? AND profile_id=? AND removed_at IS NULL").bind(projectId, ctx.userId).first());
    }
  }
  if (!dm && !main) requireAccess(manager(ctx));
  const id = crypto.randomUUID();
  const label = dm ? "Direct message" : main ? "General" : field(input.name, 80);
  const key = dm ? JSON.stringify(["dm", ...[ctx.userId, other].sort()]) : main ? JSON.stringify(["main", projectId])
    : JSON.stringify(["channel", projectId, label]);
  const insert = db.prepare(`INSERT INTO chat_channels (id,org_id,name,display_name,description,created_by,kind,scope,project_id,visibility,stream_key)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(org_id,stream_key) DO NOTHING RETURNING id`)
    .bind(id,ctx.orgId,dm || projectId ? id : label,label,input.description ? field(input.description, 2000) : null,ctx.userId,
      dm ? "dm" : "channel", projectId ? "project" : "org",projectId,visibility,key);
  const statements = [insert];
  if (visibility === "private") {
    for (const member of other ? [ctx.userId, other] : [ctx.userId]) {
      statements.push(db.prepare(`INSERT INTO chat_channel_members (channel_id,profile_id,added_by)
        SELECT id,?,? FROM chat_channels WHERE id=? AND org_id=?`).bind(member, ctx.userId, id,ctx.orgId));
    }
  }
  const result = await db.batch(statements);
  if (result[0].meta.changes) return { id };
  if (!main && !dm) throw new Error("Channel already exists.");
  const existing = await db.prepare(`SELECT id FROM chat_channels WHERE org_id=? AND stream_key=? AND ${channelAccess}`).bind(ctx.orgId,key,ctx.userId).first();
  requireAccess(existing);
  return existing;
}

export async function communications(db: D1Database, ctx: SecurityContext, verb: string, input: Params) {
  if (verb.includes("Digest")) return digest(db, ctx, verb, input);
  if (["openDm", "createChannel", "ensureProjectStream"].includes(verb)) return stream(db, ctx, verb, input);

  const user = ctx.userId;
  const org = ctx.orgId;
  if (verb === "listDmPartnerNames") {
    const rows = await db.prepare(`SELECT cm.channel_id,u.full_name FROM chat_channel_members cm
      JOIN users u ON u.id=cm.profile_id WHERE cm.profile_id<>? AND cm.channel_id IN
      (SELECT id FROM chat_channels WHERE org_id=? AND kind='dm' AND ${channelAccess})`)
      .bind(user, org, user).all<{ channel_id: string; full_name: string }>();
    return Object.fromEntries(rows.results.map(r => [r.channel_id, r.full_name ?? "Member"]));
  }
  if (verb === "fetchUnreadCounts") {
    const rows = await db.prepare(`SELECT m.channel_id, count(*) AS unread FROM chat_messages m
      LEFT JOIN chat_channel_reads r ON r.channel_id=m.channel_id AND r.user_id=?
      WHERE m.org_id=? AND m.sender_id<>? AND (r.last_read_at IS NULL OR m.created_at>r.last_read_at)
      AND m.channel_id IN (SELECT id FROM chat_channels WHERE org_id=? AND is_archived=0 AND ${channelAccess})
      GROUP BY m.channel_id`).bind(user, org, user, org, user).all<{ channel_id:string; unread:number }>();
    return Object.fromEntries(rows.results.map(r => [r.channel_id,r.unread]));
  }
  if (["getChatMessage","listThreadReplies","deleteChatMessage","toggleReaction"].includes(verb)) {
    const id = field(input.messageId);
    const message = await db.prepare(`SELECT ${chatColumns} FROM chat_messages m WHERE m.org_id=? AND m.id=?
      AND m.channel_id IN (SELECT id FROM chat_channels WHERE org_id=? AND ${channelAccess})`)
      .bind(org, id, org, user).first();
    if (verb === "getChatMessage") return message;
    requireAccess(message);
    if (verb === "listThreadReplies") {
      return (await db.prepare(`SELECT ${chatColumns} FROM chat_messages m WHERE m.org_id=? AND m.channel_id=? AND m.parent_id=?
        ORDER BY m.created_at,m.rowid`).bind(org, message.channel_id, id).all()).results;
    }
    if (verb === "deleteChatMessage") {
      requireAccess(message.sender_id === user || manager(ctx));
      const statements = [db.prepare("DELETE FROM chat_messages WHERE id=? AND org_id=?").bind(id, org)];
      if (message.parent_id) statements.push(db.prepare(`UPDATE chat_messages SET reply_count=(
        SELECT count(*) FROM chat_messages WHERE parent_id=? AND org_id=?) WHERE id=? AND org_id=?`)
        .bind(message.parent_id,org,message.parent_id,org));
      await db.batch(statements);
    } else {
      const emoji = field(input.emoji, 32);
      if (!/\p{Extended_Pictographic}/u.test(emoji)) throw new Error("Expected an emoji.");
      await db.prepare(input.currentlyMine === true
        ? "DELETE FROM chat_message_reactions WHERE message_id=? AND user_id=? AND emoji=?"
        : "INSERT OR IGNORE INTO chat_message_reactions(message_id,user_id,emoji) VALUES (?,?,?)")
        .bind(id,user,emoji).run();
    }
    return { ok:true };
  }

  const channelId = field(input.channelId);
  const channel = await db.prepare(`SELECT kind,stream_key FROM chat_channels WHERE id=? AND org_id=? AND ${channelAccess}`)
    .bind(channelId,org,user).first();
  requireAccess(channel);
  if (verb === "markChannelRead") {
    await db.prepare(`INSERT INTO chat_channel_reads(channel_id,user_id,last_read_at) VALUES (?,?,strftime('%Y-%m-%d %H:%M:%f','now'))
      ON CONFLICT(channel_id,user_id) DO UPDATE SET last_read_at=excluded.last_read_at`).bind(channelId,user).run();
    return { ok:true };
  }
  requireAccess(manager(ctx) && channel.kind === "channel");
  if (verb === "mentionAllIds") {
    // Evaluate the same visibility rules for each recipient.
    const eligible = channelAccess.replace("om.profile_id=?", "om.profile_id=member.profile_id");
    const rows = await db.prepare(`SELECT member.profile_id FROM org_members member WHERE member.org_id=?
      AND member.status='active' AND member.profile_id<>? AND EXISTS (
        SELECT 1 FROM chat_channels WHERE id=? AND org_id=? AND ${eligible})`)
      .bind(org,user,channelId,org).all<{profile_id:string}>();
    return rows.results.map(r => r.profile_id);
  }
  if (verb === "deleteChannel") {
    await db.prepare("DELETE FROM chat_channels WHERE id=? AND org_id=?").bind(channelId,org).run();
  } else if (verb === "setChannelArchived" && typeof input.archived === "boolean") {
    await db.prepare("UPDATE chat_channels SET is_archived=? WHERE id=? AND org_id=?").bind(Number(input.archived),channelId,org).run();
  } else throw new Error("Unknown chat operation.");
  return { ok:true };
}
