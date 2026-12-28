// 브라우저 안에서 변환기를 돌리는 CSP 시험용 진입점. csp_check.mjs 가 esbuild 로 묶어 라이브 CSP 헤더를 붙인 서버에서 연다.
import { convertSources } from "../../src/engine/convert/index.ts";

interface Config {
  options: { criteriaVersion: string; batchKey: string | null; expectedExamDate: string | null; hasFallback: boolean };
  files: { name: string; serverRelativePath: string; url: string }[];
  rules: { name: string; url: string } | null;
  expectedFiles: { fileName: string; sha256: string; size: number }[];
  expectedManifest: string;
}

const violations: string[] = [];
document.addEventListener("securitypolicyviolation", (event) => {
  violations.push(`${event.violatedDirective} blocked ${event.blockedURI || "(inline/eval)"}`);
});

async function bytesOf(url: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

async function hex(bytes: Uint8Array): Promise<string> {
  // crypto.subtle 은 secure context(127.0.0.1 포함)에서만 있다. 시험 비교용으로만 쓴다(변환기 자체는 순수 JS SHA-256)
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// 이 브라우저에서 CSP 가 실제로 켜져 있는지 확인(막혀야 정상)
async function probes(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  try { new Function("return 1")(); result.newFunction = "ALLOWED"; } catch (error) { result.newFunction = `blocked(${(error as Error).name})`; }
  try { (0, eval)("1"); result.eval = "ALLOWED"; } catch (error) { result.eval = `blocked(${(error as Error).name})`; }
  try { await WebAssembly.compile(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])); result.wasm = "ALLOWED"; } catch (error) { result.wasm = `blocked(${(error as Error).name})`; }
  // new Worker 는 생성 시 예외를 던지지 않고 CSP 위반 이벤트나 error 이벤트로 알린다
  try {
    const before = violations.length;
    const worker = new Worker("/bundle.js");
    const failed = await new Promise<boolean>((done) => { worker.onerror = () => done(true); setTimeout(() => done(false), 500); });
    worker.terminate();
    result.worker = failed || violations.length > before ? "blocked(error event)" : "ALLOWED";
  } catch (error) { result.worker = `blocked(${(error as Error).name})`; }
  try { await fetch("https://example.invalid/x"); result.externalFetch = "ALLOWED"; } catch (error) { result.externalFetch = `blocked(${(error as Error).name})`; }
  return result;
}

async function run(): Promise<Record<string, unknown>> {
  const config = (await (await fetch("/config.json")).json()) as Config;
  const files = [];
  for (const item of config.files) files.push({ name: item.name, serverRelativePath: item.serverRelativePath, bytes: await bytesOf(item.url) });
  if (config.rules) files.push({ name: config.rules.name, serverRelativePath: `/${config.rules.name}`, bytes: await bytesOf(config.rules.url) });
  const criteriaFallback = config.options.hasFallback ? { name: "criteria_fallback.xlsx", serverRelativePath: "/criteria_fallback.xlsx", bytes: await bytesOf("/criteria_fallback.xlsx") } : null;
  const started = performance.now();
  const result = await convertSources(files, {
    criteriaVersion: config.options.criteriaVersion, batchKey: config.options.batchKey,
    expectedExamDate: config.options.expectedExamDate, criteriaFallback,
  });
  const elapsedMs = Math.round(performance.now() - started);
  const mismatches: string[] = [];
  for (const want of config.expectedFiles) {
    const got = result.inputs.get(want.fileName);
    if (!got) mismatches.push(`${want.fileName}: 없음`);
    else if (got.length !== want.size || (await hex(got)) !== want.sha256) mismatches.push(`${want.fileName}: 다름`);
  }
  for (const name of result.inputs.keys()) if (!config.expectedFiles.some((want) => want.fileName === name)) mismatches.push(`${name}: 예상 밖 파일`);
  if (result.sourceManifestJson !== config.expectedManifest) mismatches.push("source-manifest.json: 다름");
  return { converted: true, elapsedMs, files: result.inputs.size, mismatches };
}

(async () => {
  let report: Record<string, unknown>;
  try {
    report = await run();
  } catch (error) {
    report = { converted: false, error: error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error) };
  }
  // 위반 이벤트는 비동기로 오므로 잠시 기다린 뒤, 시험용 차단 동작(probes)을 일으키기 전에 변환 구간의 위반만 센다
  await new Promise((done) => setTimeout(done, 300));
  report.violations = [...violations];
  violations.length = 0;
  report.probes = await probes();
  report.probeViolations = violations.length;
  await fetch("/report", { method: "POST", body: JSON.stringify(report) });
})();
