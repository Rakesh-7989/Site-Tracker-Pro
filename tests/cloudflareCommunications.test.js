// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, afterEach, it, describe, expect } from "vitest";
import { communications } from "../workers/api/src/actions/communications";
import { admin } from "../workers/api/src/actions/admin";
import { Phase7OperationsRepository } from "../workers/api/src/repositories/phase7OperationsRepository";

const sqlite = process.getBuiltinModule?.("node:sqlite");
describe.skipIf(!sqlite)("Cloudflare chat, org settings and digest subscriptions", () => {
  let sql;
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      return { bind: (...values) => ({
        first: () => statement.get(...values),
        all: () => ({ results: statement.all(...values) }),
        run: () => ({ meta: statement.run(...values) }),
        execute: () => {
          const results = statement.all(...values);
          return { results, meta: sql.prepare("SELECT changes() AS changes").get() };
        },
      }) };
    },
    batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(s => s.execute());
        sql.exec("COMMIT");
        return results;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const pm = { userId:"a", orgId:"o", role:"pm", isAdmin:false, email:"pm@example.com" };
  const member = { ...pm, userId:"b", role:"member" };
  const third = { ...member, userId:"c" };
  const chat = new Phase7OperationsRepository(db);
  const run = (ctx, verb, input) => communications(db,ctx,verb,input);
  beforeEach(() => {
    sql = new sqlite.DatabaseSync(":memory:");
    const dir = "cloudflare/database/migrations";
    for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) sql.exec(readFileSync(dir + "/" + file,"utf8"));
    sql.exec(`INSERT INTO organizations(id,slug,name,org_type) VALUES ('o','org','Name','builder');
      INSERT INTO users(id,email) VALUES ('a','a@example.com'),('b','b@example.com'),('c','c@example.com');
      INSERT INTO org_members(org_id,profile_id,role) VALUES ('o','a','pm'),('o','b','member'),('o','c','member');
      INSERT INTO projects(id,org_id,name,type) VALUES ('p','o','First','construction');
      INSERT INTO project_members(project_id,profile_id,role) VALUES ('p','a','pm'),('p','b','member');`);
  });
  afterEach(() => sql.close());

  it("keeps DMs private across list, post, read and reaction paths", async () => {
    const { id } = await run(pm,"openDm",{ otherUserId:"b" });
    expect(await run(member,"openDm",{otherUserId:"a"})).toEqual({id});
    await chat.postChatMessage(pm,id,{id:"msg",body:"Schedule"});
    expect(await chat.listChatChannels(third)).toEqual([]);
    await expect(chat.listChatMessages(third,id)).rejects.toThrow();
    await expect(run(third,"toggleReaction",{messageId:"msg",emoji:"👍"})).rejects.toThrow();
    expect(await run(member,"fetchUnreadCounts",{})).toEqual({[id]:1});
    await run(member,"markChannelRead",{channelId:id});
    expect(await run(member,"fetchUnreadCounts",{})).toEqual({});
    await run(member,"toggleReaction",{messageId:"msg",emoji:"👍"});
    expect(JSON.parse((await chat.listChatMessages(pm,id))[0].chat_message_reactions)).toEqual([{user_id:"b",emoji:"👍"}]);
  });
  it("checks project membership and maintains thread counts", async () => {
    const { id } = await run(pm,"ensureProjectStream",{ projectId:"p" });
    await expect(run(third,"ensureProjectStream",{projectId:"p"})).rejects.toThrow();
    expect(await run(pm,"mentionAllIds",{channelId:id})).toEqual(["b"]);
    await chat.postChatMessage(pm,id,{ id:"first",body:"Progress" });
    await chat.postChatMessage(member,id,{ id:"reply",parentId:"first",body:"Done" });
    expect(await run(member,"listThreadReplies",{messageId:"first"})).toHaveLength(1);
    await run(member,"deleteChatMessage",{messageId:"reply"});
    expect((await run(pm,"getChatMessage",{messageId:"first"})).reply_count).toBe(0);
  });
  it("restricts subdomains to org admins, checks digest access and resumes existing subscriptions", async () => {
    await expect(admin(db,member,"setOrgSubdomain",{subdomain:"builderco"})).rejects.toThrow();
    const owner = { ...pm, isAdmin:true };
    await admin(db,owner,"setOrgSubdomain",{subdomain:"builderco"});
    expect(await admin(db,owner,"getOrgSubdomain",{})).toBe("builderco");
    const input = { promoterPhoneE164:"+919999999999",language:"te" };
    await expect(run(member,"createDigestSubscription",input)).rejects.toThrow();
    const sub = await run(pm,"createDigestSubscription",input);
    await run(pm,"updateDigestSubscription",{id:sub.id,status:"paused"});
    expect(await run(pm,"createDigestSubscription",input)).toEqual(sub);
    expect(sql.prepare("SELECT status FROM digest_subscriptions").all()).toEqual([{status:"active"}]);
  });
});
