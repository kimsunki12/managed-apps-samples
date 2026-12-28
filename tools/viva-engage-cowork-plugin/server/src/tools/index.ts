import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EngageClient, EngageError } from "../engage/client.js";
import { FORMATTING_GUIDELINES } from "./formatting.js";

export interface ToolOptions {
  enableWriteTools: boolean;
}

const MB = 1024 * 1024;

const limit = z.number().int().min(1).max(20).optional().describe("Maximum number of items to return (1-20, default 10).");
const olderThan = z
  .string()
  .optional()
  .describe("Pagination cursor. Pass the `next_older_than` value from a previous response to get older items.");

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function wrap<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      const out = await fn(args);
      return (out as CallToolResult)?.content ? (out as CallToolResult) : ok(out);
    } catch (err) {
      if (err instanceof EngageError) return fail(err.message);
      return fail(`Unexpected error: ${(err as Error)?.message ?? String(err)}`);
    }
  };
}

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;

export const UNSUPPORTED_CONVERSATION_TYPES = [
  "storyline_post",
  "question",
  "article",
  "poll",
  "praise",
  "scheduled",
  "draft",
  "share",
] as const;

export const READ_TOOL_NAMES = [
  "search",
  "get_home_feed",
  "get_inbox_posts",
  "get_conversation_by_id",
  "get_communities",
  "get_community_posts",
  "get_user_profile",
  "get_user_posts",
  "get_user_participated_threads",
  "get_message_body_formatting_guidelines",
  "download_attachment",
] as const;

export const WRITE_TOOL_NAMES = ["create_conversation", "reply_in_thread", "upload_attachment", "add_message_reaction"] as const;

export function registerTools(server: McpServer, client: EngageClient, opts: ToolOptions): void {
  // ---------------- Read tools ----------------

  server.registerTool(
    "search",
    {
      title: "Search Viva Engage",
      description:
        "Search Viva Engage for conversations (messages and threads), people, communities, and topics visible to the signed-in user. Use for questions like 'find posts about X', 'who talks about Y', or 'which community covers Z'.",
      inputSchema: {
        query: z.string().min(1).describe("Search keywords."),
        types: z
          .array(z.enum(["messages", "threads", "users", "communities", "topics"]))
          .optional()
          .describe("Result types to include. Defaults to all."),
        page: z.number().int().min(1).optional().describe("1-based results page (default 1)."),
        page_size: z.number().int().min(1).max(20).optional().describe("Results per type per page (1-20, default 10)."),
      },
      annotations: { title: "Search Viva Engage", ...READ },
    },
    wrap(async (a) => client.search(a.query, { types: a.types, page: a.page, page_size: a.page_size })),
  );

  server.registerTool(
    "get_home_feed",
    {
      title: "Get home feed",
      description:
        "Get recent conversations from the signed-in user's Viva Engage feed (communities and people they follow). Returns thread starter messages, newest first.",
      inputSchema: { limit, older_than: olderThan },
      annotations: { title: "Get Home Feed", ...READ },
    },
    wrap(async (a) => client.getHomeFeed({ limit: a.limit, older_than: a.older_than })),
  );

  server.registerTool(
    "get_inbox_posts",
    {
      title: "Get inbox posts",
      description:
        "Get posts from the signed-in user's Viva Engage inbox. filter='all' returns messages sent to the user (mentions, replies, direct messages); filter='direct_messages' returns private messages only. filter='unread' is not available through the public API.",
      inputSchema: {
        filter: z.enum(["all", "direct_messages", "unread"]).optional().describe("Inbox filter (default 'all')."),
        limit,
        older_than: olderThan,
      },
      annotations: { title: "Get Inbox Posts", ...READ },
    },
    wrap(async (a) => {
      if (a.filter === "unread") {
        return fail(
          "The 'unread' inbox filter is not available through the public Viva Engage API. Use filter='all' or 'direct_messages' instead.",
        );
      }
      return client.getInboxPosts(a.filter ?? "all", { limit: a.limit, older_than: a.older_than });
    }),
  );

  server.registerTool(
    "get_conversation_by_id",
    {
      title: "Get conversation",
      description:
        "Get a Viva Engage conversation (thread) by its thread ID: the starter post and replies in chronological order, including reply targets (replied_to_id) and attachments.",
      inputSchema: {
        thread_id: z.string().min(1).describe("Thread ID (the ID of the conversation's first message)."),
        limit: z.number().int().min(1).max(20).optional().describe("Maximum messages to return (1-20, default 20)."),
        older_than: olderThan,
      },
      annotations: { title: "Get Conversation", ...READ },
    },
    wrap(async (a) => client.getConversation(a.thread_id, { limit: a.limit, older_than: a.older_than })),
  );

  server.registerTool(
    "get_communities",
    {
      title: "Get communities",
      description:
        "List Viva Engage communities. scope='mine' returns communities the user belongs to; scope='company_wide' lists communities across the network. Each community includes its privacy setting. scope='favorites' and sensitivity labels are not available through the public API.",
      inputSchema: {
        scope: z.enum(["mine", "favorites", "company_wide"]).optional().describe("Which communities to list (default 'mine')."),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum communities to return (1-100, default 25)."),
        user_id: z.string().optional().describe("For scope='mine': list another user's communities instead of your own."),
      },
      annotations: { title: "Get Communities", ...READ },
    },
    wrap(async (a) => {
      if (a.scope === "favorites") {
        return fail("Favorite communities are not available through the public Viva Engage API. Use scope='mine' instead.");
      }
      const res = await client.getCommunities(a.scope ?? "mine", { limit: a.limit, user_id: a.user_id });
      return {
        ...res,
        notes: [...(res.notes ?? []), "Sensitivity labels are not exposed by the public Viva Engage API."],
      };
    }),
  );

  server.registerTool(
    "get_community_posts",
    {
      title: "Get community posts",
      description:
        "Get recent conversations in a Viva Engage community, newest first, with reply counts. Set unanswered_only=true to return only conversations with no replies (useful for finding open questions).",
      inputSchema: {
        community_id: z.string().min(1).describe("Community (group) ID, as returned by get_communities or search."),
        unanswered_only: z.boolean().optional().describe("Only return conversations with zero replies."),
        limit,
        older_than: olderThan,
      },
      annotations: { title: "Get Community Posts", ...READ },
    },
    wrap(async (a) =>
      client.getCommunityPosts(a.community_id, { limit: a.limit, older_than: a.older_than, unanswered_only: a.unanswered_only }),
    ),
  );

  server.registerTool(
    "get_user_profile",
    {
      title: "Get user profile",
      description:
        "Get a Viva Engage user's profile (name, email, job title, department, location). Provide user_id or email; omit both for the signed-in user.",
      inputSchema: {
        user_id: z.string().optional().describe("Viva Engage user ID."),
        email: z.string().email().optional().describe("User email address."),
      },
      annotations: { title: "Get User Profile", ...READ },
    },
    wrap(async (a) => client.getUserProfile({ user_id: a.user_id, email: a.email })),
  );

  server.registerTool(
    "get_user_posts",
    {
      title: "Get user posts",
      description:
        "Get messages posted by a Viva Engage user, newest first. Omit user_id for the signed-in user's own posts.",
      inputSchema: {
        user_id: z.string().optional().describe("Viva Engage user ID. Defaults to the signed-in user."),
        limit,
        older_than: olderThan,
      },
      annotations: { title: "Get User Posts", ...READ },
    },
    wrap(async (a) => client.getUserPosts({ user_id: a.user_id, limit: a.limit, older_than: a.older_than })),
  );

  server.registerTool(
    "get_user_participated_threads",
    {
      title: "Get participated threads",
      description:
        "Get conversations the signed-in user has posted or replied in, most recent first, with the user's latest message in each.",
      inputSchema: { limit, older_than: olderThan },
      annotations: { title: "Get Participated Threads", ...READ },
    },
    wrap(async (a) => client.getUserParticipatedThreads({ limit: a.limit, older_than: a.older_than })),
  );

  server.registerTool(
    "get_message_body_formatting_guidelines",
    {
      title: "Get message formatting guidelines",
      description:
        "Get guidelines for formatting Viva Engage message bodies (plain text vs. rich text, links, mentions, length). Call this before composing a post or reply.",
      inputSchema: {},
      annotations: { title: "Get Formatting Guidelines", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    wrap(async () => ({ content: [{ type: "text", text: FORMATTING_GUIDELINES }] }) as CallToolResult),
  );

  server.registerTool(
    "download_attachment",
    {
      title: "Download attachment",
      description:
        "Download a file attached to a Viva Engage message in chunks (base64). Default chunk 1 MB, max 4 MB. Repeat with next_offset while has_more is true. Files stored in SharePoint may not be downloadable; web_url is returned instead.",
      inputSchema: {
        thread_id: z.string().min(1).describe("Thread ID containing the message with the attachment."),
        attachment_id: z.string().min(1).describe("Attachment ID from the message's attachments list."),
        offset: z.number().int().min(0).optional().describe("Byte offset to start from (default 0)."),
        chunk_size: z.number().int().min(1).max(4 * MB).optional().describe("Chunk size in bytes (default 1048576, max 4194304)."),
      },
      annotations: { title: "Download Attachment", ...READ },
    },
    wrap(async (a) =>
      client.downloadAttachment({
        thread_id: a.thread_id,
        attachment_id: a.attachment_id,
        offset: a.offset ?? 0,
        chunk_size: a.chunk_size ?? MB,
      }),
    ),
  );

  if (!opts.enableWriteTools) return;

  // ---------------- Write tools (ENABLE_WRITE_TOOLS=true) ----------------

  server.registerTool(
    "create_conversation",
    {
      title: "Create conversation",
      description:
        "Publish a new Viva Engage conversation AS THE SIGNED-IN USER. Visible to other people immediately. Supported conversation_type values: 'community_post' (post in a community, or All Company if community_id is omitted, or a private message if direct_to_user_ids is set) and 'announcement' (requires title; body may be HTML). Other dogfood types (storyline_post, question, article, poll, praise, scheduled, draft, share) are not available through the public API. Confirm the content and destination with the user before calling. Call get_message_body_formatting_guidelines first.",
      inputSchema: {
        conversation_type: z
          .enum(["community_post", "announcement", ...UNSUPPORTED_CONVERSATION_TYPES])
          .describe("Type of conversation to create."),
        body: z.string().min(1).describe("Message body. Plain text, or HTML when conversation_type='announcement' or is_rich_text=true."),
        title: z.string().optional().describe("Title (required for announcements)."),
        community_id: z.string().optional().describe("Target community ID. Omit to post to All Company."),
        direct_to_user_ids: z.array(z.string()).optional().describe("Send as a private message to these user IDs instead of a community."),
        attachment_ids: z
          .array(z.string())
          .optional()
          .describe("Attachment IDs returned by upload_attachment (e.g. 'uploaded_file:123' or 'link:https://...')."),
        link_url: z.string().url().optional().describe("URL to attach as a link preview."),
        is_rich_text: z.boolean().optional().describe("Treat body as HTML (always true for announcements)."),
      },
      annotations: { title: "Post to Viva Engage", ...WRITE },
    },
    wrap(async (a) => {
      if ((UNSUPPORTED_CONVERSATION_TYPES as readonly string[]).includes(a.conversation_type)) {
        return fail(
          `conversation_type '${a.conversation_type}' is not available through the public Viva Engage API. Supported: 'community_post', 'announcement'.`,
        );
      }
      if (a.conversation_type === "announcement" && !a.title) return fail("title is required for announcements.");
      if (a.conversation_type === "announcement" && a.direct_to_user_ids?.length) {
        return fail("Announcements must be posted to a community, not as a private message.");
      }
      return client.createConversation({
        conversation_type: a.conversation_type === "announcement" ? "announcement" : "discussion",
        body: a.body,
        title: a.title,
        community_id: a.community_id,
        direct_to_user_ids: a.direct_to_user_ids,
        attachment_ids: a.attachment_ids,
        link_url: a.link_url,
        is_rich_text: a.is_rich_text,
      });
    }),
  );

  server.registerTool(
    "reply_in_thread",
    {
      title: "Reply in thread",
      description:
        "Post a reply in a Viva Engage conversation AS THE SIGNED-IN USER. Set replied_to_id to the thread starter to reply to the conversation, or to a specific reply's message ID for a nested reply. Supports attachments from upload_attachment and link previews. Confirm the text with the user before calling.",
      inputSchema: {
        replied_to_id: z.string().min(1).describe("ID of the message being replied to (thread starter or a reply)."),
        thread_id: z.string().optional().describe("Thread ID (informational; inferred from replied_to_id)."),
        body: z.string().min(1).describe("Reply text."),
        attachment_ids: z.array(z.string()).optional().describe("Attachment IDs returned by upload_attachment."),
        link_url: z.string().url().optional().describe("URL to attach as a link preview."),
        is_rich_text: z.boolean().optional().describe("Treat body as HTML."),
      },
      annotations: { title: "Reply on Viva Engage", ...WRITE },
    },
    wrap(async (a) =>
      client.replyInThread({
        replied_to_id: a.replied_to_id,
        thread_id: a.thread_id,
        body: a.body,
        attachment_ids: a.attachment_ids,
        link_url: a.link_url,
        is_rich_text: a.is_rich_text,
      }),
    ),
  );

  server.registerTool(
    "upload_attachment",
    {
      title: "Upload attachment",
      description:
        "Upload a file (max 4 MB) to Viva Engage AS THE SIGNED-IN USER, or register a URL as a link preview, and return an attachment_id to pass to create_conversation or reply_in_thread. Provide either `file` (with file_name) or `url`.",
      inputSchema: {
        file: z
          .string()
          .optional()
          .meta({ contentEncoding: "base64" })
          .describe("The file to upload from the user's workspace (max 4 MB)."),
        file_name: z.string().optional().describe("File name including extension (required with `file`)."),
        url: z.string().url().optional().describe("A web URL to attach as a link preview instead of a file."),
        target: z
          .enum(["community", "all_company", "direct_message"])
          .optional()
          .describe("Where the file will be posted (default 'community' if community_id is set, else 'all_company')."),
        community_id: z.string().optional().describe("Community ID the file will be posted to (required when target='community')."),
      },
      annotations: { title: "Upload to Viva Engage", ...WRITE },
    },
    wrap(async (a) => {
      if (a.url && a.file) return fail("Provide either `file` or `url`, not both.");
      if (a.url) return { attachment_id: `link:${a.url}`, kind: "link", url: a.url };
      if (!a.file || !a.file_name) return fail("Provide `file` with `file_name`, or `url`.");
      return client.uploadAttachment({
        file_base64: a.file,
        file_name: a.file_name,
        community_id: a.community_id,
        target: a.target ?? (a.community_id ? "community" : "all_company"),
      });
    }),
  );

  server.registerTool(
    "add_message_reaction",
    {
      title: "Add message reaction",
      description:
        "React to a Viva Engage message AS THE SIGNED-IN USER. Only 'like' is available through the public API. Set remove=true to undo the like.",
      inputSchema: {
        message_id: z.string().min(1).describe("ID of the message to react to."),
        reaction: z
          .enum(["like", "love", "celebrate", "thank", "laugh", "sad", "support"])
          .optional()
          .describe("Reaction type (default 'like'). Only 'like' is supported."),
        remove: z.boolean().optional().describe("Remove the reaction instead of adding it."),
      },
      annotations: { title: "React on Viva Engage", ...WRITE },
    },
    wrap(async (a) => {
      if (a.reaction && a.reaction !== "like") {
        return fail(`Reaction '${a.reaction}' is not available through the public Viva Engage API. Only 'like' is supported.`);
      }
      return client.setLike(a.message_id, !a.remove);
    }),
  );
}
