import { EngageClient, EngageError } from "./client.js";
import { toYammerGroupId } from "./mappers.js";
import type {
  CreateConversationInput,
  DownloadChunk,
  EngageAttachment,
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

const BASE = "https://engage.cloud.microsoft/main/org/contoso.com";

function sampleFile(): Buffer {
  return Buffer.from(
    "Contoso Q3 all-hands agenda\n1. Welcome\n2. Product roadmap\n3. Customer stories\n4. Q&A\n".repeat(40),
    "utf8",
  );
}

interface MockState {
  me: string;
  users: EngageUser[];
  communities: EngageCommunity[];
  myCommunityIds: string[];
  messages: EngageMessage[];
  files: Map<string, Buffer>;
  likes: Set<string>;
  nextId: number;
}

function createState(): MockState {
  const users: EngageUser[] = [
    { id: "1001", name: "Minji Park", email: "minji.park@contoso.com", job_title: "Product Manager", department: "Product", location: "Seoul", web_url: `${BASE}/users/1001`, network_id: "1", network_name: "Contoso" },
    { id: "1002", name: "Alex Kim", email: "alex.kim@contoso.com", job_title: "Engineering Lead", department: "Engineering", location: "Redmond", web_url: `${BASE}/users/1002`, network_id: "1", network_name: "Contoso" },
    { id: "1003", name: "Sara Lee", email: "sara.lee@contoso.com", job_title: "HR Business Partner", department: "HR", location: "Seoul", web_url: `${BASE}/users/1003`, network_id: "1", network_name: "Contoso" },
    { id: "1004", name: "David Choi", email: "david.choi@contoso.com", job_title: "Sales Director", department: "Sales", location: "Busan", web_url: `${BASE}/users/1004`, network_id: "1", network_name: "Contoso" },
  ];
  const communities: EngageCommunity[] = [
    { id: "2001", name: "All Company", description: "Company-wide announcements", privacy: "public", member_count: 5200, web_url: `${BASE}/groups/2001`, source: "yammer" },
    { id: "2002", name: "Product Updates", description: "Release notes and roadmap discussions", privacy: "public", member_count: 860, web_url: `${BASE}/groups/2002`, source: "yammer" },
    { id: "2003", name: "Engineering Q&A", description: "Ask engineering questions", privacy: "public", member_count: 410, web_url: `${BASE}/groups/2003`, source: "yammer" },
    { id: "2004", name: "Seoul Office", description: "Seoul office life and events", privacy: "private", member_count: 120, web_url: `${BASE}/groups/2004`, source: "yammer" },
    { id: "2005", name: "Sales Champions", description: "Wins and best practices", privacy: "public", member_count: 300, web_url: `${BASE}/groups/2005`, source: "yammer" },
  ];
  const ref = (id: string) => {
    const u = users.find((x) => x.id === id)!;
    return { id: u.id, name: u.name, email: u.email, job_title: u.job_title, url: u.web_url };
  };
  const comm = (id: string) => ({ id, name: communities.find((c) => c.id === id)!.name });
  const files = new Map<string, Buffer>([["5001", sampleFile()]]);
  const fileAttachment: EngageAttachment = {
    id: "5001",
    type: "file",
    name: "q3-all-hands-agenda.txt",
    content_type: "text/plain",
    size: files.get("5001")!.length,
    web_url: `${BASE}/files/5001`,
    download_url: "mock://files/5001",
  };
  const msg = (
    id: string,
    thread: string,
    sender: string,
    group: string | undefined,
    body: string,
    created: string,
    extra: Partial<EngageMessage> = {},
  ): EngageMessage => ({
    id,
    thread_id: thread,
    replied_to_id: id === thread ? undefined : extra.replied_to_id ?? thread,
    message_type: "update",
    body,
    sender: ref(sender),
    community: group ? comm(group) : undefined,
    created_at: created,
    web_url: `${BASE}/threads/${thread}`,
    like_count: 0,
    ...extra,
  });
  const messages: EngageMessage[] = [
    msg("3001", "3001", "1003", "2001", "Q3 all-hands is on Friday at 10am KST. Agenda attached.", "2026-09-20T01:00:00.000Z", {
      message_type: "announcement",
      title: "Q3 All-hands",
      like_count: 42,
      attachments: [fileAttachment],
    }),
    msg("3002", "3001", "1001", "2001", "Looking forward to the roadmap section!", "2026-09-20T02:00:00.000Z", { like_count: 3 }),
    msg("3003", "3003", "1002", "2002", "Release 4.2 is rolling out today: faster search and a new mobile composer.", "2026-09-25T05:00:00.000Z", { like_count: 18 }),
    msg("3004", "3003", "1001", "2002", "Great work! Is the mobile composer available on Android too?", "2026-09-25T06:00:00.000Z"),
    msg("3005", "3003", "1002", "2002", "Yes, Android ships next week.", "2026-09-25T07:00:00.000Z", { replied_to_id: "3004" }),
    msg("3006", "3006", "1004", "2003", "How do we request access to the staging environment for the roadmap demo?", "2026-09-28T03:00:00.000Z", { message_type: "question" }),
    msg("3007", "3007", "1001", "2003", "Is there a guideline for naming feature flags?", "2026-09-30T04:00:00.000Z", { message_type: "question" }),
    msg("3008", "3008", "1002", undefined, "Hi Minji, can you review the roadmap deck before Friday?", "2026-10-01T08:00:00.000Z", { is_direct_message: true, web_url: `${BASE}/inbox/3008` }),
    msg("3009", "3009", "1004", "2005", "We closed the Fabrikam deal! Thanks to everyone in Product Updates for the roadmap support.", "2026-10-02T09:00:00.000Z", { like_count: 25 }),
    msg("3010", "3010", "1003", "2004", "Seoul office team lunch next Wednesday. Reply if you're joining!", "2026-10-03T02:00:00.000Z"),
    msg("3011", "3010", "1001", "2004", "Count me in!", "2026-10-03T03:00:00.000Z"),
  ];
  return {
    me: "1001",
    users,
    communities,
    myCommunityIds: ["2001", "2002", "2003", "2004"],
    messages,
    files,
    likes: new Set(),
    nextId: 4000,
  };
}

function page<T extends { id: string }>(items: T[], opts: PageOptions, def = 10): { items: T[]; has_more: boolean; next_older_than?: string } {
  const limit = Math.min(Math.max(opts.limit ?? def, 1), 20);
  const start = opts.older_than ? items.findIndex((m) => m.id === opts.older_than) + 1 : 0;
  const slice = items.slice(start, start + limit);
  const hasMore = start + limit < items.length;
  return { items: slice, has_more: hasMore, next_older_than: hasMore ? slice[slice.length - 1]?.id : undefined };
}

/** In-memory Viva Engage used for local development and tests (MOCK_MODE=true). */
export class MockEngageClient implements EngageClient {
  constructor(private readonly state: MockState = createState()) {}

  static fresh(): MockEngageClient {
    return new MockEngageClient(createState());
  }

  private newestFirst(list: EngageMessage[]): EngageMessage[] {
    return [...list].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  }

  /** In the sample data every direct message involves the signed-in user, so all messages are visible. */
  private visible(): EngageMessage[] {
    return this.state.messages;
  }

  private replyCount(threadId: string): number {
    return this.state.messages.filter((m) => m.thread_id === threadId && m.id !== threadId).length;
  }

  private withStats(m: EngageMessage): EngageMessage {
    return m.id === m.thread_id ? { ...m, reply_count: this.replyCount(m.id) } : { ...m };
  }

  private summary(starter: EngageMessage) {
    const replies = this.state.messages.filter((m) => m.thread_id === starter.id);
    const last = this.newestFirst(replies)[0];
    return {
      id: starter.id,
      web_url: starter.web_url,
      community: starter.community,
      starter: this.withStats(starter),
      reply_count: this.replyCount(starter.id),
      last_activity_at: last?.created_at,
    };
  }

  async search(query: string, opts: { types?: SearchType[]; page?: number; page_size?: number }): Promise<SearchResult> {
    const q = query.toLowerCase();
    const want = new Set<SearchType>(opts.types?.length ? opts.types : ["messages", "threads", "users", "communities", "topics"]);
    const size = Math.min(Math.max(opts.page_size ?? 10, 1), 20);
    const pageNo = Math.max(opts.page ?? 1, 1);
    const slice = <T>(arr: T[]) => arr.slice((pageNo - 1) * size, pageNo * size);
    const msgs = this.newestFirst(this.visible().filter((m) => `${m.title ?? ""} ${m.body}`.toLowerCase().includes(q)));
    const users = this.state.users.filter((u) => `${u.name} ${u.email} ${u.job_title} ${u.department}`.toLowerCase().includes(q));
    const comms = this.state.communities.filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(q));
    return {
      query,
      page: pageNo,
      messages: want.has("messages") ? slice(msgs).map((m) => this.withStats(m)) : [],
      threads: want.has("threads") ? slice(msgs.filter((m) => m.id === m.thread_id)).map((m) => this.withStats(m)) : [],
      users: want.has("users") ? slice(users).map((u) => ({ id: u.id, name: u.name, email: u.email, job_title: u.job_title, url: u.web_url })) : [],
      communities: want.has("communities") ? slice(comms) : [],
      topics: want.has("topics") && "roadmap".includes(q) ? [{ id: "7001", name: "roadmap" }] : [],
      counts: { messages: msgs.length, users: users.length, groups: comms.length },
    };
  }

  async getHomeFeed(opts: PageOptions): Promise<FeedPage> {
    const mine = new Set(this.state.myCommunityIds);
    const starters = this.newestFirst(this.state.messages.filter((m) => m.id === m.thread_id && m.community && mine.has(m.community.id)));
    const p = page(starters, opts);
    return { messages: p.items.map((m) => this.withStats(m)), has_more: p.has_more, next_older_than: p.next_older_than };
  }

  async getInboxPosts(filter: "all" | "direct_messages", opts: PageOptions): Promise<FeedPage> {
    const me = this.state.me;
    const myThreads = new Set(this.state.messages.filter((m) => m.sender?.id === me).map((m) => m.thread_id));
    const list = this.newestFirst(
      this.state.messages.filter((m) =>
        m.sender?.id !== me &&
        (filter === "direct_messages" ? m.is_direct_message : m.is_direct_message || myThreads.has(m.thread_id)),
      ),
    );
    const p = page(list, opts);
    return { messages: p.items, has_more: p.has_more, next_older_than: p.next_older_than };
  }

  async getConversation(threadId: string, opts: PageOptions): Promise<EngageThread> {
    const starter = this.state.messages.find((m) => m.id === threadId);
    if (!starter) throw new EngageError(`Thread ${threadId} was not found.`, 404, "not_found");
    const all = this.newestFirst(this.state.messages.filter((m) => m.thread_id === threadId));
    const p = page(all, opts, 20);
    const summary = this.summary(starter);
    return {
      id: threadId,
      web_url: starter.web_url,
      community: starter.community,
      starter: summary.starter,
      reply_count: summary.reply_count,
      last_reply_at: summary.last_activity_at,
      messages: [...p.items].reverse(),
      has_more: p.has_more,
      next_older_than: p.next_older_than,
    };
  }

  async getCommunities(scope: "mine" | "company_wide", opts: { limit?: number; user_id?: string }) {
    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const ids = scope === "mine" && (!opts.user_id || opts.user_id === this.state.me) ? new Set(this.state.myCommunityIds) : undefined;
    const list = this.state.communities.filter((c) => (scope === "company_wide" ? c.privacy === "public" || this.state.myCommunityIds.includes(c.id) : ids ? ids.has(c.id) : c.id === "2001"));
    return { communities: list.slice(0, limit) };
  }

  async getCommunityPosts(communityId: string, opts: PageOptions & { unanswered_only?: boolean }): Promise<ThreadSummaryPage> {
    const id = toYammerGroupId(communityId);
    const c = this.state.communities.find((x) => x.id === id);
    if (!c) throw new EngageError(`Community ${communityId} was not found.`, 404, "not_found");
    if (c.privacy === "private" && !this.state.myCommunityIds.includes(id)) {
      throw new EngageError("You don't have permission to access this Viva Engage resource.", 403, "forbidden");
    }
    let starters = this.newestFirst(this.state.messages.filter((m) => m.id === m.thread_id && m.community?.id === id));
    if (opts.unanswered_only) starters = starters.filter((m) => this.replyCount(m.id) === 0);
    const p = page(starters, opts);
    return {
      threads: p.items.map((m) => this.summary(m)),
      has_more: p.has_more,
      next_older_than: p.next_older_than,
      notes: opts.unanswered_only ? ["unanswered_only is applied to this page of results (threads with zero replies)."] : undefined,
    };
  }

  async getUserProfile(opts: { user_id?: string; email?: string }): Promise<EngageUser> {
    const u = opts.email
      ? this.state.users.find((x) => x.email?.toLowerCase() === opts.email!.toLowerCase())
      : this.state.users.find((x) => x.id === (opts.user_id ?? this.state.me));
    if (!u) throw new EngageError("User was not found.", 404, "not_found");
    return { ...u };
  }

  async getUserPosts(opts: PageOptions & { user_id?: string }): Promise<FeedPage> {
    const uid = opts.user_id ?? this.state.me;
    const list = this.newestFirst(this.state.messages.filter((m) => m.sender?.id === uid && (!m.is_direct_message || uid === this.state.me)));
    const p = page(list, opts);
    return { messages: p.items.map((m) => this.withStats(m)), has_more: p.has_more, next_older_than: p.next_older_than };
  }

  async getUserParticipatedThreads(opts: PageOptions): Promise<ThreadSummaryPage> {
    const mine = this.newestFirst(this.state.messages.filter((m) => m.sender?.id === this.state.me));
    const seen = new Map<string, ThreadSummaryPage["threads"][number]>();
    for (const m of mine) {
      if (seen.has(m.thread_id)) continue;
      const starter = this.state.messages.find((x) => x.id === m.thread_id)!;
      seen.set(m.thread_id, { ...this.summary(starter), latest_own_message: m });
    }
    const p = page([...seen.values()], opts);
    return {
      threads: p.items,
      has_more: p.has_more,
      next_older_than: p.next_older_than,
      notes: ["Derived from your own sent messages; threads you only read or liked are not included."],
    };
  }

  async downloadAttachment(opts: { thread_id: string; attachment_id: string; offset: number; chunk_size: number }): Promise<DownloadChunk> {
    const att = this.state.messages
      .filter((m) => m.thread_id === opts.thread_id)
      .flatMap((m) => m.attachments ?? [])
      .find((a) => a.id === opts.attachment_id);
    if (!att) throw new EngageError(`Attachment ${opts.attachment_id} was not found in thread ${opts.thread_id}.`, 404, "not_found");
    const data = this.state.files.get(att.id);
    if (!data) return { attachment: att, offset: opts.offset, bytes: 0, has_more: false, notes: ["No downloadable content."] };
    const slice = data.subarray(opts.offset, opts.offset + opts.chunk_size);
    const end = opts.offset + slice.length;
    return {
      attachment: att,
      offset: opts.offset,
      bytes: slice.length,
      total_size: data.length,
      has_more: end < data.length,
      next_offset: end < data.length ? end : undefined,
      content_base64: slice.toString("base64"),
    };
  }

  private newMessage(partial: Omit<EngageMessage, "id" | "thread_id" | "sender" | "created_at"> & { thread_id?: string }): EngageMessage {
    const id = String(this.state.nextId++);
    const me = this.state.users.find((u) => u.id === this.state.me)!;
    const m: EngageMessage = {
      ...partial,
      id,
      thread_id: partial.thread_id ?? id,
      sender: { id: me.id, name: me.name, email: me.email, job_title: me.job_title, url: me.web_url },
      created_at: new Date().toISOString(),
      like_count: 0,
    };
    m.web_url = `${BASE}/threads/${m.thread_id}`;
    this.state.messages.push(m);
    return m;
  }

  private resolveAttachments(ids?: string[], linkUrl?: string): EngageAttachment[] | undefined {
    const out: EngageAttachment[] = [];
    for (const raw of ids ?? []) {
      if (raw.startsWith("link:")) {
        out.push({ id: raw, type: "link", web_url: raw.slice(5) });
        continue;
      }
      const id = raw.replace(/^uploaded_file:/, "");
      const data = this.state.files.get(id);
      if (!data) throw new EngageError(`Attachment ${raw} was not found. Upload it first with upload_attachment.`, 400, "invalid_input");
      out.push({ id, type: "file", name: `upload-${id}`, size: data.length, download_url: `mock://files/${id}` });
    }
    if (linkUrl) out.push({ id: `link:${linkUrl}`, type: "link", web_url: linkUrl });
    return out.length ? out : undefined;
  }

  async createConversation(input: CreateConversationInput): Promise<PostResult> {
    let community: EngageMessage["community"];
    if (!input.direct_to_user_ids?.length) {
      const id = toYammerGroupId(input.community_id ?? "2001");
      const c = this.state.communities.find((x) => x.id === id);
      if (!c) throw new EngageError(`Community ${input.community_id} was not found.`, 404, "not_found");
      community = { id: c.id, name: c.name };
    }
    const m = this.newMessage({
      message_type: input.conversation_type === "announcement" ? "announcement" : "update",
      title: input.title,
      body: input.body,
      community,
      is_direct_message: input.direct_to_user_ids?.length ? true : undefined,
      attachments: this.resolveAttachments(input.attachment_ids, input.link_url),
    });
    return { message: { ...m } };
  }

  async replyInThread(input: ReplyInput): Promise<PostResult> {
    const parent = this.state.messages.find((m) => m.id === input.replied_to_id);
    if (!parent) throw new EngageError(`Message ${input.replied_to_id} was not found.`, 404, "not_found");
    const m = this.newMessage({
      thread_id: parent.thread_id,
      replied_to_id: parent.id,
      message_type: "update",
      body: input.body,
      community: parent.community,
      is_direct_message: parent.is_direct_message,
      attachments: this.resolveAttachments(input.attachment_ids, input.link_url),
    });
    return { message: { ...m } };
  }

  async uploadAttachment(input: UploadInput): Promise<UploadResult> {
    const bytes = Buffer.from(input.file_base64, "base64");
    if (bytes.length === 0) throw new EngageError("The file is empty.", 400, "invalid_input");
    if (bytes.length > 4 * 1024 * 1024) throw new EngageError("Viva Engage only accepts uploads up to 4 MB.", 413, "too_large");
    if (input.target === "community" && !input.community_id) {
      throw new EngageError("community_id is required when target is 'community'.", 400, "invalid_input");
    }
    const id = String(this.state.nextId++);
    this.state.files.set(id, bytes);
    return { attachment_id: `uploaded_file:${id}`, kind: "uploaded_file", name: input.file_name };
  }

  async setLike(messageId: string, like: boolean) {
    const m = this.state.messages.find((x) => x.id === messageId);
    if (!m) throw new EngageError(`Message ${messageId} was not found.`, 404, "not_found");
    const had = this.state.likes.has(messageId);
    if (like && !had) {
      this.state.likes.add(messageId);
      m.like_count = (m.like_count ?? 0) + 1;
    } else if (!like && had) {
      this.state.likes.delete(messageId);
      m.like_count = Math.max(0, (m.like_count ?? 1) - 1);
    }
    return { message_id: messageId, liked: like };
  }
}
