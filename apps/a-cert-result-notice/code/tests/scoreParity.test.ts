// 점수 규칙 명세(docs/점수_규칙_명세.md)의 고정 입력으로 앱의 점수 계산 · 화면 표시 · 스킬 수준을 검사한다 (Wave 3 T12 · T13, 약속 G).
// 사례 파일 tests/fixtures/score_parity/*.json은 규칙 담당 세션이 만든 동결 자료라 고치지 않는다.
// 틀린 사례를 찾으면 고치지 말고 사례 번호와 함께 알린다 (새 파일로 바로잡는다).
//   score_cases.json  (67개, B1~B8): 입력 → 정확한 값(exact) · 처리가 내보낸 값(emitted) · 화면 값(display). 앱은 exact · display와 emitted의 등급을 읽는다
//   final_rounding_j113.json: J113(Contoso 12/2)부터 최종점수는 소수 첫째 자리에서 반올림한 정수다. score_cases의 최종점수 · 등급 · 다음 등급까지 칸을
//     overrides로 덮어 읽고(67개 모두), J113 경계 사례 cases를 더한다
//   skill_cases.json  (27개, B6): 스킬 정답률(정수 버림)과 화면 라벨(강점 · 보완 · 집중 보완)
//   vibe_track_cases.json: scope가 "both"인 7개만 읽는다. Python 전용(B11-04 · 09 · 10)은 앱에 해당 설정이 없어 읽지 않는다
// 숫자는 모두 문자열이고 값으로 비교한다("74.90" = "74.9"). exact는 1e-9 오차를 허용하고 등급 · 라벨 · 화면 글자는 오차 없이 맞아야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VIBE_FIELDS, computeScore, isVibeField, skillLevelOf, skillRate, type SkillLevel } from "../src/domain/certRules.ts";
import { ceilAt, cmp, dec, roundHalfUp, truncateAt } from "../src/domain/exactDecimal.ts";
import { reportInputFromCandidate, scoreOfCandidate, scoreViewOf, stdFieldOfCandidate } from "../src/domain/fromCandidate.ts";
import { rowsFromCandidates } from "../src/domain/dashboardRows.ts";
import { noticeValues } from "../src/domain/noticeMail.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import { formatSkillRate, scoreDisplayOf } from "../src/domain/scoreDisplay.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

interface ScoreCase {
  id: string;
  title: string;
  input: { track: string; mainRaw: string; vibeStatus: string; vibeConverted: string | null; hasBonusCert: boolean; decimalPlaces: number };
  exact: { mainExamWeighted: string; combinedScore: string; rawTotalBeforeCap: string; finalScore: string; pointsToNextGrade?: string | null };
  emitted: {
    mainExamWeighted: string; vibeConverted: string | null; combinedScore: string; certBonus: string; rawTotalBeforeCap: string;
    finalScore: string; finalGrade: string; nextGradeName?: string | null; pointsToNextGrade?: string | null;
  };
  display: {
    mainExamWeighted: string; vibeConverted: string | null; certBonus: string; rawTotalBeforeCap: string; finalScore: string; pointsToNextGrade?: string | null;
  };
}
interface SkillCase {
  id: string;
  title: string;
  input: { earned: string; max: string; decimalPlaces: number };
  exact?: { rate?: string };
  emitted: { rate: string; level: string };
  display: { rate: string; label: string };
}
interface VibeCase { id: string; scope: "both" | "python"; track?: string; isVibeTarget?: boolean; appField?: string }

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const load = <T>(name: string): T[] => JSON.parse(readFileSync(here(`./fixtures/score_parity/${name}.json`), "utf8")).cases;
const frozenScoreCases = load<ScoreCase>("score_cases");
const j113: { overrides: Record<string, Pick<ScoreCase, "exact" | "emitted" | "display">>; cases: ScoreCase[] } =
  JSON.parse(readFileSync(here("./fixtures/score_parity/final_rounding_j113.json"), "utf8"));
const j113Cases = j113.cases;
/** 동결 사례 67개에 J113 보정(최종점수 관련 칸)을 덮고 J113 경계 사례를 붙인 것 */
const scoreCases: ScoreCase[] = [
  ...frozenScoreCases.map((c) => {
    const o = j113.overrides[c.id];
    assert.ok(o, `J113 보정에 ${c.id}가 없습니다`);
    return { ...c, exact: { ...c.exact, ...o.exact }, emitted: { ...c.emitted, ...o.emitted }, display: { ...c.display, ...o.display } };
  }),
  ...j113Cases,
];
const skillCases = load<SkillCase>("skill_cases");
const vibeCases = load<VibeCase>("vibe_track_cases");
const byId = <T extends { id: string }>(cases: T[], id: string): T => {
  const found = cases.find((c) => c.id === id);
  assert.ok(found, `사례 ${id}가 없습니다`);
  return found;
};

const EXACT_TOLERANCE = 1e-9;
const closeTo = (actual: number | null, expected: string | null | undefined): boolean =>
  actual === null || expected == null ? actual === null && expected == null : Math.abs(actual - Number(expected)) <= EXACT_TOLERANCE;
const sameNumber = (actual: string | null, expected: string | null | undefined): boolean =>
  actual === null || expected == null ? actual === null && expected == null : cmp(dec(actual), dec(expected)) === 0;

const inputOf = (c: ScoreCase) => ({
  stdField: c.input.track,
  mainRaw: Number(c.input.mainRaw),
  vibeConverted: c.input.vibeConverted === null ? null : Number(c.input.vibeConverted),
  hasBonusCert: c.input.hasBonusCert,
});

test("고정 입력 구성: 점수 67 · 스킬 27 · 바이브 대상 중 앱이 읽는 7 (규칙 담당이 동결한 자료 그대로) + J113 보정 67 · 경계 13", () => {
  assert.equal(frozenScoreCases.length, 67);
  assert.equal(new Set(frozenScoreCases.map((c) => c.id)).size, 67);
  assert.deepEqual([...new Set(frozenScoreCases.map((c) => c.id.split("-")[0]))], ["B1", "B2", "B3", "B4", "B5", "B7", "B8"]);
  assert.deepEqual(Object.keys(j113.overrides).sort(), frozenScoreCases.map((c) => c.id).sort());
  assert.deepEqual(j113Cases.map((c) => c.id), Array.from({ length: 13 }, (_, i) => `J113-${String(i + 1).padStart(2, "0")}`));
  assert.equal(skillCases.length, 27);
  assert.equal(new Set(skillCases.map((c) => c.id)).size, 27);
  assert.deepEqual(vibeCases.filter((c) => c.scope === "both").map((c) => c.id), ["B11-01", "B11-02", "B11-03", "B11-05", "B11-06", "B11-07", "B11-08"]);
  assert.deepEqual([...new Set(frozenScoreCases.map((c) => c.input.decimalPlaces))].sort(), [0, 2, 4]);
});

test("점수 계산: 80개 입력 모두 정확한 값 · 등급 · 다음 등급이 명세와 같다 (B1~B8 + J113. 중간 점수는 정확한 값, 최종점수만 소수 첫째 자리 반올림)", () => {
  const failures: string[] = [];
  for (const c of scoreCases) {
    const r = computeScore(inputOf(c));
    const checks: [string, boolean][] = [
      ["본진단 가중 점수", closeTo(r.mainWeighted, c.exact.mainExamWeighted)],
      ["종합점수", closeTo(r.combined, c.exact.combinedScore)],
      ["가점", r.certBonus === Number(c.emitted.certBonus)],
      ["상한 전 합계", closeTo(r.rawTotal, c.exact.rawTotalBeforeCap)],
      ["최종점수", closeTo(r.finalScore, c.exact.finalScore)],
      ["다음 등급까지", closeTo(r.pointsToNext, c.exact.pointsToNextGrade)],
      ["등급", r.grade === c.emitted.finalGrade],
      ["다음 등급", r.nextGrade === (c.emitted.nextGradeName ?? null)],
      ["바이브 대상 여부", r.isVibe === (c.emitted.vibeConverted !== null)],
    ];
    for (const [name, ok] of checks) if (!ok) failures.push(`${c.id} ${name}`);
  }
  assert.deepEqual(failures, []);
});

test("화면 글자: 점수는 정확한 값을 소수 첫째 자리 버림(최종점수는 반올림한 정수 그대로), 다음 등급까지는 올림이다 (S-10). 80개 모두 같은 표시 함수를 거친다", () => {
  const failures: string[] = [];
  for (const c of scoreCases) {
    const shown = scoreDisplayOf(computeScore(inputOf(c)));
    const checks: [string, string | null, string | null | undefined][] = [
      ["본진단 가중 점수", shown.mainWeighted, c.display.mainExamWeighted],
      ["가점", shown.certBonus, c.display.certBonus],
      ["상한 전 합계", shown.rawTotal, c.display.rawTotalBeforeCap],
      ["최종점수", shown.finalScore, c.display.finalScore],
      ["다음 등급까지", shown.pointsToNext, c.display.pointsToNextGrade],
      // 바이브 점수는 바이브 대상일 때만 비교한다 (비대상은 display가 null)
      ...(c.display.vibeConverted === null ? [] : [["바이브", shown.vibe, c.display.vibeConverted] as [string, string | null, string | null]]),
    ];
    for (const [name, actual, expected] of checks) {
      if (!sameNumber(actual, expected)) failures.push(`${c.id} ${name}: ${actual} ≠ ${expected}`);
      if (actual !== null && !/^\d+(\.\d)?$/.test(actual)) failures.push(`${c.id} ${name}: 소수 첫째 자리를 넘음 ${actual}`);
    }
    if (!/^\d+$/.test(shown.finalScore)) failures.push(`${c.id} 최종점수가 정수가 아님 ${shown.finalScore}`);
    if (shown.pointsToNext !== null && !/^\d+$/.test(shown.pointsToNext)) failures.push(`${c.id} 다음 등급까지가 정수가 아님 ${shown.pointsToNext}`);
  }
  assert.deepEqual(failures, []);
});

test("처리가 내보낸 값(emitted)은 정확한 값을 d자리에서 버린(다음 등급까지 점수는 올린) 값이다 — 앱이 처리 값을 알아보는 기준 (S-2 · S-3). 최종점수는 상한 적용 합계의 반올림 정수다 (J113)", () => {
  const failures: string[] = [];
  for (const c of scoreCases) {
    const d = c.input.decimalPlaces;
    const pairs: [string, string, string][] = [
      ["본진단 가중 점수", c.exact.mainExamWeighted, c.emitted.mainExamWeighted],
      ["종합점수", c.exact.combinedScore, c.emitted.combinedScore],
      ["상한 전 합계", c.exact.rawTotalBeforeCap, c.emitted.rawTotalBeforeCap],
      ["최종점수", c.exact.finalScore, c.emitted.finalScore],
    ];
    for (const [name, exact, emitted] of pairs) {
      if (cmp(truncateAt(dec(exact), d), dec(emitted)) !== 0) failures.push(`${c.id} ${name}: ${exact}를 ${d}자리 버림 ≠ ${emitted}`);
    }
    const capped = cmp(dec(c.exact.rawTotalBeforeCap), dec(100)) > 0 ? dec(100) : dec(c.exact.rawTotalBeforeCap);
    if (cmp(roundHalfUp(capped, 0), dec(c.exact.finalScore)) !== 0) failures.push(`${c.id} 최종점수: ${c.exact.rawTotalBeforeCap}의 반올림 ≠ ${c.exact.finalScore}`);
    const exactNext = c.exact.pointsToNextGrade ?? null;
    const emittedNext = c.emitted.pointsToNextGrade ?? null;
    if (exactNext === null || emittedNext === null) {
      if (exactNext !== emittedNext) failures.push(`${c.id} 다음 등급까지: ${exactNext} ≠ ${emittedNext}`);
    } else if (cmp(ceilAt(dec(exactNext), d), dec(emittedNext)) !== 0) {
      failures.push(`${c.id} 다음 등급까지: ${exactNext}를 ${d}자리 올림 ≠ ${emittedNext}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("부동소수점 함정: 최종점수 반올림(J113)은 일반 부동소수점이면 경계에서 한 칸 아래로 어긋나고 앱은 맞는다 (J113-12 · 13)", () => {
  const shown = (id: string) => {
    const r = computeScore(inputOf(byId(scoreCases, id)));
    return [scoreDisplayOf(r).finalScore, r.grade];
  };
  assert.deepEqual(["J113-12", "J113-13"].map(shown), [["75", "Advanced"], ["60", "Basic"]]);
  // 92.1 × 0.8 + 0.82와 73.6 × 0.8 + 0.62는 정확히 74.5 · 59.5인데 일반 부동소수점 합은 74.4999… · 59.4999…라 Math.round가 74 · 59를 낸다
  assert.deepEqual([92.1 * 0.8 + 0.82, 73.6 * 0.8 + 0.62].map(Math.round), [74, 59]);
});

test("다음 등급까지 남은 점수는 반올림한 최종점수에서 구한 정수다 (J113: B5-04 · 05 · 13은 60 · 75 · 72점이라 15 · 15 · 3점 남음)", () => {
  const view = (id: string) => {
    const r = computeScore(inputOf(byId(scoreCases, id)));
    return [scoreDisplayOf(r).finalScore, r.grade, scoreDisplayOf(r).pointsToNext];
  };
  assert.deepEqual(["B5-04", "B5-05", "B5-13"].map(view), [["60", "Basic", "15"], ["75", "Advanced", "15"], ["72", "Basic", "3"]]);
});

test("부동소수점 함정: 0.8 곱과 합 B7-10 · 16 · 17, B8-05 · 06은 경계(75 · 60)에 정확히 닿아 등급이 올라간다", () => {
  const traps: [string, string, string][] = [
    ["B7-10", "75", "Advanced"], ["B7-16", "60", "Basic"], ["B7-17", "75", "Advanced"], ["B8-05", "60", "Basic"], ["B8-06", "75", "Advanced"],
  ];
  for (const [id, total, grade] of traps) {
    const c = byId(scoreCases, id);
    const r = computeScore(inputOf(c));
    assert.equal(String(r.finalScore), total, id);
    assert.equal(r.grade, grade, id);
    assert.equal(scoreDisplayOf(r).finalScore, total, id);
    const i = inputOf(c);
    const naive = i.mainRaw * 0.8 + (i.vibeConverted ?? 0) + (i.hasBonusCert ? 5 : 0);
    assert.notEqual(naive, Number(total), `${id}: 일반 부동소수점 합은 ${naive}라 함정이 아니다`);
  }
});

test("경계 판정: 최종점수를 소수 첫째 자리에서 반올림한 정수로 판정한다 (J113: 74.5 → 75 Advanced, 74.45 → 74 Basic, 59.5 → 60 Basic, 89.5 → 90 Expert)", () => {
  const graded = (mainRaw: number) => {
    const r = computeScore({ stdField: "Cloud", mainRaw, vibeConverted: null, hasBonusCert: false });
    return `${r.finalScore} ${r.grade}`;
  };
  assert.deepEqual([74.5, 74.4, 74.45, 74.995, 89.5, 89.49, 89.995, 59.5, 59.4, 59.995].map(graded),
    ["75 Advanced", "74 Basic", "74 Basic", "75 Advanced", "90 Expert", "89 Advanced", "90 Expert", "60 Basic", "59 무등급", "60 Basic"]);
  assert.deepEqual([75, 90, 60, 59.99, 74.99, 89.99].map(graded), ["75 Advanced", "90 Expert", "60 Basic", "60 Basic", "75 Advanced", "90 Expert"]);
});

// ───── 처리가 내보낸 값을 가진 후보자로 화면까지 ─────
// 점수 명세 사례에는 바이브 대상(바이브 가중 점수) 사례가 섞여 있다. 2026년은 바이브를 반영하지 않아(J73) 저장된 바이브 가중 점수를 옛 결과로 보고
// 본진단 100%로 다시 계산하므로(J83), 표시 위치별 일치는 바이브를 반영하는 연도의 회차로 본다
const batch = { year: 2027, round: 1, examDate: "2027.10.17" } as BatchRound;

/** 처리가 normalized.json에 내보낸 모양(emitted)으로 만든 후보자. 원점수는 입력 그대로 있다 */
const candidateOf = (c: ScoreCase): CandidateRecord => ({
  name: c.id, rank: "Specialist", dept: "시험 담당", track: c.input.track, mainExamRaw: Number(c.input.mainRaw),
  vibeConverted: c.emitted.vibeConverted === null ? null : Number(c.emitted.vibeConverted), isVibeTrack: c.emitted.vibeConverted !== null,
  mainExamWeighted: Number(c.emitted.mainExamWeighted), combinedScore: Number(c.emitted.combinedScore), certBonus: Number(c.emitted.certBonus),
  rawTotalBeforeCap: Number(c.emitted.rawTotalBeforeCap), finalScore: Number(c.emitted.finalScore), finalGrade: c.emitted.finalGrade,
  nextGradeName: c.emitted.nextGradeName ?? null, pointsToNextGrade: c.emitted.pointsToNextGrade == null ? null : Number(c.emitted.pointsToNextGrade),
  certificates: c.input.hasBonusCert ? [{ name: "인정 자격증", recognized: true, bonusPoints: 5, note: "" }] : [],
  yearlyTrend: [], skills: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [],
}) as unknown as CandidateRecord;

test("처리 값을 가진 후보자도 화면 값은 정확한 값에서 나온다: 80개 모두 앱이 다시 계산한 값과 같다 (소수 0 · 2 · 4자리 내보내기 포함)", () => {
  const failures: string[] = [];
  for (const c of scoreCases) {
    const candidate = candidateOf(c);
    const expected = computeScore(inputOf(c));
    if (JSON.stringify(scoreOfCandidate(candidate)) !== JSON.stringify(expected)) failures.push(c.id);
  }
  assert.deepEqual(failures, []);
});

test("소수 0자리로 내보내도 화면 점수가 처리와 같다 (B5-12: 59.91은 반올림해 60점 Basic, Advanced까지 15점)", () => {
  const c = byId(scoreCases, "B5-12");
  assert.equal(c.input.decimalPlaces, 0);
  assert.deepEqual([c.emitted.finalScore, c.emitted.pointsToNextGrade], ["60", "15"]);
  const view = scoreViewOf(candidateOf(c));
  assert.deepEqual([view.shown.finalScore, view.shown.pointsToNext, view.score.grade, view.score.nextGrade], ["60", "15", "Basic", "Advanced"]);
});

test("J113 이전 처리 값(최종점수를 버림한 소수)은 다시 처리할 때까지 저장된 값 그대로 보인다 (B2-05: 74.99 Basic, 다시 계산하면 75 Advanced)", () => {
  const c = byId(frozenScoreCases, "B2-05");
  const view = scoreViewOf(candidateOf(c));
  assert.deepEqual([view.shown.finalScore, view.score.grade, view.shown.pointsToNext], ["74.9", "Basic", "0.1"]);
  assert.deepEqual([String(computeScore(inputOf(c)).finalScore), computeScore(inputOf(c)).grade], ["75", "Advanced"]);
});

test("표시 위치별: 목록 · 결과지 · 메일이 같은 사람에게 같은 점수 글자를 보인다 (80개)", () => {
  const failures: string[] = [];
  for (const c of scoreCases) {
    const candidate = candidateOf(c);
    const { score, shown } = scoreViewOf(candidate);
    const model = buildReportModel(reportInputFromCandidate(candidate, batch));
    const [row] = rowsFromCandidates([candidate], batch);
    const mail = noticeValues(model);
    const sameAll: [string, unknown, unknown][] = [
      ["결과지 본진단 가중", model.mainWeightedText, shown.mainWeighted],
      ["결과지 바이브", model.vibeText, shown.vibe],
      ["결과지 가점", model.certBonusText, shown.certBonus],
      ["결과지 최종점수", model.finalScoreText, shown.finalScore],
      ["결과지 다음 등급까지", model.pointsToNextText, shown.pointsToNext],
      ["결과지 등급", model.grade, score.grade],
      ["결과지 다음 등급", model.nextGrade, score.nextGrade],
      ["목록 점수", row.finalScore, shown.finalScoreValue],
      ["목록 점수가 글자와 같은 값", String(row.finalScore), shown.finalScore],
      ["목록 등급", row.grade, score.grade],
      ["메일 최종 점수", mail[1], shown.finalScore],
      ["메일 등급", mail[0], score.grade],
      ["메일 다음 등급까지", mail[3], score.nextGrade && shown.pointsToNext ? `${score.nextGrade}까지 ${shown.pointsToNext}점` : "최고 등급 (Expert)"],
    ];
    for (const [name, actual, expected] of sameAll) if (actual !== expected) failures.push(`${c.id} ${name}: ${actual} ≠ ${expected}`);
    // 명세의 화면 값(display)과도 같다
    if (!sameNumber(shown.finalScore, c.display.finalScore) || !sameNumber(shown.pointsToNext, c.display.pointsToNextGrade)) failures.push(`${c.id} display`);
  }
  assert.deepEqual(failures, []);
});

// ───── 핵심스킬 (B6) ─────
/** 처리(Python)의 level과 화면 라벨의 대응 (D7). 처리 쪽 이름은 바꾸지 않고, 화면 · PDF는 정답률 75 · 50 경계로 앱이 이름을 정한다 */
const PYTHON_LEVEL_TO_SCREEN: Record<string, SkillLevel> = { 강점: "강점", "집중 보완": "보완", "최우선 보완": "집중 보완" };

test("핵심스킬: 정답률은 정수로 버리고 라벨은 75 · 50 경계로 정한다 (B6 27개)", () => {
  const failures: string[] = [];
  for (const c of skillCases) {
    const earned = Number(c.input.earned);
    const max = Number(c.input.max);
    if (formatSkillRate(earned, max) !== `${c.display.rate}%`) failures.push(`${c.id} 정답률: ${formatSkillRate(earned, max)} ≠ ${c.display.rate}%`);
    if (skillLevelOf(earned, max) !== c.display.label) failures.push(`${c.id} 라벨: ${skillLevelOf(earned, max)} ≠ ${c.display.label}`);
    // 처리의 level과 화면 라벨이 같은 대응표(D7)로 이어진다
    if (PYTHON_LEVEL_TO_SCREEN[c.emitted.level] !== c.display.label) failures.push(`${c.id} 처리 level ${c.emitted.level} ↛ ${c.display.label}`);
    // 차트에 쓰는 실수 정답률은 정확한 값과 같다 (끝나지 않는 소수(33.333…)는 사례가 exact를 적지 않는다)
    if (c.exact?.rate !== undefined && !closeTo(skillRate(earned, max), c.exact.rate)) failures.push(`${c.id} 차트용 정답률`);
  }
  assert.deepEqual(failures, []);
});

test("핵심스킬 함정: 14.25 ÷ 25는 57%, 7.25 ÷ 25는 29%, 14.5 ÷ 25는 58% (일반 부동소수점 버림이면 56 · 28 · 57)", () => {
  const rate = (id: string) => formatSkillRate(Number(byId(skillCases, id).input.earned), Number(byId(skillCases, id).input.max));
  assert.deepEqual(["B6-09", "B6-10", "B6-11"].map(rate), ["57%", "29%", "58%"]);
  assert.deepEqual([[14.25, 25], [7.25, 25], [14.5, 25]].map(([e, m]) => Math.floor((e / m) * 100)), [56, 28, 57]);
});

test("핵심스킬 경계: 정확한 74.999는 강점이 아니고 75는 강점이다. 49.99는 집중 보완, 50은 보완이다", () => {
  const label = (id: string) => skillLevelOf(Number(byId(skillCases, id).input.earned), Number(byId(skillCases, id).input.max));
  assert.equal(label("B6-27"), "보완"); // 소수 0자리로 74로 내보내도, 반올림하면 75(강점)가 되는 함정
  assert.equal(skillLevelOf(75, 100), "강점");
  assert.equal(skillLevelOf(74.99, 100), "보완");
  assert.equal(skillLevelOf(50, 100), "보완");
  assert.equal(skillLevelOf(49.99, 100), "집중 보완");
});

test("핵심스킬 표시 위치별: 결과지 모델의 정답률 글자와 라벨이 27개 모두 명세와 같다. 처리의 level 문구는 쓰지 않는다", () => {
  const failures: string[] = [];
  for (const c of skillCases) {
    const candidate = {
      ...candidateOf(scoreCases[0]),
      skills: [{ code: "A", title: "스킬", earned: Number(c.input.earned), max: Number(c.input.max), correctCount: 0, totalCount: 1, level: c.emitted.level, aiComment: "" }],
    } as unknown as CandidateRecord;
    const [skill] = buildReportModel(reportInputFromCandidate(candidate, batch)).skills;
    if (skill.rateText !== `${c.display.rate}%` || skill.level !== c.display.label) failures.push(`${c.id}: ${skill.rateText} ${skill.level}`);
  }
  assert.deepEqual(failures, []);
});

// ───── 바이브 대상 (B11, scope "both") ─────
test("바이브 대상: SW(WEB) · SW(APP) · AA만 대상이다 (B11 both 7개)", () => {
  const both = vibeCases.filter((c) => c.scope === "both");
  for (const c of both) {
    assert.equal(isVibeField(c.track as string), c.isVibeTarget, c.id);
    // 대상이면 본진단 80%에 바이브를 더하고, 아니면 본진단 100%에 바이브를 더하지 않는다
    const r = computeScore({ stdField: c.track as string, mainRaw: 80, vibeConverted: 15, hasBonusCert: false });
    assert.deepEqual([r.isVibe, r.mainWeighted, r.vibe, r.finalScore], c.isVibeTarget ? [true, 64, 15, 79] : [false, 80, 0, 80], c.id);
  }
  assert.deepEqual([...VIBE_FIELDS].sort(), both.filter((c) => c.isVibeTarget).map((c) => c.track as string).sort());
});

test("옛 이름 SW개발은 앱에서 SW(WEB)으로 바꿔 쓴다 (B11-04의 appField, 지금대로 유지)", () => {
  const legacy = byId(vibeCases, "B11-04");
  assert.equal(legacy.appField, "SW(WEB)");
  const candidate = { ...candidateOf(scoreCases[0]), track: legacy.track } as unknown as CandidateRecord;
  assert.equal(stdFieldOfCandidate(candidate), legacy.appField);
  assert.equal(isVibeField(legacy.track as string), true);
});
