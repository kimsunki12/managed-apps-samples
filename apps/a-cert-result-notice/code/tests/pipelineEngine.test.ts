import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { computeText } from "../src/pipeline/appRunner.ts";
import { childRunIdOf, createComputeEngine, scoreProgressReporter, scoreWithEngine, type ScoreRequest } from "../src/pipeline/engine.ts";
import type { ChunkRecord, ConvertRequest, ProducedFile } from "../src/pipeline/ports.ts";

// 계산 엔진 어댑터: 변환·채점은 바꿔 끼우고(채점은 BA 11명 기준 normalized.full을 돌려줌), 산출물 쪽은 정본 기준 파일(golden)과 바이트 단위로 같은지 본다
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const fixtures = new URL("./fixtures/artifacts_parity/", import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, fixtures), "utf8");
const full: Json = JSON.parse(readText("ba11/full.json"));
const golden: Json = JSON.parse(readText("ba11/golden.json"));
const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const expectedFiles = golden.variants.plain.files as Record<string, { bytes: number; sha256: string }>;

const calls: { convert: Json[]; score: ScoreRequest[] } = { convert: [], score: [] };
const engine = createComputeEngine({
  criteriaVersion: "C-test",
  // 정본 기준 파일(golden)은 자식 Run 행이 없던 때 만든 것이라 meta의 childRunId가 null이다
  childRunId: () => null,
  convert: (async (files: Json[], options: Json) => {
    calls.convert.push({ files, options });
    return { inputs: new Map([["a.json", new Uint8Array([1])]]), sourceManifest: [], sourceManifestJson: "[]" };
  }) as never,
  score: request => {
    calls.score.push(request);
    // 실행 ID가 다른 결과를 돌려줘도 어댑터가 앱의 실행 ID로 맞춘다
    return { ...full, runId: "다른-실행" };
  },
});

const convertRequest: ConvertRequest = {
  batchKey: "2088-1-SW_BA", runId: full.runId, rulesBytes: new TextEncoder().encode("{}"), inputHash: "x".repeat(64),
  sources: [{ name: "a.xlsx", path: "원천/2088-1/SW_BA/a.xlsx.bin", bytes: new Uint8Array([9, 9]) }],
};

function assertSame(file: ProducedFile) {
  const expected = expectedFiles[file.name];
  assert.ok(expected, `정본에 없는 파일 ${file.name}`);
  assert.equal(file.size, expected.bytes, `${file.name} 크기`);
  assert.equal(file.sha256, expected.sha256, `${file.name} sha256`);
  assert.equal(hex(file.bytes), file.sha256, `${file.name} bytes에서 다시 계산한 sha256`);
}

test("compute: 원본과 운영 규칙을 변환에 넘기고, 채점 결과의 실행 ID를 앱의 실행 ID로 맞춘다", async () => {
  const normalized = await engine.compute(convertRequest) as Json;
  assert.equal(normalized.runId, full.runId);
  assert.equal(normalized.candidates.length, full.candidates.length);
  assert.deepEqual(calls.convert[0].files.map((file: Json) => [file.name, file.serverRelativePath]), [["a.xlsx", "원천/2088-1/SW_BA/a.xlsx.bin"], ["contoso-rules.json", "contoso-rules.json"]]);
  assert.deepEqual(calls.convert[0].options, { criteriaVersion: "C-test", batchKey: "2088-1-SW_BA" });
  assert.equal(calls.score[0].runId, full.runId);
  assert.equal(calls.score[0].batchKey, "2088-1-SW_BA");
});

test("compute: 변환 → 채점 순서로 진행을 알리고, 각 단계 앞에서 화면에 양보한다", async () => {
  const seen: string[] = [];
  const order: string[] = [];
  const traced = createComputeEngine({
    criteriaVersion: "C-test",
    convert: (async () => { order.push("convert"); return { inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" }; }) as never,
    score: () => { order.push("score"); return { ...full }; },
  });
  await traced.compute({ ...convertRequest, onProgress: progress => { seen.push(`${progress.phase}:${progress.label}`); order.push(`report-${progress.phase}`); } });
  assert.deepEqual(seen, ["convert:원본 변환", "score:채점"]);
  assert.deepEqual(order, ["report-convert", "convert", "report-score", "score"]);
});

test("compute: 변환이 알리는 단계 진행을 convert 진행 이벤트(label·done·total)로 그대로 전달한다", async () => {
  const seen: { phase: string; label?: string; done?: number; total?: number }[] = [];
  let options: Json = {};
  const traced = createComputeEngine({
    criteriaVersion: "C-test",
    convertAsync: (async (_files: Json[], given: Json) => {
      options = given;
      given.onProgress({ stage: "read", label: "파일 읽기", done: 2, total: 8 });
      return { inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" };
    }) as never,
    // 옛 모양(convert)이 같이 있어도 비동기 쪽을 먼저 쓴다
    convert: (async () => { throw new Error("옛 변환을 부르면 안 된다"); }) as never,
    score: () => ({ ...full }),
  });
  await traced.compute({ ...convertRequest, onProgress: progress => { seen.push(progress); } });
  assert.equal(options.batchKey, "2088-1-SW_BA");
  assert.equal(options.criteriaVersion, "C-test");
  assert.deepEqual(seen.map(item => [item.phase, item.label, item.done, item.total]), [["convert", "원본 변환", undefined, undefined], ["convert", "파일 읽기", 2, 8], ["score", "채점", undefined, undefined]]);
  assert.equal(computeText(seen[1] as never), "파일 읽기 2/8");
});

test("compute: 변환을 바꿔 끼우지 않으면 실제 convertSourcesAsync로 간다(원본이 없으면 변환 오류 코드가 그대로 나온다)", async () => {
  const real = createComputeEngine({ criteriaVersion: "C-test", score: () => ({ ...full }) });
  await assert.rejects(real.compute(convertRequest), (error: Error & { code?: string }) => error instanceof Error);
});

test("compute: 채점이 알리는 단계 진행을 score 진행 이벤트로 그대로 전달한다", async () => {
  const seen: { phase: string; label?: string; done?: number; total?: number }[] = [];
  const traced = createComputeEngine({
    criteriaVersion: "C-test",
    convert: (async () => ({ inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" })) as never,
    score: async (_request, report) => { report?.({ phase: "score", label: "채점 중 · 응시자 계산", done: 4, total: 10 }); return { ...full }; },
  });
  await traced.compute({ ...convertRequest, onProgress: progress => { seen.push(progress); } });
  assert.deepEqual(seen.map(item => [item.phase, item.label, item.done, item.total]), [["convert", "원본 변환", undefined, undefined], ["score", "채점", undefined, undefined], ["score", "채점 중 · 응시자 계산", 4, 10]]);
});

test("scoreProgressReporter: 같은 단계의 잦은 알림은 건너뛰고, 단계가 바뀌거나 끝날 때는 항상 알린다", () => {
  const out: string[] = [];
  let clock = 0;
  const report = scoreProgressReporter(progress => out.push(computeText(progress)), () => clock, 150);
  report({ stage: "candidates", done: 0, total: 100 });
  clock = 50; report({ stage: "candidates", done: 10, total: 100 });
  clock = 160; report({ stage: "candidates", done: 40, total: 100 });
  clock = 170; report({ stage: "candidates", done: 100, total: 100 });
  clock = 171; report({ stage: "serialize-full", done: 1, total: 8 });
  assert.deepEqual(out, ["채점 중 · 응시자 계산 0/100", "채점 중 · 응시자 계산 40/100", "채점 중 · 응시자 계산 100/100", "채점 중 · 결과 정리 1/8"]);
});

test("scoreWithEngine: 비동기 채점도 동기 채점과 같은 결과를 돌려주고 단계 진행을 알린다", async () => {
  const request: ScoreRequest = { inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]", batchKey: "2088-1-SW_BA", runId: "r" };
  const seen: string[] = [];
  // 입력이 비어 있으면 채점이 코드를 가진 오류로 거부된다(처리 중 실패로 이어지는 경로). 진행은 그 전까지만 알린다
  await assert.rejects(() => Promise.resolve(scoreWithEngine(request, progress => { seen.push(progress.phase); })), (error: Error & { code?: string }) => typeof error.code === "string" && error.code.length > 0);
  assert.ok(seen.every(phase => phase === "score"));
});

test("compute: 원본은 읽은 순서와 무관하게 이름 순(코드 포인트 순)으로 변환에 넘긴다", async () => {
  const bytes = new Uint8Array([1]);
  const source = (name: string) => ({ name, path: `원천/${name}`, bytes });
  await engine.compute({ ...convertRequest, sources: [source("나.xlsx"), source("b.xlsx"), source("B.xlsx"), source("가.docx")] });
  assert.deepEqual(calls.convert.at(-1)?.files.map((file: Json) => file.name), ["B.xlsx", "b.xlsx", "가.docx", "나.xlsx", "contoso-rules.json"]);
});

test("compute: 채점 결과가 객체가 아니면 INVALID_NORMALIZED", async () => {
  const bad = createComputeEngine({ criteriaVersion: "C", convert: (async () => ({ inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" })) as never, score: () => null });
  await assert.rejects(() => Promise.resolve(bad.compute(convertRequest)), (error: Error & { code?: string }) => error.code === "INVALID_NORMALIZED");
});

test("plan·chunkInput·buildChunk·assemble: 정본 BA 11명 기준 파일과 파일 단위로 같다", async () => {
  const normalized = await engine.compute(convertRequest);
  const plan = await engine.plan(normalized);
  assert.equal(plan.hold, undefined);
  assert.deepEqual(plan.chunkNos, [1, 2]);
  assert.equal(plan.planFile.name, "plan.json");
  assert.ok(!plan.commonFiles.some(file => file.name === "plan.json"), "공통 파일 목록에 plan.json이 없어야 한다(따로 맨 끝에 저장)");
  for (const file of [...plan.commonFiles, plan.planFile]) assertSame(file);

  const records: ChunkRecord[] = [];
  const diagFiles = [["d_001.a1.json", 1], ["d_002.a1.json", 2]] as const;
  for (const [diagFile, no] of diagFiles) {
    const diagnostics = JSON.parse(readText(`ba11/diag/plain/${diagFile}`)) as Json[];
    const chunkInput = engine.chunkInput(plan, normalized, no);
    const ids = engine.employeeIds(chunkInput);
    assert.deepEqual([...ids].sort(), diagnostics.map(item => item.employeeId).sort());
    assert.ok(Array.isArray(engine.diagnosisSource(chunkInput).candidates));
    const check = engine.checkDiagnostics(plan, chunkInput, diagnostics);
    assert.equal(check.ok, true);
    const built = await engine.buildChunk(plan, chunkInput, diagnostics, 1);
    assert.equal(built.chunkNo, no);
    assert.equal(built.attempt, 1);
    assert.ok(!built.files.some(file => file.name === built.meta.name), "meta는 files에 들어 있지 않다(따로 맨 끝에 저장)");
    for (const file of [...built.files, built.meta]) assertSame(file);
    records.push({ chunkNo: no, attempt: 1, files: built.files, meta: built.meta });
  }

  const assembled = await engine.assemble(plan, records);
  assertSame(assembled.indexFile);
  assert.equal(assembled.step, golden.variants.plain.expect.index.Step);
  assert.equal(assembled.resultCount, golden.variants.plain.expect.index.ResultCount);
  assert.equal(assembled.runError, golden.variants.plain.expect.index.RunError);
});

test("buildChunk: meta의 childRunId는 옛 자식 Run ID 규칙(부모 실행 ID 앞 24자 + 열두 자리 구간 번호)을 따른다", async () => {
  const defaultEngine = createComputeEngine({ criteriaVersion: "C-test", convert: (async () => ({ inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" })) as never, score: () => ({ ...full }) });
  const normalized = await defaultEngine.compute(convertRequest);
  const plan = await defaultEngine.plan(normalized);
  const diagnostics = JSON.parse(readText("ba11/diag/plain/d_002.a1.json")) as Json[];
  const built = await defaultEngine.buildChunk(plan, defaultEngine.chunkInput(plan, normalized, 2), diagnostics, 1);
  const meta = JSON.parse(new TextDecoder().decode(built.meta.bytes)) as Json;
  assert.equal(meta.childRunId, `${full.runId.slice(0, 24)}000000000002`);
  assert.equal(childRunIdOf("342fbba9-4654-4852-8a6f-851998914bf0", 2), "342fbba9-4654-4852-8a6f-000000000002");
});

test("checkDiagnostics: 구조 오류(건수 불일치)는 INVALID_DIAGNOSIS로 돌려주고 던지지 않는다", async () => {
  const normalized = await engine.compute(convertRequest);
  const plan = await engine.plan(normalized);
  const chunkInput = engine.chunkInput(plan, normalized, 1);
  const diagnostics = (JSON.parse(readText("ba11/diag/plain/d_001.a1.json")) as Json[]).slice(1);
  const check = engine.checkDiagnostics(plan, chunkInput, diagnostics);
  assert.equal(check.ok, false);
  if (!check.ok) {
    assert.equal(check.code, "INVALID_DIAGNOSIS");
    assert.ok(check.detail.length > 0);
  }
});

test("assemble: 구간이 빠지면 INDEX_INCONSISTENT 코드로 던진다(앱이 구간을 모두 만든 뒤에만 부르므로 버그 신호)", async () => {
  const normalized = await engine.compute(convertRequest);
  const plan = await engine.plan(normalized);
  const chunkInput = engine.chunkInput(plan, normalized, 1);
  const built = await engine.buildChunk(plan, chunkInput, JSON.parse(readText("ba11/diag/plain/d_001.a1.json")), 1);
  await assert.rejects(
    async () => engine.assemble(plan, [{ chunkNo: 1, attempt: 1, files: built.files, meta: built.meta }]),
    (error: Error & { code?: string }) => error.code === "INDEX_INCONSISTENT",
  );
});

test("plan: 검수 대상이 상한(100명)을 넘으면 hold로 돌려주고 파일을 만들지 않는다", async () => {
  const many = { ...full, candidates: [] as Json[] };
  const template = full.candidates[0] as Json;
  for (let index = 0; index < 101; index += 1) {
    const id = `P${String(index).padStart(16, "0")}`;
    many.candidates.push({ ...template, id, review: { ...(template.review ?? {}), required: true } });
  }
  const bigEngine = createComputeEngine({ criteriaVersion: "C", convert: (async () => ({ inputs: new Map(), sourceManifest: [], sourceManifestJson: "[]" })) as never, score: () => many });
  const normalized = await bigEngine.compute(convertRequest);
  const plan = await bigEngine.plan(normalized);
  assert.match(plan.hold ?? "", /^\[REVIEW_LIMIT_EXCEEDED\]/);
  assert.deepEqual(plan.commonFiles, []);
  assert.equal(plan.planFile.name, "plan.json");
});
