// 규모 시험: 합성 300 · 500명 원본을 라이브 CSP 헤더를 붙인 서버에서 헤드리스 Edge/Chromium 으로 변환하며, 이벤트 루프가 멎은 가장 긴 구간을 잰다.
//   node scripts/parity/async_scale.mjs [--n 300,500] [--modes sync,async] [--slice 30] [--synth <폴더>] [--browser <실행파일>]
// 합성 입력: scripts/parity/e2e_scale_prep.py 가 만드는 %TEMP%\e2e_scale\synth (raw-ok\n300\raw · raw-ok\n500\raw · criteria_fallback.xlsx)
// 실행마다 새 브라우저(캐시 · JIT 가 차가운 상태)를 띄운다. sync 와 async 의 결과 파일 sha256 이 같은지도 같이 비교한다.
import { build } from "esbuild";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const CSP = "default-src 'self'; script-src 'self'; worker-src 'none'; connect-src 'self'; child-src 'none'";
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const sizes = option("--n", "300,500").split(",").map(Number);
const modes = option("--modes", "sync,async").split(",");
const sliceMs = Number(option("--slice", "30"));
const synth = option("--synth", join(tmpdir(), "e2e_scale", "synth"));
const browser = option("--browser", [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((path) => existsSync(path)));
if (!browser) { console.error("Edge/Chrome 실행 파일을 찾지 못했습니다(--browser 로 지정)."); process.exit(2); }

const out = mkdtempSync(join(tmpdir(), "cvt_scale_"));
await build({
  entryPoints: [join(here, "scale_entry.ts")], outfile: join(out, "bundle.js"), bundle: true, format: "iife", platform: "browser",
  target: "es2022", logLevel: "error", minify: true,
});
const bundle = readFileSync(join(out, "bundle.js"));

async function once(n, mode) {
  const rawDir = join(synth, "raw-ok", `n${n}`, "raw");
  const names = readdirSync(rawDir);
  const config = {
    files: names.map((name, index) => ({ name, serverRelativePath: `/raw/${name}`, url: `/raw/${index}` })),
    criteriaFallbackUrl: "/criteria_fallback.xlsx", batchKey: "2026-1-PM", criteriaVersion: "DEMO-NOT-CUSTOMER-APPROVED-v1", mode, sliceMs,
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
    if (url.pathname === "/") return send(200, "text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><title>scale</title><body>scale<script src="/bundle.js"></script>');
    if (url.pathname === "/bundle.js") return send(200, "text/javascript", bundle);
    if (url.pathname === "/config.json") return send(200, "application/json", JSON.stringify(config));
    const raw = /^\/raw\/(\d+)$/.exec(url.pathname);
    if (raw) return send(200, "application/octet-stream", readFileSync(join(rawDir, names[Number(raw[1])])));
    if (url.pathname === "/criteria_fallback.xlsx") return send(200, "application/octet-stream", readFileSync(join(synth, "criteria_fallback.xlsx")));
    return send(404, "text/plain", "not found");
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const port = server.address().port;
  const profile = join(out, `profile_${n}_${mode}`);
  mkdirSync(profile);
  const child = spawn(browser, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/`,
  ], { stdio: "ignore" });
  const timeout = new Promise((done) => setTimeout(() => done({ error: "시간 초과(300초)" }), 300_000));
  const report = await Promise.race([reportPromise, timeout]);
  child.kill();
  server.close();
  return report;
}

const results = {};
let failed = false;
for (const n of sizes) {
  for (const mode of modes) {
    const report = await once(n, mode);
    results[`${n}/${mode}`] = report;
    if (report.error) {
      failed = true;
      console.log(`n${n} ${mode}: 오류 ${report.error}`);
      continue;
    }
    const lag = report.lag;
    console.log(`n${n} ${mode.padEnd(5)} 총 ${String(report.elapsedMs).padStart(6)}ms  가장 긴 멎음 ${String(lag.maxGapMs).padStart(7)}ms  `
      + `(50ms 넘은 ${lag.over50}회 · 100ms 넘은 ${lag.over100}회 · longtask ${lag.longTasks.length}건 최대 ${Math.max(0, ...lag.longTasks)}ms)  `
      + `CSP 위반 ${report.violations.length}  진행보고 ${report.progressCalls}회  파일 ${report.files}`);
    if (mode === "async") {
      const s = report.stats;
      console.log(`      엔진 안 통계: 양보 ${s.yields}회 · 가장 긴 연속 구간 ${s.maxSliceMs}ms(${s.maxSliceAt}) · 양보 자리 사이 가장 긴 한 걸음 ${s.maxStepMs}ms(${s.maxStepAt})`);
    }
  }
  const a = results[`${n}/sync`];
  const b = results[`${n}/async`];
  if (a && b && !a.error && !b.error) {
    const same = a.manifestJson === b.manifestJson && JSON.stringify(a.hashes) === JSON.stringify(b.hashes);
    console.log(`      sync ↔ async 결과 파일 sha256 · source-manifest 일치: ${same ? "예" : "아니오"}`);
    if (!same) failed = true;
  }
  for (const key of [`${n}/sync`, `${n}/async`]) if (results[key]?.violations?.length) failed = true;
}
setTimeout(() => { try { rmSync(out, { recursive: true, force: true }); } catch { /* 브라우저가 파일을 잡고 있으면 임시 폴더에 남는다 */ } }, 1500);
process.exit(failed ? 1 : 0);
