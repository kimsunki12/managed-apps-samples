import assert from "node:assert/strict";
import test from "node:test";
import { createRunLedger } from "../src/engine/run/index.ts";
import { MemoryListStore } from "../src/engine/run/memoryStore.ts";
import { createMemoryStore } from "../src/engine/store/index.ts";
import { AppRunnerUnavailableError, computeText, createAppRunner, outcomeMessage, QUEUED_MESSAGE, stageText, type AppRunnerDeps, type AppRunView, type BaseDeps, type StartAck } from "../src/pipeline/appRunner.ts";
import { createConcurrencyLimit } from "../src/pipeline/concurrency.ts";
import { DiagnosisError } from "../src/pipeline/diagnosis.ts";
import type { PipelineOutcome } from "../src/pipeline/runner.ts";
import { asyncSha, createFakeAgent, createFakeEngine, createFakeTimers, goodAnswer, RULES, sourceInput } from "./support/pipelineFakes.ts";

const BATCH = "2099-1-PM";
const SERVER_ROOT = "/sites/x/CONTOSO";
const CRITERIA = "C-test";

function setup() {
  const lists = new MemoryListStore();
  lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Empty", CriteriaVersion: CRITERIA });
  const { store, memory } = createMemoryStore();
  const engine = createFakeEngine();
  const agent = createFakeAgent();
  const sources = [sourceInput("a.xlsx", "원본-1"), sourceInput("b.docx", "원본-2")];
  const ledger = createRunLedger(lists, { owner: "tab-A", criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT });
  const base: BaseDeps = {
    store, ledger, engine: engine.engine, caller: agent.caller, sha256: asyncSha, serverRoot: SERVER_ROOT, concurrency: 1, timers: createFakeTimers().timers,
    readSource: async path => sources.find(source => source.path === path)!.bytes,
  };
  return { lists, store, memory, engine, agent, sources, ledger, base, request: { batchKey: BATCH, rulesBytes: RULES, sources } };
}

test("변환·채점 진행 이벤트가 화면 상태(compute)와 한 줄 문구로 나오고, 다음 단계로 넘어가면 지워진다", async () => {
  const s = setup();
  const engine: BaseDeps["engine"] = {
    ...s.base.engine,
    compute: request => {
      request.onProgress?.({ phase: "convert", label: "원본 변환" });
      request.onProgress?.({ phase: "score", done: 40, total: 100 });
      return s.base.engine.compute(request);
    },
  };
  const runner = createAppRunner({ build: () => ({ ...s.base, engine }), ledger: s.ledger });
  const texts: string[] = [];
  runner.subscribe(() => { const view = runner.viewOf(BATCH); if (view?.compute) texts.push(`${view.compute.phase}|${view.message}`); });
  await runner.start(s.request);
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(texts, ["convert|원본 변환", "score|채점 40/100"]);
  assert.equal(runner.viewOf(BATCH)?.compute, undefined, "처리가 변환 단계를 벗어나면 진행 표시를 치운다");
  assert.equal(computeText({ phase: "score" }), "채점");
  assert.equal(computeText({ phase: "convert", done: 2, total: 5 }), "원본 변환 2/5");
});

test("시작하면 진행 상황을 구독자에게 알리고, 끝나면 결과 메시지를 남긴다", async () => {
  const s = setup();
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  const snapshots: AppRunView[] = [];
  runner.subscribe(() => { const view = runner.viewOf(BATCH); if (view) snapshots.push(view); });
  const ack = await runner.start(s.request);
  assert.equal(ack.kind, "started");
  // 시작 확인 뒤에도 처리는 계속 돈다 — 끝날 때까지 기다린다
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  const last = runner.viewOf(BATCH)!;
  assert.equal(last.phase, "done");
  assert.equal(last.outcome?.status, "published");
  assert.match(last.message, /처리를 마쳤습니다/);
  assert.equal(last.chunk?.done, last.chunk?.total);
  assert.ok(snapshots.some(view => view.phase === "running" && !!view.runId));
  assert.ok(snapshots.some(view => view.stage === "diagnose"));
});

test("처리 중에는 busy가 켜져 탭 닫기 경고를 걸 수 있고, 같은 회차를 이 탭에서 또 시작하지 못한다", async () => {
  const s = setup();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } });
  const runner = createAppRunner({ build: () => ({ ...s.base, caller: slow.caller }), ledger: s.ledger });
  const first = await runner.start(s.request);
  assert.equal(first.kind, "started");
  assert.equal(runner.busy(), true);
  const second = await runner.start(s.request);
  assert.deepEqual(second, { kind: "ended", outcome: { status: "locked" } });
  release();
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "published");
});

test("이 탭에서 취소하면 처리가 Run을 취소로 기록하고 멈춘다", async () => {
  const s = setup();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } });
  const runner = createAppRunner({ build: () => ({ ...s.base, caller: slow.caller }), ledger: s.ledger });
  const ack = await runner.start(s.request);
  assert.equal(ack.kind, "started");
  await runner.cancel(BATCH, (ack as { runId: string }).runId);
  release();
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "cancelled");
  assert.equal(s.lists.snapshot("CONTOSO_Runs")[0].Status, "Cancelled");
  assert.ok(!s.memory.paths().some(path => path.endsWith("/result-index.json")), "취소된 처리는 색인을 공개하지 않습니다");
});

test("다른 탭이 도는 Run은 이 탭에서 RunLedger로 직접 취소하고, 이미 취소돼 있어도 오류로 보이지 않는다", async () => {
  const s = setup();
  const other = createRunLedger(s.lists, { owner: "tab-B", criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT });
  const handle = await other.claimBatch(BATCH);
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  await runner.cancel(BATCH, handle.runId);
  assert.equal(s.lists.snapshot("CONTOSO_Runs")[0].Status, "Cancelled");
  await runner.cancel(BATCH, handle.runId);
});

test("다른 탭이 이미 처리 중이면 시작하지 않고 locked로 끝난다", async () => {
  const s = setup();
  const other = createRunLedger(s.lists, { owner: "tab-B", criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT });
  await other.claimBatch(BATCH);
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  const ack = await runner.start(s.request);
  assert.equal(ack.kind, "ended");
  assert.equal((ack as { outcome: PipelineOutcome }).outcome.status, "locked");
  assert.equal(runner.busy(), false);
  assert.match(runner.viewOf(BATCH)!.message, /이미 다른 곳에서 처리 중/);
});

test("연결이 끊겨 멈춘 처리는 같은 러너의 resume으로 이어서 끝낸다", async () => {
  const s = setup();
  s.memory.failNext("createFile", 3, /\/c002\./, "network");
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  await runner.start(s.request);
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "paused");
  assert.equal(runner.viewOf(BATCH)?.resumable, true);
  assert.match(runner.viewOf(BATCH)!.message, /이어서 처리/);
  // 탭을 다시 연 화면은 같은 질문을 RunLedger에서 읽는다
  const waiting = await runner.findResumable(BATCH);
  assert.ok(waiting && waiting.lock !== "other-live" && waiting.runId === (runner.viewOf(BATCH)!.outcome as { runId: string }).runId);
  const ack = await runner.resume(BATCH);
  assert.equal(ack.kind, "started");
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "published");
  assert.equal(runner.viewOf(BATCH)?.resumed, true);
  assert.equal(runner.viewOf(BATCH)?.resumable, false);
  assert.equal(await runner.findResumable(BATCH), null);
});

test("진행 표시에 AI 진단 호출 요약(호출 · 다시 보냄 · 다시 쓰기 · 기다림)이 쌓인다", async () => {
  const s = setup();
  const flaky = createFakeAgent({ respond: async call => (call.index === 1 ? "깨진 답" : goodAnswer(call.request)) });
  const runner = createAppRunner({ build: () => ({ ...s.base, caller: flaky.caller }), ledger: s.ledger });
  await runner.start(s.request);
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  const view = runner.viewOf(BATCH)!;
  assert.equal(view.outcome?.status, "published");
  assert.equal(view.resumable, false);
  assert.ok(view.diagnosis && view.diagnosis.calls >= flaky.calls.length - 1 && view.diagnosis.retries === 1 && view.diagnosis.waitMs === null);
});

test("엔진이 연결되지 않았으면 시작하지 못하고 사유를 보인다", async () => {
  const s = setup();
  const runner = createAppRunner({ build: () => null, unavailableReason: "변환 · 채점 · 산출물 엔진이 아직 앱에 연결되지 않았습니다.", ledger: s.ledger });
  assert.equal(runner.available, false);
  assert.match(runner.unavailableReason, /엔진/);
  await assert.rejects(() => runner.start(s.request), AppRunnerUnavailableError);
  assert.equal(runner.busy(), false);
  assert.equal(runner.views().length, 0);
});

test("끝난 결과는 dismiss로 치우고, 처리 중인 것은 치워지지 않는다", async () => {
  const s = setup();
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  await runner.start(s.request);
  runner.dismiss(BATCH);
  assert.ok(runner.viewOf(BATCH), "처리 중인 회차의 표시는 치우지 않는다");
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  runner.dismiss(BATCH);
  assert.equal(runner.viewOf(BATCH), undefined);
});

test("구독을 해지하면 더는 알리지 않는다", async () => {
  const s = setup();
  const runner = createAppRunner({ build: () => s.base, ledger: s.ledger });
  let count = 0;
  const unsubscribe = runner.subscribe(() => { count += 1; });
  unsubscribe();
  await runner.start(s.request);
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(count, 0);
});

test("결과 문구는 내부 용어 없이 모든 결과를 설명한다", () => {
  const outcomes: PipelineOutcome[] = [
    { status: "published", runId: "r", resultCount: 30, chunkCount: 3 },
    { status: "held", runId: "r", failure: { code: "REVIEW_LIMIT_EXCEEDED", detail: "검수 대상이 너무 많아 멈췄습니다." } },
    { status: "paused", runId: "r", failure: { code: "APP_CONNECTION_LOST", detail: "x" } },
    { status: "failed", runId: "r", failure: { code: "APP_SAVE_FAILED", detail: "저장하지 못했습니다." }, recorded: true },
    { status: "cancelled", runId: "r" }, { status: "lock-lost", runId: "r" }, { status: "locked" }, { status: "nothing-to-resume" },
  ];
  for (const outcome of outcomes) {
    const text = outcomeMessage(outcome);
    assert.ok(text.length >= 10, outcome.status);
    assert.doesNotMatch(text, /세션|라이브|SHA|해시|커밋|FL-M/, outcome.status);
  }
  assert.equal(stageText("diagnose"), "AI 진단 문장 작성");
});

// ───────────── 동시 처리 상한(J94) ─────────────

const keyOf = (n: number) => `2099-${n}-PM`;

/** 여러 회차와 함께, 문이 열릴 때까지(또는 취소될 때까지) 진단 답을 주지 않는 러너 구성 */
function setupMany(count: number) {
  const s = setup();
  for (let n = 2; n <= count; n++) s.lists.seed("CONTOSO_Batches", { Title: keyOf(n), Year: 2099, Round: n, Status: "Empty", CriteriaVersion: CRITERIA });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const caller: BaseDeps["caller"] = (prompt, signal) => new Promise((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DiagnosisError("aborted", "aborted")), { once: true });
    void gate.then(() => resolve(goodAnswer(JSON.parse(prompt))));
  });
  let at = Date.UTC(2099, 0, 1);
  const pending: { fn: () => void; due: number }[] = [];
  const clock = {
    now: () => at,
    schedule: (fn: () => void, ms: number) => { const item = { fn, due: at + ms }; pending.push(item); return item; },
    cancel: (item: unknown) => { const index = pending.indexOf(item as { fn: () => void; due: number }); if (index >= 0) pending.splice(index, 1); },
    advance(ms: number) {
      at += ms;
      for (const item of [...pending].filter(entry => entry.due <= at)) { pending.splice(pending.indexOf(item), 1); item.fn(); }
    },
  };
  const lines: string[] = [];
  const prepared: string[] = [];
  const ledgerCalls: string[] = [];
  const ledger: AppRunnerDeps["ledger"] = {
    cancel: runId => { ledgerCalls.push(`cancel ${runId}`); return s.ledger.cancel(runId); },
    findResumable: key => { ledgerCalls.push(`find ${key}`); return s.ledger.findResumable(key); },
  };
  // 가짜 엔진은 한 번에 회차 하나만 기억하므로 시작할 때마다 새로 만든다
  const make = (limiter = createConcurrencyLimit(clock), extra: Partial<AppRunnerDeps> = {}) =>
    createAppRunner({ build: () => ({ ...s.base, engine: createFakeEngine().engine, caller }), ledger, limiter, log: line => lines.push(line), now: clock.now, ...extra });
  const request = (n: number) => ({ ...s.request, batchKey: keyOf(n) });
  const prepare = (n: number) => async (waited: boolean) => { prepared.push(`${keyOf(n)}${waited ? " waited" : ""}`); };
  const runRows = () => s.lists.snapshot("CONTOSO_Runs").length;
  return { ...s, release, clock, lines, prepared, ledgerCalls, make, request, prepare, runRows };
}

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check(), label);
}

test("6개를 시작하면 4개만 돌고 2개는 이 탭에서 기다리며, 기다리는 동안 서버에 아무것도 쓰지 않고, 하나가 끝나면 다음이 저절로 시작한다", async () => {
  const s = setupMany(6);
  const runner = s.make();
  const acks: StartAck[] = [];
  for (let n = 1; n <= 6; n++) acks.push(await runner.start(s.request(n), { prepare: s.prepare(n) }));
  assert.deepEqual(acks.slice(0, 4).map(ack => ack.kind), ["started", "started", "started", "started"]);
  assert.deepEqual(acks.slice(4), [{ kind: "queued", position: 1 }, { kind: "queued", position: 2 }]);
  assert.equal(runner.busy(), true);
  assert.deepEqual(runner.views().filter(view => view.phase === "queued").map(view => [view.batchKey, view.position]), [[keyOf(5), 1], [keyOf(6), 2]]);
  assert.equal(runner.viewOf(keyOf(5))!.message, QUEUED_MESSAGE);
  // 대기 중인 분야는 회차 행 만들기(prepare)도 Run · 잠금도 만들지 않는다
  assert.deepEqual(s.prepared, [keyOf(1), keyOf(2), keyOf(3), keyOf(4)]);
  assert.equal(s.runRows(), 4);
  assert.deepEqual(s.ledgerCalls, []);

  await runner.cancel(keyOf(2), (acks[1] as { runId: string }).runId);
  await until(() => runner.viewOf(keyOf(5))?.phase === "running", "앞 분야가 끝나면 대기 1번이 시작한다");
  assert.equal(runner.viewOf(keyOf(2))?.outcome?.status, "cancelled");
  assert.deepEqual(s.prepared.slice(4), [`${keyOf(5)} waited`], "차례가 온 뒤에야 회차 행을 만든다");
  assert.equal(runner.viewOf(keyOf(6))?.position, 1, "남은 대기 순서를 다시 매긴다");
  assert.equal(s.runRows(), 5);

  s.release();
  await until(() => !runner.busy(), "모두 끝난다");
  for (const n of [1, 3, 4, 5, 6]) assert.equal(runner.viewOf(keyOf(n))?.outcome?.status, "published", keyOf(n));
  assert.ok(s.lines.some(line => line.startsWith(`[동시처리] queue ${keyOf(5)} position=1 limit=4 running=4 queued=1`)), s.lines.join("\n"));
  assert.ok(s.lines.some(line => line.startsWith(`[동시처리] start ${keyOf(6)} limit=4`)));
  assert.ok(s.lines.some(line => line.startsWith(`[동시처리] end ${keyOf(2)} status=cancelled`)));
});

test("429로 상한이 줄면 도는 분야는 그대로 두고 새로 시작하지 않다가, 3분 동안 429가 없으면 하나 늘려 다음을 시작한다", async () => {
  const s = setupMany(6);
  const limiter = createConcurrencyLimit(s.clock);
  const runner = s.make(limiter);
  const acks: StartAck[] = [];
  for (let n = 1; n <= 4; n++) acks.push(await runner.start(s.request(n)));
  limiter.throttled("sharepoint");
  s.clock.advance(5_000);
  limiter.throttled("sharepoint");
  assert.equal(limiter.limit(), 3, "30초 안의 429는 한 번만 줄인다");
  assert.equal(runner.views().filter(view => view.phase === "running").length, 4, "줄여도 도는 분야는 멈추지 않는다");
  assert.equal((await runner.start(s.request(5))).kind, "queued");
  assert.equal((await runner.start(s.request(6))).kind, "queued");

  await runner.cancel(keyOf(1), (acks[0] as { runId: string }).runId);
  await until(() => runner.viewOf(keyOf(1))?.phase === "done", "1번이 끝난다");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(runner.viewOf(keyOf(5))?.phase, "queued", "도는 수(3)가 상한(3) 미만이 될 때까지 시작하지 않는다");

  await runner.cancel(keyOf(2), (acks[1] as { runId: string }).runId);
  await until(() => runner.viewOf(keyOf(5))?.phase === "running", "도는 수가 상한 미만이 되면 시작한다");
  assert.equal(runner.viewOf(keyOf(6))?.phase, "queued");

  s.clock.advance(180_000);
  assert.equal(limiter.limit(), 4);
  await until(() => runner.viewOf(keyOf(6))?.phase === "running", "상한이 늘면 기다리던 분야를 시작한다");
  assert.ok(s.lines.some(line => line.startsWith("[동시처리] limit 4->3 429 sharepoint")), s.lines.join("\n"));
  assert.ok(s.lines.some(line => line.startsWith("[동시처리] limit 3->4 429 없이 3분")));
  s.release();
  await until(() => !runner.busy(), "모두 끝난다");
});

test("대기에서 빼면 서버 · 잠금 호출 없이 사라지고, 「이어서 처리」도 같은 자리를 기다렸다 기존 Run으로 이어간다", async () => {
  const s = setupMany(3);
  const runner = s.make(createConcurrencyLimit({ ...s.clock, max: 1 }));
  const first = await runner.start(s.request(1));
  assert.equal(first.kind, "started");
  assert.deepEqual(await runner.start(s.request(2), { prepare: s.prepare(2) }), { kind: "queued", position: 1 });
  assert.deepEqual(await runner.resume(keyOf(3)), { kind: "queued", position: 2 });
  assert.equal(runner.viewOf(keyOf(3))?.resumed, true);
  assert.deepEqual(await runner.start(s.request(2)), { kind: "ended", outcome: { status: "locked" } }, "대기 중인 회차를 또 넣지 않는다");

  await runner.cancel(keyOf(2), "");
  assert.equal(runner.viewOf(keyOf(2)), undefined);
  assert.equal(runner.unqueue(keyOf(2)), false);
  assert.equal(runner.viewOf(keyOf(3))?.position, 1);
  assert.deepEqual(s.ledgerCalls, [], "대기에서 빼기는 RunLedger를 부르지 않는다");
  assert.deepEqual(s.prepared, []);
  assert.equal(s.runRows(), 1);

  s.release();
  await until(() => !runner.busy(), "모두 끝난다");
  assert.equal(runner.viewOf(keyOf(1))?.outcome?.status, "published");
  // 이어갈 Run이 없는 회차라 새 Run을 만들지 않고 끝난다 — resume은 resumePipeline(기존 Run)만 쓴다
  assert.equal(runner.viewOf(keyOf(3))?.outcome?.status, "nothing-to-resume");
  assert.deepEqual(s.prepared, [], "빼낸 분야는 끝내 시작하지 않는다");
  assert.equal(s.runRows(), 1);
});

test("AI 진단이 「몰려서 거절」을 받으면 기다림을 보이고 429 신호로도 알린다", async () => {
  const s = setup();
  const reports: string[] = [];
  let first = true;
  const caller: BaseDeps["caller"] = async prompt => {
    if (first) { first = false; throw new DiagnosisError("throttled", "429 Too Many Requests"); }
    return goodAnswer(JSON.parse(prompt));
  };
  const runner = createAppRunner({
    build: () => ({ ...s.base, caller, diagSleep: async () => undefined }), ledger: s.ledger,
    throttle: { report: source => { reports.push(source); } },
  });
  await runner.start(s.request);
  while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runner.viewOf(BATCH)?.outcome?.status, "published");
  assert.deepEqual(reports, ["ai"]);
});
