// Builds the Cowork plugin package: substitutes placeholders, validates, and zips to dist/viva-engage-plugin.zip.
//
// Usage:
//   node scripts/build-plugin.mjs --mcp-url https://<host>/mcp --reference-id <oauth-registration-id> [options]
//   node scripts/build-plugin.mjs --mcp-url https://<host>/mcp --auth dcr          (Cowork-only Dynamic Client Registration)
//
// Options (or env vars):
//   --mcp-url          MCP_SERVER_URL          HTTPS URL of the MCP endpoint (…/mcp)
//   --reference-id     OAUTH_REFERENCE_ID      OAuth client registration ID (required for --auth oauth)
//   --auth             PLUGIN_AUTH             oauth (default) | dcr
//   --app-id           APP_ID                  Manifest GUID (default: fixed GUID below)
//   --version          PLUGIN_VERSION          Package version (default 1.0.0)
//   --developer-name / --website-url / --privacy-url / --terms-url
//   --tool-description PLUGIN_TOOL_DESCRIPTION=true
//                                              Opt-in legacy layout: manifest v1.28 + mcpToolDescription and
//                                              tools/viva-engage-tools.json in the zip. Default is v1.29, URL-only
//                                              connector (tools discovered via tools/list), no tools/ folder.
//   --out              Output zip path (default dist/viva-engage-plugin.zip)
//   --validate-only    Validate the source folder (placeholders allowed) without writing a zip
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = resolve(root, "plugin");
const DEFAULT_APP_ID = "00000000-0000-0000-0000-000000000000";
const TOOLS_FILE = "./tools/viva-engage-tools.json";
const SUPPORTED_MANIFEST_VERSIONS = ["1.28", "1.29"];
const schemaUrl = (v) => `https://developer.microsoft.com/json-schemas/teams/v${v}/MicrosoftTeams.schema.json`;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

// ---------------- validation ----------------

const MANIFEST_KEYS = new Set([
  "$schema", "manifestVersion", "version", "id", "developer", "name", "description",
  "icons", "accentColor", "agentSkills", "agentConnectors",
]);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SAFE_NAME = /^[A-Za-z0-9 _.!-]+$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return undefined;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return undefined;
  const fm = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let val = kv[2].trim();
    if (val === "|" || val === ">") {
      const block = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === "")) block.push(lines[++i].trim());
      val = block.join(val === "|" ? "\n" : " ").trim();
    }
    fm[kv[1]] = val.replace(/^["']|["']$/g, "");
  }
  return fm;
}

/** Validates an exported MCP tool description file. Returns a list of error strings. */
export function validateToolFile(path, label = path) {
  const errors = [];
  try {
    const t = JSON.parse(readFileSync(path, "utf8"));
    const tools = Array.isArray(t) ? t : t.tools;
    if (!Array.isArray(tools) || !tools.length) errors.push(`${label}: no tools`);
    for (const tool of tools ?? []) {
      if (!tool.annotations) errors.push(`${label}: tool '${tool.name}' has no annotations (Cowork treats it as destructive)`);
      if (!tool.description) errors.push(`${label}: tool '${tool.name}' has no description`);
    }
  } catch (e) {
    errors.push(`${label}: invalid JSON (${e.message})`);
  }
  return errors;
}

/** Validates a package directory. Returns a list of error strings. */
export function validatePackage(dir, { allowPlaceholders = false } = {}) {
  const errors = [];
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return ["manifest.json is missing"];
  const raw = readFileSync(manifestPath, "utf8");
  let m;
  try {
    m = JSON.parse(raw);
  } catch (e) {
    return [`manifest.json is not valid JSON: ${e.message}`];
  }
  if (!allowPlaceholders && /\{\{[A-Z_]+\}\}/.test(raw)) errors.push(`manifest.json has unresolved placeholders: ${[...new Set(raw.match(/\{\{[A-Z_]+\}\}/g))].join(", ")}`);
  const mv = m.manifestVersion;
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.has(k)) errors.push(`manifest.json: property '${k}' is not allowed by the strict v${mv} schema`);
  if (!SUPPORTED_MANIFEST_VERSIONS.includes(mv)) errors.push(`manifestVersion must be one of ${SUPPORTED_MANIFEST_VERSIONS.join(", ")}`);
  else if (m.$schema !== schemaUrl(mv)) errors.push(`$schema must be ${schemaUrl(mv)}`);
  if (!allowPlaceholders && !GUID.test(m.id ?? "")) errors.push("id must be a GUID");
  if (!allowPlaceholders && !/^\d+\.\d+\.\d+$/.test(m.version ?? "")) errors.push("version must be semver x.y.z");
  for (const k of ["name", "websiteUrl", "privacyUrl", "termsOfUseUrl"]) if (!m.developer?.[k]) errors.push(`developer.${k} is required`);
  if (!allowPlaceholders) for (const k of ["websiteUrl", "privacyUrl", "termsOfUseUrl"]) if (m.developer?.[k] && !/^https:\/\//.test(m.developer[k])) errors.push(`developer.${k} must be an https URL`);
  if (!m.name?.short || m.name.short.length > 30) errors.push("name.short is required (max 30 chars)");
  if (m.name?.full && m.name.full.length > 100) errors.push("name.full max 100 chars");
  if (!m.description?.short || m.description.short.length > 80) errors.push("description.short is required (max 80 chars)");
  if (!m.description?.full || m.description.full.length > 4000) errors.push("description.full is required (max 4000 chars)");
  if (m.accentColor && !/^#[0-9A-Fa-f]{6}$/.test(m.accentColor)) errors.push("accentColor must be #RRGGBB");

  const icons = [["color", 192], ["outline", 32]];
  for (const [kind, size] of icons) {
    const f = m.icons?.[kind];
    if (!f || !existsSync(join(dir, f))) {
      errors.push(`icons.${kind} file '${f}' is missing`);
      continue;
    }
    const s = pngSize(readFileSync(join(dir, f)));
    if (!s || s.w !== size || s.h !== size) errors.push(`icons.${kind} must be a ${size}x${size} PNG`);
  }

  for (const skill of m.agentSkills ?? []) {
    const folder = join(dir, skill.folder ?? "");
    const folderName = (skill.folder ?? "").replace(/\/$/, "").split("/").pop();
    const skillMd = join(folder, "SKILL.md");
    if (!existsSync(skillMd)) {
      errors.push(`agentSkills: ${skill.folder}/SKILL.md is missing`);
      continue;
    }
    const fm = parseFrontmatter(readFileSync(skillMd, "utf8"));
    if (!fm) {
      errors.push(`${skill.folder}/SKILL.md has no YAML frontmatter`);
      continue;
    }
    if (!fm.name || !KEBAB.test(fm.name) || fm.name.length > 64) errors.push(`${skill.folder}: name must be kebab-case (1-64 chars)`);
    if (fm.name !== folderName) errors.push(`${skill.folder}: name '${fm.name}' must match folder '${folderName}'`);
    if (!fm.description || fm.description.length > 1024) errors.push(`${skill.folder}: description is required (1-1024 chars, got ${fm.description?.length ?? 0})`);
    const companions = walk(folder).filter((p) => relative(folder, p) !== "SKILL.md");
    if (companions.length > 20) errors.push(`${skill.folder}: max 20 companion files`);
    let total = 0;
    for (const c of companions) {
      const size = statSync(c).size;
      total += size;
      for (const seg of relative(folder, c).split(/[\\/]/)) {
        if (seg.startsWith(".") || !SAFE_NAME.test(seg) || RESERVED.test(seg)) errors.push(`${skill.folder}: unsafe companion path '${relative(folder, c)}'`);
      }
      if (size > 5 * 1024 * 1024) errors.push(`${skill.folder}: companion '${relative(folder, c)}' exceeds 5 MB`);
    }
    if (total > 10 * 1024 * 1024) errors.push(`${skill.folder}: companion files exceed 10 MB total`);
  }

  for (const c of m.agentConnectors ?? []) {
    if (!c.id || !c.displayName) errors.push("agentConnectors[]: id and displayName are required");
    const r = c.toolSource?.remoteMcpServer;
    if (!r) {
      errors.push(`connector ${c.id}: toolSource.remoteMcpServer is required`);
      continue;
    }
    if (!allowPlaceholders && !/^https:\/\//.test(r.mcpServerUrl ?? "")) errors.push(`connector ${c.id}: mcpServerUrl must be https`);
    for (const k of Object.keys(r)) if (!["mcpServerUrl", "mcpToolDescription", "authorization"].includes(k)) errors.push(`connector ${c.id}: remoteMcpServer.${k} is not allowed`);
    if (r.mcpToolDescription) {
      const f = r.mcpToolDescription.file;
      if (!f) errors.push(`connector ${c.id}: mcpToolDescription.file is required when mcpToolDescription is set`);
      else if (!existsSync(join(dir, f))) errors.push(`connector ${c.id}: ${f} is missing (run npm run export-tools in server/)`);
      else errors.push(...validateToolFile(join(dir, f), f));
    } else if (mv === "1.28") {
      errors.push(`connector ${c.id}: mcpToolDescription.file is required for manifest v1.28 (use v1.29 for URL-only connectors)`);
    }
    if (r.authorization) {
      if (!["OAuthPluginVault", "ApiKeyPluginVault", "None"].includes(r.authorization.type)) errors.push(`connector ${c.id}: unsupported authorization.type`);
      if (r.authorization.type === "OAuthPluginVault" && !r.authorization.referenceId) errors.push(`connector ${c.id}: authorization.referenceId is required`);
    }
  }
  return errors;
}

// ---------------- zip ----------------

function dosDateTime(d = new Date(1980, 0, 1)) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** Minimal deterministic ZIP writer (deflate). entries: [{ name, data }] */
export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, date } = dosDateTime();
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const comp = deflateRawSync(data);
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

// ---------------- main ----------------

function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;

  if (args["validate-only"]) {
    const errors = validatePackage(pluginDir, { allowPlaceholders: true });
    const toolsPath = join(pluginDir, TOOLS_FILE);
    if (existsSync(toolsPath)) errors.push(...validateToolFile(toolsPath, TOOLS_FILE));
    if (errors.length) {
      console.error("Plugin source validation failed:\n - " + errors.join("\n - "));
      process.exit(1);
    }
    console.log("Plugin source folder is valid (placeholders allowed).");
    return;
  }

  const auth = String(args.auth ?? env.PLUGIN_AUTH ?? "oauth").toLowerCase();
  const toolDescription = args["tool-description"] === true || /^(1|true|yes)$/i.test(env.PLUGIN_TOOL_DESCRIPTION ?? "");
  const values = {
    MCP_SERVER_URL: args["mcp-url"] ?? env.MCP_SERVER_URL,
    OAUTH_REFERENCE_ID: args["reference-id"] ?? env.OAUTH_REFERENCE_ID,
    APP_ID: args["app-id"] ?? env.APP_ID ?? DEFAULT_APP_ID,
    PLUGIN_VERSION: args.version ?? env.PLUGIN_VERSION ?? "1.0.0",
    DEVELOPER_NAME: args["developer-name"] ?? env.DEVELOPER_NAME ?? "Contoso",
    DEVELOPER_WEBSITE_URL: args["website-url"] ?? env.DEVELOPER_WEBSITE_URL ?? "https://www.contoso.com",
    DEVELOPER_PRIVACY_URL: args["privacy-url"] ?? env.DEVELOPER_PRIVACY_URL ?? "https://www.contoso.com/privacy",
    DEVELOPER_TERMS_URL: args["terms-url"] ?? env.DEVELOPER_TERMS_URL ?? "https://www.contoso.com/terms",
  };
  if (!values.MCP_SERVER_URL) throw new Error("--mcp-url (or MCP_SERVER_URL) is required");
  if (auth === "oauth" && !values.OAUTH_REFERENCE_ID) throw new Error("--reference-id (or OAUTH_REFERENCE_ID) is required for --auth oauth");
  if (!["oauth", "dcr"].includes(auth)) throw new Error("--auth must be 'oauth' or 'dcr'");

  let manifestText = readFileSync(join(pluginDir, "manifest.json"), "utf8");
  for (const [k, v] of Object.entries(values)) if (v !== undefined) manifestText = manifestText.replaceAll(`{{${k}}}`, String(v).replace(/"/g, '\\"'));
  const manifest = JSON.parse(manifestText);
  if (auth === "dcr") for (const c of manifest.agentConnectors ?? []) delete c.toolSource.remoteMcpServer.authorization;
  if (toolDescription) {
    // Legacy v1.28 layout: ship a static tool description alongside the URL.
    manifest.$schema = schemaUrl("1.28");
    manifest.manifestVersion = "1.28";
    for (const c of manifest.agentConnectors ?? []) {
      const { mcpServerUrl, authorization } = c.toolSource.remoteMcpServer;
      c.toolSource.remoteMcpServer = { mcpServerUrl, mcpToolDescription: { file: TOOLS_FILE }, ...(authorization ? { authorization } : {}) };
    }
  }
  manifestText = JSON.stringify(manifest, null, 2) + "\n";

  // Stage in memory: manifest + every other file from plugin/ (tools/ only for --tool-description)
  const files = walk(pluginDir)
    .map((p) => relative(pluginDir, p).split(/[\\/]/).join("/"))
    .filter((p) => p !== "manifest.json" && !p.split("/").some((s) => s.startsWith(".")))
    .filter((p) => toolDescription || !p.startsWith("tools/"))
    .sort();
  const entries = [{ name: "manifest.json", data: Buffer.from(manifestText) }, ...files.map((name) => ({ name, data: readFileSync(join(pluginDir, name)) }))];

  // Validate the staged package by writing it to a temp staging dir.
  const stage = resolve(root, "dist", "plugin-staging");
  rmSync(stage, { recursive: true, force: true });
  for (const e of entries) {
    mkdirSync(dirname(join(stage, e.name)), { recursive: true });
    writeFileSync(join(stage, e.name), e.data);
  }
  const errors = validatePackage(stage);
  if (errors.length) {
    console.error("Plugin validation failed:\n - " + errors.join("\n - "));
    process.exit(1);
  }

  const out = resolve(root, args.out ?? "dist/viva-engage-plugin.zip");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, zip(entries));
  console.log(`Built ${relative(root, out)} (${entries.length} files, manifest v${manifest.manifestVersion}, auth=${auth}):`);
  for (const e of entries) console.log(`  ${e.name}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}
