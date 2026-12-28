// 앱 산출물·검증 TS 포팅(src/engine/artifacts) 시험.
// 정본(파이썬 plan_chunks · slim_chunk · assemble_index · run_error)이 마스킹 데이터(BA 11명)로 만든 파일의 크기·sha256이 고정 자료(tests/fixtures/artifacts_parity)에 들어 있고,
// 여기서는 같은 입력으로 TS가 바이트·sha256까지 같은 파일을 만드는지, 자기 검증이 변조·누락을 잡는지 본다. 고정 자료는 `python scripts/parity/artifacts_parity.py golden`으로 다시 만든다.
// 더 큰 데이터(30·100·300명, 이상 입력 사례)는 scripts/parity/artifacts_parity_run.ts가 대조한다.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  assembleIndex, assertVerified, buildChunkFiles, ChunkError, floatRepr, INDEX_NAME, makeFile, plainSentence, planChunks, runError, selectChunk, selfVerify,
  sha256Hex, textCheckResultsOf, verifyIntegrity, withTextCheckIgnored, type ArtifactFile, type MetaFiles, type NumberMode,
} from "../src/engine/artifacts/index.ts";
import { dumps } from "../src/engine/artifacts/pyjson.ts";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const fixtures = new URL("./fixtures/artifacts_parity/", import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, fixtures), "utf8");
const full: Json = JSON.parse(readText("ba11/full.json"));
const golden: Json = JSON.parse(readText("ba11/golden.json"));
const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("sha256: 알려진 값과 node crypto와 같다(블록 경계 포함)", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  assert.equal(sha256Hex(new Uint8Array()), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex(encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256Hex(encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  for (const size of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65536, 100001]) {
    const bytes = new Uint8Array(size).map((_, index) => (index * 31 + size) & 0xff);
    assert.equal(sha256Hex(bytes), hex(bytes), `${size} bytes`);
  }
});

test("pyjson: 파이썬 repr과 같은 실수 표기·압축 직렬화", () => {
  const cases: [number, string][] = [
    [90, "90.0"], [0.1, "0.1"], [-0, "-0.0"], [100, "100.0"], [1e15, "1000000000000000.0"], [1e16, "1e+16"], [1.5e-7, "1.5e-07"], [1e-5, "1e-05"],
    [0.0001, "0.0001"], [123456789012345680, "1.2345678901234568e+17"], [0.30000000000000004, "0.30000000000000004"], [2.5, "2.5"],
  ];
  for (const [value, text] of cases) assert.equal(floatRepr(value), text);
  assert.equal(dumps({ b: [1, "한글", null, true], a: { x: "é\u2028" } }), '{"b":[1,"한글",null,true],"a":{"x":"é\u2028"}}');
  assert.equal(dumps({ s: '"\\\n\t\u0001' }), '{"s":"\\"\\\\\\n\\t\\u0001"}');
});

test("runError: 정본 run_error.py의 기대 문자열과 같다", () => {
  const cases: Json[] = JSON.parse(readText("run_error_cases.json"));
  assert.ok(cases.length > 30);
  for (const item of cases) {
    assert.equal(plainSentence(item.detail), item.plain, `plain: ${JSON.stringify(item.detail)}`);
    assert.equal(runError(item.code, item.detail), item.runError, `runError: ${JSON.stringify(item.detail)}`);
    assert.ok([...(item.runError as string)].length <= 120);
  }
  assert.equal(plainSentence(new SyntaxError("Unexpected token")), "파일이 올바른 JSON 형식이 아닙니다.");
});

interface Built { files: Map<string, ArtifactFile>; parent: ArtifactFile[]; metas: MetaFiles; planRaw: Uint8Array; index: ReturnType<typeof assembleIndex>; mode: NumberMode }

function build(variant: string): Built {
  const info = golden.variants[variant] as Json;
  const mode: NumberMode = variant === "js" ? "js" : "python";
  const planned = planChunks(full, { numberMode: mode });
  assert.equal(planned.status, "ok");
  if (planned.status !== "ok") throw new Error("unreachable");
  const files = new Map<string, ArtifactFile>(planned.files.map(file => [file.name, file]));
  const metas: MetaFiles = new Map();
  for (const item of info.spec.chunks as Json[]) {
    const dir = (info.diagDirs as Record<string, string>)[item.diagFile] ?? variant;
    const diagnostics = JSON.parse(readText(`ba11/diag/${dir}/${item.diagFile}`));
    const chunk = selectChunk(full, planned.plan, item.no, planned.planSha256);
    const built = buildChunkFiles(planned.planFile.bytes, chunk, diagnostics, item.attempt, { childRunId: item.childRunId ?? null, numberMode: mode });
    for (const file of built.files) files.set(file.name, file);
    if (!metas.has(item.no)) metas.set(item.no, new Map());
    metas.get(item.no)?.set(item.attempt, built.metaFile.bytes);
    assert.deepEqual(built.summary, info.expect.slim[`${item.no}.${item.attempt}`], `${variant} 구간 ${item.no}.${item.attempt} 요약`);
    assert.equal(built.files[built.files.length - 1]?.name, built.metaFile.name, "meta가 마지막");
  }
  const rowAttempts = info.spec.rowAttempts ? new Map<number, number>(Object.entries(info.spec.rowAttempts as Record<string, number>).map(([no, attempt]) => [Number(no), attempt])) : null;
  const index = assembleIndex(planned.planFile.bytes, metas, { rowAttempts, numberMode: mode });
  if (index.status === "ok") files.set(index.indexFile.name, index.indexFile);
  return { files, parent: planned.files, metas, planRaw: planned.planFile.bytes, index, mode };
}

test("부모 파일: 정본과 같은 plan·common 파일(이름·크기·sha256·순서)", () => {
  for (const [key, mode] of [["plan", "python"], ["planJs", "js"]] as const) {
    const expected = golden[key] as Json;
    const planned = planChunks(full, { numberMode: mode });
    assert.equal(planned.status, "ok");
    assert.equal(planned.planSha256, expected.planSha256);
    assert.deepEqual(planned.files.map(file => ({ name: file.name, bytes: file.size, sha256: file.sha256 })), expected.uploadOrder);
    assert.deepEqual(planned.parentRow, expected.parentRow);
    assert.equal(planned.files[planned.files.length - 1]?.name, "plan.json");
  }
});

for (const variant of ["plain", "retry", "js"]) {
  test(`저장 파일·색인: ${variant} 변형이 정본과 파일 단위로 같다`, async () => {
    const info = golden.variants[variant] as Json;
    const built = build(variant);
    const expectedFiles = info.files as Record<string, { bytes: number; sha256: string }>;
    assert.deepEqual([...built.files.keys()].sort(), Object.keys(expectedFiles).sort());
    for (const [name, expected] of Object.entries(expectedFiles)) {
      const file = built.files.get(name) as ArtifactFile;
      assert.equal(file.size, expected.bytes, `${name} 크기`);
      assert.equal(file.sha256, expected.sha256, `${name} sha256`);
      assert.equal(hex(file.bytes), file.sha256, `${name} bytes에서 다시 계산한 sha256`);
    }
    assert.equal(built.index.status, "ok");
    if (built.index.status === "ok") {
      assert.deepEqual({ status: built.index.status, Step: built.index.Step, RunError: built.index.RunError, ResultCount: built.index.ResultCount }, info.expect.index);
    }
    const report = await selfVerify([...built.files.values()], { numberMode: built.mode });
    assert.deepEqual(report.problems, []);
    assert.equal(report.ok, true);
  });
}

test("색인: 마지막 구간 meta가 없으면 빠진 구간 번호만 알려 준다(CHUNKS_INCOMPLETE)", () => {
  const built = build("plain");
  const partial: MetaFiles = new Map([...built.metas].filter(([no]) => no !== 2));
  const result = assembleIndex(built.planRaw, partial, { numberMode: built.mode });
  assert.equal(result.status, "incomplete");
  if (result.status === "incomplete") assert.deepEqual(result.missingChunks, [2]);
  assert.equal(golden.variants.plain.expect.incomplete.code, "CHUNKS_INCOMPLETE");
});

test("진단 검증: 정본과 같은 코드·문구로 거절한다", () => {
  const planned = planChunks(full);
  if (planned.status !== "ok") throw new Error("보류");
  const chunk = selectChunk(full, planned.plan, 1, planned.planSha256);
  const diagnostics: Json[] = JSON.parse(readText("ba11/diag/plain/d_001.a1.json"));
  const attempt = (edited: unknown, which = chunk) => () => buildChunkFiles(planned.planFile.bytes, which, edited, 1, {});
  const clone = (): Json[] => JSON.parse(JSON.stringify(diagnostics));
  const rejects = (run: () => unknown, code: string, detail: string) => assert.throws(run, (error: unknown) => error instanceof ChunkError && error.code === code && error.message === detail);

  const dropped = clone();
  dropped.pop();
  rejects(attempt(dropped), "INVALID_DIAGNOSIS", "진단의 응시자가 이 구간의 인원과 다릅니다(구간 밖 사람이 있거나 빠졌습니다).");
  const extraKey = clone();
  (extraKey[0] as Json).finalScore = 1;
  rejects(attempt(extraKey), "INVALID_DIAGNOSIS", "진단에는 허용된 필드만 있어야 하며 점수·등급 필드는 넣을 수 없습니다.");
  const foreignKey = clone();
  (foreignKey[0] as Json).skills[0].evidenceQuestionKeys = ["f".repeat(64)];
  rejects(attempt(foreignKey), "INVALID_DIAGNOSIS", "해당 응시자·스킬에 없는 문항 근거입니다.");
  const tooMany = clone();
  (tooMany[0] as Json).strengths = Array.from({ length: 5 }, () => "또 하나입니다.");
  rejects(attempt(tooMany), "INVALID_DIAGNOSIS", "strengths: 최대 4개 항목이 필요합니다.");
  const wrongSha = JSON.parse(JSON.stringify(chunk));
  wrongSha.chunk.planSha256 = "0".repeat(64);
  rejects(attempt(diagnostics, wrongSha), "INVALID_DIAGNOSIS", "[CHUNK_INCONSISTENT] 구간 입력을 만들 때의 계획과 지금 계획이 다릅니다.");
  rejects(() => buildChunkFiles(planned.planFile.bytes, chunk, diagnostics, 0, {}), "PLAN_INVALID", "attempt는 1 이상의 정수여야 합니다.");
});

test("진단 문장 점검에 걸린 사람은 파일을 막지 않고 검수 대상으로만 올라간다", () => {
  const info = golden.variants.retry as Json;
  const built = build("retry");
  const second = info.expect.slim["1.2"] as Json;
  assert.ok(second.textCheckFailed > 0, "정본이 문장 점검 실패를 센 사례");
  const meta = built.metas.get(1)?.get(2) as Uint8Array;
  assert.equal(JSON.parse(new TextDecoder().decode(meta)).textCheckFailed, second.textCheckFailed);
});

test("과거 기록 재생용 점검 제외는 그 실행 동안만 적용되고 끝나면(오류여도) 되돌아간다", async () => {
  const diagnostics: Json[] = JSON.parse(readText("ba11/diag/retry/d_001.a2.json"));
  const candidates = new Map((full.candidates as Json[]).map(candidate => [candidate.id as string, candidate]));
  const flagged = diagnostics.find(item => textCheckResultsOf(item, candidates.get(item.employeeId)).length > 0) as Json;
  const codes = textCheckResultsOf(flagged, candidates.get(flagged.employeeId)).map(result => result.code);
  assert.deepEqual(await withTextCheckIgnored(codes, async () => textCheckResultsOf(flagged, candidates.get(flagged.employeeId))), []);
  await assert.rejects(withTextCheckIgnored(codes, async () => { throw new Error("중단"); }), /중단/);
  assert.deepEqual(textCheckResultsOf(flagged, candidates.get(flagged.employeeId)).map(result => result.code), codes);
});

function replace(files: ArtifactFile[], name: string, change: (file: ArtifactFile) => ArtifactFile | null): ArtifactFile[] {
  return files.flatMap(file => {
    if (file.name !== name) return [file];
    const changed = change(file);
    return changed ? [changed] : [];
  });
}

test("자기 검증: 변조·누락·불일치를 잡는다", async () => {
  const built = build("retry");
  const all = [...built.files.values()];
  const people = "c001.a1.people.p01.json";
  const diagPart = "c002.a1.diag.p01.json";
  const verify = (files: ArtifactFile[]) => selfVerify(files, { numberMode: built.mode });
  const stages = (report: { problems: { stage: string }[] }) => new Set(report.problems.map(problem => problem.stage));

  assert.equal((await verify(all)).ok, true);

  const flipped = replace(all, people, file => {
    const bytes = file.bytes.slice();
    bytes[bytes.length >> 1] ^= 0x01;
    return { ...file, bytes };
  });
  const flippedReport = await verify(flipped);
  assert.equal(flippedReport.ok, false);
  assert.ok(stages(flippedReport).has("integrity"), "적힌 sha256과 bytes에서 다시 계산한 값이 다르다");
  assert.equal(verifyIntegrity(flipped).ok, false);

  const resealed = replace(all, people, file => {
    const bytes = file.bytes.slice();
    bytes[bytes.length >> 1] ^= 0x01;
    return makeFile(file.name, bytes);
  });
  const resealedReport = await verify(resealed);
  assert.equal(resealedReport.ok, false, "파일 자체 값은 맞아도 meta·색인에 적힌 값과 다르면 막는다");
  assert.ok(!stages(resealedReport).has("integrity"));

  const wrongSize = replace(all, people, file => ({ ...file, size: file.size + 1 }));
  assert.equal((await verify(wrongSize)).ok, false);

  const missingPart = replace(all, diagPart, () => null);
  const missingReport = await verify(missingPart);
  assert.equal(missingReport.ok, false);
  assert.ok(missingReport.problems.some(problem => problem.file === diagPart || problem.detail.includes(diagPart)), "빠진 파일 이름이 사유에 들어 있다");

  const missingIndex = await selfVerify(all.filter(file => file.name !== INDEX_NAME), { numberMode: built.mode, final: true });
  assert.equal(missingIndex.ok, false);
  assert.ok(missingIndex.problems.some(problem => problem.file === INDEX_NAME && problem.code === "FILE_MISSING"));

  const duplicated = [...all, all.find(file => file.name === people) as ArtifactFile];
  assert.equal((await verify(duplicated)).ok, false);

  const withBom = replace(all, people, file => makeFile(file.name, new Uint8Array([0xef, 0xbb, 0xbf, ...file.bytes])));
  assert.equal((await verify(withBom)).ok, false, "BOM이 붙은 파일은 정본 바이트와 다르다");

  const swapped = replace(replace(all, "c001.a1.people.p01.json", file => makeFile(file.name, (built.files.get("c001.a2.people.p01.json") as ArtifactFile).bytes.slice())),
    "c001.a1.people.p02.json", file => file);
  assert.equal((await verify(swapped)).ok, false, "다른 시도의 파일로 바꿔치기해도 막는다");

  assert.throws(() => assertVerified(flippedReport), (error: unknown) => error instanceof ChunkError && error.code === "SELF_VERIFY_FAILED");
  assert.doesNotThrow(() => assertVerified({ ok: true, problems: [] }));
});
