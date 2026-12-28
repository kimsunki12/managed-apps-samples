// 다른 탭 맨 위에 붙는 처리 상태 카드 접기 · 펼치기 (결정기록 J86). Contoso 고객 담당자 11/10: 「해당 부분 토글처럼 열었다 닫았다 할 수 있게 … 핵심적인 내용이 바로 뜨지 않아서」.
//   · 기본은 접힘, 사용자가 바꾼 값은 브라우저 저장소에 남아 탭 이동 · 새로고침 뒤에도 유지
//   · 조치가 필요한 상태(업로드 중 · 조회 오류 · 구간 멈춤 · 처리 실패 · 앱 처리 이어하기/취소/경고)는 저장 값과 관계없이 펼쳐 보이고 접기 단추가 없다
//   · 「처리 현황」 탭 안의 카드는 늘 펼쳐 보인다
// ProcessingStatus.tsx를 그대로 변환해 서버 렌더링으로 확인한다. 사람 · 회차는 모두 가짜 자료다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import {
  PROCESSING_CARD_FOLD_DEFAULT, PROCESSING_CARD_FOLD_KEY, appRunNeedsHuman, foldBlocker, parseFold, readFold, writeFold,
  type AppRunAttention, type FoldSignals,
} from "../src/domain/processingCardFold.ts";
import type { CandidateRecord } from "../src/data/store.ts";
import type { Run, Snapshot } from "../src/data/sharepoint.ts";
import { appSource, screenSource } from "./appSource.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");

const memory = () => {
  const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
};

// ── 순수 규칙 ─────────────────────────────────────────────

const QUIET_RUN: AppRunAttention = { visible: false, canResume: false, canCancel: false, noticeTone: null, actionError: false, confirmingCancel: false };
const CALM: FoldSignals = { uploading: false, readError: false, tone: "success", failure: false, chunkWait: false, appRun: QUIET_RUN };

test("기본은 접힘이고, 저장 값이 없거나 깨졌으면 접힘으로 본다", () => {
  assert.equal(PROCESSING_CARD_FOLD_DEFAULT, true);
  for (const raw of [null, undefined, "", "x", "true", "false", "{}", "2"]) assert.equal(parseFold(raw), true, String(raw));
  assert.equal(parseFold("1"), true);
  assert.equal(parseFold("0"), false);
  assert.equal(readFold(null), true);
  assert.equal(readFold({ getItem: () => { throw new Error("막힘"); } }), true, "저장소를 못 읽어도 오류 없이 접힘");
});

test("사용자가 바꾼 값은 저장소에 남아 다시 읽어도(새로고침) 유지되고, 저장소를 못 써도 이 화면 안에서는 바뀐다", () => {
  const storage = memory();
  assert.equal(writeFold(storage, false), false);
  assert.equal(storage.map.get(PROCESSING_CARD_FOLD_KEY), "0");
  assert.equal(readFold(storage), false);
  assert.equal(writeFold(storage, true), true);
  assert.equal(readFold(storage), true);
  assert.equal(writeFold({ getItem: () => null, setItem: () => { throw new Error("가득 참"); } }, false), false);
  assert.equal(writeFold(null, false), false);
});

test("접어 두면 안 되는 상태: 업로드 중 · 조회 오류 · 구간 멈춤 · 처리 실패(tone error · 실패 안내) · 앱 처리 확인 필요", () => {
  assert.equal(foldBlocker(CALM), null, "검수 완료 같은 평상시는 사용자가 고른 대로");
  assert.equal(foldBlocker({ ...CALM, tone: "working" }), null, "서버 처리 진행 중이라도 사람이 할 일이 없으면 접을 수 있다");
  assert.equal(foldBlocker({ ...CALM, tone: "neutral" }), null, "취소된 요청");
  assert.equal(foldBlocker({ ...CALM, uploading: true, tone: "working" }), "파일 업로드 중");
  assert.equal(foldBlocker({ ...CALM, readError: true }), "조회 오류");
  assert.equal(foldBlocker({ ...CALM, chunkWait: true, tone: "working" }), "구간 멈춤");
  assert.equal(foldBlocker({ ...CALM, tone: "error" }), "처리 실패");
  assert.equal(foldBlocker({ ...CALM, failure: true }), "처리 실패");
  assert.equal(foldBlocker({ ...CALM, appRun: { ...QUIET_RUN, visible: true, canResume: true } }), "앱 처리 확인 필요");
});

test("앱 처리: 이어서 처리 · 취소 단추, 취소 확인 창, 동작 오류, 경고 · 오류 안내가 보이면 펼친다. 끝난 기록 · 성공 · 일반 안내만이면 접을 수 있다", () => {
  const on = { ...QUIET_RUN, visible: true };
  assert.equal(appRunNeedsHuman(on), false);
  for (const key of ["canResume", "canCancel", "confirmingCancel", "actionError"] as const) assert.equal(appRunNeedsHuman({ ...on, [key]: true }), true, key);
  assert.equal(appRunNeedsHuman({ ...on, noticeTone: "error" }), true);
  assert.equal(appRunNeedsHuman({ ...on, noticeTone: "warn" }), true);
  assert.equal(appRunNeedsHuman({ ...on, noticeTone: "success" }), false);
  assert.equal(appRunNeedsHuman({ ...on, noticeTone: "neutral" }), false);
  assert.equal(appRunNeedsHuman({ ...QUIET_RUN, canResume: true }), false, "패널이 안 보이면 해당 없음");
});

// ── 카드 그리기 (서버 렌더링) ─────────────────────────────────

interface CardModule {
  ProcessingStatus: (props: Record<string, unknown>) => unknown;
  setProcessingCardFolded: (folded: boolean) => void;
}

/** ProcessingStatus.tsx를 새로 불러온다(새 탭 · 새로고침처럼 모듈 안 기억이 비어 있다). CSS · 이미지는 빈 값 */
function loadCard(): CardModule {
  const require = createRequire(import.meta.url);
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const exists = (path: string) => { try { readFileSync(path); return true; } catch { return false; } };
  // 서버 렌더링에서도 브라우저처럼 지금 값을 읽게 한다(useAppRun은 서버용 값을 주지 않는다)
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
      const path = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && exists(p));
      assert.ok(path, `${spec} (${file})`);
      return load(path);
    };
    vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`)(module.exports, localRequire, module);
    return module.exports;
  };
  const card = load(resolve(root, "src/components/ProcessingStatus.tsx"));
  const fold = load(resolve(root, "src/components/useProcessingCardFold.ts"));
  return { ProcessingStatus: card.ProcessingStatus as CardModule["ProcessingStatus"], setProcessingCardFolded: fold.setProcessingCardFolded as CardModule["setProcessingCardFolded"] };
}

const storage = memory();
(globalThis as { window?: unknown }).window = { localStorage: storage };

const require = createRequire(import.meta.url);
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");
const { createElement } = require("react") as typeof import("react");

const RUN_ID = "run-가짜-0001";
const runOf = (status: Run["status"], extra: Partial<Run> = {}): Run => ({
  id: 1, runId: RUN_ID, status, step: 4, error: "", manifest: [],
  createdAt: "2026-11-10T01:00:00Z", startedAt: "2026-11-10T01:00:00Z", finishedAt: "2026-11-10T01:04:13Z", ...extra,
});
const snapshotOf = (run: Run | null, extra: { logs?: Snapshot["logs"]; pendingRunId?: string; activeRunId?: string } = {}): Snapshot => ({
  batch: { id: "2099-1-PM", year: 2099, round: 1, examDate: "2099.10.17", status: "검수", totalCandidates: 22,
    activeRunId: "activeRunId" in extra ? extra.activeRunId : RUN_ID, pendingRunId: extra.pendingRunId },
  run, candidates: Array.from({ length: 22 }, () => ({}) as CandidateRecord), sources: [], questions: [], logs: extra.logs ?? [],
});
const html = (mod: CardModule, props: Record<string, unknown>) => renderToStaticMarkup(createElement(mod.ProcessingStatus as never, {
  uploadProgress: null, lastUpdatedAt: Date.parse("2026-11-10T01:05:00Z"), refreshing: false, readError: false,
  onResults: () => {}, onProcessing: () => {}, ...props,
}));
const DONE = snapshotOf(runOf("Completed"));
const isFolded = (out: string) => out.includes("processing-folded") && !out.includes('class="processing-stages"');
const isFull = (out: string) => !out.includes("processing-folded") && out.includes('class="processing-stages"') && out.includes("지금 할 일");

test("위에 붙는 카드: 기본은 접힌 한 줄(상태 알약 · 제목 · 처리 인원 · 소요 · 펼치기 단추)이고 인쇄에서 빠진다", () => {
  storage.map.clear();
  const out = html(loadCard(), { snapshot: DONE, foldable: true });
  assert.ok(isFolded(out), out);
  assert.match(out, /<section id="processing-card" class="processing-card processing-success processing-folded no-print"/);
  assert.match(out, /class="status-pill success">처리 결과</);
  assert.match(out, /<h2 id="processing-heading" role="status"[^>]*>담당자 검수 완료<\/h2>/);
  assert.match(out, /처리 인원 22명 · 처리 소요 4분 13초/);
  assert.match(out, /<button[^>]*aria-expanded="false"[^>]*aria-controls="processing-card"[^>]*>펼치기<\/button>/);
  for (const hidden of ["앱 처리", "지금 할 일", "성적표에서 이번 결과를", "요청 ID · 서버 기록 · 오류 상세", "processing-footnote"]) assert.ok(!out.includes(hidden), hidden);
  assert.equal(storage.map.has(PROCESSING_CARD_FOLD_KEY), false, "그리기만 해서는 저장하지 않는다");
});

test("토글: 펼치면 카드 전체와 접기 단추(aria-expanded=true)가 보이고, 다시 접으면 한 줄로 돌아간다. 고른 값은 탭을 옮기거나 새로고침해도 유지된다", () => {
  storage.map.clear();
  const mod = loadCard();
  mod.setProcessingCardFolded(false);
  assert.equal(storage.map.get(PROCESSING_CARD_FOLD_KEY), "0");
  const open = html(mod, { snapshot: DONE, foldable: true });
  assert.ok(isFull(open), open);
  assert.match(open, /<button[^>]*aria-expanded="true"[^>]*aria-controls="processing-card"[^>]*>접기<\/button>/);
  assert.match(open, /<section id="processing-card" class="processing-card processing-success no-print"/);
  assert.ok(isFull(html(mod, { snapshot: snapshotOf(runOf("AwaitingReview")), foldable: true })), "다른 탭으로 옮겨 다시 그려도 펼침");
  assert.ok(isFull(html(loadCard(), { snapshot: DONE, foldable: true })), "새로고침(모듈을 새로 읽음) 뒤에도 펼침");
  mod.setProcessingCardFolded(true);
  assert.equal(storage.map.get(PROCESSING_CARD_FOLD_KEY), "1");
  assert.ok(isFolded(html(mod, { snapshot: DONE, foldable: true })));
  assert.ok(isFolded(html(loadCard(), { snapshot: DONE, foldable: true })), "새로고침 뒤에도 접힘");
});

test("「처리 현황」 탭 안의 카드(foldable 없음)는 저장 값이 접힘이어도 늘 다 펼쳐 보이고 접기 단추가 없다", () => {
  storage.map.clear();
  storage.setItem(PROCESSING_CARD_FOLD_KEY, "1");
  for (const snapshot of [DONE, snapshotOf(runOf("Failed", { error: "가짜 오류" }))]) {
    const out = html(loadCard(), { snapshot });
    assert.ok(isFull(out), out);
    assert.ok(!/processing-fold|aria-expanded|펼치기|>접기</.test(out));
    assert.ok(!out.includes('id="processing-card"'));
  }
});

test("조치가 필요한 상태는 저장 값이 접힘이어도 자동으로 펼치고, 접기 단추 대신 까닭을 보이며, 저장 값은 바꾸지 않는다", () => {
  storage.map.clear();
  storage.setItem(PROCESSING_CARD_FOLD_KEY, "1");
  const mod = loadCard();
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ["파일 업로드 중", { snapshot: DONE, uploadProgress: "원본 3개 중 2개 저장 중" }, /원본 3개 중 2개 저장 중/],
    ["조회 오류", { snapshot: DONE, readError: true }, /최신 처리 상태를 확인할 수 없습니다/],
    ["처리 실패", { snapshot: snapshotOf(runOf("Failed", { error: "[EXCEL_READ_FAILED] 가짜 오류" })) }, /class="failure-reason/],
    ["구간 멈춤", { snapshot: snapshotOf(runOf("Running", { error: "[CHUNK_RETRIES_EXHAUSTED] 구간 3을 끝내지 못해 기다리고 있습니다", finishedAt: undefined })) }, /class="processing-chunk-wait" role="alert"/],
    ["앱 처리 확인 필요", { snapshot: snapshotOf(runOf("Running", { finishedAt: undefined }), {
      activeRunId: undefined, pendingRunId: RUN_ID,
      logs: [{ time: "2026-11-10T01:00:01Z", agent: "앱", action: "Info · APP_PROCESSING_STARTED", detail: "", status: "done" }],
    }) }, /이어서 처리/],
  ];
  for (const [reason, props, evidence] of cases) {
    const out = html(mod, { ...props, foldable: true });
    assert.ok(isFull(out), `${reason}: ${out}`);
    assert.match(out, evidence, reason);
    assert.ok(out.includes(`<span class="processing-fold-locked">확인이 필요해 펼쳐 둡니다 · ${reason}</span>`), reason);
    assert.ok(!/aria-expanded|>펼치기<|>접기</.test(out), `${reason}: 접는 단추가 없다`);
  }
  assert.equal(storage.map.get(PROCESSING_CARD_FOLD_KEY), "1", "자동 펼침은 사용자가 고른 값을 바꾸지 않는다");
  assert.ok(isFolded(html(mod, { snapshot: DONE, foldable: true })), "조치가 끝나면 사용자가 고른 대로 다시 접힘");
  const legacyRunning = html(mod, { snapshot: snapshotOf(runOf("Running", { finishedAt: undefined }), { activeRunId: undefined, pendingRunId: RUN_ID }), foldable: true });
  assert.ok(isFolded(legacyRunning), "사람이 할 일이 없는 서버 처리 진행은 접힌 한 줄로 보인다");
  assert.match(legacyRunning, /class="status-pill working">현재 요청</);
});

test("연결: 다른 탭 위에는 접을 수 있는 카드, 「처리 현황」 탭 안에는 늘 펼친 카드를 둔다", () => {
  const model = screenSource("useAppModel");
  assert.match(model, /const progressPanel = !preview && !noRound && <ProcessingStatus \{\.\.\.progressProps\} \/>;/);
  assert.match(model, /const pinnedProgressPanel = !preview && !noRound && <ProcessingStatus \{\.\.\.progressProps\} foldable \/>;/);
  assert.match(screenSource("App"), /\{nav !== "upload" && nav !== "status" && pinnedProgressPanel\}/);
  assert.doesNotMatch(screenSource("App"), /&& progressPanel\b/);
  assert.match(screenSource("StatusScreen"), /\{progressPanel\}<\/>\}/);
  assert.doesNotMatch(appSource().replace(/const pinnedProgressPanel[^\n]*/, ""), /foldable/, "foldable은 위에 붙는 카드 하나에만");
  const card = read("src/components/ProcessingStatus.tsx");
  assert.match(card, /onClick=\{\(\) => \{ refocus\.current = true; setProcessingCardFolded\(!folded\); \}\}/);
  assert.match(card, /className=\{`processing-card processing-\$\{tone\} processing-folded no-print`\}/, "접힌 줄도 인쇄에서 빠진다");
});

test("접힌 한 줄은 좁은 화면(1024px 등)에서도 줄이 깨지지 않게 제목만 줄이고 알약 · 숫자 · 단추는 줄지 않는다", () => {
  const css = read("src/styles.css");
  const rule = (selector: string) => {
    const match = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.\\[\]()]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    assert.ok(match, selector);
    return match![1];
  };
  assert.match(rule(".processing-fold-row"), /display:\s*flex/);
  assert.match(rule(".processing-fold-row"), /min-width:\s*0/);
  assert.match(rule(".processing-fold-row h2"), /min-width:\s*0/);
  assert.match(rule(".processing-fold-row h2"), /text-overflow:\s*ellipsis/);
  assert.match(rule(".processing-fold-row .status-pill, .processing-fold-toggle"), /flex-shrink:\s*0/);
  assert.match(rule(".processing-fold-metrics"), /white-space:\s*nowrap/);
});
