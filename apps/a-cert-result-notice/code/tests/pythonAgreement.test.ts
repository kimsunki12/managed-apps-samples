// 앱의 점수·등급·검수 대상이 처리(Python: process_inputs.py · validate_diagnostics.py)와 같은 결과를 내는지 대조한다 (Wave 2 T1, 결정 D1: 기준은 처리)
// 기준 자료 tests/fixtures/pythonAgreement.json은 처리 스크립트가 목업 입력 파일을 실제로 읽어 계산한 값이다.
// 같은 입력(분야 · 본진단 원점수 · 바이브 · 가점)을 앱에 넣어 처리의 점수·등급·다음 등급까지 점수·검수 대상과 칸마다 비교한다.
// 기준 자료는 tests/support/python_agreement_cases.py --write로 만들고, 마지막 시험이 --check로 최신인지 확인한다 (Python이 없으면 건너뛴다고 알린다).
//
// Wave 3 D6 「A2」: 앱은 점수를 반올림 없이 정확한 값으로 판정한다 (점수 규칙 명세 S-1). 처리도 같은 방향으로 바뀐다(G2: 정확한 값을 d자리에서 버려 내보냄).
// 이 저장소의 처리는 아직 옛 방식(소수 d자리 ROUND_HALF_UP)이라 기준 자료에는 옛 값이 들어 있다. 그래서 이 대조는 어느 방식으로 만든 기준 자료에서도 통과하게 쓴다:
//   · 점수는 처리가 내보내는 자릿수(d) 이내로 같고, 등급·다음 등급은 같아야 한다. 옛 반올림이 올림으로 등급 경계를 넘긴 사람만 예외다.
//   · 정확한 경계 판정 자체는 tests/scoreParity.test.ts가 고정 입력(tests/fixtures/score_parity)으로 따로 확인한다.
//   · 화면은 처리 값이 정확한 값을 d자리에서 버린 것이면 원점수에서 다시 계산한 값, 아니면 처리 값 그대로다 (fromCandidate.ts scoreOfCandidate).
// G의 처리 변경이 합쳐진 뒤 기준 자료를 다시 만들어도(--write) 이 시험은 그대로 통과해야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GRADE_ORDER, computeScore, gradeOf, rankGroupOf, targetAchieved, targetGrade, type Grade, type ScoreInput, type ScoreMethod, type ScoreResult } from "../src/domain/certRules.ts";
import { ceilAt, cmp, dec, sub, truncateAt } from "../src/domain/exactDecimal.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { rowsFromCandidates } from "../src/domain/dashboardRows.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import { isVibeFieldInYear } from "../src/domain/vibeFields.ts";
import { scoreDisplayOf } from "../src/domain/scoreDisplay.ts";
import { parseReview, reviewReasons, scoreAdvisories, textCheckResults, type DraftText } from "../src/data/reviewPolicy.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

interface Method {
  rulesVersion: number | null; weights: Record<string, number>; bonus: number; cap: number;
  gradeCuts: { Expert: number; Advanced: number; Basic: number }; decimalPlaces: number; missingVibe: number;
}
interface PythonResult {
  isVibeTrack: boolean; mainExamRaw: number; mainExamWeighted: number; vibeConverted: number | null; vibeStatus: string; combinedScore: number;
  certBonus: number; rawTotalBeforeCap: number; finalScore: number; finalGrade: Grade; nextGradeName: Grade | null; pointsToNextGrade: number | null;
  targetGrade: Grade; targetAchieved: boolean;
  reviewCodes: string[]; id?: string;
  review?: { required: boolean; reasons: { code: string; kind: string; detail: string }[] };
  skills?: { title: string; correctCount: number; totalCount: number; rate: number }[];
  textChecks?: { field: string; code: string }[];
}
interface Person { in: { track: string; vibe: number | null; bonusCert: boolean; label?: string }; py: PythonResult; draft?: DraftText }
interface Scenario { id: string; year: number; description: string; method: Method; reviewTargets: string[]; people: Person[] }

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const fixture = JSON.parse(readFileSync(here("./fixtures/pythonAgreement.json"), "utf8")) as { scenarios: Scenario[] };
const scenarioOf = (id: string): Scenario => {
  const found = fixture.scenarios.find((s) => s.id === id);
  assert.ok(found, `기준 자료에 시나리오 ${id}가 없습니다`);
  return found;
};
/** 바이브를 반영하는 연도(기본 시나리오)와 반영하지 않는 연도(결정기록 J73, vibe-off-2026)가 있다 */
const VIBE_ON_YEAR = 2030;
const VIBE_OFF_SCENARIO = "vibe-off-2026";
const batchOf = (year: number) => ({ year, round: 1, examDate: `${year}.05.18` }) as BatchRound;

const floorOf = (m: Method): Record<Grade, number> => ({ 무등급: 0, Basic: m.gradeCuts.Basic, Advanced: m.gradeCuts.Advanced, Expert: m.gradeCuts.Expert });
const inputOf = (p: Person, year = VIBE_ON_YEAR): ScoreInput => ({
  stdField: p.in.track, mainRaw: p.py.mainExamRaw, vibeConverted: p.in.vibe, hasBonusCert: p.in.bonusCert, isVibe: isVibeFieldInYear(p.in.track, year),
});
const methodOf = (m: Method, track: string): ScoreMethod => ({
  weight: m.weights[track], bonus: m.bonus, cap: m.cap, missingVibe: m.missingVibe, gradeFloor: floorOf(m),
});
const nameOf = (p: Person) => `${p.in.label ?? "격자"} · ${p.in.track} 본진단 ${p.py.mainExamRaw} 바이브 ${p.in.vibe ?? "없음"} 가점 ${p.in.bonusCert ? "있음" : "없음"}`;

/** 두 점수의 차이가 처리가 내보내는 자릿수 한 칸(10^-d) 이내인가 */
function within(a: number, b: number, places: number): boolean {
  const unit = dec(`1e-${places}`);
  return cmp(sub(dec(a), dec(b)), unit) <= 0 && cmp(sub(dec(b), dec(a)), unit) <= 0;
}

/** 앱 계산과 처리 결과가 다른 칸을 모두 적는다. 점수는 내보내는 자릿수(d) 이내로 같으면 같은 것으로 본다 (옛 처리는 반올림, 새 처리는 버림) */
function differences(app: ScoreResult, p: Person, method: Method): string[] {
  const py = p.py;
  const places = method.decimalPlaces;
  const problems: string[] = [];
  const exactPairs: [string, unknown, unknown][] = [["isVibe", app.isVibe, py.isVibeTrack], ["vibe", app.vibe, py.vibeConverted ?? 0], ["certBonus", app.certBonus, py.certBonus]];
  for (const [key, a, b] of exactPairs) if (a !== b) problems.push(`${nameOf(p)}: ${key} 앱 ${a} ≠ 처리 ${b}`);
  const scorePairs: [string, number, number][] = [
    ["mainWeighted", app.mainWeighted, py.mainExamWeighted], ["combined", app.combined, py.combinedScore], ["rawTotal", app.rawTotal, py.rawTotalBeforeCap], ["finalScore", app.finalScore, py.finalScore],
  ];
  for (const [key, a, b] of scorePairs) if (!within(a, b, places)) problems.push(`${nameOf(p)}: ${key} 앱 ${a} 처리 ${b}가 소수 ${places}자리 이내로 같지 않다`);
  if (app.grade !== py.finalGrade) {
    // 옛 처리는 소수 d자리로 반올림해 경계 바로 아래(반 칸 이내)를 올려 한 등급 높게 냈다. 앱은 정확한 값으로 판정한다 (A2)
    const gap = sub(dec(floorOf(method)[py.finalGrade]), dec(app.finalScore));
    const roundedAcrossFloor = GRADE_ORDER.indexOf(py.finalGrade) === GRADE_ORDER.indexOf(app.grade) + 1 && cmp(gap, dec(`5e-${places + 1}`)) <= 0;
    if (!roundedAcrossFloor) problems.push(`${nameOf(p)}: grade 앱 ${app.grade} ≠ 처리 ${py.finalGrade}`);
    return problems;
  }
  if (app.nextGrade !== py.nextGradeName) problems.push(`${nameOf(p)}: nextGrade 앱 ${app.nextGrade} ≠ 처리 ${py.nextGradeName}`);
  else if ((app.pointsToNext === null) !== (py.pointsToNextGrade === null)) problems.push(`${nameOf(p)}: pointsToNext 앱 ${app.pointsToNext} ≠ 처리 ${py.pointsToNextGrade}`);
  else if (app.pointsToNext !== null && !within(app.pointsToNext, py.pointsToNextGrade as number, places)) problems.push(`${nameOf(p)}: pointsToNext 앱 ${app.pointsToNext} 처리 ${py.pointsToNextGrade}가 소수 ${places}자리 이내로 같지 않다`);
  // 모의 인사 자료의 직급은 모두 Specialist(리더 여부 열 없음)라 Target은 Basic이다. 달성 여부는 같은 등급에서 두 쪽이 같아야 한다
  const group = rankGroupOf("Specialist", false);
  if (py.targetGrade !== targetGrade(group)) problems.push(`${nameOf(p)}: targetGrade 앱 ${targetGrade(group)} ≠ 처리 ${py.targetGrade}`);
  if (py.targetAchieved !== targetAchieved(app.grade, group)) problems.push(`${nameOf(p)}: targetAchieved 앱 ${targetAchieved(app.grade, group)} ≠ 처리 ${py.targetAchieved}`);
  return problems;
}

test("기준 자료 구성: 시나리오 6개, 모든 등급 · 상한 · 미진행 · 기록 없음 · 규칙 변형이 들어 있다", () => {
  assert.deepEqual(fixture.scenarios.map((s) => s.id), ["default", "rules-v1-old-values", "rules-custom-4dp", "settings-1dp", "settings-0dp", "review", VIBE_OFF_SCENARIO]);
  assert.deepEqual(fixture.scenarios.map((s) => s.year), [2030, 2030, 2030, 2030, 2030, 2030, 2026]);
  for (const s of fixture.scenarios) {
    assert.deepEqual([...new Set(s.people.map((p) => p.py.finalGrade))].sort(), [...GRADE_ORDER].sort(), `${s.id}: 네 등급이 모두 있어야 합니다`);
    assert.ok(s.id === "review" || s.people.some((p) => p.py.rawTotalBeforeCap > p.py.finalScore), `${s.id}: 상한이 적용된 사람이 있어야 합니다`);
    if (s.id !== VIBE_OFF_SCENARIO) assert.ok(s.people.some((p) => p.py.vibeStatus === "미진행"), `${s.id}: 바이브 미진행인 사람이 있어야 합니다`);
  }
  const grid = scenarioOf("default").people;
  assert.ok(grid.length >= 60, `격자 사람 수 ${grid.length}`);
  assert.deepEqual([...new Set(grid.map((p) => p.in.track))].sort(), ["AA", "Cloud", "SW개발"]);
  assert.ok(grid.some((p) => p.in.bonusCert) && grid.some((p) => !p.in.bonusCert), "가점 보유·미보유가 모두 있어야 합니다");
  assert.deepEqual(scenarioOf("rules-v1-old-values").method.weights, { "SW개발": 0.7, AA: 0.8, Cloud: 1 });
  assert.deepEqual(
    [scenarioOf("settings-1dp"), scenarioOf("settings-0dp"), scenarioOf("rules-custom-4dp")].map((s) => [s.method.decimalPlaces, s.method.missingVibe]),
    [[1, 3], [0, 20], [4, 4]],
  );
  const review = scenarioOf("review");
  assert.ok(review.people.some((p) => p.py.vibeStatus === "미확인"), "review: 바이브 기록이 없는 사람이 있어야 합니다");
  assert.deepEqual(review.people.filter((p) => p.draft).map((p) => p.py.textChecks?.map((c) => c.code) ?? []).filter((codes) => codes.length > 0), [["COMPARISON"], ["ITEM_COUNT"]]);
});

for (const scenario of fixture.scenarios) {
  test(`점수 계산 일치 — ${scenario.id}: ${scenario.people.length}명의 점수 · 등급 · 다음 등급까지 점수가 처리와 칸마다 같다 (소수 ${scenario.method.decimalPlaces}자리 이내)`, () => {
    const problems = scenario.people.flatMap((p) => {
      const app = computeScore(inputOf(p, scenario.year), methodOf(scenario.method, p.in.track));
      const byFloor = gradeOf(p.py.finalScore, floorOf(scenario.method));
      return [...differences(app, p, scenario.method), ...(byFloor === p.py.finalGrade ? [] : [`${nameOf(p)}: gradeOf ${byFloor} ≠ 처리 ${p.py.finalGrade}`])];
    });
    assert.deepEqual(problems.slice(0, 8), [], `처리와 다른 칸 ${problems.length}개`);
  });
}

test("기본값 일치: 운영 기준표 기본값을 쓰는 시나리오는 방법을 넘기지 않아도 처리와 같다", () => {
  for (const id of ["default", "review"]) {
    const scenario = scenarioOf(id);
    assert.deepEqual(scenario.method, scenarioOf("default").method, `${id}는 기본값이어야 합니다`);
    const problems = scenario.people.flatMap((p) => differences(computeScore(inputOf(p)), p, scenario.method));
    assert.deepEqual(problems.slice(0, 8), [], `${id}: 처리와 다른 칸 ${problems.length}개`);
  }
});

test("현장에서 본 차이(강시온 · 김다온)는 계산 방법이 아니라 규칙 값 때문이다: 처리는 운영 규칙 v1의 옛값(SW개발 가중치 0.7 · 가점 3)으로 계산했다", () => {
  const v1 = scenarioOf("rules-v1-old-values");
  const expected: [string, number, Grade, number, Grade][] = [["강시온", 69, "Basic", 76, "Advanced"], ["김다온", 83, "Advanced", 93, "Expert"]];
  for (const [label, pythonScore, pythonGrade, defaultScore, defaultGrade] of expected) {
    const p = v1.people.find((x) => x.in.label === label);
    assert.ok(p, `${label}가 기준 자료에 없습니다`);
    assert.deepEqual([p.py.finalScore, p.py.finalGrade], [pythonScore, pythonGrade], `${label}: 처리(규칙 v1)`);
    const withDefaults = computeScore(inputOf(p));
    assert.deepEqual([withDefaults.finalScore, withDefaults.grade], [defaultScore, defaultGrade], `${label}: 앱 기본값으로 다시 계산`);
    assert.deepEqual(differences(computeScore(inputOf(p), methodOf(v1.method, p.in.track)), p, v1.method), [], `${label}: 같은 규칙 값을 주면 같다`);
  }
});

test("이 대조가 쓸모 있는지: 반올림 전 합계가 등급 경계 바로 아래인 사람이 기준 자료에 있고, 최종점수 반올림(J113)이 그 사람들의 등급을 올리며 앱과 처리가 같다", () => {
  const everyone = fixture.scenarios.flatMap((scenario) => scenario.people.map((p) => ({ scenario, p })));
  const nearFloor = everyone.filter(({ scenario, p }) => {
    const exact = computeScore(inputOf(p, scenario.year), methodOf(scenario.method, p.in.track));
    return gradeOf(Math.min(exact.rawTotal, scenario.method.cap), floorOf(scenario.method)) !== exact.grade;
  });
  assert.ok(nearFloor.length > 0, "반올림하면 등급이 달라지는 사람이 기준 자료에 있어야 합니다");
  for (const { scenario, p } of nearFloor) {
    const exact = computeScore(inputOf(p, scenario.year), methodOf(scenario.method, p.in.track));
    assert.ok(Number.isInteger(exact.finalScore), nameOf(p));
    assert.equal(exact.grade, gradeOf(exact.finalScore, floorOf(scenario.method)), nameOf(p));
    assert.ok(GRADE_ORDER.indexOf(exact.grade) > GRADE_ORDER.indexOf(gradeOf(Math.min(exact.rawTotal, scenario.method.cap), floorOf(scenario.method))), nameOf(p));
    assert.deepEqual(differences(exact, p, scenario.method), [], `${scenario.id}: ${nameOf(p)}`);
  }
  const v1 = scenarioOf("rules-v1-old-values").people;
  assert.ok(v1.some((p) => p.in.track === "SW개발" && computeScore(inputOf(p)).finalScore !== p.py.finalScore), "규칙 값이 다르면 기본값 재계산은 어긋난다");
});

test("2026년 바이브 미적용 (결정기록 J73): 저장된 규칙에 가중치 0.8이 남아 있어도 처리는 모든 직무를 본진단 100%로, 바이브 점수 없이 계산하고 앱도 같은 값을 낸다", () => {
  const off = scenarioOf(VIBE_OFF_SCENARIO);
  assert.equal(off.year, 2026);
  assert.deepEqual(off.method.weights, { "SW개발": 1, AA: 1, Cloud: 1 }, "실제로 쓴 가중치는 모두 1이다 (저장된 규칙은 0.8)");
  assert.deepEqual([...new Set(off.people.map((p) => p.in.track))].sort(), ["AA", "Cloud", "SW개발"]);
  assert.ok(off.people.some((p) => p.in.track !== "Cloud" && p.in.vibe !== null), "바이브 대상 분야에 바이브 점수를 넣은 사람이 있어야 의미가 있다");
  for (const p of off.people) {
    assert.equal(p.py.isVibeTrack, false, nameOf(p));
    assert.equal(p.py.vibeConverted, null, nameOf(p));
    assert.notEqual(p.py.vibeStatus, "미진행", nameOf(p));
    assert.ok(within(p.py.mainExamWeighted, p.py.mainExamRaw, off.method.decimalPlaces), `${nameOf(p)}: 본진단 100%`);
    const app = computeScore(inputOf(p, off.year));
    assert.equal(app.isVibe, false, nameOf(p));
    assert.deepEqual(differences(app, p, off.method), [], `${nameOf(p)}: 앱 기본값(가중치를 넘기지 않음)으로도 처리와 같다`);
  }
  // 같은 사람을 바이브를 반영하는 연도로 계산하면 결과가 달라진다 (스위치가 실제로 작동한다)
  assert.ok(off.people.some((p) => computeScore(inputOf(p, VIBE_ON_YEAR)).finalScore !== computeScore(inputOf(p, off.year)).finalScore));
});

const candidateOf = (p: Person, batch: BatchRound): CandidateRecord => ({
  id: p.py.id ?? "P0000000000000000", name: p.in.label ?? "응시자", dept: "", rank: "Specialist", email: "", track: p.in.track, isVibeTrack: p.py.isVibeTrack,
  examDate: batch.examDate, mainExamRaw: p.py.mainExamRaw, mainExamWeighted: p.py.mainExamWeighted, vibeRaw: null, vibeConverted: p.py.vibeConverted,
  vibeStatus: p.py.vibeStatus, combinedScore: p.py.combinedScore, certBonus: p.py.certBonus, rawTotalBeforeCap: p.py.rawTotalBeforeCap,
  finalScore: p.py.finalScore, finalGrade: p.py.finalGrade, effectiveGrade: p.py.finalGrade, nextGradeName: p.py.nextGradeName, pointsToNextGrade: p.py.pointsToNextGrade,
  totalQuestions: 0, correctQuestionsCount: 0, correctRate: 0, aiStatus: "초안", aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  certificates: p.in.bonusCert ? [{ name: "인정 자격증", recognized: true, bonusPoints: p.py.certBonus, note: "" }] : [], yearlyTrend: [],
  recommendedCourse: "", monitoUrl: "", emailStatus: "발송대기",
}) as unknown as CandidateRecord;

/** 처리가 낸 점수 한 벌 (앱 점수와 같은 모양) */
const pythonScoreOf = (py: PythonResult): ScoreResult => ({
  isVibe: py.isVibeTrack, mainWeighted: py.mainExamWeighted, vibe: py.vibeConverted ?? 0, combined: py.combinedScore, certBonus: py.certBonus,
  rawTotal: py.rawTotalBeforeCap, finalScore: py.finalScore, grade: py.finalGrade, nextGrade: py.nextGradeName, pointsToNext: py.pointsToNextGrade,
});

/** 처리 값이 앱 기본 규칙으로 계산한 정확한 값을 d자리에서 버린 것(다음 등급까지 남은 점수는 올린 것)인가. 새 처리(A2)의 내보내기 방식이다 (명세 S-2·S-3) */
function isTruncationOf(exact: ScoreResult, py: ScoreResult, places: number): boolean {
  const same = (a: number, b: number, cut: typeof truncateAt) => cmp(cut(dec(a), places), dec(b)) === 0;
  return exact.isVibe === py.isVibe && exact.certBonus === py.certBonus && exact.grade === py.grade && exact.nextGrade === py.nextGrade &&
    same(exact.mainWeighted, py.mainWeighted, truncateAt) && same(exact.combined, py.combined, truncateAt) && same(exact.rawTotal, py.rawTotal, truncateAt) &&
    same(exact.finalScore, py.finalScore, truncateAt) &&
    (exact.pointsToNext === null ? py.pointsToNext === null : py.pointsToNext !== null && same(exact.pointsToNext, py.pointsToNext, ceilAt));
}

for (const scenario of fixture.scenarios) {
  test(`운영 화면 경로 일치 — ${scenario.id}: 결과지 · 대시보드가 처리의 숫자를 보여 준다 (처리 값이 정확한 값을 버린 것이면 원점수에서 다시 계산한 값, 아니면 처리 값 그대로)`, () => {
    const places = scenario.method.decimalPlaces;
    const batch = batchOf(scenario.year);
    for (const p of scenario.people) {
      const c = candidateOf(p, batch);
      const model = buildReportModel(reportInputFromCandidate(c, batch));
      const [row] = rowsFromCandidates([c], batch);
      const py = pythonScoreOf(p.py);
      // 앱은 규칙 값(가중치·가점)과 내보내는 자릿수를 모른다. 후보자가 가진 원점수·바이브 점수·자격증으로 앱 기본 규칙에 따라 계산한다
      const exact = computeScore({ stdField: p.in.track, mainRaw: p.py.mainExamRaw, vibeConverted: p.py.vibeConverted, hasBonusCert: p.in.bonusCert, isVibe: p.py.isVibeTrack });
      const fromExact = isTruncationOf(exact, py, places);
      const source = fromExact ? exact : py;
      const expected = scoreDisplayOf(source);
      if (fromExact && places >= 1) {
        // 소수 첫째 자리 이상으로 내보낸 값은 화면 글자로 줄이면 정확한 값과 같다. 어느 쪽을 써도 같은 글자다
        assert.deepEqual(scoreDisplayOf(py), expected, `${nameOf(p)}: 처리 값과 정확한 값의 화면 글자`);
      }
      assert.deepEqual({
        isVibe: model.isVibe, mainWeightedText: model.mainWeightedText, vibeText: model.vibeText, certBonus: model.certBonus, finalScoreText: model.finalScoreText,
        grade: model.grade, nextGrade: model.nextGrade, pointsToNextText: model.pointsToNextText, rowFinalScore: row.finalScore, rowGrade: row.grade,
      }, {
        isVibe: py.isVibe, mainWeightedText: expected.mainWeighted, vibeText: expected.vibe, certBonus: py.certBonus, finalScoreText: expected.finalScore,
        grade: source.grade, nextGrade: source.nextGrade, pointsToNextText: expected.pointsToNext, rowFinalScore: expected.finalScoreValue, rowGrade: source.grade,
      }, nameOf(p));
    }
  });
}

const review = scenarioOf("review");
const diagnosticOf = (py: PythonResult) => ({ finalGrade: py.finalGrade, nextGradeName: py.nextGradeName, skills: py.skills });
const reasonsOf = (p: Person) => reviewReasons(parseReview(p.py.review), p.draft, diagnosticOf(p.py));

test("검수 대상 일치: 앱이 고르는 사람이 처리의 review_targets와 같다 (데이터 이상 · 판정 불가 · 진단 문장 점검 실패)", () => {
  const picked = review.people.filter((p) => reasonsOf(p).length > 0).map((p) => p.py.id);
  assert.deepEqual([...picked].sort(), [...review.reviewTargets].sort());
  assert.equal(picked.length, 6);
});

test("검수 사유 일치: 데이터 이상 · 판정 불가는 처리가 붙인 종류와 설명 그대로, 문장 점검은 처리와 같은 (항목, 코드)다", () => {
  for (const p of review.people) {
    const data = reasonsOf(p).filter((reason) => reason.kind !== "진단 문장 점검 실패");
    assert.deepEqual(data.map((r) => [r.kind, r.detail]), (p.py.review?.reasons ?? []).map((r) => [r.kind, r.detail]), nameOf(p));
    if (!p.draft) {
      assert.equal(p.py.textChecks, undefined, `${nameOf(p)}: 초안이 없으면 처리도 문장 점검을 하지 않는다`);
      continue;
    }
    const app = textCheckResults(p.draft, diagnosticOf(p.py)).map((r) => ({ field: r.field, code: r.code }));
    assert.deepEqual(app, p.py.textChecks, nameOf(p));
  }
});

test("바이브 대상 · 가점 보유 · 바이브 미진행만으로는 검수 대상이 아니다: 「확인 권장」 안내만 붙고 건수에는 세지 않는다 (D1)", () => {
  for (const label of ["일반", "바이브만", "가점만", "바이브와 가점", "바이브 미진행"]) {
    const p = review.people.find((x) => x.in.label === label);
    assert.ok(p, `${label}가 기준 자료에 없습니다`);
    assert.equal(reasonsOf(p).length, 0, `${label}: 검수 사유`);
    assert.ok(!review.reviewTargets.includes(p.py.id as string), `${label}: 처리의 검수 대상`);
    assert.deepEqual(p.py.reviewCodes, [], `${label}: 처리의 검수 사유 코드`);
    assert.equal(scoreAdvisories({ isVibeTrack: p.py.isVibeTrack, certBonus: p.py.certBonus }).length, (p.py.isVibeTrack ? 1 : 0) + (p.py.certBonus > 0 ? 1 : 0), `${label}: 확인 권장`);
  }
});

test("기준 자료가 처리 스크립트의 지금 결과와 같다 (python tests/support/python_agreement_cases.py --check)", { timeout: 300_000 }, (t) => {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const python = (process.platform === "win32" ? ["python", "py"] : ["python3", "python"])
    .find((command) => spawnSync(command, ["-c", "import openpyxl, docx"], { env, timeout: 60_000 }).status === 0);
  if (!python) {
    const reason = "Python 또는 openpyxl · python-docx가 없어 기준 자료가 최신인지 확인하지 못했습니다. 설치한 뒤 다시 실행하세요.";
    console.warn(`⚠ ${reason}`);
    t.skip(reason);
    return;
  }
  const run = spawnSync(python, [here("./support/python_agreement_cases.py"), "--check"], { cwd: here(".."), env, encoding: "utf8", timeout: 240_000 });
  assert.equal(run.error, undefined, String(run.error));
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
});
