export interface EngageUserRef {
  id: string;
  name?: string;
  email?: string;
  job_title?: string;
  url?: string;
}

export interface EngageAttachment {
  id: string;
  type: string;
  name?: string;
  content_type?: string;
  size?: number;
  web_url?: string;
  download_url?: string;
}

export interface EngageMessage {
  id: string;
  thread_id: string;
  replied_to_id?: string;
  message_type?: string;
  title?: string;
  body: string;
  sender?: EngageUserRef;
  community?: { id: string; name?: string };
  created_at?: string;
  web_url?: string;
  like_count?: number;
  reply_count?: number;
  attachments?: EngageAttachment[];
  is_direct_message?: boolean;
}

export interface EngageThread {
  id: string;
  web_url?: string;
  community?: { id: string; name?: string };
  starter?: EngageMessage;
  reply_count?: number;
  last_reply_at?: string;
  messages: EngageMessage[];
  has_more?: boolean;
  next_older_than?: string;
}

export interface EngageCommunity {
  id: string;
  name: string;
  description?: string;
  privacy?: string;
  member_count?: number;
  web_url?: string;
  graph_id?: string;
  m365_group_id?: string;
  source: "yammer" | "graph";
}

export interface EngageUser {
  id: string;
  name: string;
  email?: string;
  job_title?: string;
  department?: string;
  location?: string;
  about?: string;
  web_url?: string;
  network_id?: string;
  network_name?: string;
}

export interface FeedPage {
  messages: EngageMessage[];
  has_more: boolean;
  /** Pass as `older_than` to fetch the next page. */
  next_older_than?: string;
  notes?: string[];
}

export interface ThreadSummaryPage {
  threads: Array<{
    id: string;
    web_url?: string;
    community?: { id: string; name?: string };
    starter?: EngageMessage;
    reply_count?: number;
    last_activity_at?: string;
    /** For participated-thread listings: the signed-in user's most recent message in the thread. */
    latest_own_message?: EngageMessage;
  }>;
  has_more: boolean;
  next_older_than?: string;
  notes?: string[];
}

export interface SearchResult {
  query: string;
  page: number;
  messages: EngageMessage[];
  threads: EngageMessage[];
  users: EngageUserRef[];
  communities: EngageCommunity[];
  topics: Array<{ id: string; name: string }>;
  counts?: Record<string, number>;
}

export interface DownloadChunk {
  attachment: EngageAttachment;
  offset: number;
  bytes: number;
  total_size?: number;
  has_more: boolean;
  next_offset?: number;
  content_base64?: string;
  notes?: string[];
}

export interface UploadResult {
  attachment_id: string;
  kind: "uploaded_file" | "link";
  name?: string;
  url?: string;
}

export interface PostResult {
  message: EngageMessage;
}

export type SearchType = "messages" | "threads" | "users" | "communities" | "topics";

export interface PageOptions {
  limit?: number;
  older_than?: string;
}

export interface CreateConversationInput {
  conversation_type: "discussion" | "announcement";
  body: string;
  title?: string;
  community_id?: string;
  direct_to_user_ids?: string[];
  attachment_ids?: string[];
  link_url?: string;
  is_rich_text?: boolean;
}

export interface ReplyInput {
  thread_id?: string;
  replied_to_id: string;
  body: string;
  attachment_ids?: string[];
  link_url?: string;
  is_rich_text?: boolean;
}

export interface UploadInput {
  file_name: string;
  file_base64: string;
  community_id?: string;
  target: "community" | "all_company" | "direct_message";
}
