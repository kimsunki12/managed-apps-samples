import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTokenValidator, extractBearer } from "../src/auth/tokenValidator.js";
import { MockEngageClient } from "../src/engage/mockClient.js";

const CLIENT_ID = "11111111-2222-3333-4444-555555555555";
const TID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

let privateKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const kp = await generateKeyPair("RS256");
  privateKey = kp.privateKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256" };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

function sign(claims: JWTPayload & Record<string, unknown>, opts: { exp?: string } = {}) {
  return new SignJWT({ tid: TID, scp: "access_as_user", oid: "o1", name: "Minji", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer((claims.iss as string) ?? `https://login.microsoftonline.com/${TID}/v2.0`)
    .setAudience((claims.aud as string) ?? `api://${CLIENT_ID}`)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(privateKey);
}

const realCfg = () =>
  loadConfig({ ENTRA_CLIENT_ID: CLIENT_ID, ENTRA_CLIENT_SECRET: "s", PUBLIC_BASE_URL: "https://mcp.contoso.com" });

describe("token validator", () => {
  it("accepts a valid v2 token and returns identity", async () => {
    const v = createTokenValidator(realCfg().auth, jwks);
    const id = await v(await sign({ preferred_username: "minji@contoso.com" }));
    expect(id).toMatchObject({ tenantId: TID, upn: "minji@contoso.com", scopes: ["access_as_user"] });
  });

  it("accepts v1 issuer and bare client-id audience", async () => {
    const v = createTokenValidator(realCfg().auth, jwks);
    await expect(v(await sign({ iss: `https://sts.windows.net/${TID}/`, aud: CLIENT_ID }))).resolves.toBeDefined();
  });

  it("rejects wrong audience, foreign issuer, missing scope, expired and disallowed tenant", async () => {
    const v = createTokenValidator(realCfg().auth, jwks);
    await expect(v(await sign({ aud: "api://other" }))).rejects.toMatchObject({ error: "invalid_token" });
    await expect(v(await sign({ iss: "https://login.microsoftonline.com/other/v2.0" }))).rejects.toThrow(/issuer/);
    await expect(v(await sign({ scp: "User.Read" }))).rejects.toMatchObject({ error: "insufficient_scope" });
    await expect(v(await sign({}, { exp: "-10m" }))).rejects.toMatchObject({ error: "invalid_token" });
    const restricted = createTokenValidator({ ...realCfg().auth, allowedTenantIds: ["zzz"] }, jwks);
    await expect(restricted(await sign({}))).rejects.toThrow(/tenant/);
  });

  it("extracts bearer tokens", () => {
    expect(extractBearer("Bearer abc")).toBe("abc");
    expect(extractBearer("bearer  abc ")).toBe("abc");
    expect(extractBearer("Basic abc")).toBeUndefined();
    expect(extractBearer(undefined)).toBeUndefined();
  });
});

async function listen(app: ReturnType<typeof createApp>) {
  const server: Server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe("HTTP server (mock mode)", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    ({ server, base } = await listen(createApp(loadConfig({ MOCK_MODE: "true", ENABLE_WRITE_TOOLS: "true" }))));
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("serves health and rejects GET /mcp", async () => {
    expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ status: "ok", mock: true });
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
  });

  it("handles tools/list and tools/call over Streamable HTTP", async () => {
    const client = new Client({ name: "e2e", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(15);
    const r = await client.callTool({ name: "get_user_profile", arguments: { user_id: "1002" } });
    expect(JSON.parse((r.content as Array<{ text: string }>)[0].text).name).toBe("Alex Kim");
    await client.close();
  });
});

describe("HTTP server (auth required)", () => {
  let server: Server;
  let base: string;
  const seen: string[] = [];
  beforeAll(async () => {
    const validator = createTokenValidator(realCfg().auth, jwks);
    ({ server, base } = await listen(
      createApp(realCfg(), {
        validator,
        clientFactory: (user) => {
          seen.push(user!.tenantId);
          return MockEngageClient.fresh();
        },
      }),
    ));
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const init = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  const post = (headers: Record<string, string> = {}) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(init),
    });

  it("returns 401 with resource_metadata when no token is sent", async () => {
    const res = await post();
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.contoso.com/.well-known/oauth-protected-resource"',
    );
  });

  it("returns 403 insufficient_scope for tokens without access_as_user", async () => {
    const res = await post({ authorization: `Bearer ${await sign({ scp: "User.Read" })}` });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });

  it("returns JSON (no stack traces or paths) for malformed bodies and unknown routes", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("application/json");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ jsonrpc: "2.0", error: { code: -32700, message: expect.stringContaining("Parse error") }, id: null });
    expect(text).not.toMatch(/at |node_modules|[A-Za-z]:\\|<html|<pre/i);

    const big = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: `{"x":"${"a".repeat(9 * 1024 * 1024)}"}` });
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe(-32600);

    const missing = await fetch(`${base}/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });

  it("serves the admin consent landing page without auth", async () => {
    const ok = await fetch(`${base}/consent-complete?admin_consent=True&tenant=11111111-2222-3333-4444-555555555555`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/html/);
    expect(ok.headers.get("content-security-policy")).toContain("default-src 'none'");
    const okHtml = await ok.text();
    expect(okHtml).toContain("관리자 동의가 완료되었습니다");
    expect(okHtml).toContain("11111111-2222-3333-4444-555555555555");
    expect(okHtml).not.toMatch(/<script|https?:\/\/[^"]*\.(css|js)/);

    const err = await fetch(
      `${base}/consent-complete?error=access_denied&error_description=${encodeURIComponent('<script>alert("x")</script> AADSTS65004')}&tenant=${encodeURIComponent("<b>t</b>")}`,
    );
    expect(err.status).toBe(400);
    const errHtml = await err.text();
    expect(errHtml).toContain("access_denied");
    expect(errHtml).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; AADSTS65004");
    expect(errHtml).toContain("&lt;b&gt;t&lt;/b&gt;");
    expect(errHtml).not.toContain("<script>");
    expect(errHtml).toContain("애플리케이션 관리자");

    const none = await fetch(`${base}/consent-complete`);
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("동의 결과를 확인할 수 없습니다");
  });

  it("serves protected resource metadata", async () => {
    const body = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(body).toMatchObject({
      resource: "https://mcp.contoso.com/mcp",
      authorization_servers: ["https://login.microsoftonline.com/organizations/v2.0"],
      scopes_supported: [`api://${CLIENT_ID}/access_as_user`],
    });
  });

  it("serves tools for a valid token and binds the client to the user", async () => {
    const token = await sign({});
    const client = new Client({ name: "e2e", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("create_conversation");
    expect(seen).toContain(TID);
    await client.close();
  });
});
