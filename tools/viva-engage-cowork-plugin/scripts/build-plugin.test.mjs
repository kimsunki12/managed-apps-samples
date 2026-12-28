import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Isolate from build env vars (e.g. set at job level in the release workflow)
const BUILD_VARS = ["MCP_SERVER_URL", "OAUTH_REFERENCE_ID", "PLUGIN_AUTH", "APP_ID", "PLUGIN_VERSION", "DEVELOPER_NAME", "DEVELOPER_WEBSITE_URL", "DEVELOPER_PRIVACY_URL", "DEVELOPER_TERMS_URL", "PLUGIN_TOOL_DESCRIPTION"];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !BUILD_VARS.includes(k)));
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { validatePackage, zip } from "./build-plugin.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "build-plugin.mjs");

/** Reads a zip produced by zip() via its central directory. */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(p + 28);
    const compSize = buf.readUInt32LE(p + 20);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString();
    const dataStart = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    files[name] = inflateRawSync(buf.subarray(dataStart, dataStart + compSize));
    p += 46 + nameLen;
  }
  return files;
}

test("zip round-trips", () => {
  const files = readZip(zip([{ name: "a.txt", data: Buffer.from("hello") }, { name: "d/b.txt", data: Buffer.from("world") }]));
  assert.equal(files["a.txt"].toString(), "hello");
  assert.equal(files["d/b.txt"].toString(), "world");
});

test("plugin source folder validates with placeholders", () => {
  assert.deepEqual(validatePackage(join(root, "plugin"), { allowPlaceholders: true }), []);
});

test("unresolved placeholders fail strict validation", () => {
  const errors = validatePackage(join(root, "plugin"));
  assert.ok(errors.some((e) => e.includes("unresolved placeholders")));
});

test("build produces a v1.29 URL-only OAuth package with files at the root", () => {
  const out = join(mkdtempSync(join(tmpdir(), "plugin-")), "p.zip");
  execFileSync(process.execPath, [script, "--mcp-url", "https://mcp.contoso.com/mcp", "--reference-id", "REF123", "--out", out], { env });
  const files = readZip(readFileSync(out));
  assert.deepEqual(Object.keys(files).sort(), ["color.png", "manifest.json", "outline.png", "skills/viva-engage/SKILL.md"]);
  const m = JSON.parse(files["manifest.json"]);
  assert.equal(m.manifestVersion, "1.29");
  assert.equal(m.$schema, "https://developer.microsoft.com/json-schemas/teams/v1.29/MicrosoftTeams.schema.json");
  const r = m.agentConnectors[0].toolSource.remoteMcpServer;
  assert.equal(r.mcpServerUrl, "https://mcp.contoso.com/mcp");
  assert.equal(r.mcpToolDescription, undefined);
  assert.deepEqual(r.authorization, { type: "OAuthPluginVault", referenceId: "REF123" });
  assert.ok(!JSON.stringify(m).includes("{{"));
});

test("build --tool-description produces the legacy v1.28 layout", () => {
  const out = join(mkdtempSync(join(tmpdir(), "plugin-")), "p.zip");
  execFileSync(process.execPath, [script, "--mcp-url", "https://mcp.contoso.com/mcp", "--reference-id", "REF123", "--tool-description", "--out", out], { env });
  const files = readZip(readFileSync(out));
  assert.ok(files["tools/viva-engage-tools.json"]);
  const m = JSON.parse(files["manifest.json"]);
  assert.equal(m.manifestVersion, "1.28");
  assert.ok(m.$schema.includes("/v1.28/"));
  const r = m.agentConnectors[0].toolSource.remoteMcpServer;
  assert.deepEqual(r.mcpToolDescription, { file: "./tools/viva-engage-tools.json" });
  assert.deepEqual(r.authorization, { type: "OAuthPluginVault", referenceId: "REF123" });
});

test("PLUGIN_TOOL_DESCRIPTION=true env enables the legacy layout", () => {
  const out = join(mkdtempSync(join(tmpdir(), "plugin-")), "p.zip");
  execFileSync(process.execPath, [script, "--mcp-url", "https://mcp.contoso.com/mcp", "--auth", "dcr", "--out", out], { env: { ...env, PLUGIN_TOOL_DESCRIPTION: "true" } });
  const m = JSON.parse(readZip(readFileSync(out))["manifest.json"]);
  assert.equal(m.manifestVersion, "1.28");
  assert.equal(m.agentConnectors[0].toolSource.remoteMcpServer.authorization, undefined);
});

test("validation: v1.28 requires mcpToolDescription, schema must match version", () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-src-"));
  cpSync(join(root, "plugin"), dir, { recursive: true });
  const manifestPath = join(dir, "manifest.json");
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  writeFileSync(manifestPath, JSON.stringify({ ...m, manifestVersion: "1.28" }));
  const errors = validatePackage(dir, { allowPlaceholders: true });
  assert.ok(errors.some((e) => e.includes("$schema must be")));
  assert.ok(errors.some((e) => e.includes("required for manifest v1.28")));
  writeFileSync(manifestPath, JSON.stringify({ ...m, manifestVersion: "1.27" }));
  assert.ok(validatePackage(dir, { allowPlaceholders: true }).some((e) => e.includes("manifestVersion must be one of")));
});

test("build with --auth dcr omits authorization", () => {
  const out = join(mkdtempSync(join(tmpdir(), "plugin-")), "p.zip");
  execFileSync(process.execPath, [script, "--mcp-url", "https://mcp.contoso.com/mcp", "--auth", "dcr", "--out", out], { env });
  const m = JSON.parse(readZip(readFileSync(out))["manifest.json"]);
  assert.equal(m.manifestVersion, "1.29");
  assert.deepEqual(Object.keys(m.agentConnectors[0].toolSource.remoteMcpServer), ["mcpServerUrl"]);
});

test("build fails without reference id for oauth", () => {
  assert.throws(() => execFileSync(process.execPath, [script, "--mcp-url", "https://x.test/mcp"], { stdio: "pipe", env }));
});
