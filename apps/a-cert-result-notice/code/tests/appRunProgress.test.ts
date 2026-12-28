import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_PROCESSING_LOG, appRunModel, chunkProgress, isAppProcessed, latestLog, PAUSE_CODES, pausedBy, pauseText,
  type AppRunInput, type LogLike, type RunLike,
} from "../src/data/appRunProgress.ts";
import { explainFailure, knownFailureCodes } from "../src/domain/failureReason.ts";
import { createRunLedger } from "../src/engine/run/index.ts";
import { MemoryListStore } from "../src/engine/run/memoryStore.ts";
import { createMemoryStore } from "../src/engine/store/index.ts";
import { createAppRunner, type AppRunner, type AppRunView, type BaseDeps } from "../src/pipeline/appRunner.ts";
import { APP_PROCESSING_MARKER } from "../src/pipeline/runner.ts";
import { asyncSha, codedError, createFakeAgent, createFakeEngine, createFakeTimers, goodAnswer, RULES, sourceInput } from "./support/pipelineFakes.ts";

const BATCH = "2099-1-PM";
const RUN = "2099-1-PM-R001";
const log = (severity: string, code: string, detail = "내용", time?: string): LogLike => ({ time, action: `${severity} · ${code}`, detail });
const started = log("Info", APP_PROCESSING_LOG, "원본 2개를 앱에서 직접 처리합니다.");
const saved = (no: number, total: number) => log("Info", "APP_CHUNK_SAVED", `구간 ${no}/${total} 저장·확인 완료`);
const running: RunLike = { runId: RUN, status: "Running" };
const pendingBatch = { pendingRunId: RUN, activeRunId: "" };

function input(extra: Partial<AppRunInput> = {}): AppRunInput {
  return { batchKey: BATCH, run: running, batch: pendingBatch, logs: [started], view: undefined, available: true, ...extra };
}
const view = (extra: Partial<AppRunView> = {}): AppRunView => ({ batchKey: BATCH, runId: RUN, phase: "running", resumed: false, message: "진단 3/8", ...extra });

test("표식 로그 코드는 러너가 남기는 값과 같다", () => {
  assert.equal(APP_PROCESSING_LOG, APP_PROCESSING_MARKER);
});

test("멈춤 안내는 안내표(실패 코드)에 없고, 문구는 한국어 문장이다", () => {
  const known = knownFailureCodes();
  for (const code of PAUSE_CODES) {
    assert.ok(!known.includes(code), `${code}는 실패가 아니라서 안내표에 두지 않습니다`);
    const text = pauseText(code);
    assert.ok(text.title.length >= 6 && text.reason.endsWith(".") && text.todo.endsWith("."));
    assert.match(text.todo, /이어서 처리/);
    assert.doesNotMatch(`${text.title}${text.reason}${text.todo}`, /세션|라이브|FL-M|해시|커밋|Power Automate/);
  }
  assert.match(pauseText("APP_UNKNOWN").title, /잠시 멈췄습니다/);
});

test("표식 로그가 있어야 앱이 처리한 회차로 본다(옛 흐름 회차는 그대로 옛 화면)", () => {
  assert.equal(isAppProcessed([started]), true);
  assert.equal(isAppProcessed([log("Info", "RUN_STARTED")]), false);
  assert.equal(isAppProcessed([log("Warning", APP_PROCESSING_LOG)]), false);
  const old = appRunModel(input({ logs: [log("Info", "RUN_STARTED")] }));
  assert.equal(old.appProcessed, false);
  assert.equal(old.visible, false);
  assert.equal(old.canResume, false);
  assert.equal(old.canCancel, false);
  assert.equal(old.notice, null);
});

test("가장 최근 이력: 시각이 있으면 시각, 같으면 배열 앞쪽", () => {
  assert.equal(latestLog([log("Info", "A", "1", "2099-01-01T00:00:00Z"), log("Info", "B", "2", "2099-01-01T00:00:05Z")])?.detail, "2");
  assert.equal(latestLog([log("Info", "A", "1"), log("Info", "B", "2")])?.detail, "1");
  assert.equal(latestLog([]), undefined);
});

test("구간 진행: 계획 로그의 구간 수와 저장 로그의 번호로 구간별 완료를 안다", () => {
  const logs = [saved(3, 8), saved(1, 8), log("Info", "DETERMINISTIC_PROCESSING_COMPLETED", "구간 8개 계획"), started];
  assert.deepEqual(chunkProgress(logs), { total: 8, done: 2, finished: [1, 3] });
  assert.deepEqual(chunkProgress([log("Info", "DETERMINISTIC_PROCESSING_COMPLETED", "구간 3개 계획")]), { total: 3, done: 0, finished: [] });
  assert.equal(chunkProgress([started]), null);
});

test("구간 진행: 같은 구간이 두 번 기록돼도(이어하기) 한 번으로 센다", () => {
  assert.deepEqual(chunkProgress([saved(2, 3), saved(2, 3), saved(1, 3)]), { total: 3, done: 2, finished: [1, 2] });
});

test("구간 진행: 이 탭의 실시간 값이 더 앞서면 개수만 올리고 구간 번호는 모른다고 한다", () => {
  assert.deepEqual(chunkProgress([saved(1, 4)], { done: 3, total: 4 }), { total: 4, done: 3, finished: null });
  assert.deepEqual(chunkProgress([saved(1, 4), saved(2, 4)], { done: 1, total: 4 }), { total: 4, done: 2, finished: [1, 2] });
  assert.deepEqual(chunkProgress([], { done: 0, total: 5 }, false), { total: 5, done: 0, finished: [] });
  assert.equal(chunkProgress([saved(1, 4)], undefined, false), null);
});

test("이 탭이 처리 중이면 활동·구간·탭 닫기 안내를 보이고 이어하기는 막는다", () => {
  const model = appRunModel(input({ view: view({ chunk: { done: 2, total: 8 } }) }));
  assert.equal(model.state, "here");
  assert.equal(model.runningHere, true);
  assert.equal(model.activity, "진단 3/8");
  assert.deepEqual(model.chunk, { total: 8, done: 2, finished: null });
  assert.equal(model.canResume, false);
  assert.equal(model.canCancel, true);
  assert.equal(model.cancelRunId, RUN);
  assert.equal(model.notice, null);
  assert.match(model.closeHint ?? "", /다시 열고 「이어서 처리」/);
});

test("이 탭에서 대기 중이면 순서와 「대기에서 빼기」만 보이고, 취소 · 이어하기 · 서버 문의는 하지 않는다", () => {
  // 「이어서 처리」를 눌러 대기 중인 회차: 서버에는 멈춘 Run이 있어도 이 탭의 대기가 앞선다
  const model = appRunModel(input({ view: { batchKey: BATCH, phase: "queued", position: 2, resumed: true, message: "대기 중" } }));
  assert.equal(model.state, "queued");
  assert.equal(model.visible, true);
  assert.equal(model.runningHere, false);
  assert.equal(model.canUnqueue, true);
  assert.equal(model.activity, "대기 중 · 2번째 · 앞 분야가 끝나면 자동으로 시작합니다.");
  assert.equal(model.canCancel, false);
  assert.equal(model.canResume, false);
  assert.equal(model.probeResumable, false);
  assert.match(model.closeHint ?? "", /서버에는 아무것도 남지 않습니다/);
  assert.equal(appRunModel(input({ view: view() })).canUnqueue, false);
});

test("막 시작해 Run ID가 아직 없을 때는 이전 회차의 구간 이력을 끌어오지 않는다", () => {
  const previous: RunLike = { runId: "2099-1-PM-R000", status: "AwaitingReview" };
  const model = appRunModel(input({
    run: previous, batch: { pendingRunId: "", activeRunId: previous.runId }, logs: [started, saved(1, 3), saved(2, 3), saved(3, 3)],
    view: view({ runId: undefined, phase: "starting", message: "처리 시작 준비" }),
  }));
  assert.equal(model.runningHere, true);
  assert.equal(model.chunk, null);
  assert.equal(model.canCancel, false);
});

test("서버 조회가 한 박자 늦어 다른 Run을 보여 줄 때는 이 탭의 값만 쓴다", () => {
  const previous: RunLike = { runId: "2099-1-PM-R000", status: "AwaitingReview" };
  const model = appRunModel(input({
    run: previous, batch: { pendingRunId: "", activeRunId: previous.runId }, logs: [started, saved(1, 3), saved(2, 3), saved(3, 3)],
    view: view({ chunk: { done: 1, total: 8 } }),
  }));
  assert.deepEqual(model.chunk, { total: 8, done: 1, finished: null });
  assert.equal(model.canCancel, true);
  assert.equal(model.cancelRunId, RUN);
});

test("다른 화면이 돌리거나 멈춘 회차: 서버 기록만으로 구간 진행과 이어하기를 보인다", () => {
  const model = appRunModel(input({ logs: [saved(2, 3), saved(1, 3), started] }));
  assert.equal(model.state, "elsewhere");
  assert.equal(model.canResume, true);
  assert.equal(model.resumeBlockedReason, null);
  assert.deepEqual(model.chunk, { total: 3, done: 2, finished: [1, 2] });
  assert.equal(model.notice?.title, "이 화면에서는 처리하고 있지 않습니다");
  assert.equal(model.notice?.dismissible, false);
  assert.equal(model.canCancel, true);
  assert.equal(model.cancelRunId, RUN);
});

test("스스로 멈춘 회차: 마지막 이력이 멈춤 경고면 그 사유와 이어하기를 보이고, 이어서 처리가 시작돼 이력이 더 쌓이면 사라진다", () => {
  const paused = appRunModel(input({ logs: [log("Warning", "APP_CONNECTION_LOST", "network"), saved(1, 3), started] }));
  assert.equal(paused.state, "paused");
  assert.equal(paused.notice?.title, pauseText("APP_CONNECTION_LOST").title);
  assert.equal(paused.notice?.code, "APP_CONNECTION_LOST");
  assert.equal(paused.canResume, true);
  const diag = appRunModel(input({ logs: [log("Warning", "APP_DIAGNOSIS_UNAVAILABLE"), started] }));
  assert.equal(diag.notice?.title, pauseText("APP_DIAGNOSIS_UNAVAILABLE").title);
  const resumed = appRunModel(input({ logs: [saved(2, 3), log("Warning", "APP_CONNECTION_LOST"), saved(1, 3), started] }));
  assert.equal(resumed.state, "elsewhere");
  assert.equal(pausedBy([saved(2, 3), log("Warning", "APP_CONNECTION_LOST")]), null);
});

test("엔진이 연결되지 않았으면 이어서 처리 버튼을 막고 사유를 보인다", () => {
  const blocked = appRunModel(input({ available: false, unavailableReason: "엔진이 아직 연결되지 않았습니다." }));
  assert.equal(blocked.canResume, true);
  assert.equal(blocked.resumeBlockedReason, "엔진이 아직 연결되지 않았습니다.");
  assert.match(appRunModel(input({ available: false })).resumeBlockedReason ?? "", /연결돼 있지 않아/);
});

test("서버 조회가 실패했으면 이 탭이 도는 회차만 취소할 수 있다", () => {
  assert.equal(appRunModel(input({ readError: true })).canCancel, false);
  assert.equal(appRunModel(input({ readError: true, view: view() })).canCancel, true);
});

test("다른 탭이 지금 처리 중(findResumable lock=other-live)이면 이어서 처리를 숨기고 안내하되 취소는 열어 둔다", () => {
  const probing = appRunModel(input());
  assert.equal(probing.probeResumable, true);
  assert.equal(probing.canResume, true, "아직 묻기 전에는 서버 기록으로 판단한다");
  const model = appRunModel(input({ probe: { runId: RUN, lock: "other-live", publishPending: false } }));
  assert.equal(model.otherLive, true);
  assert.equal(model.state, "other-live");
  assert.equal(model.canResume, false);
  assert.equal(model.resumeBlockedReason, null);
  assert.equal(model.notice?.title, "다른 화면이 이 회차를 처리하고 있습니다");
  assert.equal(model.notice?.dismissible, false);
  assert.equal(model.canCancel, true);
  assert.equal(model.cancelRunId, RUN);
  for (const lock of ["free", "mine"] as const) {
    const free = appRunModel(input({ probe: { runId: RUN, lock, publishPending: false } }));
    assert.equal(free.canResume, true, lock);
    assert.equal(free.otherLive, false, lock);
  }
});

test("다른 Run에 대한 늦은 findResumable 답은 버린다", () => {
  const model = appRunModel(input({ probe: { runId: "2099-1-PM-R000", lock: "other-live", publishPending: false } }));
  assert.equal(model.otherLive, false);
  assert.equal(model.canResume, true);
});

test("공개만 남은 회차: findResumable이 알려 줄 때만 이어서 처리를 열고 취소는 열지 않는다", () => {
  const awaiting = input({ run: { runId: RUN, status: "AwaitingReview" } });
  const unknown = appRunModel(awaiting);
  assert.equal(unknown.probeResumable, true);
  assert.equal(unknown.canResume, false);
  const model = appRunModel({ ...awaiting, probe: { runId: RUN, lock: "free", publishPending: true } });
  assert.equal(model.canResume, true);
  assert.equal(model.notice?.title, "결과 공개만 남아 있습니다");
  assert.equal(model.canCancel, false);
  assert.equal(model.state, "elsewhere");
  const live = appRunModel({ ...awaiting, probe: { runId: RUN, lock: "other-live", publishPending: true } });
  assert.equal(live.canResume, false);
  assert.equal(live.state, "other-live");
});

test("물어볼 필요가 없을 때는 probeResumable이 거짓이다: 이 탭이 처리 중·옛 흐름 회차·이 탭에서 끝난 처리", () => {
  assert.equal(appRunModel(input({ view: view() })).probeResumable, false);
  assert.equal(appRunModel(input({ logs: [] })).probeResumable, false);
  assert.equal(appRunModel(input({ view: view({ phase: "done", outcome: { status: "cancelled", runId: RUN } as AppRunView["outcome"] }) })).probeResumable, false);
  assert.equal(appRunModel(input({ batch: { pendingRunId: "", activeRunId: RUN } })).probeResumable, false);
});

test("이 탭의 AI 진단 호출 요약: 호출이 없으면 숨기고, 재시도·대기가 있으면 덧붙인다", () => {
  assert.equal(appRunModel(input({ view: view() })).diagnosisText, null);
  assert.equal(appRunModel(input({ view: view({ diagnosis: { calls: 0, retries: 0, reasks: 0, waitMs: null } }) })).diagnosisText, null);
  assert.equal(appRunModel(input({ view: view({ diagnosis: { calls: 4, retries: 0, reasks: 0, waitMs: null } }) })).diagnosisText, "AI 진단 호출 4회");
  assert.equal(
    appRunModel(input({ view: view({ diagnosis: { calls: 4, retries: 2, reasks: 1, waitMs: 4200 } }) })).diagnosisText,
    "AI 진단 호출 4회 · 다시 시도 2회 · 다시 요청 1회 · 응답 대기 4초",
  );
  assert.equal(appRunModel(input()).diagnosisText, null, "이 탭이 처리 중이 아니면 보이지 않는다");
});

test("이미 공개됐거나 끝난 회차에는 이어하기·취소가 없다", () => {
  for (const status of ["AwaitingReview", "Completed", "Failed", "Cancelled"]) {
    const model = appRunModel(input({ run: { runId: RUN, status }, batch: { pendingRunId: "", activeRunId: status === "Failed" || status === "Cancelled" ? "" : RUN } }));
    assert.equal(model.canResume, false, status);
    assert.equal(model.canCancel, false, status);
    assert.equal(model.notice, null, status);
  }
  const active = appRunModel(input({ run: { runId: RUN, status: "Running" }, batch: { pendingRunId: "다른-Run", activeRunId: "" } }));
  assert.equal(active.canResume, false);
});

const done = (outcome: AppRunView["outcome"], message = "끝") => view({ phase: "done", outcome, message });

test("처리를 마쳤다는 안내는 서버가 같은 Run의 검수 대기·완료를 보여 주면 사라진다", () => {
  const published = done({ status: "published", runId: RUN, resultCount: 30, chunkCount: 3 }, "처리를 마쳤습니다");
  const lagging = appRunModel(input({ view: published }));
  assert.equal(lagging.notice?.tone, "success");
  assert.equal(lagging.notice?.dismissible, true);
  for (const status of ["AwaitingReview", "Completed"]) {
    const synced = appRunModel(input({ run: { runId: RUN, status }, batch: { pendingRunId: "", activeRunId: RUN }, view: published }));
    assert.equal(synced.notice, null, status);
    assert.equal(synced.canResume, false);
  }
});

test("이 탭에서 끝난 처리는 서버 조회가 아직 Running을 보여 줘도 이어하기·취소를 열지 않는다", () => {
  const ended: AppRunView["outcome"][] = [
    { status: "published", runId: RUN, resultCount: 30, chunkCount: 3 },
    { status: "cancelled", runId: RUN },
    { status: "held", runId: RUN, failure: { code: "REVIEW_LIMIT_EXCEEDED", detail: "상한 초과" } },
    { status: "failed", runId: RUN, recorded: true, failure: { code: "APP_SOURCE_CHANGED", detail: "원본 변경" } },
  ];
  for (const outcome of ended) {
    const model = appRunModel(input({ view: done(outcome) }));
    assert.equal(model.canResume, false, outcome.status);
    assert.equal(model.canCancel, false, outcome.status);
  }
  const notRecorded = appRunModel(input({ view: done({ status: "failed", runId: RUN, recorded: false, failure: { code: "APP_UNEXPECTED", detail: "뜻밖" } }) }));
  assert.equal(notRecorded.canResume, true, "서버에 실패를 기록하지 못했으면 이어서 처리할 수 있어야 한다");
  const paused = appRunModel(input({ view: done({ status: "paused", runId: RUN, failure: { code: "APP_CONNECTION_LOST", detail: "연결 끊김" } }) }));
  assert.equal(paused.canResume, true);
});

test("실패: 서버에 기록됐으면 안내표 문구를 쓰고, 서버가 Failed를 보여 주면 처리 카드에 맡긴다", () => {
  const failed = done({ status: "failed", runId: RUN, recorded: true, failure: { code: "APP_SOURCE_CHANGED", detail: "원본이 바뀌었습니다." } });
  const model = appRunModel(input({ view: failed }));
  const expected = explainFailure("Failed", { error: "[APP_SOURCE_CHANGED] 원본이 바뀌었습니다." }, BATCH)!;
  assert.equal(model.notice?.tone, "error");
  assert.equal(model.notice?.title, expected.title);
  assert.equal(model.notice?.reason, expected.reason);
  assert.equal(model.notice?.code, "APP_SOURCE_CHANGED");
  const synced = appRunModel(input({ run: { runId: RUN, status: "Failed" }, batch: { pendingRunId: "", activeRunId: "" }, view: failed }));
  assert.equal(synced.notice, null);
});

test("실패를 서버에 기록하지 못했으면 그 사실과 이어서 처리 안내를 덧붙인다", () => {
  const failed = done({ status: "failed", runId: RUN, recorded: false, failure: { code: "APP_UNEXPECTED", detail: "뜻밖의 오류" } });
  const model = appRunModel(input({ view: failed }));
  assert.match(model.notice?.reason ?? "", /서버에 기록하지 못해/);
  assert.match(model.notice?.todo ?? "", /이어서 처리/);
  const synced = appRunModel(input({ run: { runId: RUN, status: "Failed" }, batch: { pendingRunId: "", activeRunId: "" }, view: failed }));
  assert.ok(synced.notice, "기록하지 못했다고 했으니 서버가 Failed를 보여 줘도 안내를 지우지 않는다");
});

test("보류(held)는 실패와 같이 안내표 문구를 쓴다", () => {
  const held = done({ status: "held", runId: RUN, failure: { code: "REVIEW_LIMIT_EXCEEDED", detail: "검수 대상이 상한을 넘었습니다." } });
  const model = appRunModel(input({ view: held }));
  assert.equal(model.notice?.code, "REVIEW_LIMIT_EXCEEDED");
  assert.equal(model.notice?.tone, "error");
  assert.equal(appRunModel(input({ run: { runId: RUN, status: "Failed" }, batch: { pendingRunId: "", activeRunId: "" }, view: held })).notice, null);
});

test("안내표에 없는 코드는 원문 사유와 관리자 안내로 보인다", () => {
  const model = appRunModel(input({ view: done({ status: "failed", runId: RUN, recorded: true, failure: { code: "NO_SUCH_CODE", detail: "알 수 없는 문제" } }) }));
  assert.ok(model.notice?.title);
  assert.ok(model.notice?.reason);
  assert.ok(model.notice?.todo);
  assert.equal(model.notice?.code, "NO_SUCH_CODE");
});

test("멈춤(paused)은 안내표가 아니라 멈춤 문구를 쓰고 이어하기를 연다", () => {
  const model = appRunModel(input({ view: done({ status: "paused", runId: RUN, failure: { code: "APP_DIAGNOSIS_UNAVAILABLE", detail: "시간 초과" } }) }));
  assert.equal(model.state, "paused");
  assert.equal(model.notice?.tone, "warn");
  assert.equal(model.notice?.title, pauseText("APP_DIAGNOSIS_UNAVAILABLE").title);
  assert.equal(model.canResume, true);
});

test("취소·잠금 상실·잠김·이어갈 것 없음은 쉬운 한국어 안내가 있다", () => {
  const cancelled = appRunModel(input({ view: done({ status: "cancelled", runId: RUN }) }));
  assert.equal(cancelled.notice?.tone, "neutral");
  assert.match(cancelled.notice?.todo ?? "", /새로 올리세요/);
  const synced = appRunModel(input({ run: { runId: RUN, status: "Cancelled" }, batch: { pendingRunId: "", activeRunId: "" }, view: done({ status: "cancelled", runId: RUN }) }));
  assert.equal(synced.notice, null);
  for (const outcome of [{ status: "lock-lost", runId: RUN }, { status: "locked" }, { status: "nothing-to-resume" }] as const) {
    const notice = appRunModel(input({ view: done(outcome) })).notice;
    assert.ok(notice && notice.title.length >= 6 && notice.reason.endsWith(".") && notice.todo.endsWith("."), outcome.status);
    assert.doesNotMatch(`${notice.title}${notice.reason}${notice.todo}`, /세션|라이브|FL-M|해시|커밋|Power Automate/, outcome.status);
  }
});

test("오류 원문은 길면 줄여서 보인다", () => {
  const model = appRunModel(input({ view: done({ status: "failed", runId: RUN, recorded: true, failure: { code: "APP_UNEXPECTED", detail: "가".repeat(900) } }) }));
  assert.ok((model.notice?.detail ?? "").length <= 401);
});

// ---- 실제 러너 + RunLedger(메모리)로 한 바퀴 ----

const SERVER_ROOT = "/sites/x/CONTOSO";
const CRITERIA = "C-test";

function setup() {
  const lists = new MemoryListStore();
  lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Empty", CriteriaVersion: CRITERIA });
  const { store, memory } = createMemoryStore();
  const engine = createFakeEngine();
  const agent = createFakeAgent();
  const sources = [sourceInput("a.xlsx", "원본-1"), sourceInput("b.docx", "원본-2")];
  const ledgerOf = (owner: string) => createRunLedger(lists, { owner, criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT });
  const ledger = ledgerOf("tab-A");
  const base: BaseDeps = {
    store, ledger, engine: engine.engine, caller: agent.caller, sha256: asyncSha, serverRoot: SERVER_ROOT, concurrency: 1, timers: createFakeTimers().timers,
    readSource: async path => sources.find(source => source.path === path)!.bytes,
  };
  const runnerOf = (owner: string, overrides: Partial<BaseDeps> = {}) => {
    const own = owner === "tab-A" ? ledger : ledgerOf(owner);
    return createAppRunner({ build: () => ({ ...base, ledger: own, ...overrides }), ledger: own });
  };
  return { lists, memory, engine, ledger, ledgerOf, runnerOf, request: { batchKey: BATCH, rulesBytes: RULES, sources } };
}

/** 앱의 loadSnapshot처럼: 대기 Run, 없으면 공개 Run을 보고, 그 Run의 처리 이력을 최근 것부터 읽는다 */
function observe(s: ReturnType<typeof setup>, runner: AppRunner, probe?: AppRunInput["probe"]) {
  const batch = s.lists.snapshot("CONTOSO_Batches")[0];
  const pendingRunId = typeof batch.PendingRunId === "string" ? batch.PendingRunId : "";
  const activeRunId = typeof batch.ActiveRunId === "string" ? batch.ActiveRunId : "";
  const observed = pendingRunId || activeRunId;
  const row = s.lists.snapshot("CONTOSO_Runs").find(candidate => candidate.Title === observed);
  const logs = s.lists.snapshot("CONTOSO_ValidationLogs").filter(candidate => candidate.RunId === observed)
    .map(candidate => log(String(candidate.Severity), String(candidate.Code), String(candidate.Detail))).reverse();
  return appRunModel({
    batchKey: BATCH, run: row ? { runId: String(row.Title), status: String(row.Status) } : null, batch: { pendingRunId, activeRunId },
    logs, view: runner.viewOf(BATCH), available: runner.available, unavailableReason: runner.unavailableReason, probe,
  });
}

const idle = async (runner: AppRunner) => { while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5)); };
const gated = () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return { release, agent: createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } }) };
};

test("실제 처리: 구간이 하나씩 끝날 때마다 진행이 늘고, 끝나면 안내 없이 완료 상태가 된다", async () => {
  const s = setup();
  const runner = s.runnerOf("tab-A");
  const models: ReturnType<typeof observe>[] = [];
  runner.subscribe(() => models.push(observe(s, runner)));
  await runner.start(s.request);
  await idle(runner);

  const withChunk = models.filter(model => model.chunk);
  assert.ok(withChunk.length > 0);
  assert.equal(withChunk[0].chunk!.total, 3);
  const doneCounts = withChunk.map(model => model.chunk!.done);
  assert.deepEqual([...doneCounts].sort((a, b) => a - b), doneCounts, "완료 구간 수는 줄지 않는다");
  assert.ok(new Set(doneCounts).size >= 3, "구간이 끝날 때마다 값이 바뀐다");
  for (const model of withChunk) assert.ok(model.chunk!.finished === null || model.chunk!.finished.length === model.chunk!.done);
  assert.ok(models.some(model => model.state === "here" && model.canCancel && model.closeHint));
  assert.ok(models.filter(model => model.state === "here").every(model => model.notice === null));

  const last = observe(s, runner);
  assert.equal(last.state, "ended");
  assert.equal(last.appProcessed, true);
  assert.deepEqual(last.chunk, { total: 3, done: 3, finished: [1, 2, 3] });
  assert.equal(last.notice, null);
  assert.equal(last.canResume, false);
  assert.equal(last.canCancel, false);
});

test("실제 처리: 연결이 끊겨 멈추면 멈춤 안내가 서버 기록에서도 읽히고, 새로 연 탭이 이어서 끝낸다", async () => {
  const s = setup();
  s.memory.failNext("createFile", 3, /\/c002\./, "network");
  const tabA = s.runnerOf("tab-A");
  await tabA.start(s.request);
  await idle(tabA);
  assert.equal(tabA.viewOf(BATCH)?.outcome?.status, "paused");
  const here = observe(s, tabA);
  assert.equal(here.state, "paused");
  assert.equal(here.notice?.title, pauseText("APP_CONNECTION_LOST").title);
  assert.equal(here.canResume, true);
  assert.ok(here.chunk && here.chunk.done >= 1 && here.chunk.done < here.chunk.total);

  // 탭을 닫았다 다시 연 것처럼: 새 러너에는 이 탭의 처리 정보가 없고 서버 기록만 있다
  const tabB = s.runnerOf("tab-B");
  const reopened = observe(s, tabB);
  assert.equal(reopened.state, "paused");
  assert.equal(reopened.notice?.title, pauseText("APP_CONNECTION_LOST").title);
  assert.equal(reopened.canResume, true);
  assert.equal(reopened.canCancel, true);
  assert.deepEqual(reopened.chunk, here.chunk);

  const models: ReturnType<typeof observe>[] = [];
  tabB.subscribe(() => models.push(observe(s, tabB)));
  const ack = await tabB.resume(BATCH);
  assert.equal(ack.kind, "started");
  await idle(tabB);
  assert.ok(models.some(model => model.state === "here" && model.notice === null));
  const last = observe(s, tabB);
  assert.equal(last.state, "ended");
  assert.deepEqual(last.chunk, { total: 3, done: 3, finished: [1, 2, 3] });
  assert.equal(last.notice, null);
});

test("실제 처리: 같은 회차를 두 번째 탭이 이어서 처리하려 하면 잠김 안내를 받고, 처리 중인 탭은 계속한다", async () => {
  const s = setup();
  const slow = gated();
  const tabA = s.runnerOf("tab-A", { caller: slow.agent.caller });
  const tabB = s.runnerOf("tab-B");
  const ack = await tabA.start(s.request);
  assert.equal(ack.kind, "started");
  const second = await tabB.resume(BATCH);
  assert.deepEqual(second, { kind: "ended", outcome: { status: "locked", blockingRunId: (ack as { runId: string }).runId } });
  const other = observe(s, tabB);
  assert.equal(other.appProcessed, true);
  assert.equal(other.notice?.title, "같은 회차를 다른 곳이 처리하고 있습니다");
  assert.equal(other.runningHere, false);
  assert.equal(observe(s, tabA).state, "here");
  slow.release();
  await idle(tabA);
  assert.equal(tabA.viewOf(BATCH)?.outcome?.status, "published");
});

test("실제 처리: 두 번째 탭이 findResumable로 묻으면 other-live가 나와 이어서 처리 대신 안내를 보이고, 끝난 뒤에는 사라진다", async () => {
  const s = setup();
  const slow = gated();
  const tabA = s.runnerOf("tab-A", { caller: slow.agent.caller });
  const tabB = s.runnerOf("tab-B");
  await tabA.start(s.request);
  const probe = await tabB.findResumable(BATCH);
  assert.equal(probe?.lock, "other-live");
  const watching = observe(s, tabB, probe && { runId: probe.runId, lock: probe.lock, publishPending: probe.publishPending });
  assert.equal(watching.state, "other-live");
  assert.equal(watching.canResume, false);
  assert.equal(watching.canCancel, true);
  assert.equal(observe(s, tabA).state, "here");
  slow.release();
  await idle(tabA);
  assert.equal(await tabB.findResumable(BATCH), null, "공개가 끝나면 이어갈 것이 없다");
  const done = observe(s, tabB);
  assert.equal(done.canResume, false);
  assert.equal(done.state, "ended");
});

test("실제 처리: 취소 확인은 다른 탭이 처리 중이어도 ledger.cancel로 되고, 처리하던 탭이 멈춘다", async () => {
  const s = setup();
  const slow = gated();
  const tabA = s.runnerOf("tab-A", { caller: slow.agent.caller });
  const tabB = s.runnerOf("tab-B");
  await tabA.start(s.request);
  const probe = await tabB.findResumable(BATCH);
  const model = observe(s, tabB, probe && { runId: probe.runId, lock: probe.lock, publishPending: probe.publishPending });
  assert.equal(model.state, "other-live");
  await tabB.cancel(BATCH, model.cancelRunId!);
  slow.release();
  await idle(tabA);
  assert.equal(s.lists.snapshot("CONTOSO_Runs")[0].Status, "Cancelled");
  assert.equal(tabA.viewOf(BATCH)?.outcome?.status, "lock-lost");
});

test("실제 처리: 이 탭에서 취소하면 처리가 멈추고 취소 안내가 남는다", async () => {
  const s = setup();
  const slow = gated();
  const runner = s.runnerOf("tab-A", { caller: slow.agent.caller });
  await runner.start(s.request);
  const before = observe(s, runner);
  assert.equal(before.canCancel, true);
  await runner.cancel(BATCH, before.cancelRunId!);
  slow.release();
  await idle(runner);
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "cancelled");
  assert.equal(s.lists.snapshot("CONTOSO_Runs")[0].Status, "Cancelled");
  const after = observe(s, runner);
  assert.equal(after.appProcessed, true);
  assert.equal(after.canCancel, false);
  assert.equal(after.canResume, false);
  assert.equal(after.notice, null, "서버가 Cancelled를 보여 주므로 처리 카드가 대신 말한다");
});

test("실제 처리: 다른 화면에서 취소하면 처리 중인 화면은 저장을 멈추고 안내한다", async () => {
  const s = setup();
  const slow = gated();
  const tabA = s.runnerOf("tab-A", { caller: slow.agent.caller });
  const tabB = s.runnerOf("tab-B");
  await tabA.start(s.request);
  const viewedByB = observe(s, tabB);
  assert.equal(viewedByB.canCancel, true, "다른 화면도 서버 기록만으로 취소 대상을 안다");
  await tabB.cancel(BATCH, viewedByB.cancelRunId!);
  assert.equal(s.lists.snapshot("CONTOSO_Runs")[0].Status, "Cancelled");
  slow.release();
  await idle(tabA);
  assert.equal(tabA.viewOf(BATCH)?.outcome?.status, "lock-lost");
  const model = observe(s, tabA);
  assert.equal(model.runningHere, false);
  assert.equal(model.canCancel, false);
  assert.match(model.notice?.title ?? "", /이어받았거나 취소/);
});

test("실제 처리: 계산 오류로 실패하면 Failed가 서버에서 읽히고 안내표 문구가 나온다", async () => {
  const s = setup();
  s.engine.engine.compute = () => { throw codedError("SOURCE_ROLE_UNKNOWN", "역할을 알 수 없는 원본"); };
  const runner = s.runnerOf("tab-A");
  await runner.start(s.request);
  await idle(runner);
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "failed");
  const run = s.lists.snapshot("CONTOSO_Runs")[0];
  assert.equal(run.Status, "Failed");
  const expected = explainFailure("Failed", { error: String(run.RunError) }, BATCH);
  assert.ok(expected, "안내표가 이 코드를 설명한다");
  assert.equal(expected.code, "SOURCE_ROLE_UNKNOWN");
  const model = observe(s, runner);
  assert.equal(model.notice, null, "서버가 Failed를 보여 주므로 처리 카드의 안내표 문구가 대신 말한다");
  assert.equal(model.canResume, false);
  assert.equal(model.canCancel, false);
});
