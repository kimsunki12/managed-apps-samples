import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { RestEngageClient } from "../src/engage/restClient.js";
import { EngageError } from "../src/engage/client.js";

const cfg = loadConfig({ MOCK_MODE: "true" }).engage;

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body?: unknown;
}

function fakeFetch(routes: Record<string, (c: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fn = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const call: Call = { url, method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body };
    calls.push(call);
    const u = new URL(url);
    const key = `${call.method} ${u.origin}${u.pathname}`;
    const handler = routes[key];
    if (!handler) return new Response(`no route ${key}`, { status: 404 });
    return handler(call);
  };
  return { fn: fn as typeof fetch, calls };
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const Y = "https://www.yammer.com/api/v1";
const me = { id: 1001, network_id: 77, full_name: "Minji Park", email: "minji@contoso.com" };

describe("RestEngageClient", () => {
  it("sends the yammer token and maps the feed", async () => {
    const f = fakeFetch({
      [`GET ${Y}/messages/my_feed.json`]: () =>
        json({
          messages: [{ id: 11, thread_id: 11, sender_id: 1001, group_id: 5, body: { plain: "hello" }, created_at: "2025/01/02 03:04:05 +0000" }],
          references: [
            { type: "user", id: 1001, full_name: "Minji Park" },
            { type: "group", id: 5, full_name: "Product" },
          ],
          meta: { older_available: true },
        }),
    });
    const tokens: string[] = [];
    const c = new RestEngageClient(cfg, async (r) => (tokens.push(r), `tok-${r}`), f.fn);
    const page = await c.getHomeFeed({ limit: 5 });
    expect(tokens).toEqual(["yammer"]);
    expect(f.calls[0].headers.get("authorization")).toBe("Bearer tok-yammer");
    const u = new URL(f.calls[0].url);
    expect(u.searchParams.get("limit")).toBe("5");
    expect(u.searchParams.get("threaded")).toBe("true");
    expect(page.messages[0]).toMatchObject({ id: "11", body: "hello", sender: { name: "Minji Park" }, community: { id: "5", name: "Product" } });
    expect(page.messages[0].created_at).toBe("2025-01-02T03:04:05.000Z");
    expect(page.has_more).toBe(true);
    expect(page.next_older_than).toBe("11");
  });

  it("uses Graph for company_wide communities", async () => {
    const f = fakeFetch({
      "GET https://graph.microsoft.com/v1.0/employeeExperience/communities": () =>
        json({ value: [{ id: Buffer.from('{"_type":"Group","id":"42"}').toString("base64"), displayName: "Eng", privacy: "public", groupId: "g-1" }] }),
    });
    const tokens: string[] = [];
    const c = new RestEngageClient(cfg, async (r) => (tokens.push(r), "t"), f.fn);
    const r = await c.getCommunities("company_wide", { limit: 3 });
    expect(tokens).toEqual(["graph"]);
    expect(new URL(f.calls[0].url).searchParams.get("$top")).toBe("3");
    expect(r.communities[0]).toMatchObject({ id: "42", name: "Eng", m365_group_id: "g-1", source: "graph" });
  });

  it("form-encodes create_conversation to a community with attachments", async () => {
    const f = fakeFetch({
      [`POST ${Y}/messages.json`]: () => json({ messages: [{ id: 99, thread_id: 99, body: { plain: "hi" } }], references: [] }),
    });
    const c = new RestEngageClient(cfg, async () => "t", f.fn);
    const r = await c.createConversation({
      conversation_type: "announcement",
      title: "T",
      body: "<p>hi</p>",
      community_id: "123",
      attachment_ids: ["uploaded_file:7", "8", "link:https://x.test/a"],
    });
    expect(r.message.id).toBe("99");
    const body = f.calls[0].body as URLSearchParams;
    expect(body.get("group_id")).toBe("123");
    expect(body.get("message_type")).toBe("announcement");
    expect(body.get("is_rich_text")).toBe("true");
    expect(body.get("title")).toBe("T");
    expect(body.getAll("attached_objects[]")).toEqual(["uploaded_file:7", "uploaded_file:8"]);
    expect(body.get("og_url")).toBe("https://x.test/a");
  });

  it("posts to All Company via network_id and DMs via direct_to_user_ids", async () => {
    const f = fakeFetch({
      [`GET ${Y}/users/current.json`]: () => json(me),
      [`POST ${Y}/messages.json`]: () => json({ messages: [{ id: 1, thread_id: 1 }] }),
    });
    const c = new RestEngageClient(cfg, async () => "t", f.fn);
    await c.createConversation({ conversation_type: "discussion", body: "a" });
    await c.createConversation({ conversation_type: "discussion", body: "b", direct_to_user_ids: ["5", "6"] });
    const posts = f.calls.filter((x) => x.method === "POST").map((x) => x.body as URLSearchParams);
    expect(posts[0].get("network_id")).toBe("77");
    expect(posts[1].getAll("direct_to_user_ids[]")).toEqual(["5", "6"]);
    expect(posts[1].has("group_id")).toBe(false);
  });

  it("uploads multipart to filesng and likes via liked_by/current", async () => {
    const f = fakeFetch({
      [`GET ${Y}/users/current.json`]: () => json(me),
      "POST https://filesng.yammer.com/v4/uploadSmallFile": () => json({ id: 555 }),
      [`POST ${Y}/messages/liked_by/current.json`]: () => new Response(null, { status: 201 }),
      [`DELETE ${Y}/messages/liked_by/current.json`]: () => new Response(null, { status: 200 }),
    });
    const c = new RestEngageClient(cfg, async () => "t", f.fn);
    const up = await c.uploadAttachment({ file_base64: Buffer.from("abc").toString("base64"), file_name: "a.txt", target: "community", community_id: "9" });
    expect(up.attachment_id).toBe("uploaded_file:555");
    const fd = f.calls.find((x) => x.url.includes("uploadSmallFile"))!.body as FormData;
    expect(fd.get("target_type")).toBe("GROUP");
    expect(fd.get("group_id")).toBe("9");
    expect(fd.get("network_id")).toBe("77");
    await c.setLike("3", true);
    await c.setLike("3", false);
    const likes = f.calls.filter((x) => x.url.includes("liked_by"));
    expect(likes.map((x) => x.method)).toEqual(["POST", "DELETE"]);
    expect(new URL(likes[0].url).searchParams.get("message_id")).toBe("3");
  });

  it("maps upstream errors to EngageError", async () => {
    const f = fakeFetch({
      [`GET ${Y}/messages/received.json`]: () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }),
      [`GET ${Y}/messages/private.json`]: () => new Response("", { status: 401 }),
    });
    const c = new RestEngageClient(cfg, async () => "t", f.fn);
    await expect(c.getInboxPosts("all", {})).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    const err = await c.getInboxPosts("direct_messages", {}).catch((e) => e);
    expect(err).toBeInstanceOf(EngageError);
    expect(err.message).toMatch(/native mode/);
  });

  it("does not send the token to non-Yammer download hosts", async () => {
    const f = fakeFetch({
      [`GET ${Y}/messages/in_thread/1.json`]: () =>
        json({
          messages: [
            {
              id: 1,
              thread_id: 1,
              attachments: [{ id: 9, type: "file", name: "a.txt", size: 5, download_url: "https://evil.example.com/a.txt" }],
            },
          ],
        }),
    });
    const c = new RestEngageClient(cfg, async () => "secret", f.fn);
    const r = await c.downloadAttachment({ thread_id: "1", attachment_id: "9", offset: 0, chunk_size: 10 }).catch((e) => e);
    const leaked = f.calls.filter((x) => x.url.startsWith("https://evil.example.com") && x.headers.get("authorization"));
    expect(leaked).toHaveLength(0);
    expect(r).toBeDefined();
  });
});
