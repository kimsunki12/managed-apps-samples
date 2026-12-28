// 처리 실패 원인 칸을 실제 컴포넌트로 그려 확인한다 (결정기록 J92). 사람 · 파일 이름은 모두 가짜 자료다.
//   · 처리 카드(ProcessingStatus → FailureReason)와 기술 정보의 처리 기록(LogSummaryView)에 원인 종류 · 원인 파일 · 「열기」 · 고칠 곳
//   · 처리 기록 요약에는 [가정] · [안내] · [요약] · [원인] 줄이 없고, 「자세히 보기」에는 원본 그대로
//   · 원인 줄이 없으면 「원인 파일을 특정하지 못했습니다」와 원본 기록 위치
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { SITE_URL } from "../src/data/environment.ts";
import { NO_CAUSE_FILE, originOf, sourceUrl, type FailureCause } from "../src/domain/failureCause.ts";
import { failureFirstLog } from "../src/engine/convert/convertSources.ts";
import type { CandidateRecord } from "../src/data/store.ts";
import type { Run, Snapshot } from "../src/data/sharepoint.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

/** 컴포넌트 파일을 그대로 변환해 불러온다. CSS · 이미지는 빈 값 */
function loadComponent(path: string): Record<string, unknown> {
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const exists = (file: string) => { try { readFileSync(file); return true; } catch { return false; } };
  const react = require("react") as typeof import("react");
  const clientReact = { ...react, useSyncExternalStore: <T,>(subscribe: (cb: () => void) => () => void, get: () => T, server?: () => T) =>
    react.useSyncExternalStore(subscribe, get, server ?? get) };
  const load = (file: string): Record<string, unknown> => {
    const hit = cache.get(file);
    if (hit) return hit.exports;
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
    const module = { exports: {} as Record<string, unknown> };
    cache.set(file, module);
    const localRequire = (spec: string): unknown => {
      if (spec.endsWith(".css")) return {};
      if (spec.includes("?")) return { default: "" };
      if (spec === "react") return clientReact;
      if (!spec.startsWith(".")) return require(spec);
      const base = resolve(dirname(file), spec);
      if (spec.endsWith(".json")) return require(base);
      const found = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && exists(p));
      assert.ok(found, `${spec} (${file})`);
      return load(found);
    };
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  return load(resolve(root, path));
}

const storage = new Map<string, string>();
(globalThis as { window?: unknown }).window ??= { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } } };
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
const { createElement } = require("react") as typeof import("react");
const draw = (component: unknown, props: Record<string, unknown>) => renderToStaticMarkup(createElement(component as never, props as never));
const unescape = (html: string) => html.replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const text = (html: string) => unescape(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

const ORIGIN = originOf(SITE_URL);
const HR = "인사기본사항_가상(2099) 최종.xlsx";
const RESULTS = "2099_DBA(가상)_2차_results.xlsx";
const HR_PATH = `/sites/가상사이트/CONTOSO/원천/${HR}`;
const RESULTS_PATH = `/sites/가상사이트/CONTOSO/원천/2099-2/${RESULTS}`;
const MANIFEST = [
  { id: "1", fileName: HR, serverRelativePath: HR_PATH, sha256: "", size: 10 },
  { id: "2", fileName: RESULTS, serverRelativePath: RESULTS_PATH, sha256: "", size: 10 },
];
const ROSTER: FailureCause = { track: "DBA(Oracle) 2차", kind: "cross", topic: "roster", files: [{ role: "results", name: RESULTS }, { role: "hr", name: HR }] };
const LOG = [
  "[가정] --history-date 미지정 → 2025년 결과의 응시일을 2099-01-01로 가정한다 (가정값 사용)",
  "[안내] 입력 폴더에 결과 파일이 없는 표준 이름 1개는 건너뛰었다: DBA(Oracle) 1차",
  "[실패] DBA(Oracle) 2차: 변환할 응시자가 없습니다 (Monito 상태별 인원 {'완료': 3}, 인사 정보가 맞지 않아 제외한 완료자 3명 - 인사 파일에 없는 완료자 3명 / 신청 분야를 읽을 수 없는 완료자 0명 / 신청여부가 O가 아닌 완료자 0명).",
  `[원인] ${JSON.stringify(ROSTER)}`,
  "[요약] 변환 0개, 실패 1개 → 변환요약.json",
].join("\n");
const DETAIL = `변환기가 실패했습니다. ${failureFirstLog(LOG)}`;
const LOGS: Snapshot["logs"] = [{ time: "2099-01-01T00:00:00Z", agent: "Step 1", action: "Error · CONVERSION_FAILED", detail: DETAIL, status: "wait" }];
const failedRun = (): Run => ({ id: 1, runId: "run-가짜-1", status: "Failed", step: 1, error: `[CONVERSION_FAILED] ${DETAIL.slice(0, 100)}…`, manifest: MANIFEST,
  createdAt: "2099-01-01T00:00:00Z", startedAt: "2099-01-01T00:00:00Z", finishedAt: "2099-01-01T00:01:00Z" });
const snapshot = (): Snapshot => ({
  batch: { id: "2099-2-DBA", year: 2099, round: 2, examDate: "2099.01.01", status: "Failed", totalCandidates: 0, activeRunId: "", pendingRunId: "run-가짜-1" },
  run: failedRun(), candidates: [] as CandidateRecord[], sources: [], questions: [], logs: LOGS,
});
const href = (path: string) => `href="${sourceUrl(ORIGIN, path)!.replace(/&/g, "&amp;")}"`;

test("처리 카드: 실패 사유 아래에 원인 종류(파일 간 맞춤 문제) · 원인 파일 두 개와 각각의 「열기」 · 고칠 곳", () => {
  const { ProcessingStatus } = loadComponent("src/components/ProcessingStatus.tsx");
  const out = draw(ProcessingStatus, { snapshot: snapshot(), uploadProgress: null, lastUpdatedAt: Date.parse("2099-01-01T00:02:00Z"), refreshing: false, readError: false, onResults: () => {}, onProcessing: () => {} });
  assert.match(out, /class="failure-cause failure-cause-cross"/);
  const words = text(out);
  for (const expected of ["파일 간 맞춤 문제", "DBA(Oracle) 2차", "Monito 최종 점수(results)", RESULTS, "인사기본사항(인사 파일)", HR, "고칠 곳", "인사 파일에 없는 완료자 3명"]) assert.ok(words.includes(expected), expected);
  assert.ok(out.includes(href(HR_PATH)), "인사 파일 열기 주소");
  assert.ok(out.includes(href(RESULTS_PATH)), "결과 파일 열기 주소");
  assert.equal((out.match(/class="open-link"[^>]*target="_blank" rel="noopener noreferrer"/g) ?? []).length, 2);
  // 실패 사유 칸에는 원인 JSON이 새지 않고, 아래 「요청 ID · 서버 기록 · 오류 상세」의 최근 처리 이력은 원본 그대로
  const [reason, technical] = words.split("파일·처리 이력 보기");
  assert.ok(!reason.includes("{\"track\"") && !reason.includes("[원인]"), reason);
  assert.ok(technical.includes("[원인] {\"track\""), technical);
});

test("처리 기록: 요약에는 내부 줄 없이 실패 줄과 원인 칸, 「자세히 보기」에는 원본 기록 그대로", () => {
  const { LogSummaryView } = loadComponent("src/components/LogSummaryView.tsx");
  const out = draw(LogSummaryView, { logs: LOGS, stored: MANIFEST });
  const [summary, raw] = out.split('<details class="log-summary-raw">');
  const summaryText = text(summary);
  assert.ok(summaryText.includes("[실패] DBA(Oracle) 2차: 변환할 응시자가 없습니다"), summaryText);
  for (const hidden of ["[가정]", "[안내]", "[요약]", "[원인]", "--history-date", "변환요약.json"]) assert.ok(!summaryText.includes(hidden), hidden);
  assert.ok(summaryText.includes("파일 간 맞춤 문제") && summaryText.includes(HR) && summary.includes(href(HR_PATH)), summaryText);
  const rawText = text(raw);
  for (const kept of ["[가정] --history-date", "[안내]", "[요약] 변환 0개", "[원인] {\"track\":\"DBA(Oracle) 2차\""]) assert.ok(rawText.includes(kept), kept);
});

test("원인 줄이 없거나 원인 파일이 저장 원본에 없으면 솔직히 적는다", () => {
  const { FailureCauses } = loadComponent("src/components/FailureCauses.tsx");
  const none = text(draw(FailureCauses, { causes: [], rawHint: "아래 「자세히 보기」" }));
  assert.ok(none.includes(`원인 파일 ${NO_CAUSE_FILE}. 변환기 원본 기록은 아래 「자세히 보기」에서 볼 수 있습니다.`), none);
  const lone: FailureCause = { track: "", kind: "single", topic: "open", files: [{ role: "word", name: "가상 Set.docx" }, { role: "mapping", name: null }] };
  const out = draw(FailureCauses, { causes: [lone], stored: [], rawHint: "x", origin: ORIGIN });
  const words = text(out);
  for (const expected of ["파일 하나의 문제", "이 파일만 고치면 됩니다.", "가상 Set.docx", "저장된 원본 목록에 없어 열기 링크 없음", "올린 파일 중에 없음", "암호"]) assert.ok(words.includes(expected), expected);
  assert.ok(!out.includes("open-link"), "주소를 모르면 열기 단추를 만들지 않는다");
});
