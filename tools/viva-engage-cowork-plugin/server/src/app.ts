import express, { type NextFunction, type Request, type Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppConfig } from "./config.js";
import { AuthError, createTokenValidator, extractBearer, type TokenValidator, type UserIdentity } from "./auth/tokenValidator.js";
import { OboTokenService } from "./auth/obo.js";
import type { EngageClient } from "./engage/client.js";
import { MockEngageClient } from "./engage/mockClient.js";
import { RestEngageClient } from "./engage/restClient.js";
import { registerTools } from "./tools/index.js";
import { consentComplete } from "./consentPage.js";

export const SERVER_INFO = { name: "viva-engage-mcp", version: "0.1.0" };

export const SERVER_INSTRUCTIONS =
  "Tools for Viva Engage (formerly Yammer): find conversations, communities and people, and (when enabled) post, reply, upload attachments and like messages as the signed-in user. Always confirm content and destination with the user before any write action.";

export interface AppDeps {
  validator?: TokenValidator;
  clientFactory?: (user: UserIdentity | undefined) => EngageClient;
}

export function createMcpServer(client: EngageClient, cfg: Pick<AppConfig, "enableWriteTools">): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
  registerTools(server, client, { enableWriteTools: cfg.enableWriteTools });
  return server;
}

export function createApp(cfg: AppConfig, deps: AppDeps = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.json({ limit: "8mb" }));

  const validator = cfg.mockMode ? undefined : deps.validator ?? createTokenValidator(cfg.auth);
  let clientFactory = deps.clientFactory;
  if (!clientFactory) {
    if (cfg.mockMode) {
      const mock = new MockEngageClient();
      clientFactory = () => mock;
    } else {
      const obo = new OboTokenService(cfg);
      clientFactory = (user) => new RestEngageClient(cfg.engage, obo.providerFor(user!));
    }
  }

  const baseUrl = (req: Request) => cfg.publicBaseUrl ?? `${req.protocol}://${req.get("host")}`;
  const resourceMetadataUrl = (req: Request) => `${baseUrl(req)}/.well-known/oauth-protected-resource`;

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", mock: cfg.mockMode, writeTools: cfg.enableWriteTools });
  });

  const prm = (req: Request, res: Response) => {
    res.json({
      resource: `${baseUrl(req)}/mcp`,
      authorization_servers: [`${cfg.auth.authorityHost}/organizations/v2.0`],
      scopes_supported: cfg.auth.clientId ? [`api://${cfg.auth.clientId}/${cfg.auth.requiredScope}`] : [],
      bearer_methods_supported: ["header"],
      resource_name: "Viva Engage MCP",
    });
  };
  app.get("/.well-known/oauth-protected-resource", prm);
  app.get("/.well-known/oauth-protected-resource/mcp", prm);
  app.get("/consent-complete", consentComplete);

  const unauthorized = (req: Request, res: Response, err: AuthError) => {
    const status = err.error === "insufficient_scope" ? 403 : 401;
    res
      .status(status)
      .set(
        "WWW-Authenticate",
        `Bearer error="${err.error}", error_description="${err.message.replace(/"/g, "'")}", resource_metadata="${resourceMetadataUrl(req)}"`,
      )
      .json({ jsonrpc: "2.0", error: { code: -32001, message: err.message }, id: null });
  };

  app.post("/mcp", async (req: Request, res: Response) => {
    let user: UserIdentity | undefined;
    if (validator) {
      const token = extractBearer(req.headers.authorization);
      if (!token) return unauthorized(req, res, new AuthError("Missing bearer token."));
      try {
        user = await validator(token);
      } catch (err) {
        return unauthorized(req, res, err instanceof AuthError ? err : new AuthError(String(err)));
      }
    }

    const server = createMcpServer(clientFactory!(user), cfg);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP request failed", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server)." }, id: null });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "not_found" });
  });

  // Final error handler: never leak stack traces or file paths (Express's default HTML handler does).
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const e = (err ?? {}) as { type?: string; status?: number; statusCode?: number; message?: string };
    const status = e.status ?? e.statusCode;
    let httpStatus = 500;
    let rpc = { code: -32603, message: "Internal server error" };
    if (e.type === "entity.parse.failed") {
      httpStatus = 400;
      rpc = { code: -32700, message: "Parse error: request body is not valid JSON." };
    } else if (e.type === "entity.too.large") {
      httpStatus = 413;
      rpc = { code: -32600, message: "Request body too large." };
    } else if (typeof status === "number" && status >= 400 && status < 500) {
      httpStatus = status;
      rpc = { code: -32600, message: "Invalid request." };
    }
    if (httpStatus >= 500) console.error(`Unhandled error on ${req.method} ${req.path}:`, e.message ?? String(err));
    if (res.headersSent) return;
    res.status(httpStatus).json({ jsonrpc: "2.0", error: rpc, id: null });
  });

  return app;
}
