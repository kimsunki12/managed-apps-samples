// 규모 시험용 브라우저 진입점. async_scale.mjs 가 esbuild 로 묶어 라이브 CSP 헤더를 붙인 서버에서 연다.
// 변환(동기 convertSources 또는 비동기 convertSourcesAsync)을 도는 동안 이벤트 루프가 멎은 가장 긴 구간(렌더 스레드가 한 번에 막힌 시간)을 재서 보고한다.
import { convertSources, convertSourcesAsync, emptyStats } from "../../src/engine/convert/index.ts";
import type { ProgressInfo } from "../../src/engine/convert/index.ts";

interface Config {
  files: { name: string; serverRelativePath: string; url: string }[];
  criteriaFallbackUrl: string;
  batchKey: string;
  criteriaVersion: string;
  mode: "sync" | "async";
  sliceMs: number;
}

const violations: string[] = [];
document.addEventListener("securitypolicyviolation", (event) => {
  violations.push(`${event.violatedDirective} blocked ${event.blockedURI || "(inline/eval)"}`);
});

async function bytesOf(url: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

async function hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// 이벤트 루프 지연 감시: MessageChannel 로 쉬지 않고 핑을 주고받으며 연속된 두 핑 사이가 가장 길었던 시간을 잰다(그 시간 동안 화면이 멎는다)
function lagMonitor(): { stop: () => { maxGapMs: number; gaps: number; over100: number; over50: number; longTasks: number[] } } {
  const { port1, port2 } = new MessageChannel();
  let last = performance.now();
  let maxGap = 0;
  let gaps = 0;
  let over100 = 0;
  let over50 = 0;
  let running = true;
  port1.onmessage = () => {
    const now = performance.now();
    const gap = now - last;
    last = now;
    gaps += 1;
    if (gap > maxGap) maxGap = gap;
    if (gap > 100) over100 += 1;
    if (gap > 50) over50 += 1;
    if (running) port2.postMessage(null);
  };
  const longTasks: number[] = [];
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration)); });
    observer.observe({ entryTypes: ["longtask"] });
  } catch { /* longtask 를 모르는 브라우저 */ }
  port2.postMessage(null);
  return {
    stop: () => {
      running = false;
      observer?.disconnect();
      return { maxGapMs: Math.round(maxGap * 10) / 10, gaps, over100, over50, longTasks };
    },
  };
}

async function run(): Promise<Record<string, unknown>> {
  const config = (await (await fetch("/config.json")).json()) as Config;
  const load = async () => {
    const files = [];
    for (const item of config.files) files.push({ name: item.name, serverRelativePath: item.serverRelativePath, bytes: await bytesOf(item.url) });
    return files;
  };
  const criteriaFallback = { name: "criteria_fallback.xlsx", serverRelativePath: "/criteria_fallback.xlsx", bytes: await bytesOf(config.criteriaFallbackUrl) };
  const options = { criteriaVersion: config.criteriaVersion, batchKey: config.batchKey, criteriaFallback };
  const files = await load();
  await new Promise((done) => setTimeout(done, 200)); // 감시기가 안정되게

  const monitor = lagMonitor();
  const progress: ProgressInfo[] = [];
  const stats = emptyStats();
  const started = performance.now();
  const result = config.mode === "sync"
    ? await convertSources(files, options)
    : await convertSourcesAsync(files, { ...options, sliceMs: config.sliceMs, stats, onProgress: (info) => progress.push(info) });
  const elapsedMs = Math.round(performance.now() - started);
  await new Promise((done) => setTimeout(done, 100));
  const lag = monitor.stop();

  const hashes: Record<string, string> = {};
  for (const [name, bytes] of result.inputs) hashes[name] = await hex(bytes);
  return {
    mode: config.mode, sliceMs: config.sliceMs, elapsedMs, files: result.inputs.size, lag,
    stats: { ...stats, maxSliceMs: Math.round(stats.maxSliceMs * 10) / 10, maxStepMs: Math.round(stats.maxStepMs * 10) / 10, totalMs: Math.round(stats.totalMs) },
    progressCalls: progress.length, progressStages: [...new Set(progress.map((item) => item.stage))],
    lastProgress: progress.at(-1) ?? null, hashes, manifestJson: result.sourceManifestJson,
  };
}

(async () => {
  let report: Record<string, unknown>;
  try {
    report = await run();
  } catch (error) {
    report = { error: error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error) };
  }
  await new Promise((done) => setTimeout(done, 300));
  report.violations = [...violations];
  await fetch("/report", { method: "POST", body: JSON.stringify(report) });
})();
