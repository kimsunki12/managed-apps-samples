// 라이브 CSP 헤더를 붙인 로컬 정적 서버에서 변환기를 헤드리스 Edge/Chromium 으로 돌려 CSP 위반 없이 변환되는지 시험한다.
//   node scripts/parity/csp_check.mjs [--dataset payload_ba_11] [--expected <폴더>] [--browser <실행파일>] [--keep]
// 라이브 CSP: default-src 'self'; script-src 'self'; worker-src 'none'; connect-src 'self'; child-src 'none' (wasm-unsafe-eval · unsafe-eval 없음)
// 종료 코드: 변환 성공 + 위반 0 + 바이트 일치면 0.
import { build } from "esbuild";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const CSP = "default-src 'self'; script-src 'self'; worker-src 'none'; connect-src 'self'; child-src 'none'";
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const dataset = option("--dataset", "payload_ba_11");
const expectedRoot = option("--expected", join(tmpdir(), "cvt_par", "expected"));
const workRoot = join(dirname(expectedRoot), "work");
const browser = option("--browser", [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((path) => existsSync(path)));
if (!browser) { console.error("Edge/Chrome 실행 파일을 찾지 못했습니다(--browser 로 지정)."); process.exit(2); }

const record = JSON.parse(readFileSync(join(expectedRoot, dataset, "input_files.json"), "utf8"));
const expectedDir = join(expectedRoot, dataset);
const expectedFiles = readdirSync(join(expectedDir, "inputs")).map((name) => {
  const data = readFileSync(join(expectedDir, "inputs", name));
  return { fileName: name, sha256: createHash("sha256").update(data).digest("hex"), size: data.length };
});

const out = mkdtempSync(join(tmpdir(), "cvt_csp_"));
await build({
  entryPoints: [join(here, "csp_entry.ts")], outfile: join(out, "bundle.js"), bundle: true, format: "iife", platform: "browser",
  target: "es2022", logLevel: "error", minify: false,
});
const bundleBytes = statSync(join(out, "bundle.js")).size;
await build({
  entryPoints: [join(here, "csp_entry.ts")], outfile: join(out, "bundle.min.js"), bundle: true, format: "iife", platform: "browser",
  target: "es2022", logLevel: "error", minify: true,
});
const minBytes = statSync(join(out, "bundle.min.js")).size;

const config = {
  options: {
    criteriaVersion: record.options.criteriaVersion, batchKey: record.options.batchKey,
    expectedExamDate: record.options.expectedExamDate, hasFallback: Boolean(record.options.criteriaFallback),
  },
  files: record.files.map((item, index) => ({ name: item.name, serverRelativePath: item.serverRelativePath, url: `/raw/${index}` })),
  rules: record.options.rulesFile ? { name: "contoso-rules.json", url: "/rules" } : null,
  expectedFiles,
  expectedManifest: readFileSync(join(expectedDir, "source-manifest.json"), "utf8").replace(/\r\n/g, "\n"),
};

let reported;
const reportPromise = new Promise((done) => { reported = done; });
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  const headers = { "Content-Security-Policy": CSP, "Cache-Control": "no-store" };
  const send = (status, type, body) => { response.writeHead(status, { ...headers, "Content-Type": type }); response.end(body); };
  if (request.method === "POST" && url.pathname === "/report") {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => { send(204, "text/plain", ""); reported(JSON.parse(Buffer.concat(chunks).toString("utf8"))); });
    return;
  }
  if (url.pathname === "/") return send(200, "text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><title>csp</title><body>csp check<script src="/bundle.js"></script>');
  if (url.pathname === "/bundle.js") return send(200, "text/javascript", readFileSync(join(out, args.includes("--min") ? "bundle.min.js" : "bundle.js")));
  if (url.pathname === "/config.json") return send(200, "application/json", JSON.stringify(config));
  const raw = /^\/raw\/(\d+)$/.exec(url.pathname);
  if (raw) return send(200, "application/octet-stream", readFileSync(record.files[Number(raw[1])].path));
  if (url.pathname === "/rules") return send(200, "application/octet-stream", readFileSync(join(workRoot, `expected__${dataset}`, "raw", "contoso-rules.json")));
  if (url.pathname === "/criteria_fallback.xlsx" && record.options.criteriaFallback) return send(200, "application/octet-stream", readFileSync(record.options.criteriaFallback));
  return send(404, "text/plain", "not found");
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const port = server.address().port;

const profile = join(out, "profile");
mkdirSync(profile);
const child = spawn(browser, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`,
  `http://127.0.0.1:${port}/`,
], { stdio: "ignore" });
const timeout = new Promise((done) => setTimeout(() => done({ converted: false, error: "시간 초과(120초) — 브라우저가 보고하지 않았습니다." }), 120_000));
const report = await Promise.race([reportPromise, timeout]);
child.kill();
server.close();
if (!args.includes("--keep")) setTimeout(() => { try { rmSync(out, { recursive: true, force: true }); } catch { /* 브라우저가 아직 파일을 잡고 있으면 임시 폴더에 남는다 */ } }, 1500);

console.log(`브라우저: ${browser}`);
console.log(`세트: ${dataset}  번들: ${bundleBytes.toLocaleString("en-US")}B (최소화 ${minBytes.toLocaleString("en-US")}B)`);
console.log(JSON.stringify(report, null, 2));
const ok = report.converted === true && report.mismatches?.length === 0 && report.violations?.length === 0;
console.log(ok ? "\n통과: 라이브 CSP 아래에서 변환 성공, CSP 위반 0, Python 결과와 바이트 일치" : "\n실패");
process.exit(ok ? 0 : 1);
