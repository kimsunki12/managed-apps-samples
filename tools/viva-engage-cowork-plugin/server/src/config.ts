export interface AppConfig {
  port: number;
  host: string;
  /** Use in-memory sample data instead of calling Viva Engage. No auth required. */
  mockMode: boolean;
  /** Register write tools (create_conversation, reply_in_thread, upload_attachment, add_message_reaction). */
  enableWriteTools: boolean;
  /** Public base URL of this server (used in OAuth protected resource metadata). */
  publicBaseUrl?: string;
  auth: {
    /** Entra app (client) ID of this MCP server's app registration. */
    clientId: string;
    clientSecret: string;
    /** Accepted token audiences. Defaults to `api://{clientId}` and `{clientId}`. */
    audiences: string[];
    /** Delegated scope that callers must hold (scp claim). */
    requiredScope: string;
    /** Optional allow-list of tenant IDs. Empty = any tenant (multi-tenant app). */
    allowedTenantIds: string[];
    /** Authority host, e.g. https://login.microsoftonline.com */
    authorityHost: string;
  };
  engage: {
    yammerBaseUrl: string;
    filesBaseUrl: string;
    graphBaseUrl: string;
    /** OBO scope for Viva Engage (Yammer) REST API. */
    yammerScope: string;
    /** OBO scope for Microsoft Graph (communities). */
    graphScope: string;
    /** Per upstream HTTP call timeout (ms). Keep well under the 30s Cowork tool budget. */
    requestTimeoutMs: number;
  };
}

function bool(v: string | undefined, def = false): boolean {
  if (v === undefined || v === "") return def;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function list(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const mockMode = bool(env.MOCK_MODE);
  const clientId = env.ENTRA_CLIENT_ID ?? "";
  const clientSecret = env.ENTRA_CLIENT_SECRET ?? "";
  if (!mockMode && (!clientId || !clientSecret)) {
    throw new Error(
      "ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET are required unless MOCK_MODE=true",
    );
  }
  const audiences = list(env.ENTRA_AUDIENCES);
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "::",
    mockMode,
    enableWriteTools: bool(env.ENABLE_WRITE_TOOLS),
    publicBaseUrl: env.PUBLIC_BASE_URL || undefined,
    auth: {
      clientId,
      clientSecret,
      audiences: audiences.length ? audiences : clientId ? [`api://${clientId}`, clientId] : [],
      requiredScope: env.ENTRA_REQUIRED_SCOPE ?? "access_as_user",
      allowedTenantIds: list(env.ENTRA_ALLOWED_TENANT_IDS),
      authorityHost: (env.ENTRA_AUTHORITY_HOST ?? "https://login.microsoftonline.com").replace(/\/$/, ""),
    },
    engage: {
      yammerBaseUrl: (env.YAMMER_BASE_URL ?? "https://www.yammer.com/api/v1").replace(/\/$/, ""),
      filesBaseUrl: (env.YAMMER_FILES_BASE_URL ?? "https://filesng.yammer.com").replace(/\/$/, ""),
      graphBaseUrl: (env.GRAPH_BASE_URL ?? "https://graph.microsoft.com/v1.0").replace(/\/$/, ""),
      yammerScope: env.YAMMER_SCOPE ?? "https://api.yammer.com/user_impersonation",
      graphScope: env.GRAPH_SCOPE ?? "https://graph.microsoft.com/Community.Read.All",
      requestTimeoutMs: Number(env.UPSTREAM_TIMEOUT_MS ?? 20000),
    },
  };
}
