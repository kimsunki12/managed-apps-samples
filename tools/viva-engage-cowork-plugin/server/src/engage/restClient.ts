import type { AppConfig } from "../config.js";
import { EngageClient, EngageError } from "./client.js";
import {
  mapAttachment,
  mapGraphCommunity,
  mapMessage,
  mapMessages,
  mapUser,
  mapUserRef,
  mapYammerGroup,
  References,
  toIso,
  toYammerGroupId,
} from "./mappers.js";
import type {
  CreateConversationInput,
  DownloadChunk,
  EngageCommunity,
  EngageMessage,
  EngageThread,
  EngageUser,
  FeedPage,
  PageOptions,
  PostResult,
  ReplyInput,
  SearchResult,
  SearchType,
  ThreadSummaryPage,
  UploadInput,
  UploadResult,
} from "./types.js";

export type TokenProvider = (resource: "yammer" | "graph") => Promise<string>;
type FetchFn = typeof fetch;
type Json = Record<string, any>;

const MAX_PAGE = 20;
const DOWNLOAD_HOST_SUFFIXES = [".yammer.com", ".yammerusercontent.com", ".sharepoint.com"];
const AUTH_HOST_SUFFIXES = [".yammer.com"];

function clampLimit(limit: number | undefined, def = 10): number {
  return Math.min(Math.max(limit ?? def, 1), MAX_PAGE);
}

function hostMatches(url: URL, suffixes: string[]): boolean {
  const h = url.hostname.toLowerCase();
  return suffixes.some((s) => h === s.slice(1) || h.endsWith(s));
}

/**
 * Viva Engage client backed by the legacy Yammer REST API v1 (https://www.yammer.com/api/v1)
 * and Microsoft Graph (communities). Each instance is bound to one signed-in user via `getToken`.
 */
export class RestEngageClient implements EngageClient {
  private currentUser?: Json;

  constructor(
    private readonly cfg: AppConfig["engage"],
    private readonly getToken: TokenProvider,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  // ---------- HTTP helpers ----------

  private async request(
    resource: "yammer" | "graph",
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const token = await this.getToken(resource);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("Accept", "application/json");
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.cfg.requestTimeoutMs),
      });
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new EngageError("Viva Engage did not respond in time. Please retry.", 504, "timeout");
      }
      throw new EngageError(`Network error calling Viva Engage: ${err?.message ?? err}`, 502, "network");
    }
    if (!res.ok) throw await this.toError(res);
    return res;
  }

  private async toError(res: Response): Promise<EngageError> {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    switch (res.status) {
      case 401:
        return new EngageError(
          "Viva Engage rejected the access token. Ensure admin consent for the Yammer 'user_impersonation' permission and that the network is in native mode.",
          401,
          "unauthorized",
        );
      case 403:
        return new EngageError("You don't have permission to access this Viva Engage resource.", 403, "forbidden");
      case 404:
        return new EngageError("The requested Viva Engage item was not found or is not visible to you.", 404, "not_found");
      case 429: {
        const retry = res.headers.get("retry-after");
        return new EngageError(
          `Viva Engage rate limit reached${retry ? `; retry after ${retry}s` : ""}. Please wait and try again.`,
          429,
          "rate_limited",
        );
      }
      default:
        return new EngageError(`Viva Engage returned HTTP ${res.status}. ${detail}`.trim(), res.status, "upstream_error");
    }
  }

  private yUrl(path: string, params: Record<string, string | number | boolean | undefined> = {}): string {
    const u = new URL(`${this.cfg.yammerBaseUrl}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
    return u.toString();
  }

  private async yGet(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<any> {
    const res = await this.request("yammer", this.yUrl(path, params));
    if (res.status === 204) return {};
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }

  private async me(): Promise<Json> {
    if (!this.currentUser) this.currentUser = await this.yGet("users/current.json");
    return this.currentUser!;
  }

  private async feed(path: string, opts: PageOptions, extra: Record<string, string | boolean> = {}): Promise<FeedPage> {
    const limit = clampLimit(opts.limit);
    const payload = await this.yGet(path, { limit, older_than: opts.older_than, ...extra });
    const messages = mapMessages(payload);
    const hasMore = payload?.meta?.older_available === true || messages.length >= limit;
    return {
      messages,
      has_more: hasMore,
      next_older_than: hasMore && messages.length ? messages[messages.length - 1].id : undefined,
    };
  }

  // ---------- Read ----------

  async search(
    query: string,
    opts: { types?: SearchType[]; page?: number; page_size?: number },
  ): Promise<SearchResult> {
    const page = Math.max(opts.page ?? 1, 1);
    const payload = await this.yGet("search.json", {
      search: query,
      page,
      num_per_page: clampLimit(opts.page_size),
    });
    const want = new Set<SearchType>(opts.types?.length ? opts.types : ["messages", "threads", "users", "communities", "topics"]);
    const msgBlock = payload?.messages ?? {};
    const refs = new References([...(msgBlock.references ?? []), ...(payload?.references ?? [])]);
    const allMessages: EngageMessage[] = (Array.isArray(msgBlock.messages) ? msgBlock.messages : Array.isArray(msgBlock) ? msgBlock : []).map(
      (m: Json) => mapMessage(m, refs),
    );
    const threadStarters: Json[] = Array.isArray(payload?.thread_starters) ? payload.thread_starters : [];
    const threads = threadStarters.length
      ? threadStarters.map((m) => mapMessage(m, refs))
      : allMessages.filter((m) => m.id === m.thread_id);
    return {
      query,
      page,
      messages: want.has("messages") ? allMessages : [],
      threads: want.has("threads") ? threads : [],
      users: want.has("users") ? (payload?.users ?? []).map((u: Json) => mapUserRef(u)!) : [],
      communities: want.has("communities") ? (payload?.groups ?? []).map(mapYammerGroup) : [],
      topics: want.has("topics")
        ? (payload?.topics ?? []).map((t: Json) => ({ id: String(t.id), name: t.name ?? t.normalized_name }))
        : [],
      counts: payload?.count,
    };
  }

  async getHomeFeed(opts: PageOptions): Promise<FeedPage> {
    const page = await this.feed("messages/my_feed.json", opts, { threaded: true });
    page.notes = [
      "Based on the public 'My Feed' endpoint; ranking may differ from the Viva Engage web Home feed.",
    ];
    return page;
  }

  async getInboxPosts(filter: "all" | "direct_messages", opts: PageOptions): Promise<FeedPage> {
    return this.feed(filter === "direct_messages" ? "messages/private.json" : "messages/received.json", opts);
  }

  async getConversation(threadId: string, opts: PageOptions): Promise<EngageThread> {
    const limit = clampLimit(opts.limit, 20);
    const [thread, payload] = await Promise.all([
      this.yGet(`threads/${encodeURIComponent(threadId)}.json`),
      this.yGet(`messages/in_thread/${encodeURIComponent(threadId)}.json`, { limit, older_than: opts.older_than }),
    ]);
    const messages = mapMessages(payload);
    const hasMore = payload?.meta?.older_available === true || messages.length >= limit;
    const oldest = messages[messages.length - 1];
    const refs = new References(payload?.references);
    const group = refs.get("group", thread?.group_id);
    const chronological = [...messages].reverse();
    const starter = chronological.find((m) => m.id === String(thread?.thread_starter_id ?? threadId));
    const updates = Number(thread?.stats?.updates);
    return {
      id: String(thread?.id ?? threadId),
      web_url: thread?.web_url,
      community: thread?.group_id ? { id: String(thread.group_id), name: group?.full_name } : undefined,
      starter,
      reply_count: Number.isFinite(updates) ? Math.max(0, updates - 1) : undefined,
      last_reply_at: toIso(thread?.stats?.latest_reply_at),
      messages: chronological,
      has_more: hasMore,
      next_older_than: hasMore && oldest ? oldest.id : undefined,
    };
  }

  async getCommunities(
    scope: "mine" | "company_wide",
    opts: { limit?: number; user_id?: string },
  ): Promise<{ communities: EngageCommunity[]; notes?: string[] }> {
    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    if (scope === "company_wide") {
      const u = new URL(`${this.cfg.graphBaseUrl}/employeeExperience/communities`);
      u.searchParams.set("$top", String(limit));
      const res = await this.request("graph", u.toString());
      const body = (await res.json()) as Json;
      return {
        communities: (body.value ?? []).map(mapGraphCommunity),
        notes: ["Listed via Microsoft Graph (/employeeExperience/communities)."],
      };
    }
    const userId = opts.user_id ?? String((await this.me()).id);
    const payload = await this.yGet(`groups/for_user/${encodeURIComponent(userId)}.json`);
    const list: Json[] = Array.isArray(payload) ? payload : payload?.groups ?? [];
    return { communities: list.slice(0, limit).map(mapYammerGroup) };
  }

  async getCommunityPosts(
    communityId: string,
    opts: PageOptions & { unanswered_only?: boolean },
  ): Promise<ThreadSummaryPage> {
    const groupId = toYammerGroupId(communityId);
    const limit = clampLimit(opts.limit);
    const payload = await this.yGet(`messages/in_group/${encodeURIComponent(groupId)}.json`, {
      limit,
      older_than: opts.older_than,
      threaded: true,
    });
    const refs = new References(payload?.references);
    const raw: Json[] = Array.isArray(payload?.messages) ? payload.messages : [];
    let threads = raw.map((m) => {
      const msg = mapMessage(m, refs);
      const t = refs.get("thread", m.thread_id);
      const updates = Number(t?.stats?.updates);
      return {
        id: msg.thread_id,
        web_url: t?.web_url ?? msg.web_url,
        community: msg.community,
        starter: msg,
        reply_count: Number.isFinite(updates) ? Math.max(0, updates - 1) : undefined,
        last_activity_at: toIso(t?.stats?.latest_reply_at) ?? msg.created_at,
      };
    });
    const notes: string[] = [];
    if (opts.unanswered_only) {
      threads = threads.filter((t) => t.reply_count === 0);
      notes.push("unanswered_only is applied to this page of results (threads with zero replies).");
    }
    const hasMore = payload?.meta?.older_available === true || raw.length >= limit;
    return {
      threads,
      has_more: hasMore,
      next_older_than: hasMore && raw.length ? String(raw[raw.length - 1].id) : undefined,
      notes: notes.length ? notes : undefined,
    };
  }

  async getUserProfile(opts: { user_id?: string; email?: string }): Promise<EngageUser> {
    if (opts.email) {
      const payload = await this.yGet("users/by_email.json", { email: opts.email });
      const u = Array.isArray(payload) ? payload[0] : payload;
      if (!u) throw new EngageError(`No Viva Engage user found for ${opts.email}.`, 404, "not_found");
      return mapUser(u);
    }
    if (opts.user_id) return mapUser(await this.yGet(`users/${encodeURIComponent(opts.user_id)}.json`));
    return mapUser(await this.me());
  }

  async getUserPosts(opts: PageOptions & { user_id?: string }): Promise<FeedPage> {
    if (!opts.user_id) return this.feed("messages/sent.json", opts);
    const page = await this.feed(`messages/from_user/${encodeURIComponent(opts.user_id)}.json`, opts);
    return page;
  }

  async getUserParticipatedThreads(opts: PageOptions): Promise<ThreadSummaryPage> {
    const limit = clampLimit(opts.limit);
    const payload = await this.yGet("messages/sent.json", { limit: MAX_PAGE, older_than: opts.older_than });
    const refs = new References(payload?.references);
    const raw: Json[] = Array.isArray(payload?.messages) ? payload.messages : [];
    const seen = new Map<string, ThreadSummaryPage["threads"][number]>();
    for (const m of raw) {
      const msg = mapMessage(m, refs);
      if (seen.has(msg.thread_id)) continue;
      const t = refs.get("thread", m.thread_id);
      const updates = Number(t?.stats?.updates);
      seen.set(msg.thread_id, {
        id: msg.thread_id,
        web_url: t?.web_url,
        community: msg.community,
        reply_count: Number.isFinite(updates) ? Math.max(0, updates - 1) : undefined,
        last_activity_at: toIso(t?.stats?.latest_reply_at) ?? msg.created_at,
        latest_own_message: msg,
      });
      if (seen.size >= limit) break;
    }
    const hasMore = payload?.meta?.older_available === true || raw.length >= MAX_PAGE;
    return {
      threads: [...seen.values()],
      has_more: hasMore,
      next_older_than: hasMore && raw.length ? String(raw[raw.length - 1].id) : undefined,
      notes: ["Derived from your own sent messages; threads you only read or liked are not included."],
    };
  }

  async downloadAttachment(opts: {
    thread_id: string;
    attachment_id: string;
    offset: number;
    chunk_size: number;
  }): Promise<DownloadChunk> {
    let older: string | undefined;
    let att: Json | undefined;
    for (let i = 0; i < 3 && !att; i++) {
      const payload = await this.yGet(`messages/in_thread/${encodeURIComponent(opts.thread_id)}.json`, {
        limit: MAX_PAGE,
        older_than: older,
      });
      const msgs: Json[] = payload?.messages ?? [];
      for (const m of msgs) {
        att = (m.attachments ?? []).find((a: Json) => String(a.id) === opts.attachment_id);
        if (att) break;
      }
      if (!payload?.meta?.older_available || !msgs.length) break;
      older = String(msgs[msgs.length - 1].id);
    }
    if (!att) {
      throw new EngageError(`Attachment ${opts.attachment_id} was not found in thread ${opts.thread_id}.`, 404, "not_found");
    }
    const attachment = mapAttachment(att);
    const base: DownloadChunk = { attachment, offset: opts.offset, bytes: 0, total_size: attachment.size, has_more: false };
    if (!attachment.download_url) {
      return { ...base, notes: ["No download URL is exposed for this attachment. Open web_url instead."] };
    }
    const url = new URL(attachment.download_url);
    if (url.protocol !== "https:" || !hostMatches(url, DOWNLOAD_HOST_SUFFIXES)) {
      return { ...base, notes: ["Attachment is hosted outside Viva Engage. Open web_url instead."] };
    }
    const headers: Record<string, string> = { Range: `bytes=${opts.offset}-${opts.offset + opts.chunk_size - 1}` };
    if (hostMatches(url, AUTH_HOST_SUFFIXES)) headers.Authorization = `Bearer ${await this.getToken("yammer")}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, { headers, redirect: "follow", signal: AbortSignal.timeout(this.cfg.requestTimeoutMs) });
    } catch (err: any) {
      throw new EngageError(`Failed to download attachment: ${err?.message ?? err}`, 502, "network");
    }
    const ctype = res.headers.get("content-type") ?? "";
    if (!res.ok || ctype.includes("text/html")) {
      return {
        ...base,
        notes: [
          `The file could not be downloaded via the API (HTTP ${res.status}). Files stored in SharePoint must be opened via web_url.`,
        ],
      };
    }
    let total = attachment.size;
    let data: Buffer;
    if (res.status === 206) {
      const cr = res.headers.get("content-range");
      const m = cr?.match(/\/(\d+)$/);
      if (m) total = Number(m[1]);
      data = Buffer.from(await res.arrayBuffer());
    } else {
      const len = Number(res.headers.get("content-length"));
      if (Number.isFinite(len) && len > 0) total = len;
      data = await readSlice(res, opts.offset, opts.chunk_size);
    }
    const end = opts.offset + data.length;
    const hasMore = total !== undefined ? end < total : data.length === opts.chunk_size;
    return {
      attachment,
      offset: opts.offset,
      bytes: data.length,
      total_size: total,
      has_more: hasMore,
      next_offset: hasMore ? end : undefined,
      content_base64: data.toString("base64"),
    };
  }

  // ---------- Write ----------

  private async postMessage(form: URLSearchParams): Promise<PostResult> {
    const res = await this.request("yammer", this.yUrl("messages.json"), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const payload = (await res.json()) as Json;
    const [message] = mapMessages(payload);
    if (!message) throw new EngageError("Viva Engage did not return the created message.", 502, "upstream_error");
    return { message };
  }

  private appendAttachments(form: URLSearchParams, attachmentIds?: string[], linkUrl?: string): void {
    for (const id of attachmentIds ?? []) {
      if (id.startsWith("link:")) {
        if (!linkUrl) linkUrl = id.slice(5);
        continue;
      }
      form.append("attached_objects[]", id.includes(":") ? id : `uploaded_file:${id}`);
    }
    if (linkUrl) {
      form.set("og_url", linkUrl);
      form.set("og_fetch", "true");
    }
  }

  async createConversation(input: CreateConversationInput): Promise<PostResult> {
    const form = new URLSearchParams();
    form.set("body", input.body);
    if (input.direct_to_user_ids?.length) {
      for (const id of input.direct_to_user_ids) form.append("direct_to_user_ids[]", id);
    } else if (input.community_id) {
      form.set("group_id", toYammerGroupId(input.community_id));
    } else {
      form.set("network_id", String((await this.me()).network_id));
    }
    if (input.conversation_type === "announcement") {
      form.set("message_type", "announcement");
      form.set("is_rich_text", "true");
      if (input.title) form.set("title", input.title);
    } else if (input.is_rich_text) {
      form.set("is_rich_text", "true");
    }
    this.appendAttachments(form, input.attachment_ids, input.link_url);
    return this.postMessage(form);
  }

  async replyInThread(input: ReplyInput): Promise<PostResult> {
    const form = new URLSearchParams();
    form.set("body", input.body);
    form.set("replied_to_id", input.replied_to_id);
    if (input.is_rich_text) form.set("is_rich_text", "true");
    this.appendAttachments(form, input.attachment_ids, input.link_url);
    return this.postMessage(form);
  }

  async uploadAttachment(input: UploadInput): Promise<UploadResult> {
    const bytes = Buffer.from(input.file_base64, "base64");
    if (bytes.length === 0) throw new EngageError("The file is empty.", 400, "invalid_input");
    if (bytes.length > 4 * 1024 * 1024) {
      throw new EngageError("Viva Engage only accepts uploads up to 4 MB.", 413, "too_large");
    }
    const me = await this.me();
    const form = new FormData();
    form.set("network_id", String(me.network_id));
    form.set("filename", input.file_name);
    if (input.target === "community") {
      if (!input.community_id) throw new EngageError("community_id is required when target is 'community'.", 400, "invalid_input");
      form.set("target_type", "GROUP");
      form.set("group_id", toYammerGroupId(input.community_id));
    } else {
      form.set("target_type", input.target === "direct_message" ? "PRIVATE_MESSAGE" : "ALL_COMPANY");
    }
    form.set("file", new Blob([new Uint8Array(bytes)]), input.file_name);
    const res = await this.request("yammer", `${this.cfg.filesBaseUrl}/v4/uploadSmallFile`, { method: "POST", body: form });
    const body = (await res.json().catch(() => ({}))) as Json;
    const id = body.id ?? body.uploaded_file?.id ?? body.file?.id;
    if (id === undefined) throw new EngageError("Upload succeeded but no file id was returned.", 502, "upstream_error");
    return { attachment_id: `uploaded_file:${id}`, kind: "uploaded_file", name: input.file_name, url: body.web_url };
  }

  async setLike(messageId: string, like: boolean): Promise<{ message_id: string; liked: boolean }> {
    await this.request("yammer", this.yUrl("messages/liked_by/current.json", { message_id: messageId }), {
      method: like ? "POST" : "DELETE",
    });
    return { message_id: messageId, liked: like };
  }
}

async function readSlice(res: Response, offset: number, length: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let pos = 0;
  let collected = 0;
  try {
    while (collected < length) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      const start = Math.max(0, offset - pos);
      pos += buf.length;
      if (start >= buf.length) continue;
      const piece = buf.subarray(start, start + (length - collected));
      chunks.push(piece);
      collected += piece.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}
