import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as vibeFields from "../src/domain/vibeFields.ts";
import { PYTHON_VIBE_TRACKS, VIBE_FIELDS, VIBE_FIELD_TABLE, VIBE_TARGET_LABEL, isVibeField, standardVibeField } from "../src/domain/vibeFields.ts";
import * as certRules from "../src/domain/certRules.ts";
import { computeScore } from "../src/domain/certRules.ts";
import { DEFAULT_RULES, defaultStandardWeight } from "../src/data/rules.ts";
import { DEFAULT_VIBE_TRACKS as convertDefaults, LEGACY_VIBE_TRACKS as convertLegacy } from "../src/engine/convert/processInputs.ts";
import { DEFAULT_VIBE_TRACKS as scoreDefaults, LEGACY_VIBE_TRACKS as scoreLegacy } from "../src/engine/score/process.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const PROCESS_INPUTS = new URL("../agents/certification-operations/behaviors/contoso-processing/scripts/process_inputs.py", import.meta.url);

/** process_inputs.py 원문의 튜플 상수(NAME = ("a", "b"))를 읽는다. 없으면 null. "SW(WEB)"처럼 따옴표 안의 괄호에서 끊기지 않게 따옴표 문자열 단위로 읽는다 */
function pythonTuple(source: string, name: string): string[] | null {
  const match = source.match(new RegExp(`^${name}\\s*=\\s*\\(((?:\\s*(?:"[^"]*"|'[^']*')\\s*,?)*)\\s*\\)`, "m"));
  return match ? [...match[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((item) => item[1] ?? item[2]) : null;
}

/**
 * 처리 쪽(process_inputs.py)이 기본으로 쓰는 바이브 대상 이름. 원문에서 직접 읽으며 두 형식을 모두 받는다.
 *  - 옛 형식: DEFAULT_VIBE_TRACKS = ("SW개발", "AA")  (신청정보 직무분야 열의 표기)
 *  - G4(Wave 3) 이후: DEFAULT_VIBE_TRACKS = ("SW(WEB)", "SW(APP)", "AA")(표준 이름)와
 *    LEGACY_VIBE_TRACKS = ("SW개발",)(예전 입력 · 목업이 쓰는 옛 이름)
 */
function pythonVibeNames(source: string): { defaults: string[]; legacy: string[] | null } {
  const defaults = pythonTuple(source, "DEFAULT_VIBE_TRACKS");
  assert.ok(defaults, "process_inputs.py에서 DEFAULT_VIBE_TRACKS를 찾지 못했습니다. 이름이 바뀌었다면 이 시험도 함께 고치세요.");
  return { defaults, legacy: pythonTuple(source, "LEGACY_VIBE_TRACKS") };
}

const sameNames = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((name, index) => name === b[index]);

/** 앱 표와 처리 원문이 어긋난 곳. 비어 있으면 같다 */
function vibeNameMismatches(names: { defaults: string[]; legacy: string[] | null }): string[] {
  const problems: string[] = [];
  if (names.legacy === null) {
    if (!sameNames(names.defaults, PYTHON_VIBE_TRACKS)) problems.push(`DEFAULT_VIBE_TRACKS [${names.defaults}] ≠ 앱 PYTHON_VIBE_TRACKS [${PYTHON_VIBE_TRACKS}]`);
    return problems;
  }
  const legacyInApp = PYTHON_VIBE_TRACKS.filter((track) => !VIBE_FIELDS.includes(track));
  if (!sameNames(names.defaults, VIBE_FIELDS)) problems.push(`DEFAULT_VIBE_TRACKS [${names.defaults}] ≠ 앱 VIBE_FIELDS [${VIBE_FIELDS}]`);
  if (!sameNames(names.legacy, legacyInApp)) problems.push(`LEGACY_VIBE_TRACKS [${names.legacy}] ≠ 앱의 옛 표기 [${legacyInApp}]`);
  return problems;
}

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const stdFieldOfTrack = (track: string) =>
  reportInputFromCandidate({ track, certificates: [], yearlyTrend: [], skills: [] } as unknown as CandidateRecord, batch).stdField;

test("앱의 바이브 대상 직무 표기는 처리 쪽 상수와 같다 (G4 전후 형식 모두)", () => {
  assert.deepEqual(vibeNameMismatches(pythonVibeNames(readFileSync(PROCESS_INPUTS, "utf8"))), []);
});

test("처리 원문 읽기: 옛 형식과 G4 이후 형식을 모두 읽고, 어긋나면 알아챈다", () => {
  const before = 'DEFAULT_VIBE_TRACKS = ("SW개발", "AA")\n';
  assert.deepEqual(pythonVibeNames(before), { defaults: ["SW개발", "AA"], legacy: null });
  assert.deepEqual(vibeNameMismatches(pythonVibeNames(before)), []);
  const after = ['# 기본값', 'DEFAULT_VIBE_TRACKS = ("SW(WEB)", "SW(APP)", "AA")', '# 예전 입력 · 목업이 쓰는 옛 이름', "LEGACY_VIBE_TRACKS = ('SW개발',)", ""].join("\n");
  assert.deepEqual(pythonVibeNames(after), { defaults: ["SW(WEB)", "SW(APP)", "AA"], legacy: ["SW개발"] });
  assert.deepEqual(vibeNameMismatches(pythonVibeNames(after)), []);
  // 원문이 앱 표와 다르면 비어 있지 않다
  assert.equal(vibeNameMismatches(pythonVibeNames('DEFAULT_VIBE_TRACKS = ("SW개발", "AA", "Cloud")')).length, 1);
  assert.equal(vibeNameMismatches(pythonVibeNames(after.replace('"SW(APP)", ', ""))).length, 1);
  // SW(BA)가 남은 J66 목록도 어긋남으로 잡는다(J69로 비대상)
  assert.equal(vibeNameMismatches(pythonVibeNames(after.replace('"SW(APP)", ', '"SW(APP)", "SW(BA)", '))).length, 1);
  assert.equal(vibeNameMismatches(pythonVibeNames(after.replace("'SW개발',", ""))).length, 1);
  assert.throws(() => pythonVibeNames("NOTHING = ()"), /DEFAULT_VIBE_TRACKS/);
});

test("바이브 대상 목록은 네 곳이 같고 SW(BA)는 어디에도 없다: TS 변환 · TS 채점 · vibeFields · process_inputs.py (J69)", () => {
  const python = pythonVibeNames(readFileSync(PROCESS_INPUTS, "utf8"));
  assert.deepEqual([...convertDefaults], [...VIBE_FIELDS]);
  assert.deepEqual([...scoreDefaults], [...VIBE_FIELDS]);
  assert.deepEqual(python.defaults, [...VIBE_FIELDS]);
  assert.deepEqual([...convertLegacy], [...scoreLegacy]);
  assert.deepEqual(python.legacy, [...scoreLegacy]);
  for (const list of [convertDefaults, scoreDefaults, python.defaults, VIBE_FIELDS]) assert.ok(!list.includes("SW(BA)"));
  // 규칙 기본 가중치도 같은 판정을 따른다: 비대상 1(100%)
  assert.equal(defaultStandardWeight("SW(BA)"), 1);
  assert.equal(DEFAULT_RULES.weights["SW(BA)"], 1);
});

test("Contoso 표 이름 · 직무분야 열 표기 · 표준 기술분야명이 모두 같은 대상이다", () => {
  for (const name of ["SW개발", "SW(SE)", "SW(WEB)", "SW(APP)", "AA"]) assert.equal(isVibeField(name), true, name);
  assert.equal(isVibeField(" AA "), true);
});

test("표 한 줄이 모든 표기를 끌어온다: SW(SE) = SW(WEB) + SW(APP), AA", () => {
  assert.deepEqual(VIBE_FIELD_TABLE.map((row) => row.contosoName), ["SW(SE)", "AA"]);
  assert.deepEqual([...VIBE_FIELDS], ["SW(WEB)", "SW(APP)", "AA"]);
  assert.equal(VIBE_TARGET_LABEL, "SW(SE)·AA");
  for (const row of VIBE_FIELD_TABLE) {
    assert.ok(PYTHON_VIBE_TRACKS.includes(row.track));
    for (const name of [row.track, row.contosoName, ...row.standard]) assert.equal(isVibeField(name), true, name);
  }
});

test("바이브 대상이 아닌 분야는 어느 표기로도 대상이 아니다", () => {
  // 「BA」는 직무 약칭일 뿐 표의 표기가 아니다(결과지 입력에서 SW(BA)로 바뀐 뒤 판정한다)
  // SW(BA)는 Contoso 확인으로 대상이 아니다(결정기록 J69, J66을 되돌림)
  for (const name of ["Cloud", "PM", "BA", "SW(BA)", "DS", "SW", "sw개발", ""]) assert.equal(isVibeField(name), false, name);
});

test("표준명으로 바꿀 때 SW(APP)을 SW(WEB)으로 잘못 바꾸지 않는다", () => {
  assert.equal(standardVibeField("SW개발"), "SW(WEB)");
  assert.equal(standardVibeField("SW(SE)"), "SW(WEB)");
  assert.equal(standardVibeField("SW(WEB)"), "SW(WEB)");
  assert.equal(standardVibeField("SW(APP)"), "SW(APP)");
  assert.equal(standardVibeField("AA"), "AA");
  assert.equal(standardVibeField("Cloud"), null);
  assert.equal(standardVibeField("SW(BA)"), null);
});

test("certRules는 같은 표를 다시 내보낼 뿐이다 (복사본이 없다)", () => {
  assert.equal(certRules.VIBE_FIELDS, vibeFields.VIBE_FIELDS);
  assert.equal(certRules.isVibeField, vibeFields.isVibeField);
});

test("규칙 기본값의 바이브 직무는 같은 표에서 온다", () => {
  // Wave 3 T14: 기본값이 모든 표준 분야명을 담게 되어 키 목록 전체 대신 값을 본다(바이브 대상 0.8, 그 밖의 이름은 모두 1)
  const weights = DEFAULT_RULES.weights;
  for (const track of PYTHON_VIBE_TRACKS) assert.equal(weights[track], 0.8, track);
  for (const field of VIBE_FIELDS) assert.equal(weights[field], 0.8, field);
  assert.equal(weights.Cloud, 1);
  for (const [name, value] of Object.entries(weights)) assert.equal(value, isVibeField(name) ? 0.8 : 1, name);
});

test("결과지 입력의 표준 분야명도 같은 표에서 온다", () => {
  assert.equal(stdFieldOfTrack("SW개발"), "SW(WEB)");
  assert.equal(stdFieldOfTrack("SW(SE)"), "SW(WEB)");
  assert.equal(stdFieldOfTrack("SW(WEB)"), "SW(WEB)");
  assert.equal(stdFieldOfTrack("SW(APP)"), "SW(APP)");
  assert.equal(stdFieldOfTrack("AA (애플리케이션 아키텍트)"), "AA");
  assert.equal(stdFieldOfTrack("BA"), "SW(BA)");
  assert.equal(stdFieldOfTrack("Cloud"), "Cloud");
});

test("계산 폴백도 어느 표기로 들어와도 같은 점수를 낸다", () => {
  const score = (stdField: string) => computeScore({ stdField, mainRaw: 90, vibeConverted: 15, hasBonusCert: false });
  const expected = score("SW(WEB)");
  assert.equal(expected.isVibe, true);
  assert.equal(expected.finalScore, 87);
  for (const name of ["SW개발", "SW(SE)", "SW(APP)"]) assert.deepEqual(score(name), expected, name);
  assert.equal(score("Cloud").isVibe, false);
});
