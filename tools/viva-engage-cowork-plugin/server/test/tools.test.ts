import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../src/app.js";
import { MockEngageClient } from "../src/engage/mockClient.js";
import { READ_TOOL_NAMES, WRITE_TOOL_NAMES } from "../src/tools/index.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function connect(enableWriteTools = true) {
  const server = createMcpServer(MockEngageClient.fresh(), { enableWriteTools });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const text = (r.content[0] as { text: string }).text;
    let json: any;
    try {
      json = r.isError ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: !!r.isError, text, json };
  };
  return { client, call };
}

describe("tool registration", () => {
  it("registers read + write tools with annotations when writes are enabled", async () => {
    const { client } = await connect(true);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOL_NAMES, ...WRITE_TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.annotations, t.name).toBeDefined();
      const isWrite = (WRITE_TOOL_NAMES as readonly string[]).includes(t.name);
      expect(t.annotations!.readOnlyHint, t.name).toBe(!isWrite);
      expect(t.annotations!.destructiveHint, t.name).toBe(false);
      expect(t.description!.length).toBeGreaterThan(20);
    }
  });

  it("hides write tools when ENABLE_WRITE_TOOLS is off", async () => {
    const { client, call } = await connect(false);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOL_NAMES].sort());
    const r = await call("create_conversation", { conversation_type: "community_post", body: "x" });
    expect(r.isError).toBe(true);
  });

  it("declares base64 contentEncoding for upload_attachment.file", async () => {
    const { client } = await connect(true);
    const { tools } = await client.listTools();
    const up = tools.find((t) => t.name === "upload_attachment")!;
    expect((up.inputSchema.properties as Record<string, { contentEncoding?: string }>).file.contentEncoding).toBe("base64");
  });
});

describe("read tools (mock)", () => {
  it("search finds messages, users and communities", async () => {
    const { call } = await connect();
    const r = await call("search", { query: "roadmap" });
    expect(r.isError).toBe(false);
    expect(r.json.messages.length).toBeGreaterThan(0);
    expect(r.json.topics[0].name).toBe("roadmap");
    const people = await call("search", { query: "engineering", types: ["users", "communities"] });
    expect(people.json.users.map((u: { name: string }) => u.name)).toContain("Alex Kim");
    expect(people.json.communities.map((c: { name: string }) => c.name)).toContain("Engineering Q&A");
    expect(people.json.messages).toEqual([]);
  });

  it("get_home_feed returns thread starters newest first with pagination", async () => {
    const { call } = await connect();
    const r = await call("get_home_feed", { limit: 2 });
    expect(r.json.messages).toHaveLength(2);
    expect(r.json.has_more).toBe(true);
    const next = await call("get_home_feed", { limit: 2, older_than: r.json.next_older_than });
    expect(next.json.messages[0].id).not.toBe(r.json.messages[0].id);
    for (const m of r.json.messages) expect(m.id).toBe(m.thread_id);
  });

  it("get_inbox_posts supports direct_messages and rejects unread", async () => {
    const { call } = await connect();
    const dm = await call("get_inbox_posts", { filter: "direct_messages" });
    expect(dm.json.messages.map((m: { id: string }) => m.id)).toEqual(["3008"]);
    const all = await call("get_inbox_posts", {});
    expect(all.json.messages.length).toBeGreaterThan(1);
    const unread = await call("get_inbox_posts", { filter: "unread" });
    expect(unread.isError).toBe(true);
    expect(unread.text).toMatch(/unread/);
  });

  it("get_conversation_by_id returns the thread in chronological order", async () => {
    const { call } = await connect();
    const r = await call("get_conversation_by_id", { thread_id: "3003" });
    expect(r.json.messages.map((m: { id: string }) => m.id)).toEqual(["3003", "3004", "3005"]);
    expect(r.json.reply_count).toBe(2);
    const missing = await call("get_conversation_by_id", { thread_id: "999" });
    expect(missing.isError).toBe(true);
  });

  it("get_communities supports mine/company_wide and rejects favorites", async () => {
    const { call } = await connect();
    const mine = await call("get_communities", {});
    expect(mine.json.communities.map((c: { id: string }) => c.id)).toEqual(["2001", "2002", "2003", "2004"]);
    const cw = await call("get_communities", { scope: "company_wide" });
    expect(cw.json.communities.map((c: { id: string }) => c.id)).toContain("2005");
    const fav = await call("get_communities", { scope: "favorites" });
    expect(fav.isError).toBe(true);
  });

  it("get_community_posts supports unanswered_only and graph IDs", async () => {
    const { call } = await connect();
    const r = await call("get_community_posts", { community_id: "2003", unanswered_only: true });
    expect(r.json.threads.map((t: { id: string }) => t.id)).toEqual(["3007", "3006"]);
    const graphId = Buffer.from(JSON.stringify({ _type: "Group", id: "2002" })).toString("base64");
    const g = await call("get_community_posts", { community_id: graphId });
    expect(g.json.threads[0].id).toBe("3003");
  });

  it("get_user_profile by id, email, and default me", async () => {
    const { call } = await connect();
    expect((await call("get_user_profile", {})).json.name).toBe("Minji Park");
    expect((await call("get_user_profile", { email: "SARA.LEE@contoso.com" })).json.id).toBe("1003");
    expect((await call("get_user_profile", { user_id: "1004" })).json.department).toBe("Sales");
    expect((await call("get_user_profile", { user_id: "nope" })).isError).toBe(true);
  });

  it("get_user_posts and get_user_participated_threads", async () => {
    const { call } = await connect();
    const posts = await call("get_user_posts", { user_id: "1002" });
    expect(posts.json.messages.map((m: { id: string }) => m.id)).toContain("3003");
    const threads = await call("get_user_participated_threads", {});
    const ids = threads.json.threads.map((t: { id: string }) => t.id);
    expect(ids).toEqual(expect.arrayContaining(["3001", "3003", "3007", "3010"]));
    expect(threads.json.threads[0].latest_own_message.sender.id).toBe("1001");
  });

  it("get_message_body_formatting_guidelines returns markdown text", async () => {
    const { call } = await connect();
    const r = await call("get_message_body_formatting_guidelines");
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^# Viva Engage/);
  });

  it("download_attachment chunks the file", async () => {
    const { call } = await connect();
    const first = await call("download_attachment", { thread_id: "3001", attachment_id: "5001", chunk_size: 10 });
    expect(first.json.bytes).toBe(10);
    expect(first.json.has_more).toBe(true);
    const rest = await call("download_attachment", { thread_id: "3001", attachment_id: "5001", offset: first.json.next_offset });
    const full = Buffer.concat([Buffer.from(first.json.content_base64, "base64"), Buffer.from(rest.json.content_base64, "base64")]);
    expect(full.length).toBe(first.json.total_size);
    expect(rest.json.has_more).toBe(false);
  });
});

describe("write tools (mock)", () => {
  it("create_conversation posts to a community and appears in the community", async () => {
    const { call } = await connect();
    const r = await call("create_conversation", { conversation_type: "community_post", community_id: "2002", body: "Hello" });
    expect(r.json.message.community.id).toBe("2002");
    const posts = await call("get_community_posts", { community_id: "2002" });
    expect(posts.json.threads[0].id).toBe(r.json.message.id);
  });

  it("create_conversation validates announcements and unsupported types", async () => {
    const { call } = await connect();
    expect((await call("create_conversation", { conversation_type: "announcement", body: "x", community_id: "2001" })).isError).toBe(true);
    const ok = await call("create_conversation", { conversation_type: "announcement", title: "T", body: "<p>x</p>", community_id: "2001" });
    expect(ok.json.message.message_type).toBe("announcement");
    const poll = await call("create_conversation", { conversation_type: "poll", body: "x" });
    expect(poll.isError).toBe(true);
    expect(poll.text).toMatch(/not available/);
  });

  it("create_conversation sends a direct message", async () => {
    const { call } = await connect();
    const r = await call("create_conversation", { conversation_type: "community_post", body: "hi", direct_to_user_ids: ["1002"] });
    expect(r.json.message.is_direct_message).toBe(true);
    expect(r.json.message.community).toBeUndefined();
  });

  it("upload_attachment + reply_in_thread attaches the file", async () => {
    const { call } = await connect();
    const up = await call("upload_attachment", { file: Buffer.from("hello").toString("base64"), file_name: "a.txt", community_id: "2002" });
    expect(up.json.attachment_id).toMatch(/^uploaded_file:/);
    const link = await call("upload_attachment", { url: "https://contoso.com/x" });
    expect(link.json.attachment_id).toBe("link:https://contoso.com/x");
    const reply = await call("reply_in_thread", { replied_to_id: "3004", body: "Thanks", attachment_ids: [up.json.attachment_id, link.json.attachment_id] });
    expect(reply.json.message.thread_id).toBe("3003");
    expect(reply.json.message.replied_to_id).toBe("3004");
    expect(reply.json.message.attachments).toHaveLength(2);
    expect((await call("upload_attachment", { file_name: "a.txt" })).isError).toBe(true);
  });

  it("add_message_reaction likes, unlikes, and rejects other reactions", async () => {
    const { call } = await connect();
    expect((await call("add_message_reaction", { message_id: "3003" })).json.liked).toBe(true);
    expect((await call("get_conversation_by_id", { thread_id: "3003" })).json.starter.like_count).toBe(19);
    expect((await call("add_message_reaction", { message_id: "3003", remove: true })).json.liked).toBe(false);
    expect((await call("add_message_reaction", { message_id: "3003", reaction: "love" })).isError).toBe(true);
  });
});
