/* Writes the MCP tools/list output (write tools enabled) to plugin/tools/viva-engage-tools.json,
 * which the v1.28 manifest references via mcpToolDescription. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/app.js";
import { MockEngageClient } from "../src/engage/mockClient.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? resolve(here, "../../plugin/tools/viva-engage-tools.json"));

const server = createMcpServer(new MockEngageClient(), { enableWriteTools: true });
const client = new Client({ name: "export-tools", version: "1.0.0" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), client.connect(b)]);
const { tools } = await client.listTools();
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ tools }, null, 2) + "\n");
console.log(`Wrote ${tools.length} tools to ${out}`);
await client.close();
await server.close();
