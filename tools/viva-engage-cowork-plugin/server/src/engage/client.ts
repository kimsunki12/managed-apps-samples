import type {
  CreateConversationInput,
  DownloadChunk,
  EngageCommunity,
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

/**
 * Abstraction over Viva Engage. One instance is bound to a single signed-in user.
 * Implemented by RestEngageClient (Yammer REST v1 + Graph) and MockEngageClient.
 */
export interface EngageClient {
  search(query: string, opts: { types?: SearchType[]; page?: number; page_size?: number }): Promise<SearchResult>;
  getHomeFeed(opts: PageOptions): Promise<FeedPage>;
  getInboxPosts(filter: "all" | "direct_messages", opts: PageOptions): Promise<FeedPage>;
  getConversation(threadId: string, opts: PageOptions): Promise<EngageThread>;
  getCommunities(scope: "mine" | "company_wide", opts: { limit?: number; user_id?: string }): Promise<{
    communities: EngageCommunity[];
    notes?: string[];
  }>;
  getCommunityPosts(communityId: string, opts: PageOptions & { unanswered_only?: boolean }): Promise<ThreadSummaryPage>;
  getUserProfile(opts: { user_id?: string; email?: string }): Promise<EngageUser>;
  getUserPosts(opts: PageOptions & { user_id?: string }): Promise<FeedPage>;
  getUserParticipatedThreads(opts: PageOptions): Promise<ThreadSummaryPage>;
  downloadAttachment(opts: {
    thread_id: string;
    attachment_id: string;
    offset: number;
    chunk_size: number;
  }): Promise<DownloadChunk>;

  createConversation(input: CreateConversationInput): Promise<PostResult>;
  replyInThread(input: ReplyInput): Promise<PostResult>;
  uploadAttachment(input: UploadInput): Promise<UploadResult>;
  setLike(messageId: string, like: boolean): Promise<{ message_id: string; liked: boolean }>;
}

export class EngageError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "EngageError";
  }
}
