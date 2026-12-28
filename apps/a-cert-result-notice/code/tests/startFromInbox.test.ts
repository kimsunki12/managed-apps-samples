import { appSource } from "./appSource.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appRunModel, type AppRunInput, type LogLike } from "../src/data/appRunProgress.ts";
import type { BatchRequest } from "../src/domain/intake.ts";
import { inboxRoundTable, type InboxRound } from "../src/domain/intakeInbox.ts";
import { startRawProcessing, type RawSource, type RawStartDeps } from "../src/domain/intakeRawStart.ts";
import type { SourceFileInfo } from "../src/domain/sourceBoard.ts";
import { createRunLedger } from "../src/engine/run/index.ts";
import { MemoryListStore } from "../src/engine/run/memoryStore.ts";
import { createMemoryStore } from "../src/engine/store/index.ts";
import { AppRunnerUnavailableError, createAppRunner, QUEUED_MESSAGE, type AppRunner, type BaseDeps } from "../src/pipeline/appRunner.ts";
import { createConcurrencyLimit } from "../src/pipeline/concurrency.ts";
import { restartRefusal, startAppRun, type AppStartDeps, type StartBatchRow } from "../src/pipeline/startFromInbox.ts";
import { START_MAX_SOURCE_BYTES } from "../src/pipeline/startRequest.ts";
import { asyncSha, createFakeAgent, createFakeEngine, createFakeTimers, goodAnswer, RULES, sourceInput } from "./support/pipelineFakes.ts";

const BATCH = "2099-1-PM";
const SERVER_ROOT = "/sites/x/CONTOSO";
const PREFIX = `${SERVER_ROOT}/원천`;
const CRITERIA = "C-test";
const OLD_RUN = "2099-1-PM-R061";
const RULES_TEXT = new TextDecoder().decode(RULES);
const REQUEST: BatchRequest = { key: BATCH, year: 2099, round: 1, examDate: "", field: { std: "PM", online: false } };

const row = (lists: MemoryListStore, key: string): StartBatchRow | undefined => {
  const found = lists.snapshot("CONTOSO_Batches").find(item => item.Title === key);
  if (!found) return undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return { id: key, status: text(found.Status), activeRunId: text(found.ActiveRunId), pendingRunId: text(found.PendingRunId) };
};

function setup(options: { rules?: string | null; agent?: ReturnType<typeof createFakeAgent>; available?: boolean } = {}) {
  const lists = new MemoryListStore();
  const { store, memory } = createMemoryStore();
  const engine = createFakeEngine();
  const agent = options.agent ?? createFakeAgent();
  const sources = [sourceInput("a.xlsx", "원본-1"), sourceInput("b.docx", "원본-2")];
  const ledger = createRunLedger(lists, { owner: "tab-A", criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT });
  const base: BaseDeps = {
    store, ledger, engine: engine.engine, caller: agent.caller, sha256: asyncSha, serverRoot: SERVER_ROOT, concurrency: 1, timers: createFakeTimers().timers,
    readSource: async path => sources.find(source => source.path === path)!.bytes,
  };
  const runner = createAppRunner(options.available === false
    ? { build: () => null, unavailableReason: "엔진 미연결", ledger }
    : { build: () => base, ledger });
  const created: string[] = [];
  const deps: AppStartDeps = {
    runner,
    loadRulesText: async () => (options.rules === undefined ? RULES_TEXT : options.rules),
    sourcePrefix: PREFIX,
    readBatch: async key => row(lists, key),
    createBatch: async batch => { created.push(batch.key); lists.seed("CONTOSO_Batches", { Title: batch.key, Year: batch.year, Round: batch.round, Status: "Empty", CriteriaVersion: CRITERIA }); },
  };
  return { lists, ledger, runner, deps, sources, created, agent, memory, base };
}

const idle = async (runner: AppRunner) => { while (runner.busy()) await new Promise(resolve => setTimeout(resolve, 5)); };
const runsOf = (lists: MemoryListStore) => lists.snapshot("CONTOSO_Runs");
const logOf = (severity: string, code: string, detail = "내용"): LogLike => ({ action: `${severity} · ${code}`, detail });

/** 6명 시험 때 남은 옛 경로 Run(#61): Queued · Step 0 · 표식 로그 없음, 회차는 Processing · PendingRunId=Run */
function seedOldQueuedRun(lists: MemoryListStore) {
  lists.seed("CONTOSO_Runs", { Title: OLD_RUN, BatchKey: BATCH, Status: "Queued", Step: 0, CriteriaVersion: CRITERIA });
  lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Processing", PendingRunId: OLD_RUN, CriteriaVersion: CRITERIA });
}

test("처리 시작: 회차를 만들고 앱 처리를 시작해 끝까지 공개한다(옛 Queued 요청은 만들지 않는다)", async () => {
  const s = setup();
  const progress: string[] = [];
  const { runId } = await startAppRun(REQUEST, s.sources, { ...s.deps, progress: message => progress.push(message) });
  assert.ok(runId);
  assert.deepEqual(s.created, [BATCH]);
  await idle(s.runner);
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "published");
  assert.ok(runsOf(s.lists).every(item => item.Status !== "Queued"), "앱 경로는 Queued Run을 만들지 않는다");
  assert.ok(progress.some(message => message.includes("운영 규칙")) && progress.some(message => message.includes("처리 시작")));
  assert.ok(s.agent.calls.length >= 1, "진단은 에이전트 호출로 받는다");
});

test("처리 시작: 같은 회차가 이미 있으면(빈 회차·취소·실패) 새로 만들지 않고 그 회차로 시작한다", async () => {
  const s = setup();
  s.lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Cancelled", CriteriaVersion: CRITERIA });
  await startAppRun(REQUEST, s.sources, s.deps);
  await idle(s.runner);
  assert.deepEqual(s.created, []);
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "published");
});

test("처리 시작: 이미 공개된 결과가 있는 회차는 다시 돌리지 않는다", async () => {
  const s = setup();
  s.lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Review", ActiveRunId: "2099-1-PM-R009", CriteriaVersion: CRITERIA });
  await assert.rejects(startAppRun(REQUEST, s.sources, s.deps), /이미 공개된 결과가 있는 회차/);
  assert.equal(runsOf(s.lists).length, 0);
  assert.equal(restartRefusal({ id: BATCH }), null);
});

test("처리 시작: 규칙이 없거나 원본이 잘못됐으면 빈 회차를 남기지 않는다", async () => {
  const noRules = setup({ rules: null });
  await assert.rejects(startAppRun(REQUEST, noRules.sources, noRules.deps), /운영 규칙을 찾지 못했습니다/);
  assert.deepEqual(noRules.created, []);
  assert.equal(noRules.lists.snapshot("CONTOSO_Batches").length, 0);

  const outside = setup();
  const elsewhere = [{ ...outside.sources[0], path: "/sites/y/다른폴더/a.xlsx" }];
  await assert.rejects(startAppRun(REQUEST, elsewhere, outside.deps), /원천 폴더의 원본/);
  const pdf = [{ ...outside.sources[0], name: "a.pdf" }];
  await assert.rejects(startAppRun(REQUEST, pdf, outside.deps), /원천 폴더의 원본/);
  const huge = [{ ...outside.sources[0], size: START_MAX_SOURCE_BYTES }];
  await assert.rejects(startAppRun(REQUEST, huge, outside.deps), /원천 폴더의 원본/);
  assert.deepEqual(outside.created, []);
  assert.equal(outside.lists.snapshot("CONTOSO_Batches").length, 0);
});

test("처리 시작: 엔진이 연결돼 있지 않으면 시작하지 않고 이유를 알린다(회차도 만들지 않는다)", async () => {
  const s = setup({ available: false });
  await assert.rejects(startAppRun(REQUEST, s.sources, s.deps), /엔진 미연결/);
  assert.deepEqual(s.created, []);
  await assert.rejects(s.runner.start({ batchKey: BATCH, rulesBytes: RULES, sources: s.sources }), AppRunnerUnavailableError);
});

test("처리 시작: 같은 탭에서 이미 처리 중인 회차를 다시 누르면 「이미 처리 중」으로 막는다", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const s = setup({ agent: createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } }) });
  await startAppRun(REQUEST, s.sources, s.deps);
  assert.equal(s.runner.busy(), true, "처리 중에는 탭 닫기 경고가 켜진다");
  await assert.rejects(startAppRun(REQUEST, s.sources, s.deps), /이미 처리 중입니다/);
  assert.equal(runsOf(s.lists).length, 1, "두 번째 Run을 만들지 않는다");
  release();
  await idle(s.runner);
  assert.equal(s.runner.busy(), false);
});

test("처리 시작: 동시 처리 상한에 걸린 분야는 이 탭에서 기다리고, 차례가 올 때까지 회차 행 · Run을 만들지 않는다", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const s = setup({ agent: createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } }) });
  // 가짜 엔진은 회차 하나만 기억하므로 시작할 때마다 새로 만든다
  const runner = createAppRunner({ build: () => ({ ...s.base, engine: createFakeEngine().engine }), ledger: s.ledger, limiter: createConcurrencyLimit({ max: 1 }) });
  const deps = { ...s.deps, runner };
  const second: BatchRequest = { ...REQUEST, key: "2099-2-PM", round: 2 };
  const progress: string[] = [];

  assert.equal((await startAppRun(REQUEST, s.sources, deps)).kind, "started");
  assert.deepEqual(await startAppRun(second, s.sources, { ...deps, progress: message => progress.push(message) }), { kind: "queued", position: 1 });
  assert.ok(progress.includes(`2099-2-PM: ${QUEUED_MESSAGE}`));
  assert.deepEqual(s.created, [BATCH], "기다리는 분야의 회차 행은 아직 만들지 않는다");
  assert.equal(s.lists.snapshot("CONTOSO_Batches").length, 1);
  assert.equal(runsOf(s.lists).length, 1);
  assert.ok(runsOf(s.lists).every(item => item.Status !== "Queued"), "Queued 같은 새 상태 값을 쓰지 않는다");

  release();
  await idle(runner);
  assert.deepEqual(s.created, [BATCH, "2099-2-PM"], "차례가 오면 그때 회차를 만든다");
  assert.equal(runner.viewOf("2099-2-PM")?.outcome?.status, "published");
  assert.equal(runsOf(s.lists).length, 2);
});

test("옛 경로 Queued Run(#61)이 남은 회차: 새 시작은 잠금으로 막히고 Run·회차 행은 그대로다", async () => {
  const s = setup();
  seedOldQueuedRun(s.lists);
  await assert.rejects(startAppRun(REQUEST, s.sources, s.deps), /이미 처리 중입니다/);
  assert.deepEqual(s.created, []);
  assert.deepEqual(runsOf(s.lists).map(item => [item.Title, item.Status]), [[OLD_RUN, "Queued"]]);
  assert.equal(row(s.lists, BATCH)?.pendingRunId, OLD_RUN);
});

test("옛 경로 Queued Run(#61): findResumable은 찾지만 화면은 표식 로그가 없어 이어서 처리를 보이지 않는다", async () => {
  const s = setup();
  seedOldQueuedRun(s.lists);
  const probe = await s.runner.findResumable(BATCH);
  assert.equal(probe?.runId, OLD_RUN);
  const input: AppRunInput = {
    batchKey: BATCH, run: { runId: OLD_RUN, status: "Queued" }, batch: { pendingRunId: OLD_RUN, activeRunId: "" },
    logs: [logOf("Info", "RUN_STARTED")], view: undefined, available: true, probe,
  };
  const model = appRunModel(input);
  assert.equal(model.appProcessed, false);
  assert.equal(model.canResume, false);
  assert.equal(model.probeResumable, false);
  assert.equal(model.canCancel, false, "앱 처리가 아니므로 앱 처리 패널의 취소는 없다(옛 흐름 요청은 운영자가 손으로 멈춘다 · J68)");
});

test("옛 경로 Queued Run(#61)을 취소한 뒤 다시 시작하면 같은 회차로 새 Run을 만들어 끝까지 간다", async () => {
  const s = setup();
  seedOldQueuedRun(s.lists);
  await s.runner.cancel(BATCH, OLD_RUN);
  const afterCancel = runsOf(s.lists).find(item => item.Title === OLD_RUN);
  assert.equal(afterCancel?.Status, "Cancelled");
  assert.match(String(afterCancel?.RunError), /USER_CANCELLED/);
  assert.equal(row(s.lists, BATCH)?.status, "Cancelled");

  const { runId } = await startAppRun(REQUEST, s.sources, s.deps);
  assert.notEqual(runId, OLD_RUN);
  await idle(s.runner);
  assert.deepEqual(s.created, [], "있던 회차를 그대로 쓴다");
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "published");
  assert.equal(runsOf(s.lists).find(item => item.Title === OLD_RUN)?.Status, "Cancelled", "옛 Run은 취소로 남는다");
});

test("처리 중 한 줄: 탭 닫기 경고(busy) → 현재 처리 취소 → 다시 시작이 이 시작 경로에서 이어진다", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const s = setup({ agent: createFakeAgent({ respond: async call => { await gate; return goodAnswer(call.request); } }) });
  const { runId } = await startAppRun(REQUEST, s.sources, s.deps);
  const view = s.runner.viewOf(BATCH);
  assert.equal(view?.runId, runId);
  assert.equal(s.runner.busy(), true);

  const logs = s.lists.snapshot("CONTOSO_ValidationLogs").filter(item => item.RunId === runId).map(item => logOf(String(item.Severity), String(item.Code), String(item.Detail)));
  const model = appRunModel({ batchKey: BATCH, run: { runId, status: "Running" }, batch: { pendingRunId: runId, activeRunId: "" }, logs, view, available: true });
  assert.equal(model.appProcessed, true, "시작 직후 표식 로그가 남아 진행 화면이 앱 화면으로 바뀐다");
  assert.equal(model.state, "here");
  assert.equal(model.canCancel, true);
  assert.equal(model.cancelRunId, runId);
  assert.ok(model.closeHint);
  assert.equal(model.canResume, false);

  await s.runner.cancel(BATCH, runId);
  release();
  await idle(s.runner);
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "cancelled");
  assert.equal(row(s.lists, BATCH)?.status, "Cancelled");
  assert.equal(s.runner.busy(), false);

  const again = await startAppRun(REQUEST, s.sources, s.deps);
  assert.notEqual(again.runId, runId);
  await idle(s.runner);
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "published");
});

test("처리 중 한 줄: 멈춘(paused) Run은 「이어서 처리」로 같은 Run을 이어가고 새 시작은 잠금으로 막힌다", async () => {
  const s = setup();
  s.memory.failNext("createFile", 3, /\/c002\./, "network");
  await startAppRun(REQUEST, s.sources, s.deps);
  await idle(s.runner);
  const outcome = s.runner.viewOf(BATCH)?.outcome;
  assert.equal(outcome?.status, "paused");
  const pausedRun = outcome && "runId" in outcome ? outcome.runId : "";
  assert.ok(pausedRun);
  await assert.rejects(startAppRun(REQUEST, s.sources, s.deps), /이미 처리 중입니다/, "멈춘 Run이 있으면 새 시작이 아니라 이어서 처리를 쓴다");

  s.runner.dismiss(BATCH);
  const probe = await s.runner.findResumable(BATCH);
  assert.equal(probe?.runId, pausedRun);

  const ack = await s.runner.resume(BATCH);
  assert.deepEqual(ack, { kind: "started", runId: pausedRun });
  await idle(s.runner);
  assert.equal(s.runner.viewOf(BATCH)?.outcome?.status, "published");
  assert.equal(runsOf(s.lists).length, 1, "이어서 처리는 새 Run을 만들지 않고 같은 Run을 끝낸다");
});

test("앱 모드 시작: 기준 정보 통합파일도 읽고, 한도는 10,000,000 미만이며, 공통 검사는 처리 요청 기준이다", async () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/intakePlanSample.json", import.meta.url), "utf8")) as {
    shared: { hr: string };
    sittings: { field: string; round: number; online: boolean; files: Record<string, string | null> }[];
  };
  const root = "/sites/x/CONTOSO/원천/2026-1";
  const at = (name: string, folder?: string): SourceFileInfo => ({ name, modified: "2026-11-02T01:00:00Z", serverRelativePath: `${root}/${folder ? `${folder}/` : ""}${name}`, ...(folder ? { folder } : {}) });
  const pm = fixture.sittings.find(item => item.field === "PM" && item.round === 1 && !item.online)!;
  const fieldFiles = ["quiz", "results", "links", "word"].map(role => pm.files[role]).filter((name): name is string => !!name).map(name => at(name, "PM"));
  const criteria = "2026 기술인증제 및 기준 정보 통합파일.xlsx";
  const round = (extra: SourceFileInfo[]): InboxRound => ({ key: "2026-1", files: [at(fixture.shared.hr), ...extra, ...fieldFiles], fieldFolders: ["PM"] });

  const run = async (extra: SourceFileInfo[], size: number, app: RawStartDeps["app"]) => {
    const log = { read: [] as string[], sources: [] as RawSource[] };
    const deps: RawStartDeps = {
      existingKeys: new Set(),
      readFile: async ref => { log.read.push(ref.name); return new Uint8Array(size).fill(7); },
      sha256: async bytes => createHash("sha256").update(bytes).digest("hex"),
      createRawRun: async (_request, sources) => { log.sources = sources; },
      progress: () => {},
      app,
    };
    const table = inboxRoundTable(round(extra))!;
    const outcome = await startRawProcessing(round(extra), table, ["2026-1-PM"], deps);
    return { outcome, log };
  };

  const appMode = await run([at(criteria)], 10, { maxFileBytes: START_MAX_SOURCE_BYTES - 1 });
  assert.equal(appMode.outcome.status, "done");
  assert.ok(appMode.log.read.includes(criteria), "앱이 직접 처리하므로 기준 정보 통합파일도 읽어 올린다");
  assert.ok(appMode.log.sources.some(item => item.name === criteria));

  const oldMode = await run([at(criteria)], 10, undefined);
  assert.ok(!oldMode.log.read.includes(criteria), "옛 방식은 그대로: 스킬 사본을 쓰므로 읽지 않는다");

  const noCriteria = await run([], 10, { maxFileBytes: START_MAX_SOURCE_BYTES - 1 });
  assert.equal(noCriteria.outcome.status, "refused", "앱 처리는 기준 정보 통합파일이 도착해야 시작한다(없으면 변환이 멈춘다)");

  const mid = await run([at(criteria)], 9_900_000, { maxFileBytes: START_MAX_SOURCE_BYTES - 1 });
  assert.equal(mid.outcome.status, "done", "옛 한도(3,000,000)를 넘어도 10,000,000 미만이면 읽는다");
  const big = await run([at(criteria)], START_MAX_SOURCE_BYTES, { maxFileBytes: START_MAX_SOURCE_BYTES - 1 });
  assert.equal(big.outcome.status, "refused");
  assert.deepEqual(big.log.sources, []);
});

test("화면 연결: 앱 처리가 켜져 있으면 처리 시작이 startAppRun으로, 꺼져 있으면 옛 경로로 간다", () => {
  const app = appSource();
  assert.match(app, /createRawRun: appRunner\.available \? startInApp : queueFromInbox/);
  assert.match(app, /app: appRunner\.available \? \{ maxFileBytes: START_MAX_SOURCE_BYTES - 1 \} : undefined/);
  assert.match(app, /await startAppRun\(request, sources, \{\s*runner: appRunner,/);
  assert.match(app, /loadRulesHistory\(\)\)\[0\]/);
  assert.match(app, /openBatch\(request\.key, \(\) => \{ setNav\("status"\); scrollToProgress\(\); \}\)/);
  assert.match(app, /existingKeys: \(\) => new Set\(appRunner\.available \? batches\.filter\(b => b\.activeRunId\)/);
  assert.match(app, /async function queueFromInbox/, "옛 경로는 엔진이 연결되지 않은 빌드를 위해 그대로 둔다");
  const hook = readFileSync(new URL("../src/components/useAppRun.ts", import.meta.url), "utf8");
  assert.match(hook, /beforeunload/);
  assert.match(hook, /appRunner\.resume\(batchKey\)/);
  assert.match(hook, /appRunner\.cancel\(batchKey, cancelRunId\)/);
});
