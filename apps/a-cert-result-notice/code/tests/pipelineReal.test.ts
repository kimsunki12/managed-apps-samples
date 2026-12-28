import assert from "node:assert/strict";
import test from "node:test";
import { parseResultIndex } from "../src/data/resultIndex.ts";
import { createRunLedger } from "../src/engine/run/index.ts";
import { MemoryListStore } from "../src/engine/run/memoryStore.ts";
import { createMemoryStore } from "../src/engine/store/index.ts";
import { resumePipeline, startPipeline, RULES_STORED_NAME, type PipelineDeps } from "../src/pipeline/runner.ts";
import { asyncSha, createFakeAgent, createFakeEngine, createFakeTimers, readJson, RULES, sha, sourceInput } from "./support/pipelineFakes.ts";
import type { AgentCaller } from "../src/pipeline/diagnosis.ts";

// 가짜가 아니라 저장 모듈(메모리 저장소)·Run 기록 모듈(메모리 목록) 구현 위에서 파이프라인을 돌린다. 계산만 가짜다
const BATCH = "2099-1-PM";
const SERVER_ROOT = "/sites/x/CONTOSO";
const CRITERIA = "C-test";

function setup(options: { engine?: Parameters<typeof createFakeEngine>[0]; now?: () => Date } = {}) {
  const lists = new MemoryListStore();
  lists.seed("CONTOSO_Batches", { Title: BATCH, Year: 2099, Round: 1, Status: "Empty", CriteriaVersion: CRITERIA });
  const { store, memory } = createMemoryStore();
  const engine = createFakeEngine(options.engine);
  const agent = createFakeAgent();
  const sources = [sourceInput("a.xlsx", "원본-1"), sourceInput("b.docx", "원본-2")];
  const ledgerFor = (owner: string) => createRunLedger(lists, { owner, criteriaVersion: CRITERIA, manifestRoot: SERVER_ROOT, now: options.now });
  const depsFor = (owner: string, overrides: Partial<PipelineDeps> = {}): PipelineDeps => ({
    store, ledger: ledgerFor(owner), engine: engine.engine, caller: agent.caller, sha256: asyncSha, serverRoot: SERVER_ROOT, concurrency: 1,
    timers: createFakeTimers().timers,
    readSource: async path => {
      const found = sources.find(source => source.path === path);
      if (!found) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
      return found.bytes;
    },
    ...overrides,
  });
  const request = { batchKey: BATCH, rulesBytes: RULES, sources };
  const row = (list: "CONTOSO_Batches" | "CONTOSO_Runs") => lists.snapshot(list)[0];
  return { lists, store, memory, engine, agent, sources, depsFor, request, row };
}

test("실제 저장·기록 모듈 위에서 처음부터 끝까지: 파일·색인·Run·Batch가 앱 읽기 규칙대로 남는다", async () => {
  const s = setup();
  const outcome = await startPipeline(s.request, s.depsFor("tab-A"));
  assert.equal(outcome.status, "published");
  assert.equal((outcome as { resultCount: number }).resultCount, 25);
  const runId = (outcome as { runId: string }).runId;
  const folder = `${BATCH}/${runId}`;
  const paths = s.memory.paths();
  assert.ok(paths.includes(`${folder}/result-index.json`));
  assert.ok(paths.includes(`${folder}/${RULES_STORED_NAME}`));
  assert.match(s.memory.createLog.at(-1) ?? "", /\/result-index\.json\.tmp-/, "색인은 맨 마지막에 저장돼야 합니다(임시 이름으로 올려 되읽은 뒤 이름 바꾸기)");
  const index = parseResultIndex(readJson(s.memory.bytesOf(`${folder}/result-index.json`)!), runId, BATCH);
  for (const file of [...index.common, ...index.chunks.flatMap(chunk => [chunk.meta, ...chunk.files])]) {
    const bytes = s.memory.bytesOf(`${folder}/${file.name}`);
    assert.ok(bytes, file.name);
    assert.equal(sha(bytes!), file.sha256, file.name);
    assert.equal(bytes!.byteLength, file.bytes, file.name);
  }
  const run = s.row("CONTOSO_Runs");
  const batch = s.row("CONTOSO_Batches");
  assert.equal(run.Status, "AwaitingReview");
  assert.equal(run.Step, 4);
  assert.equal(run.ResultCount, 25);
  assert.equal(run.InputHash, index.inputHash);
  assert.equal(batch.ActiveRunId, runId);
  assert.ok(!batch.PendingRunId);
  assert.equal(batch.Status, "Review");
  const manifest = JSON.parse(String(run.SourceManifest)) as { fileName: string; serverRelativePath: string }[];
  assert.ok(manifest.every(entry => entry.serverRelativePath.startsWith(`${SERVER_ROOT}/`)));
  assert.equal(manifest[0].fileName, "contoso-rules.json");
});

test("저장 한 번이 연달아 실패하면 일시 중단하고, 이어하기는 끝난 구간을 건너뛴다", async () => {
  const s = setup();
  s.memory.failNext("createFile", 3, /\/c002\./, "network");
  const first = await startPipeline(s.request, s.depsFor("tab-A"));
  assert.equal(first.status, "paused");
  const runId = (first as { runId: string }).runId;
  assert.equal(s.row("CONTOSO_Runs").Status, "Running");
  assert.ok(!s.memory.paths().includes(`${BATCH}/${runId}/result-index.json`));
  const builtBefore = s.engine.calls.built.length;

  const second = await resumePipeline(BATCH, s.depsFor("tab-A"));
  assert.equal(second.status, "published");
  assert.equal((second as { runId: string }).runId, runId);
  // 첫 구간(c001)은 다시 만들지 않는다: 이미 만든 1개 + 이번에 새로 만든 2개
  assert.equal(s.engine.calls.built.length, builtBefore + 2);
  assert.equal(s.row("CONTOSO_Runs").Status, "AwaitingReview");
});

test("저장 직후 1바이트가 바뀌면 저장 모듈이 다시 올리고, 계속 어긋나면 우회 없이 실패한다", async () => {
  const ok = setup();
  ok.memory.corruptNextWrites(1, /\/c001\.a1\.people/);
  assert.equal((await startPipeline(ok.request, ok.depsFor("tab-A"))).status, "published");

  const bad = setup();
  bad.memory.corruptNextWrites(10, /\/result-index\.json/);
  const outcome = await startPipeline(bad.request, bad.depsFor("tab-A"));
  assert.equal(outcome.status, "failed");
  assert.equal((outcome as { failure: { code: string } }).failure.code, "RESULT_VERIFY_FAILED");
  const run = bad.row("CONTOSO_Runs");
  assert.equal(run.Status, "Failed");
  assert.match(String(run.RunError), /^\[RESULT_VERIFY_FAILED\]/);
  assert.ok(!bad.memory.paths().some(path => path.endsWith("/result-index.json")), "확인 못 한 색인이 최종 이름으로 남으면 안 됩니다");
  assert.ok(!bad.row("CONTOSO_Batches").ActiveRunId);
});

test("탭이 갑자기 사라지면: 임대 안에는 다른 탭이 못 잡고, 임대가 끝나면 이어서 끝낸다", async () => {
  let clock = Date.parse("2099-03-01T00:00:00Z");
  const s = setup({ now: () => new Date(clock) });
  // A 탭: 두 번째 구간 진단에서 멈춘 채 돌아오지 않는다(닫힌 탭). 첫 구간은 5명 호출 2번이므로 세 번째 호출부터 멈춘다
  let asked = 0;
  const base = s.agent.caller;
  const hanging: AgentCaller = (prompt, signal) => (++asked >= 3 ? new Promise<string>(() => undefined) : base(prompt, signal));
  void startPipeline(s.request, s.depsFor("tab-A", { caller: hanging }));
  for (let i = 0; i < 200 && asked < 3; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(asked >= 3, "A 탭이 두 번째 구간까지 가야 합니다");

  const early = await resumePipeline(BATCH, s.depsFor("tab-B"));
  assert.equal(early.status, "locked");
  const claimAgain = await startPipeline(s.request, s.depsFor("tab-B"));
  assert.equal(claimAgain.status, "locked");

  clock += 3 * 60_000;
  const builtBefore = s.engine.calls.built.length;
  const late = await resumePipeline(BATCH, s.depsFor("tab-B"));
  assert.equal(late.status, "published");
  assert.equal(s.engine.calls.built.length, builtBefore + 2, "A 탭이 끝낸 첫 구간은 다시 만들지 않습니다");
  assert.equal(s.row("CONTOSO_Runs").Status, "AwaitingReview");
});

test("처리가 끝난 회차를 다시 시작하려 하면 새 Run으로 시작하지 않고 이전 결과를 지우지 않는다", async () => {
  const s = setup();
  const first = await startPipeline(s.request, s.depsFor("tab-A"));
  assert.equal(first.status, "published");
  const before = s.memory.paths().length;
  assert.equal((await resumePipeline(BATCH, s.depsFor("tab-A"))).status, "nothing-to-resume");
  assert.equal(s.memory.paths().length, before);
});
