import assert from "node:assert/strict";
import test from "node:test";
import { parseResultIndex } from "../src/data/resultIndex.ts";
import { resumePipeline, startPipeline, RULES_STORED_NAME, APP_PROCESSING_MARKER, type PipelineDeps, type PipelineEvent } from "../src/pipeline/runner.ts";
import { DiagnosisError } from "../src/pipeline/diagnosis.ts";
import {
  asyncSha, codedError, createFakeAgent, createFakeEngine, createFakeLedger, createFakeStore, createFakeTimers, createLedgerState, goodAnswer,
  readJson, RULES, sha, sourceInput, type FakeAgentOptions, type FakeEngineOptions, type FakeLedgerState,
} from "./support/pipelineFakes.ts";

const BATCH = "2099-1-PM";
const SERVER_ROOT = "/sites/x/CONTOSO";

function setup(options: { engine?: FakeEngineOptions; agent?: FakeAgentOptions; ledgerState?: FakeLedgerState; owner?: string; concurrency?: number; readSource?: PipelineDeps["readSource"] } = {}) {
  const fakeEngine = createFakeEngine(options.engine);
  const store = createFakeStore();
  const state = options.ledgerState ?? createLedgerState();
  const ledger = createFakeLedger(state, options.owner ?? "tab-A");
  const agent = createFakeAgent(options.agent);
  const timers = createFakeTimers();
  const events: PipelineEvent[] = [];
  const sources = [sourceInput("a.xlsx", "원본-1"), sourceInput("b.docx", "원본-2")];
  const deps: PipelineDeps = {
    store: store.store, ledger: ledger.ledger, engine: fakeEngine.engine, caller: agent.caller, sha256: asyncSha,
    serverRoot: SERVER_ROOT, concurrency: options.concurrency ?? 2, timers: timers.timers, onEvent: event => events.push(event),
    readSource: options.readSource ?? (async path => {
      const found = sources.find(source => source.path === path);
      if (!found) throw codedError("NOT_FOUND");
      return found.bytes;
    }),
  };
  const request = { batchKey: BATCH, rulesBytes: RULES, sources };
  return { ...fakeEngine, store, state, ledger, agent, timers, events, deps, request, sources };
}

const run = (s: ReturnType<typeof setup>) => [...s.state.runs.values()][0];

test("정상 처리: 25명 → 구간 3개 저장·색인이 맨 마지막·Run 공개", async () => {
  const s = setup();
  const outcome = await startPipeline(s.request, s.deps);
  assert.deepEqual(outcome, { status: "published", runId: "run-1", resultCount: 25, chunkCount: 3 });
  const folder = `${BATCH}/run-1`;
  const stored = run(s);
  assert.equal(stored.status, "AwaitingReview");
  assert.equal(stored.step, 4);
  assert.equal(stored.resultCount, 25);
  assert.equal(stored.chunkCount, 3);
  // 규칙 파일 + 원본 매니페스트(규칙이 첫 항목)
  assert.equal(stored.manifest[0].fileName, "contoso-rules.json");
  assert.equal(stored.manifest[0].serverRelativePath, `${SERVER_ROOT}/${folder}/${RULES_STORED_NAME}`);
  assert.deepEqual(stored.manifest.slice(1).map(item => item.fileName), ["a.xlsx", "b.docx"]);
  assert.ok(s.store.files.has(`${folder}/${RULES_STORED_NAME}`));
  assert.ok(stored.logs.some(log => log.code === APP_PROCESSING_MARKER));
  assert.ok(stored.logs.some(log => log.code === "DETERMINISTIC_PROCESSING_COMPLETED"));
  assert.ok(stored.logs.some(log => log.code === "PREPARED_ARTIFACTS_VERIFIED"));
  assert.equal(stored.logs.filter(log => log.code === "APP_CHUNK_SAVED").length, 3);
  // 색인이 맨 마지막, 구간 meta는 임시 이름 되읽기(atomic)
  const order = s.store.puts.map(put => put.path.slice(folder.length + 1));
  assert.equal(order.at(-1), "result-index.json");
  assert.ok(s.store.puts.filter(put => put.path.endsWith(".meta.json")).every(put => put.atomic));
  const index = parseResultIndex(readJson(s.store.files.get(`${folder}/result-index.json`)!), "run-1", BATCH);
  assert.equal(index.headcount, 25);
  assert.equal(index.inputHash, stored.inputHash);
  for (const file of [...index.common, ...index.chunks.flatMap(chunk => [chunk.meta, ...chunk.files])]) {
    assert.equal(sha(s.store.files.get(`${folder}/${file.name}`)!), file.sha256);
  }
  // 단계는 올라가기만 한다
  assert.deepEqual(s.ledger.calls.filter(call => call.startsWith("setStep")), ["setStep:1", "setStep:2", "setStep:3"]);
  assert.equal(s.agent.calls.length, 5);
  assert.equal(s.events.filter(event => event.type === "chunk").length, 3);
});

test("연결이 끊기면 일시 중단하고, 이어하기는 끝난 구간을 다시 만들지 않는다", async () => {
  const s = setup({ concurrency: 1 });
  const folder = `${BATCH}/run-1`;
  let failing = true;
  s.store.hooks.beforePut = path => {
    if (failing && path.startsWith(`${folder}/c002.`)) throw codedError("WRITE_FAILED", "network");
  };
  const first = await startPipeline(s.request, s.deps);
  assert.equal(first.status, "paused");
  assert.equal((first as { failure: { code: string } }).failure.code, "APP_CONNECTION_LOST");
  assert.equal(run(s).status, "Running");
  assert.equal(run(s).lockOwner, null);
  assert.ok(run(s).logs.some(log => log.severity === "Warning" && log.code === "APP_CONNECTION_LOST"));
  assert.ok(!s.store.files.has(`${folder}/result-index.json`));
  const builtBefore = s.calls.built.length;
  const agentBefore = s.agent.calls.length;

  failing = false;
  const second = await resumePipeline(BATCH, s.deps);
  assert.deepEqual(second, { status: "published", runId: "run-1", resultCount: 25, chunkCount: 3 });
  // 구간 1은 건너뛰고 2·3만 다시 진단·저장했다(10명 구간은 5명씩 2번, 5명 구간은 1번 호출)
  assert.deepEqual(s.calls.built.slice(builtBefore).map(item => item.no), [2, 3]);
  assert.equal(s.agent.calls.length - agentBefore, 3);
  const resumedChunks = s.events.filter(event => event.type === "chunk" && event.resumed);
  assert.equal(resumedChunks.length, 1);
  // 처음 중단된 구간 2의 새 시도는 번호를 올려 만든다(기존 파일을 덮어쓰지 않는다)
  assert.equal(run(s).status, "AwaitingReview");
  assert.equal(run(s).manifest.length, 3);
});

test("이어하기에서 이미 저장된 구간 파일이 어긋났으면 다음 시도 번호로 다시 만든다", async () => {
  const s = setup({ concurrency: 1 });
  const folder = `${BATCH}/run-1`;
  let failing = true;
  s.store.hooks.beforePut = path => { if (failing && path.startsWith(`${folder}/c003.`)) throw codedError("WRITE_FAILED"); };
  assert.equal((await startPipeline(s.request, s.deps)).status, "paused");
  // 구간 1의 diag 파일이 저장소에서 바뀌었다
  const target = `${folder}/c001.a1.diag.p01.json`;
  s.store.files.set(target, new TextEncoder().encode('{"tampered":true}'));
  failing = false;
  const outcome = await resumePipeline(BATCH, s.deps);
  assert.equal(outcome.status, "published");
  assert.ok(s.calls.built.some(item => item.no === 1 && item.attempt === 2));
  const index = parseResultIndex(readJson(s.store.files.get(`${folder}/result-index.json`)!), "run-1", BATCH);
  assert.equal(index.chunks[0].attempt, 2);
  // 바뀐 기존 파일은 그대로 남겨 둔다(덮어쓰지 않음)
  assert.equal(new TextDecoder().decode(s.store.files.get(target)!), '{"tampered":true}');
});

test("두 번째 탭은 같은 회차를 시작·이어하기 할 수 없다", async () => {
  const state = createLedgerState();
  const a = setup({ ledgerState: state, owner: "tab-A" });
  const b = setup({ ledgerState: state, owner: "tab-B" });
  // A가 처리 중인 것처럼: 에이전트가 오래 걸리는 동안 B가 시도
  let release: () => void = () => undefined;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const slow = setup({ ledgerState: state, owner: "tab-A", agent: { respond: async call => { await wait; return goodAnswer(call.request); } } });
  const running = startPipeline(slow.request, slow.deps);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await startPipeline(b.request, b.deps), { status: "locked", blockingRunId: "run-1" });
  assert.deepEqual(await resumePipeline(BATCH, b.deps), { status: "locked", blockingRunId: "run-1" });
  release();
  assert.equal((await running).status, "published");
  assert.equal(a.agent.calls.length + b.agent.calls.length, 0);
});

test("사용자 취소: 진행을 멈추고 ledger.cancel을 부르며 더는 쓰지 않는다", async () => {
  const controller = new AbortController();
  const s = setup({
    concurrency: 1,
    agent: { respond: call => { if (call.index === 2) controller.abort(); return goodAnswer(call.request); } },
  });
  const outcome = await startPipeline(s.request, { ...s.deps, signal: controller.signal });
  assert.deepEqual(outcome, { status: "cancelled", runId: "run-1" });
  assert.equal(run(s).status, "Cancelled");
  assert.ok(s.ledger.calls.includes("cancel"));
  assert.ok(!s.store.files.has(`${BATCH}/run-1/result-index.json`));
  assert.ok(!s.ledger.calls.some(call => call.startsWith("recordFailure")));
});

test("다른 탭이 취소하면 다음 하트비트에서 잠금 상실로 멈추고 아무것도 쓰지 않는다", async () => {
  const state = createLedgerState();
  let s!: ReturnType<typeof setup>;
  s = setup({
    ledgerState: state, concurrency: 1,
    agent: {
      respond: async call => {
        if (call.index === 1) {
          const other = createFakeLedger(state, "tab-B");
          await other.ledger.cancel("run-1");
          s.timers.tick();
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return goodAnswer(call.request);
      },
    },
  });
  const outcome = await startPipeline(s.request, s.deps);
  assert.deepEqual(outcome, { status: "lock-lost", runId: "run-1" });
  assert.ok(!s.ledger.calls.some(call => call.startsWith("recordFailure") || call === "release" || call === "complete"));
  assert.equal(run(s).status, "Cancelled");
});

test("하트비트가 오래 실패하면 스스로 멈추고 이어하기가 가능하게 둔다", async () => {
  const s = setup({
    concurrency: 1,
    agent: {
      respond: async call => {
        for (let i = 0; i < 4; i += 1) { s.timers.tick(); await new Promise(resolve => setTimeout(resolve, 5)); }
        return goodAnswer(call.request);
      },
    },
  });
  const failing = createFakeLedger(s.state, "tab-A", { heartbeat: () => { throw new Error("offline"); } });
  const outcome = await startPipeline(s.request, { ...s.deps, ledger: failing.ledger, heartbeatMs: 20_000, maxSilentMs: 40_000 });
  assert.equal(outcome.status, "paused");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "APP_CONNECTION_LOST");
  assert.equal(run(s).status, "Running");
  assert.equal(run(s).lockOwner, null);
  assert.ok(s.events.some(event => event.type === "heartbeat-problem"));
});

test("저장본이 쓴 내용과 다르면(VERIFY_MISMATCH) 우회 없이 실패로 끝낸다", async () => {
  const s = setup({ concurrency: 1 });
  s.store.hooks.beforePut = path => { if (path.includes("c002.a1.diag")) throw codedError("VERIFY_MISMATCH", "readback"); };
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal(outcome.status, "failed");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "RESULT_VERIFY_FAILED");
  assert.equal(run(s).status, "Failed");
  assert.match(run(s).error, /^\[RESULT_VERIFY_FAILED\]/);
  assert.ok(!s.store.files.has(`${BATCH}/run-1/result-index.json`));
});

test("이어하기: 원본이 바뀌었으면 APP_SOURCE_CHANGED로 실패, 계획이 다르면 PLAN_ORDER_MISMATCH", async () => {
  const s = setup({ concurrency: 1 });
  s.store.hooks.beforePut = path => { if (path.includes("/c002.")) throw codedError("WRITE_FAILED"); };
  assert.equal((await startPipeline(s.request, s.deps)).status, "paused");
  s.store.hooks.beforePut = undefined;
  const changed = await resumePipeline(BATCH, { ...s.deps, readSource: async () => new TextEncoder().encode("다른 내용") });
  assert.equal(changed.status, "failed");
  assert.equal((changed as { failure: { code: string } }).failure.code, "APP_SOURCE_CHANGED");

  const t = setup({ concurrency: 1 });
  t.store.hooks.beforePut = path => { if (path.includes("/c002.")) throw codedError("WRITE_FAILED"); };
  assert.equal((await startPipeline(t.request, t.deps)).status, "paused");
  t.store.hooks.beforePut = undefined;
  t.store.files.set(`${BATCH}/run-1/plan.json`, new TextEncoder().encode('{"different":true}'));
  const mismatch = await resumePipeline(BATCH, t.deps);
  assert.equal(mismatch.status, "failed");
  assert.equal((mismatch as { failure: { code: string } }).failure.code, "PLAN_ORDER_MISMATCH");
});

test("이어하기: 원본 기록이 비어 있으면 실패, 원본을 못 찾으면 SOURCE_READ_FAILED", async () => {
  const state = createLedgerState();
  const s = setup({ ledgerState: state });
  await s.ledger.ledger.claimBatch(BATCH);
  const empty = await resumePipeline(BATCH, s.deps);
  assert.equal(empty.status, "failed");
  assert.equal((empty as { failure: { code: string } }).failure.code, "APP_RESUME_NO_SOURCES");

  const t = setup({ concurrency: 1 });
  t.store.hooks.beforePut = path => { if (path.includes("/c001.")) throw codedError("WRITE_FAILED"); };
  assert.equal((await startPipeline(t.request, t.deps)).status, "paused");
  t.store.hooks.beforePut = undefined;
  const missing = await resumePipeline(BATCH, { ...t.deps, readSource: async () => { throw codedError("NOT_FOUND"); } });
  assert.equal((missing as { failure: { code: string } }).failure.code, "SOURCE_READ_FAILED");
});

test("진단: 첫 답이 깨져도 같은 요청을 다시 보내 이어가고, 답 내용을 끝내 못 고치면 그 회차를 실패로 끝낸다(진단을 비워 통과시키지 않음)", async () => {
  const recovering = setup({ concurrency: 1, agent: { respond: call => (call.index === 1 ? "죄송합니다. JSON이 아닙니다" : goodAnswer(call.request)) } });
  assert.equal((await startPipeline(recovering.request, recovering.deps)).status, "published");
  assert.equal(recovering.agent.calls.length, 6);
  const resent = recovering.agent.calls[2];
  assert.equal(resent.request.attempt, 2);
  assert.deepEqual(resent.ids, recovering.agent.calls[0].ids);

  // 10명을 한 번에 보내게 해 구간마다 호출 단위를 하나로 만든다(호출 수를 정확히 센다)
  const hopeless = setup({ concurrency: 1, agent: { respond: () => "계속 JSON이 아닌 답" } });
  const outcome = await startPipeline(hopeless.request, { ...hopeless.deps, diagCallSize: 10 });
  assert.equal(outcome.status, "failed");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "DIAG_CHUNK_FAILED");
  assert.equal(hopeless.agent.calls.length, 3);
  assert.ok(![...hopeless.store.files.keys()].some(name => name.includes(".diag.")));
  assert.equal(run(hopeless).status, "Failed");
  assert.match(run(hopeless).error, /^\[DIAG_CHUNK_FAILED\]/);
});

test("진단: 에이전트 쪽 문제(시간 초과 등)로 한도를 넘으면 일시 중단해 이어하기를 열어 둔다", async () => {
  const s = setup({ concurrency: 1, agent: { respond: () => { throw new DiagnosisError("timeout", "180초 안에 답하지 않았습니다.") } } });
  const outcome = await startPipeline(s.request, { ...s.deps, diagCallSize: 10 });
  assert.equal(outcome.status, "paused");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "APP_DIAGNOSIS_UNAVAILABLE");
  assert.equal(s.agent.calls.length, 3);
  assert.equal(run(s).status, "Running");
  assert.equal(run(s).lockOwner, null);
  assert.ok(run(s).logs.some(log => log.severity === "Warning" && log.code === "APP_DIAGNOSIS_UNAVAILABLE"));
});

test("진단: 에이전트를 아예 부르지 못하면(unavailable) 다시 보내지 않고 바로 일시 중단한다", async () => {
  const s = setup({ concurrency: 1, agent: { respond: () => { throw new DiagnosisError("unavailable", "404 not found") } } });
  const outcome = await startPipeline(s.request, { ...s.deps, diagCallSize: 10 });
  assert.equal(outcome.status, "paused");
  assert.equal(s.agent.calls.length, 1);
});

test("문장 점검에 걸린 사람은 그 사람만 다시 묻고, 끝내 못 고치면 검수 대상으로 남는다", async () => {
  const fixed = setup({
    concurrency: 1, engine: { people: 10 },
    agent: { summaryFor: (id, call) => (id === "P0003" && !call.retry ? "역량이 미흡합니다." : `${id} 성장 문장`) },
  });
  assert.equal((await startPipeline(fixed.request, fixed.deps)).status, "published");
  assert.equal(fixed.agent.calls.length, 3);
  const asked = fixed.agent.calls.find(call => call.retry)!;
  assert.deepEqual(asked.ids, ["P0003"]);
  assert.deepEqual(asked.request.retry.problems.map((item: any) => [item.ref, item.field, item.code]), [["p03", "summary", "FORBIDDEN_WORD"]]);
  assert.deepEqual(asked.request.retry.previous.map((item: any) => item.ref), ["p03"]);
  const meta = readJson(fixed.store.files.get(`${BATCH}/run-1/c001.a1.meta.json`)!);
  assert.equal(meta.reviewTargetCount, 0);

  const stubborn = setup({ concurrency: 1, engine: { people: 10 }, agent: { summaryFor: id => (id === "P0003" ? "여전히 미흡합니다." : `${id} 성장 문장`) } });
  assert.equal((await startPipeline(stubborn.request, stubborn.deps)).status, "published");
  // 5명 단위 둘 + 걸린 사람 다시 쓰기 2번
  assert.equal(stubborn.agent.calls.length, 4);
  const stubbornMeta = readJson(stubborn.store.files.get(`${BATCH}/run-1/c001.a1.meta.json`)!);
  assert.equal(stubbornMeta.reviewTargetCount, 1);
});

test("검수 상한 초과: 색인까지 저장하고 REVIEW_LIMIT_EXCEEDED로 기록한다(보류)", async () => {
  const s = setup({ concurrency: 1, engine: { people: 10, reviewLimit: 0 }, agent: { summaryFor: id => (id === "P0001" ? "미흡" : `${id} 문장`) } });
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal(outcome.status, "held");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "REVIEW_LIMIT_EXCEEDED");
  assert.ok(s.store.files.has(`${BATCH}/run-1/result-index.json`));
  assert.equal(run(s).status, "Failed");
  assert.match(run(s).error, /^\[REVIEW_LIMIT_EXCEEDED\]/);
  assert.ok(!s.ledger.calls.includes("complete"));
});

test("계획 단계 보류(검수 대상 100명 초과): 파일을 하나도 저장하지 않고 에이전트도 부르지 않으며 REVIEW_LIMIT_EXCEEDED로 기록한다", async () => {
  const s = setup({ engine: { planHold: "[REVIEW_LIMIT_EXCEEDED] 검수 대상이 101명이라 처리를 보류했습니다." } });
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal(outcome.status, "held");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "REVIEW_LIMIT_EXCEEDED");
  assert.ok(![...s.store.files.keys()].some(path => path.endsWith("plan.json") || path.endsWith("result-index.json")));
  assert.equal(s.agent.calls.length, 0);
  assert.equal(run(s).status, "Failed");
  assert.match(run(s).error, /^\[REVIEW_LIMIT_EXCEEDED\]/);
  assert.ok(!s.ledger.calls.includes("complete"));
});

test("공개(complete)가 연결 문제로 안 되면 일시 중단 → 이어하기는 전부 건너뛰고 공개만 마친다", async () => {
  const state = createLedgerState();
  let breakComplete = true;
  const s = setup({ ledgerState: state, concurrency: 1 });
  const flaky = createFakeLedger(state, "tab-A", { complete: () => { if (breakComplete) throw codedError("WRITE_NOT_CONFIRMED", "응답 없음"); } });
  const first = await startPipeline(s.request, { ...s.deps, ledger: flaky.ledger });
  assert.equal(first.status, "paused");
  assert.equal(run(s).step, 3);
  breakComplete = false;
  const agentBefore = s.agent.calls.length;
  const builtBefore = s.calls.built.length;
  const second = await resumePipeline(BATCH, { ...s.deps, ledger: flaky.ledger });
  assert.equal(second.status, "published");
  assert.equal(s.agent.calls.length, agentBefore);
  assert.equal(s.calls.built.length, builtBefore);
  assert.equal(run(s).status, "AwaitingReview");
});

test("publishPending(색인까지 끝나고 포인터 교체만 남음)은 complete만 다시 부른다", async () => {
  const s = setup({ concurrency: 1 });
  assert.equal((await startPipeline(s.request, s.deps)).status, "published");
  const stored = run(s);
  stored.status = "AwaitingReview";
  stored.publishPending = true;
  stored.step = 4;
  const outcome = await resumePipeline(BATCH, s.deps);
  assert.deepEqual(outcome, { status: "published", runId: "run-1", resultCount: 25, chunkCount: 3 });
  assert.equal(stored.publishPending, false);
});

test("시작 단계의 저장 실패는 이어갈 기록이 없으므로 실패로 끝낸다", async () => {
  const s = setup();
  s.store.hooks.beforePut = () => { throw codedError("WRITE_FAILED"); };
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal(outcome.status, "failed");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "APP_SAVE_FAILED");
  assert.equal(run(s).status, "Failed");
});

test("계산 조각이 코드를 가진 오류를 던지면 그 코드로 실패를 기록한다", async () => {
  const s = setup();
  s.engine.compute = () => { throw codedError("SOURCE_ROLE_UNKNOWN", "역할을 알 수 없는 원본"); };
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal((outcome as { failure: { code: string } }).failure.code, "SOURCE_ROLE_UNKNOWN");
  assert.match(run(s).error, /^\[SOURCE_ROLE_UNKNOWN\]/);
});

test("변환 실패(CONVERSION_FAILED)는 [실패] 줄이 잘리지 않게 2000자까지 기록한다(다른 코드는 300자)", async () => {
  const fail = "[실패] ERP(SD): 매핑 안 된 문항 1건: ['액세스 시퀀스 배타적(Exclusive) 제어를 통한 중복 할인 차단']";
  const detail = `변환기가 실패했습니다. [안내] ${"가".repeat(500)}\n${fail}\n[요약] 변환 0개, 실패 1개`;
  const s = setup();
  s.engine.compute = () => { throw codedError("CONVERSION_FAILED", detail); };
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal((outcome as { failure: { detail: string } }).failure.detail, detail);
  assert.ok(run(s).error.includes(fail));
  const other = setup();
  other.engine.compute = () => { throw codedError("SOURCE_ROLE_UNKNOWN", detail); };
  await startPipeline(other.request, other.deps);
  assert.ok(!run(other).error.includes(fail));
});

test("알 수 없는 오류는 APP_UNEXPECTED로 기록한다", async () => {
  const s = setup();
  s.engine.compute = () => { throw new Error("뜻밖의 오류"); };
  const outcome = await startPipeline(s.request, s.deps);
  assert.equal((outcome as { failure: { code: string } }).failure.code, "APP_UNEXPECTED");
});

test("이어할 Run이 없으면 nothing-to-resume", async () => {
  const s = setup();
  assert.deepEqual(await resumePipeline(BATCH, s.deps), { status: "nothing-to-resume" });
});
