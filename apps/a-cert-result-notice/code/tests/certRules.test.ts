import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeScore, gradeOf, skillRate, skillLevel, skillLevelOf, rankGroupOf,
  targetGrade, targetAchieved, competencyOf, techWeightPct,
} from "../src/domain/certRules.ts";
import { formatPointsToNext, formatScore } from "../src/domain/scoreDisplay.ts";

test("결과지 샘플(대상자): 82 × 80% + 바이브 15 + 가점 5 = 85.6 → 최종점수 86(소수 첫째 자리 반올림, J113) → Advanced", () => {
  const r = computeScore({ stdField: "SW(WEB)", mainRaw: 82, vibeConverted: 15, hasBonusCert: true });
  assert.equal(r.mainWeighted, 65.6);
  assert.equal(r.combined, 80.6);
  assert.equal(r.rawTotal, 85.6);
  assert.equal(r.finalScore, 86);
  assert.equal(r.grade, "Advanced");
  assert.equal(r.nextGrade, "Expert");
  assert.equal(r.pointsToNext, 4);
});

test("결과지 샘플(비대상자): 50 + 가점 5 = 55 → 무등급, Basic까지 5점", () => {
  const r = computeScore({ stdField: "Cloud", mainRaw: 50, vibeConverted: null, hasBonusCert: true });
  assert.equal(r.finalScore, 55);
  assert.equal(r.grade, "무등급");
  assert.equal(r.pointsToNext, 5);
});

test("경계값은 이상·미만: 74.5 → Basic, 75 → Advanced", () => {
  assert.equal(gradeOf(74.5), "Basic");
  assert.equal(gradeOf(75), "Advanced");
  assert.equal(gradeOf(59.9), "무등급");
  assert.equal(gradeOf(90), "Expert");
});

test("부동소수점 오차로 경계 바로 아래가 되지 않는다: 92.1 × 80% + 1.32 = 75 → Advanced (Codex 재리뷰 0a8508a)", () => {
  assert.notEqual(92.1 * 0.8 + 1.32, 75); // 일반 계산은 74.99999999999999
  const r = computeScore({ stdField: "SW(WEB)", mainRaw: 92.1, vibeConverted: 1.32, hasBonusCert: false });
  assert.equal(r.mainWeighted, 73.68);
  assert.equal(r.finalScore, 75);
  assert.equal(formatScore(r.finalScore), "75");
  assert.equal(r.grade, "Advanced");
  assert.equal(r.pointsToNext, 15);
  // 오차가 아니라 실제로 74.5 미만이면 반올림해도 74점 Basic
  const below = computeScore({ stdField: "SW(WEB)", mainRaw: 92.1, vibeConverted: 0.81, hasBonusCert: false });
  assert.equal(below.rawTotal, 74.49);
  assert.equal(below.finalScore, 74);
  assert.equal(below.grade, "Basic");
  assert.equal(formatScore(below.finalScore), "74");
});

// Wave 3 D6 「A2」(점수 규칙 명세 S-1): 판정은 반올림 없이 정확한 값으로 했다(74.995 → Basic).
// J113(Contoso 12/2 메일 3번)부터 최종점수만 상한을 적용한 합계를 소수 첫째 자리에서 반올림한 정수로 정하고 등급도 그 값으로 매긴다. 중간 점수는 정확한 값 그대로다
test("최종점수는 정확한 합계를 소수 첫째 자리에서 한 번 반올림한 정수로 판정한다: 74.995 → 75 Advanced, 74.494 → 74 Basic, 75 → Advanced (J113)", () => {
  const up = computeScore({ stdField: "Cloud", mainRaw: 74.995, vibeConverted: null, hasBonusCert: false });
  assert.equal(up.rawTotal, 74.995);
  assert.equal(up.finalScore, 75);
  assert.equal(up.grade, "Advanced");
  assert.equal(up.pointsToNext, 15);
  assert.equal(formatPointsToNext(up.pointsToNext), "15");
  const down = computeScore({ stdField: "Cloud", mainRaw: 74.494, vibeConverted: null, hasBonusCert: false });
  assert.equal(down.finalScore, 74);
  assert.equal(down.grade, "Basic");
  const exact = computeScore({ stdField: "Cloud", mainRaw: 75, vibeConverted: null, hasBonusCert: false });
  assert.equal(exact.grade, "Advanced");
  assert.equal(exact.pointsToNext, 15); // 정확히 하한이면 다음 등급(Expert)까지의 거리
  const mid = computeScore({ stdField: "SW(WEB)", mainRaw: 93.72, vibeConverted: 0.015, hasBonusCert: false });
  assert.equal(mid.mainWeighted, 74.976); // 93.72 × 0.8 = 74.976. 중간에 반올림하지 않는다
  assert.equal(mid.rawTotal, 74.991);
  assert.equal(mid.finalScore, 75);
  assert.equal(mid.grade, "Advanced");
});

test("고정밀 입력도 정확한 값을 한 번만 반올림한다: 74.9999999996 → 75, 74.4999999996 → 74, 59.9999999996 → 60, 89.9999999996 → 90", () => {
  for (const [raw, final, grade] of [[74.9999999996, 75, "Advanced"], [74.4999999996, 74, "Basic"], [59.9999999996, 60, "Basic"], [89.9999999996, 90, "Expert"]] as const) {
    const r = computeScore({ stdField: "Cloud", mainRaw: raw, vibeConverted: null, hasBonusCert: false });
    assert.equal(r.rawTotal, raw);
    assert.equal(r.finalScore, final);
    assert.equal(r.grade, grade);
  }
});

test("가중치 곱도 반올림하지 않는다: 0.7 × 33.35 = 23.345 (최종점수만 23)", () => {
  const r = computeScore({ stdField: "Cloud", mainRaw: 33.35, vibeConverted: null, hasBonusCert: false }, { weight: 0.7 });
  assert.equal(r.mainWeighted, 23.345);
  assert.equal(r.rawTotal, 23.345);
  assert.equal(r.finalScore, 23);
});

test("운영 기준값을 받으면 그 값으로 계산한다: 운영 환경 규칙 v1의 옛 시험 값(SW개발 가중치 0.7, 가산점 3) 사례", () => {
  // 처리가 이 값으로 낸 결과: 합계 68.5 · 82.5. J113부터 최종점수는 반올림한 69 Basic · 83 Advanced
  const first = computeScore({ stdField: "SW(WEB)", mainRaw: 75, vibeConverted: 16, hasBonusCert: false }, { weight: 0.7, bonus: 3 });
  assert.deepEqual([first.rawTotal, first.finalScore, first.grade], [68.5, 69, "Basic"]);
  const second = computeScore({ stdField: "SW(WEB)", mainRaw: 85, vibeConverted: 20, hasBonusCert: true }, { weight: 0.7, bonus: 3 });
  assert.deepEqual([second.rawTotal, second.finalScore, second.grade], [82.5, 83, "Advanced"]);
  // 확정 기준(0.8·5)으로 앱이 계산하면 76 Advanced, 93 Expert로 달라진다. 그래서 처리 값이 기본 규칙과 다르게 나온 후보자는 처리 값을 그대로 보여 준다 (fromCandidate.ts)
  assert.equal(computeScore({ stdField: "SW(WEB)", mainRaw: 75, vibeConverted: 16, hasBonusCert: false }).finalScore, 76);
  assert.equal(computeScore({ stdField: "SW(WEB)", mainRaw: 85, vibeConverted: 20, hasBonusCert: true }).finalScore, 93);
});

test("상한·등급 하한·바이브 미응시 값도 기준값으로 바꿀 수 있다", () => {
  const capped = computeScore({ stdField: "DS", mainRaw: 98, vibeConverted: null, hasBonusCert: true }, { cap: 99 });
  assert.deepEqual([capped.rawTotal, capped.finalScore], [103, 99]);
  const floors = computeScore({ stdField: "Cloud", mainRaw: 70, vibeConverted: null, hasBonusCert: false },
    { gradeFloor: { 무등급: 0, Basic: 50, Advanced: 70, Expert: 95 } });
  assert.deepEqual([floors.grade, floors.nextGrade, floors.pointsToNext], ["Advanced", "Expert", 25]);
  const missing = computeScore({ stdField: "AA", mainRaw: 100, vibeConverted: null, hasBonusCert: false }, { missingVibe: 5 });
  assert.deepEqual([missing.vibe, missing.finalScore], [5, 85]);
});

test("다음 등급까지 남은 점수는 반올림한 최종점수에서 구한 정수다: 59.95 → 60 Basic(Advanced까지 15), 59.45 → 59 무등급(Basic까지 1) (J113)", () => {
  const r = computeScore({ stdField: "Cloud", mainRaw: 59.95, vibeConverted: null, hasBonusCert: false });
  assert.deepEqual([r.finalScore, r.grade, r.nextGrade, r.pointsToNext], [60, "Basic", "Advanced", 15]);
  const short = computeScore({ stdField: "Cloud", mainRaw: 59.45, vibeConverted: null, hasBonusCert: false });
  assert.deepEqual([short.finalScore, short.grade, short.nextGrade, short.pointsToNext], [59, "무등급", "Basic", 1]);
  assert.equal(formatPointsToNext(short.pointsToNext), "1");
  // 표시 함수는 그대로 소수 첫째 자리 올림이다 (값이 정수면 그대로)
  assert.equal(formatPointsToNext(0.05), "0.1");
  const top = computeScore({ stdField: "Cloud", mainRaw: 90, vibeConverted: null, hasBonusCert: false });
  assert.deepEqual([top.grade, top.nextGrade, top.pointsToNext], ["Expert", null, null]);
  assert.equal(formatPointsToNext(top.pointsToNext), null);
  const zero = computeScore({ stdField: "Cloud", mainRaw: 0, vibeConverted: null, hasBonusCert: false });
  assert.deepEqual([zero.grade, zero.nextGrade, zero.pointsToNext], ["무등급", "Basic", 60]);
});

test("숫자가 아닌 값이 섞여도 던지지 않는다 (화면 보호)", () => {
  const r = computeScore({ stdField: "Cloud", mainRaw: Number.NaN, vibeConverted: null, hasBonusCert: false });
  assert.ok(Number.isNaN(r.finalScore));
  assert.equal(r.grade, "무등급");
});

test("바이브 대상자가 미응시면 바이브 0점", () => {
  const r = computeScore({ stdField: "AA", mainRaw: 90, vibeConverted: null, hasBonusCert: false });
  assert.equal(r.finalScore, 72);
  assert.equal(r.grade, "Basic");
});

test("비대상 분야는 바이브 점수가 있어도 더하지 않는다", () => {
  const r = computeScore({ stdField: "PM", mainRaw: 70, vibeConverted: 18, hasBonusCert: false });
  assert.equal(r.finalScore, 70);
});

test("최종점수는 100에서 자른다 (98 + 5 → 100)", () => {
  const r = computeScore({ stdField: "DS", mainRaw: 98, vibeConverted: null, hasBonusCert: true });
  assert.equal(r.rawTotal, 103);
  assert.equal(r.finalScore, 100);
  assert.equal(r.nextGrade, null);
});

test("표시는 소수 첫째 자리 아래 버림", () => {
  assert.equal(formatScore(74.69), "74.6");
  assert.equal(formatScore(65.6), "65.6");
});

test("핵심스킬 정답률과 수준: 75 이상 강점, 50 이상 보완, 미만 집중 보완, 문항 없으면 null", () => {
  assert.equal(skillLevel(75), "강점");
  assert.equal(skillLevel(74.9), "보완");
  assert.equal(skillLevel(50), "보완");
  assert.equal(skillLevel(49.9), "집중 보완");
  assert.equal(skillRate(15, 20), 75);
  assert.equal(skillRate(0, 0), null);
});

test("스킬 수준은 득점·배점에서 정확히 낸다: 경계 49.99 / 50 / 74.99 / 75와 부동소수점 함정(14.25 ÷ 25)", () => {
  assert.equal(skillLevelOf(49.99, 100), "집중 보완");
  assert.equal(skillLevelOf(50, 100), "보완");
  assert.equal(skillLevelOf(74.99, 100), "보완");
  assert.equal(skillLevelOf(75, 100), "강점");
  assert.equal(skillLevelOf(18.75, 25), "강점"); // 정확히 75%
  assert.equal(skillLevelOf(12.5, 25), "보완"); // 정확히 50%
  assert.equal(skillLevelOf(14.25, 25), "보완"); // 57%. 14.25 ÷ 25 × 100 = 56.99999999999999 가 아니다
  assert.equal(skillLevelOf(7.25, 25), "집중 보완");
  assert.equal(skillLevelOf(0, 0), null);
  assert.equal(skillLevelOf(5, -1), null);
  assert.equal(skillLevelOf(Number.NaN, 25), null);
});

test("Target 등급과 달성 여부", () => {
  assert.equal(targetGrade(rankGroupOf("Specialist", false)), "Basic");
  assert.equal(targetGrade(rankGroupOf("Professional", false)), "Advanced");
  assert.equal(targetGrade(rankGroupOf("Specialist", true)), "Advanced");
  assert.equal(targetAchieved("Advanced", "professional"), true);
  assert.equal(targetAchieved("무등급", "junior"), false);
});

test("역량평가 반영: 검증용 예시 4명 (엑셀 02_반영 예시)", () => {
  assert.equal(competencyOf("Advanced", "professional").level, "양호");
  assert.equal(competencyOf("무등급", "junior").level, "개선필요");
  assert.equal(competencyOf("Basic", "leader").level, "개선필요");
  assert.equal(techWeightPct("leader"), 10);
  assert.equal(competencyOf("Expert", "professional").level, "탁월");
  assert.equal(competencyOf("Expert", "professional").points, 5);
  assert.equal(techWeightPct("junior"), 16);
});
