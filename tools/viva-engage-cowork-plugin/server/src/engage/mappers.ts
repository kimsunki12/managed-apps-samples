/* Mapping helpers from raw Viva Engage (Yammer REST v1) JSON into normalized shapes. */
import type {
  EngageAttachment,
  EngageCommunity,
  EngageMessage,
  EngageUser,
  EngageUserRef,
} from "./types.js";

type Json = Record<string, any>;

export class References {
  private readonly byKey = new Map<string, Json>();

  constructor(refs: unknown) {
    if (Array.isArray(refs)) {
      for (const r of refs) {
        if (r && r.type && r.id !== undefined) this.byKey.set(`${r.type}:${r.id}`, r);
      }
    }
  }

  get(type: string, id: unknown): Json | undefined {
    if (id === undefined || id === null) return undefined;
    return this.byKey.get(`${type}:${id}`);
  }
}

export function toIso(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const t = Date.parse(value);
  return Number.isNaN(t) ? value : new Date(t).toISOString();
}

export function str(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : String(v);
}

export function mapUserRef(u: Json | undefined, fallbackId?: unknown): EngageUserRef | undefined {
  if (!u) return fallbackId !== undefined && fallbackId !== null ? { id: String(fallbackId) } : undefined;
  return {
    id: String(u.id),
    name: u.full_name ?? u.name,
    email: u.email ?? u.contact?.email_addresses?.[0]?.address,
    job_title: u.job_title || undefined,
    url: u.web_url,
  };
}

export function mapAttachment(a: Json): EngageAttachment {
  return {
    id: String(a.id),
    type: String(a.type ?? a.attachment_type ?? "file"),
    name: a.full_name ?? a.name ?? a.original_name,
    content_type: a.content_type,
    size: typeof a.size === "number" ? a.size : undefined,
    web_url: a.web_url,
    download_url: a.download_url,
  };
}

export function mapMessage(m: Json, refs: References): EngageMessage {
  const sender = refs.get("user", m.sender_id);
  const group = refs.get("group", m.group_id);
  const thread = refs.get("thread", m.thread_id);
  return {
    id: String(m.id),
    thread_id: String(m.thread_id ?? m.id),
    replied_to_id: str(m.replied_to_id),
    message_type: m.message_type,
    title: m.title || undefined,
    body: m.body?.plain ?? m.body?.parsed ?? (typeof m.body === "string" ? m.body : ""),
    sender: mapUserRef(sender, m.sender_id),
    community:
      m.group_id !== undefined && m.group_id !== null
        ? { id: String(m.group_id), name: group?.full_name ?? group?.name }
        : undefined,
    created_at: toIso(m.created_at),
    web_url: m.web_url ?? thread?.web_url,
    like_count: m.liked_by?.count,
    reply_count:
      String(m.thread_id) === String(m.id) && thread?.stats?.updates !== undefined
        ? Math.max(0, Number(thread.stats.updates) - 1)
        : undefined,
    attachments: Array.isArray(m.attachments) && m.attachments.length ? m.attachments.map(mapAttachment) : undefined,
    is_direct_message: m.direct_message === true ? true : undefined,
  };
}

export function mapMessages(payload: Json): EngageMessage[] {
  const refs = new References(payload?.references);
  const list: Json[] = Array.isArray(payload?.messages) ? payload.messages : [];
  return list.map((m) => mapMessage(m, refs));
}

export function mapUser(u: Json): EngageUser {
  return {
    id: String(u.id),
    name: u.full_name ?? u.name,
    email: u.email ?? u.contact?.email_addresses?.[0]?.address,
    job_title: u.job_title || undefined,
    department: u.department || undefined,
    location: u.location || undefined,
    about: u.summary || u.about || undefined,
    web_url: u.web_url,
    network_id: str(u.network_id),
    network_name: u.network_name,
  };
}

export function mapYammerGroup(g: Json): EngageCommunity {
  return {
    id: String(g.id),
    name: g.full_name ?? g.name,
    description: g.description || undefined,
    privacy: g.privacy,
    member_count: g.stats?.members,
    web_url: g.web_url,
    source: "yammer",
  };
}

/**
 * Graph community IDs are base64-encoded JSON like {"_type":"Group","id":"123"} where the inner id
 * is the Viva Engage (Yammer) group ID. Returns the Yammer ID when decodable, otherwise the input.
 */
export function toYammerGroupId(id: string): string {
  if (/^\d+$/.test(id)) return id;
  try {
    const decoded = JSON.parse(Buffer.from(id, "base64").toString("utf8"));
    if (decoded && decoded._type === "Group" && decoded.id !== undefined) return String(decoded.id);
  } catch {
    /* not a Graph community id */
  }
  return id;
}

export function mapGraphCommunity(c: Json): EngageCommunity {
  return {
    id: toYammerGroupId(String(c.id)),
    graph_id: String(c.id),
    m365_group_id: c.groupId || undefined,
    name: c.displayName,
    description: c.description || undefined,
    privacy: c.privacy,
    source: "graph",
  };
}
