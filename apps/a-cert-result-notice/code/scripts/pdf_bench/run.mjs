// 결과지 PDF 그리기 속도·화질 측정 (가짜 데이터만 쓴다. SharePoint·메일과 무관한 로컬 시험)
//   측정: node scripts/pdf_bench/run.mjs measure --label before --out <폴더> [--repeat 3] [--csp] [--playwright <playwright-core 폴더>]
//   --csp: 앱 iframe과 같은 CSP 헤더(LIVE_CSP)를 붙여 서빙한다. 브라우저가 남긴 CSP 위반 문구는 results.json의 console에 남고, 있으면 실패로 끝난다
//   비교: node scripts/pdf_bench/run.mjs compare --a <폴더>/before --b <폴더>/after --out <폴더>/compare
// measure는 측정 페이지(scripts/pdf_bench)를 빌드해 헤드리스 Edge로 열고 1장(새 페이지마다 repeat번)과 연속 10장을 그린다.
// 결과: <out>/<label>/results.json, single-1.pdf, ten-01..10.pdf. compare는 같은 사람의 PDF를 같은 배율로 그려 화소 차이와 그림을 남긴다.
import { build } from "vite";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [mode, ...args] = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const out = resolve(option("--out", join(process.env.TEMP ?? ".", "pdf_bench")));
const browserPath = option("--browser", [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((path) => existsSync(path)));
const pwDir = option("--playwright", process.env.PLAYWRIGHT_CORE);
const { chromium } = pwDir ? await import(pathToFileURL(join(pwDir, "index.mjs")).href) : await import("playwright-core");

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };

// 앱 게이트웨이가 앱 iframe에 붙이는 CSP(2026-11-19 CDX 응답 헤더에서 읽음. Contoso도 같은 플랫폼)
const LIVE_CSP = "base-uri 'self'; child-src 'none'; connect-src 'self'; default-src 'self'; font-src 'self'; form-action 'none'; "
  + "frame-ancestors 'self' https://*.powerapps.com https://play.managedapps.cloud.microsoft https://play.preview.managedapps.cloud.microsoft; "
  + "frame-src 'self'; img-src 'self' data:; manifest-src 'none'; media-src 'self' data:; object-src 'self' data:; script-src 'self'; "
  + "style-src 'self' 'unsafe-inline'; worker-src 'none';";
const withCsp = args.includes("--csp");

async function site(dir) {
  await build({ configFile: join(here, "vite.config.ts"), build: { outDir: dir, emptyOutDir: true } });
  const server = createServer((request, response) => {
    const path = join(dir, decodeURIComponent(new URL(request.url, "http://x").pathname).replace(/^\/$/, "/index.html"));
    if (!path.startsWith(dir) || !existsSync(path)) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Cache-Control": "max-age=3600",
      ...(withCsp ? { "Content-Security-Policy": LIVE_CSP } : {}) });
    response.end(readFileSync(path));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

async function openPage(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // CSP 위반 같은 브라우저 자체 기록은 console API가 아니라 CDP Log로 온다(숨은 iframe 것도 포함)
  const consoleLines = [];
  const cdp = await context.newCDPSession(page);
  const clip = (text) => text.replace(/(base64,[A-Za-z0-9+/=]{0,24})[^'")\s]*/g, "$1…").slice(0, 400);
  cdp.on("Log.entryAdded", ({ entry }) => consoleLines.push(`[${entry.level}/${entry.source}] ${clip(entry.text)}${entry.url ? ` (${clip(entry.url)})` : ""}`));
  await cdp.send("Log.enable");
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleLines.push(`[console.${m.type()}] ${clip(m.text())}`); });
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("state")?.textContent === "ready", null, { timeout: 60_000 });
  return { page, context, errors, consoleLines };
}
// 같은 문구가 console.error로도 한 번 더 오므로 CDP Log 쪽만 센다
const cspLines = (lines) => lines.filter((line) => /^\[\w+\/\w+\]/.test(line) && (line.startsWith("[error/security]") || /Content Security Policy/i.test(line)));
async function runPdfs(page, count, parallel = false) {
  try {
    return await page.evaluate(([n, p]) => window.pdfBench.run(n, 0, p), [count, parallel]);
  } catch (error) {
    return { failure: String(error).split("\n")[0].slice(0, 300), results: [] };
  }
}

const summary = (r) => ({ index: r.index, ms: Math.round(r.ms), bytes: r.bytes, pages: r.pages,
  stages: Object.fromEntries(r.stages.map((s) => [s.stage, Math.round(s.ms)])) });

if (mode === "measure") {
  const label = option("--label", "run");
  const repeat = Number(option("--repeat", "3"));
  const target = join(out, label);
  mkdirSync(target, { recursive: true });
  const served = await site(join(out, `site-${label}`));
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const report = { label, browser: browserPath, csp: withCsp ? LIVE_CSP : null, single: [], ten: null, parallel: null };
  for (let k = 0; k < repeat; k++) {
    const { page, context, errors, consoleLines } = await openPage(browser, served.url);
    const run = await runPdfs(page, 1);
    if (k === 0 && run.results[0]) writeFileSync(join(target, "single-1.pdf"), Buffer.from(run.results[0].pdf, "base64"));
    report.single.push({ ...(run.results[0] ? summary(run.results[0]) : { failure: run.failure }), errors, console: consoleLines });
    await context.close();
  }
  {
    const { page, context, errors, consoleLines } = await openPage(browser, served.url);
    const run = await runPdfs(page, 10);
    run.results.forEach((r, i) => writeFileSync(join(target, `ten-${String(i + 1).padStart(2, "0")}.pdf`), Buffer.from(r.pdf, "base64")));
    report.ten = { totalMs: Math.round(run.totalMs ?? 0), failure: run.failure, results: run.results.map(summary), errors, console: consoleLines };
    await context.close();
  }
  if (args.includes("--parallel")) {
    const { page, context, errors, consoleLines } = await openPage(browser, served.url);
    const run = await runPdfs(page, 3, true);
    run.results.forEach((r, i) => writeFileSync(join(target, `parallel-${String(i + 1).padStart(2, "0")}.pdf`), Buffer.from(r.pdf, "base64")));
    report.parallel = { totalMs: Math.round(run.totalMs ?? 0), failure: run.failure, results: run.results.map(summary), errors, console: consoleLines };
    await context.close();
  }
  await browser.close();
  served.close();
  writeFileSync(join(target, "results.json"), JSON.stringify(report, null, 2));
  const runs = [...report.single, report.ten, ...(report.parallel ? [report.parallel] : [])];
  const failures = runs.map((r) => r.failure).filter(Boolean);
  const violations = runs.flatMap((r) => cspLines(r.console));
  const singles = report.single.filter((s) => !s.failure).map((s) => s.ms).sort((a, b) => a - b);
  console.log(`[${label}] CSP 헤더: ${withCsp ? "있음" : "없음"}`);
  if (singles.length) console.log(`[${label}] 1장(새 페이지, ${repeat}번): ${singles.join(", ")} ms · 가운데값 ${singles[Math.floor(singles.length / 2)]} ms`);
  if (report.ten.results.length) {
    console.log(`[${label}] 연속 10장: 합계 ${report.ten.totalMs} ms · 한 장씩 ${report.ten.results.map((r) => r.ms).join(", ")}`);
    console.log(`[${label}] 10장 중 마지막 단계(ms): ${JSON.stringify(report.ten.results.at(-1).stages)}`);
    console.log(`[${label}] 크기(bytes): ${report.ten.results.map((r) => r.bytes).join(", ")}`);
  }
  if (report.parallel) console.log(`[${label}] 동시 3장: 합계 ${report.parallel.totalMs} ms, 오류 ${report.parallel.errors.length}`);
  if (failures.length) console.log(`[${label}] 실패 ${failures.length}번:\n  ${[...new Set(failures)].join("\n  ")}`);
  console.log(`[${label}] CSP 위반 ${violations.length}건${violations.length ? `:\n  ${[...new Set(violations)].join("\n  ")}` : ""}`);
  const errors = [...report.single.flatMap((s) => s.errors), ...report.ten.errors];
  if (errors.length || failures.length || violations.length) { if (errors.length) console.error(errors); process.exit(1); }
} else if (mode === "compare") {
  const a = resolve(option("--a")), b = resolve(option("--b"));
  const scale = Number(option("--scale", "4"));
  mkdirSync(out, { recursive: true });
  const served = await site(join(out, "site"));
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const { page } = await openPage(browser, served.url);
  const names = readdirSync(a).filter((name) => name.endsWith(".pdf") && existsSync(join(b, name)));
  const rows = [];
  for (const name of names) {
    const r = await page.evaluate(([x, y, s]) => window.pdfBench.compare(x, y, s),
      [readFileSync(join(a, name)).toString("base64"), readFileSync(join(b, name)).toString("base64"), scale]);
    if (!r.sameSize) { rows.push({ name, ...r }); continue; }
    const stem = name.replace(/\.pdf$/, "");
    if (name === "ten-01.pdf" || name === "single-1.pdf") {
      writeFileSync(join(out, `${stem}-a.png`), Buffer.from(r.a, "base64"));
      writeFileSync(join(out, `${stem}-b.png`), Buffer.from(r.b, "base64"));
      writeFileSync(join(out, `${stem}-diff.png`), Buffer.from(r.diff, "base64"));
    }
    rows.push({ name, width: r.width, height: r.height, meanAbs: +r.meanAbs.toFixed(3), maxAbs: r.maxAbs,
      pctOver16: +r.pctOver16.toFixed(4), pctOver48: +r.pctOver48.toFixed(4) });
  }
  await browser.close();
  served.close();
  writeFileSync(join(out, "compare.json"), JSON.stringify({ a, b, scale, rows }, null, 2));
  console.table(rows);
} else if (mode === "stress") {
  // 넘침 시험: 긴 글·많은 줄의 가짜 인물(level 1~3)을 그려 PDF와 쪽마다 그림을 남긴다
  const label = option("--label", "stress");
  const target = join(out, label);
  mkdirSync(target, { recursive: true });
  const served = await site(join(out, `site-${label}`));
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const { page, errors } = await openPage(browser, served.url);
  const rows = [];
  for (const level of [1, 2, 3]) {
    try {
      const r = await page.evaluate((l) => window.pdfBench.stress(l), level);
      writeFileSync(join(target, `stress-${level}.pdf`), Buffer.from(r.pdf, "base64"));
      for (let p = 1; p <= r.pages; p++)
        writeFileSync(join(target, `stress-${level}-p${p}.png`), Buffer.from(await page.evaluate(([x, s, n]) => window.pdfBench.raster(x, s, n), [r.pdf, 2, p]), "base64"));
      rows.push({ level, pages: r.pages, bytes: r.bytes });
    } catch (error) { rows.push({ level, error: String(error).slice(0, 200) }); }
  }
  await browser.close();
  served.close();
  writeFileSync(join(target, "stress.json"), JSON.stringify({ rows, errors }, null, 2));
  console.table(rows);
} else {
  console.error("사용법: run.mjs measure --label <이름> --out <폴더> | run.mjs compare --a <폴더> --b <폴더> --out <폴더>");
  process.exit(2);
}
