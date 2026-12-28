// 앱 채점(src/engine/score) 시험. 파이썬 process_inputs.py와 같은 결과를 내는지 본다.
// 단위 시험은 항상 돈다. 파이썬 기준 데이터와의 바이트 대조는 SCORE_PARITY_BASE(기준 폴더)가 있을 때만 돈다.
//   기준 폴더 만들기: python scripts/parity/make_score_baseline.py --scripts-repo <정본 저장소> --testdata <_testdata> --out <폴더>

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Dec } from "../src/engine/score/decimal.ts";
import { dumps, dumpsSteps, loads } from "../src/engine/score/pyJson.ts";
import { PyFloat } from "../src/engine/score/pyText.ts";
import { sha256Bytes, sha256Steps, sha256Text } from "../src/engine/score/sha256.ts";
import { runAsync, runSync, type ScoreProgress, type Steps } from "../src/engine/score/steps.ts";
import { failureOf } from "../src/engine/score/errors.ts";
import { fromIsoFormat, ordinal, pyInt } from "../src/engine/score/common.ts";
import { scoreInputs, scoreInputsAsync, tryScoreInputs, tryScoreInputsAsync, ScoreError } from "../src/engine/score/index.ts";
import { applyCoreSkills, type Row } from "../src/engine/score/coreSkills.ts";
import type { Cell } from "../src/engine/score/pyText.ts";

const dec = (text: string): Dec => {
  const value = Dec.parse(text);
  assert.ok(value, `Decimal 변환 실패: ${text}`);
  return value;
};

test("Decimal 반올림: 부동소수점이 아니라 십진수로 계산한다", () => {
  assert.equal(dec("2.5").quantize(0, "HALF_UP").toString(), "3");
  assert.equal(dec("-2.5").quantize(0, "HALF_UP").toString(), "-3");
  assert.equal(dec("2.675").quantize(-2, "HALF_UP").toString(), "2.68");
  assert.equal(dec("0.005").quantize(-2, "HALF_UP").toString(), "0.01");
  assert.equal(dec("1.001").quantize(-2, "CEILING").toString(), "1.01");
  assert.equal(dec("-1.009").quantize(-2, "CEILING").toString(), "-1.00");
  assert.equal(dec("1.00").quantize(-2, "CEILING").toString(), "1.00");
  assert.equal(dec("1.999").quantize(-2, "DOWN").toString(), "1.99");
  assert.equal(dec("-1.999").quantize(-2, "DOWN").toString(), "-1.99");
  assert.equal(dec("59.999").quantize(0, "DOWN").toString(), "59");
});

test("Decimal 사칙·표기는 파이썬 기본 문맥(28자리)과 같다", () => {
  assert.equal(dec("10").div(dec("3")).toString(), "3.333333333333333333333333333");
  assert.equal(dec("1").div(dec("7")).toString(), "0.1428571428571428571428571429");
  assert.equal(dec("0.1").add(dec("0.2")).toString(), "0.3");
  assert.equal(dec("1.10").mul(dec("3")).toString(), "3.30");
  assert.equal(dec("1E+2").toString(), "1E+2");
  assert.equal(dec("1E+2").toFixedString(), "100");
  assert.equal(dec("0.000001").toFixedString(), "0.000001");
  assert.equal(dec("0.0000001").toString(), "1E-7");
  assert.equal(Dec.parse("열"), null);
});

test("json.dumps / json.loads 와 같은 글자", () => {
  const value = { a: [1n, new PyFloat(2), new PyFloat(1e16), new PyFloat(1e-7), new PyFloat(0.1 + 0.2), true, null, "한\u2028\""], b: {}, c: [] };
  assert.equal(
    dumps(value, { ensureAscii: true }),
    '{"a": [1, 2.0, 1e+16, 1e-07, 0.30000000000000004, true, null, "\\ud55c\\u2028\\""], "b": {}, "c": []}',
  );
  const small = { a: [1n, new PyFloat(2), "한"], b: {}, c: [] };
  assert.equal(dumps(small, { ensureAscii: false, indent: 2 }), '{\n  "a": [\n    1,\n    2.0,\n    "한"\n  ],\n  "b": {},\n  "c": []\n}');
  assert.equal(dumps(small, { ensureAscii: false, separators: [",", ":"] }), '{"a":[1,2.0,"한"],"b":{},"c":[]}');
  assert.equal(dumps(dec("90.00"), { ensureAscii: false }), "90.0");
});

test("json.loads: 정수와 실수를 구분하고 BOM은 파이썬처럼 거절한다", () => {
  const parsed = loads('{"a": 1, "b": 1.0, "c": [true, null]}') as Map<string, unknown>;
  assert.equal(parsed.get("a"), 1n);
  assert.ok(parsed.get("b") instanceof PyFloat);
  assert.throws(() => loads("\ufeff[]"), /Unexpected UTF-8 BOM \(decode using utf-8-sig\): line 1 column 1 \(char 0\)/);
  assert.throws(() => loads("{x}"), /Expecting property name enclosed in double quotes: line 1 column 2 \(char 1\)/);
  assert.throws(() => loads("[] []"), /Extra data: line 1 column 4 \(char 3\)/);
});

test("날짜·정수 변환은 파이썬 date.fromisoformat · int 와 같다", () => {
  const date = fromIsoFormat("2099-10-20");
  assert.ok(date);
  assert.equal(ordinal(date), 766572);
  assert.equal(fromIsoFormat("20991020")?.isoformat(), "2099-10-20");
  assert.equal(fromIsoFormat("2099-02-30"), null);
  assert.equal(fromIsoFormat("2099/10/20"), null);
  assert.equal(pyInt("１２"), 12n);
  assert.equal(pyInt(" 7 "), 7n);
  assert.equal(pyInt("1_0"), 10n);
  assert.throws(() => pyInt("1.5"));
});

test("sha256 은 표준 값과 같다", () => {
  assert.equal(sha256Text(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Text("한글"), "bd87f9bb68b67d2fa1cb82b6751820e946d5b1316d25d5fd96512fb4be44a2a8");
});

test("실패 보고는 run_error.py 와 같은 모양이다", () => {
  assert.deepEqual(failureOf("NO_FILES", "업로드한 원본 파일이 없습니다."), {
    status: "failed",
    code: "NO_FILES",
    detail: "업로드한 원본 파일이 없습니다.",
    runError: "[NO_FILES] 업로드한 원본 파일이 없습니다.",
  });
  // 파이썬 예외 객체가 detail이면 고정 문장을 쓴다
  const failure = tryScoreInputs(new Map(), { sourceManifest: "\ufeff[]" });
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.equal(failure.failure.code, "INVALID_SOURCE_MANIFEST");
    assert.equal(failure.failure.runError, "[INVALID_SOURCE_MANIFEST] 파일이 올바른 JSON 형식이 아닙니다.");
  }
  // 긴 사유는 120자 안으로 줄인다
  assert.ok(Array.from(failureOf("X_CODE", "가".repeat(300)).runError).length <= 120);
});

test("원본 파일이 없으면 NO_FILES 로 실패한다", () => {
  assert.throws(() => scoreInputs(new Map(), {}), (error) => error instanceof ScoreError && error.code === "NO_FILES");
});

// ── 양보하며 도는 비동기 경로(동기 경로와 결과가 같아야 한다) ──

test("dumpsSteps 는 dumps 와 같은 글자이고 진행 상황을 끝까지 알린다", () => {
  const rows = Array.from({ length: 700 }, (_, index) => ({ id: BigInt(index), name: `이름${index}`, score: dec(`${index}.50`), tags: ["가", "나", { deep: [1n, new PyFloat(0.5)] }] }));
  const value = { rows, meta: new Map<string, unknown>([["b", 1n], ["a", { z: 1n, y: [] }]]), empty: [], list: rows.slice(0, 3) };
  const optionSets = [{ ensureAscii: false, indent: 2 }, { ensureAscii: false, separators: [",", ":"] as [string, string] }, { ensureAscii: true, sortKeys: true }];
  for (const options of optionSets) {
    const progress: ScoreProgress[] = [];
    const text = runSync(dumpsSteps(value as never, options, "serialize"), (item) => progress.push(item));
    assert.equal(text, dumps(value as never, options));
    assert.ok(progress.length >= 2, "진행 상황이 없습니다.");
    const last = progress[progress.length - 1]!;
    assert.equal(last.stage, "serialize");
    assert.equal(last.done, last.total);
    assert.ok(progress.every((item) => item.done <= item.total));
  }
});

test("sha256Steps 는 sha256Bytes 와 같고 큰 입력에서도 양보 지점이 있다", () => {
  for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 1_300_000]) {
    const data = new Uint8Array(size);
    for (let index = 0; index < size; index++) data[index] = (index * 31 + 7) & 255;
    let yields = 0;
    const steps = sha256Steps(data);
    for (;;) {
      const next = steps.next();
      if (next.done) {
        assert.deepEqual(next.value, sha256Bytes(data), `${size}바이트 해시가 다릅니다.`);
        break;
      }
      yields++;
    }
    if (size > 1_000_000) assert.ok(yields >= 2, "큰 입력에 양보 지점이 없습니다.");
  }
});

test("runAsync: sliceMs 가 지나면 양보하고, 지나지 않으면 양보하지 않는다", async () => {
  function* work(): Steps<number> {
    let sum = 0;
    for (let index = 0; index < 50; index++) {
      sum += index;
      yield index % 10 === 0 ? { stage: "work", done: index, total: 50 } : undefined;
    }
    return sum;
  }
  let yielded = 0;
  const seen: ScoreProgress[] = [];
  const every = await runAsync(work(), { sliceMs: 0, yieldFn: async () => void yielded++, onProgress: (item) => seen.push(item) });
  assert.equal(every.value, 1225);
  assert.equal(yielded, 50);
  assert.equal(seen.length, 5);
  assert.equal(every.stats.yields, 50);
  yielded = 0;
  const never = await runAsync(work(), { sliceMs: 1_000_000, yieldFn: async () => void yielded++ });
  assert.equal(never.value, 1225);
  assert.equal(yielded, 0);
});

test("scoreInputsAsync: 실패도 같은 오류 코드로 알린다", async () => {
  await assert.rejects(scoreInputsAsync(new Map(), { sliceMs: 0 }), (error) => error instanceof ScoreError && error.code === "NO_FILES");
  const failure = await tryScoreInputsAsync(new Map(), { sourceManifest: "\ufeff[]", sliceMs: 0 });
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.equal(failure.failure.code, "INVALID_SOURCE_MANIFEST");
    assert.equal(failure.failure.runError, "[INVALID_SOURCE_MANIFEST] 파일이 올바른 JSON 형식이 아닙니다.");
  }
  const sync = tryScoreInputs(new Map(), { sourceManifest: "\ufeff[]" });
  assert.deepEqual(sync.ok ? null : sync.failure, failure.ok ? null : failure.failure);
});

// ── J113 (Contoso 12/2 메일 1번): CoreSkills 시트의 구성요소 표시명을 매핑 판정 분야의 2026년에만 스킬로 받는다 ──

function coreSkillSheet(): Row[] {
  const rows: Row[] = [];
  const add = (field: string, skill: string, kind: string, component: string, row: bigint | null = null, label = "") =>
    rows.push(new Map<string, Cell>(Object.entries({
      기술분야: field, 핵심스킬: skill, 선택구분: kind, 선택묶음: "", 구성요소: component, 구성요소부연: "",
      세부설명: `${component} 설명`, 구성요소출처: "bullet", 원본행: row, 구성요소표시명: label,
    })));
  const options: Record<string, string[]> = {
    "SW(SE)": ["웹 기반 개발자(SQL)", "앱기반 개발자"],
    ERP: ["FI (재무회계)", "CO (관리회계)", "MM (구매관리)", "SD (영업관리)", "PP (생산관리)"],
    Security: ["네트워크 / 클라우드", "보안진단 / 침투테스트", "PC / 서버 / 내부정보", "개인정보 / 컴플라이언스"],
    DB: ["DBㆍ오라클", "DBㆍMSSQL"],
    AI: ["언어 AI엔지니어링", "비전 AI엔지니어링", "MLOps 엔지니어링"],
  };
  for (const field of ["DS", "DE", "SW(SE)", "SW(BA)", "QA", "TA", "AA", "PM", "Infra", "Security", "AI", "Cloud", "ERP", "N/W", "DB", "DA"]) {
    if (field === "PM") {
      add(field, "프로젝트 관리", "", "일정 수립", 5n, "일정관리");
      add(field, "프로젝트 관리", "", "위험 식별", 6n, "위험관리");
      add(field, "PMBOK", "", "PMBOK 체계", 7n, "PMBOK 체계 이해");
      add(field, "의사소통", "", "보고", 8n, "보고 체계");
      continue;
    }
    add(field, "공통", "", "기본", 2n, "기본 표시");
    for (const option of options[field] ?? []) add(field, option, "스킬", `${option} 구성`, 3n, `${option} 표시`);
  }
  return rows;
}

test("applyCoreSkills: PM 2026년은 표시명을 스킬로 받고 진단 설명은 그 행만, 정의 행 순서로 놓는다", () => {
  const questions = [{ skill: "일정 관리" }, { skill: "PMBOK 체계 이해" }, { skill: "프로젝트 관리" }];
  const { order, definitions } = applyCoreSkills(coreSkillSheet(), new Map([["PM", questions]]), 2026);
  assert.deepEqual(questions.map((question) => question.skill), ["일정관리", "PMBOK 체계 이해", "프로젝트 관리"]);
  assert.deepEqual([...order.get("PM")!.keys()], ["프로젝트 관리", "일정관리", "위험관리", "PMBOK", "PMBOK 체계 이해", "의사소통", "보고 체계"]);
  assert.deepEqual(definitions.get("PM"), {
    field: "PM",
    skills: [
      { name: "프로젝트 관리", components: [{ name: "일정 수립", note: "", description: "일정 수립 설명" }, { name: "위험 식별", note: "", description: "위험 식별 설명" }] },
      { name: "일정관리", components: [{ name: "일정 수립", note: "", description: "일정 수립 설명" }] },
      { name: "PMBOK 체계 이해", components: [{ name: "PMBOK 체계", note: "", description: "PMBOK 체계 설명" }] },
    ],
    withoutQuestions: ["의사소통"],
  });
});

test("applyCoreSkills: ERP 모듈 2026년은 공통 + 고른 모듈의 표시명을 받고, 다른 연도 · 다른 분야는 예전처럼 핵심스킬명만 받는다", () => {
  const erp = [{ skill: "MM (구매관리) 표시" }, { skill: "기본 표시" }];
  applyCoreSkills(coreSkillSheet(), new Map([["ERP(MM)", erp]]), "2026");
  assert.deepEqual(erp.map((question) => question.skill), ["MM (구매관리) 표시", "기본 표시"]);
  const notInDefinition = (track: string, skill: string, year: unknown) => () => applyCoreSkills(coreSkillSheet(), new Map([[track, [{ skill }]]]), year);
  const isUnknownSkill = (error: unknown) => error instanceof ScoreError && error.code === "SKILL_NOT_IN_DEFINITION";
  assert.throws(notInDefinition("ERP(MM)", "FI (재무회계) 표시", 2026), isUnknownSkill);
  assert.throws(notInDefinition("PM", "일정관리", 2025), isUnknownSkill);
  assert.throws(notInDefinition("PM", "일정관리", null), isUnknownSkill);
  assert.throws(notInDefinition("SW(WEB)", "기본 표시", 2026), isUnknownSkill);
  const web = [{ skill: "공통" }];
  applyCoreSkills(coreSkillSheet(), new Map([["SW(WEB)", web]]), 2026);
  assert.deepEqual(web, [{ skill: "공통" }]);
});

// ── 파이썬 기준 데이터 대조(외부 폴더가 있을 때만) ──
const base = process.env.SCORE_PARITY_BASE;
const hasBase = Boolean(base) && existsSync(base as string);

test("파이썬 normalized 결과와 바이트까지 같다", { skip: hasBase ? false : "SCORE_PARITY_BASE 가 없어 건너뜀" }, () => {
  const names = readdirSync(base as string, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.ok(names.length > 0, "기준 폴더에 데이터 세트가 없습니다.");
  for (const name of names) {
    const dir = join(base as string, name);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    const files = new Map<string, Uint8Array>();
    for (const file of readdirSync(join(dir, "inputs"))) files.set(file, new Uint8Array(readFileSync(join(dir, "inputs", file))));
    const result = scoreInputs(files, { batchKey: meta.batchKey, runId: meta.runId, sourceManifest: new Uint8Array(readFileSync(join(dir, "source-manifest.json"))) });
    // 파이썬이 윈도우에서 쓴 파일은 줄바꿈이 CRLF 이므로 LF 로 맞춰 비교한다
    const full = readFileSync(join(dir, "normalized.full.json"), "utf8").replace(/\r\n/g, "\n");
    const compact = readFileSync(join(dir, "normalized.compact.json"), "utf8");
    assert.equal(result.fullText === full, true, `${name}: normalized.full.json 이 다릅니다.`);
    assert.equal(result.compactText === compact, true, `${name}: normalized.compact.json 이 다릅니다.`);
  }
});

test("비동기 채점도 파이썬 결과와 바이트까지 같고 진행 상황을 알린다", { skip: hasBase ? false : "SCORE_PARITY_BASE 가 없어 건너뜀" }, async () => {
  const names = readdirSync(base as string, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  for (const name of names) {
    const dir = join(base as string, name);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    const files = new Map<string, Uint8Array>();
    for (const file of readdirSync(join(dir, "inputs"))) files.set(file, new Uint8Array(readFileSync(join(dir, "inputs", file))));
    const options = { batchKey: meta.batchKey, runId: meta.runId, sourceManifest: new Uint8Array(readFileSync(join(dir, "source-manifest.json"))) };
    const stages = new Map<string, ScoreProgress>();
    const result = await scoreInputsAsync(files, { ...options, sliceMs: 0, onProgress: (item) => stages.set(item.stage, item) });
    const full = readFileSync(join(dir, "normalized.full.json"), "utf8").replace(/\r\n/g, "\n");
    const compact = readFileSync(join(dir, "normalized.compact.json"), "utf8");
    assert.equal(result.fullText === full, true, `${name}: 비동기 normalized.full.json 이 다릅니다.`);
    assert.equal(result.compactText === compact, true, `${name}: 비동기 normalized.compact.json 이 다릅니다.`);
    const sync = scoreInputs(files, options);
    assert.equal(result.fullSha256, sync.fullSha256);
    assert.equal(result.compactSha256, sync.compactSha256);
    assert.ok(result.stats.yields > 0 && result.stats.maxSyncMs >= 0);
    for (const stage of ["verify", "load", "responses", "candidates", "serialize-full", "serialize-compact", "hash"]) {
      assert.ok(stages.has(stage), `${name}: ${stage} 진행 알림이 없습니다.`);
    }
    for (const stage of ["verify", "load", "candidates", "serialize-full", "serialize-compact", "hash"]) {
      assert.equal(stages.get(stage)!.done, stages.get(stage)!.total, `${name}: ${stage} 진행이 끝까지 가지 않았습니다.`);
    }
  }
});
