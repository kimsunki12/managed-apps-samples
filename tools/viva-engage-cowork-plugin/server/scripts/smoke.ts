/**
 * End-to-end smoke test over real Streamable HTTP.
 *
 *   npm run smoke                       # builds, starts dist/index.js in MOCK_MODE twice (write off / on)
 *   npm run smoke -- --url http://localhost:3000/mcp [--token <bearer>] [--expect-write true|false]
 *                                       # test an already-running server instead
 *
 * Uses the MCP SDK client directly (no MCP Inspector / npx needed).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const WRITE_TOOLS = ["create_conversation", "reply_in_thread", "upload_attachment", "add_message_reaction"];
const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

let failures = 0;
function check(ok: boolean, label: string, detail = ""): void {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.map((c) => (c.type === "text" ? c.text ?? "" : `[${c.type}]`)).join("\n");
}

function preview(s: string, n = 160): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(enableWrite: boolean): Promise<{ url: string; proc: ChildProcess }> {
  const port = await freePort();
  const proc = spawn(process.execPath, [join(serverDir, "dist", "index.js")], {
    env: {
      ...process.env,
      MOCK_MODE: "true",
      ENABLE_WRITE_TOOLS: String(enableWrite),
      HOST: "127.0.0.1",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout?.on("data", (d) => (log += d));
  proc.stderr?.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited early:\n${log}`);
    try {
      const r = await fetch(`${base}/healthz`);
      if (r.ok) {
        console.log(`  server: ${preview(log)}  health=${JSON.stringify(await r.json())}`);
        return { url: `${base}/mcp`, proc };
      }
    } catch {
      /* not ready yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`server did not become healthy:\n${log}`);
}

async function stopServer(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  const exited = new Promise((r) => proc.once("exit", r));
  proc.kill();
  await exited;
}

async function runChecks(url: string, expectWrite: boolean, token?: string): Promise<void> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const client = new Client({ name: "viva-engage-smoke", version: "1.0.0" });
  await client.connect(transport);
  try {
    const info = client.getServerVersion();
    check(!!info, "initialize", `${info?.name} ${info?.version}`);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    check(tools.length === (expectWrite ? 15 : 11), "tools/list count", `${tools.length} tools`);
    const presentWrite = WRITE_TOOLS.filter((w) => names.includes(w));
    check(
      expectWrite ? presentWrite.length === WRITE_TOOLS.length : presentWrite.length === 0,
      `write tools ${expectWrite ? "present" : "absent"}`,
      presentWrite.length ? presentWrite.join(", ") : "(none)",
    );

    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const text = textOf(res);
      check(!res.isError, `tools/call ${name}`, preview(text));
      try {
        return JSON.parse(text) as Record<string, any>;
      } catch {
        return {};
      }
    };

    await call("search", { query: "roadmap" });
    const feed = await call("get_home_feed", { limit: 3 });
    await call("get_communities", {});
    const threadId = feed.messages?.[0]?.thread_id;
    check(!!threadId, "home feed yields a thread_id", String(threadId));
    if (threadId) await call("get_conversation_by_id", { thread_id: threadId, limit: 5 });
    await call("get_user_profile", {});

    if (expectWrite) {
      const reacted = await call("add_message_reaction", { message_id: String(threadId ?? "3001") });
      check(Object.keys(reacted).length > 0, "write tool executes in mock mode");
    }
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const url = arg("url");
  if (url) {
    const expectWrite = (arg("expect-write") ?? "false") === "true";
    console.log(`== ${url} (expect write tools: ${expectWrite})`);
    await runChecks(url, expectWrite, arg("token") ?? process.env.SMOKE_TOKEN);
  } else {
    for (const enableWrite of [false, true]) {
      console.log(`== MOCK_MODE=true ENABLE_WRITE_TOOLS=${enableWrite}`);
      const { url: mcpUrl, proc } = await startServer(enableWrite);
      try {
        await runChecks(mcpUrl, enableWrite);
      } finally {
        await stopServer(proc);
        console.log("  server stopped");
      }
    }
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll smoke checks passed");
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
