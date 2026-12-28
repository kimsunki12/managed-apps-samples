// 점수 표시 함수 (src/domain/scoreDisplay.ts) 단위 시험.
// 고정 입력 148개로 하는 값 비교는 tests/scoreParity.test.ts, 화면 코드가 이 함수를 거치는지는 tests/scoreDisplaySites.test.ts가 맡는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeScore } from "../src/domain/certRules.ts";
import {
  NO_VALUE_TEXT, SHOWN_PLACES, formatAverage, formatPercentile, formatPointsToNext, formatScore, formatSkillRate,
  mainWeightPctOf, formatQuestionRate, questionCorrectRate, scoreDisplayOf, scoreShown,
} from "../src/domain/scoreDisplay.ts";

test("점수는 소수 첫째 자리 아래를 버려 보인다 (반올림하지 않는다)", () => {
  assert.equal(SHOWN_PLACES, 1);
  const cases: [number, string][] = [
    [74.995, "74.9"], [74.5, "74.5"], [89.995, "89.9"], [59.995, "59.9"], [60, "60"], [60.04, "60"], [0, "0"], [100, "100"],
    [0.05, "0"], [0.19999, "0.1"], [87.25, "87.2"], [12.3, "12.3"],
  ];
  for (const [value, text] of cases) assert.equal(formatScore(value), text, String(value));
});

test("점수가 숫자가 아니면 「-」로 보인다 (NaN · 무한대)", () => {
  assert.equal(NO_VALUE_TEXT, "-");
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(formatScore(value), "-");
    assert.ok(Number.isNaN(scoreShown(value)));
  }
});

test("scoreShown은 formatScore가 보여 주는 값과 항상 같은 숫자다 (정렬 · 막대 위치 · 추이가 글자와 어긋나지 않는다)", () => {
  for (const value of [74.995, 74.5, 89.995, 59.995, 60, 0.05, 99.99, 100, 33.333333, 0, 12.34]) {
    assert.equal(scoreShown(value), Number(formatScore(value)), String(value));
  }
});

test("다음 등급까지 남은 점수는 소수 첫째 자리까지 올려 보인다 (남았는데 0으로 보이지 않는다)", () => {
  const cases: [number, string][] = [[0.005, "0.1"], [0.11, "0.2"], [0.1, "0.1"], [2.7, "2.7"], [15, "15"], [0, "0"], [5.001, "5.1"], [0.25, "0.3"]];
  for (const [value, text] of cases) assert.equal(formatPointsToNext(value), text, String(value));
  assert.equal(formatPointsToNext(null), null, "다음 등급이 없으면(Expert) 값이 없다");
  assert.equal(formatPointsToNext(Number.NaN), "-");
});

test("핵심스킬 정답률은 정확한 값을 정수로 버려 보인다 (14.25 ÷ 25 = 57%)", () => {
  const cases: [number, number, string][] = [
    [14.25, 25, "57%"], [7.25, 25, "29%"], [14.5, 25, "58%"], // 부동소수점으로 나누면 56 · 28 · 57로 한 칸씩 내려가는 값
    [0, 25, "0%"], [25, 25, "100%"], [1, 3, "33%"], [2, 3, "66%"], [18.75, 25, "75%"], [12.5, 25, "50%"],
  ];
  for (const [earned, max, text] of cases) assert.equal(formatSkillRate(earned, max), text, `${earned}/${max}`);
});

test("핵심스킬 정답률은 배점이 없거나 숫자가 아니면 값이 없다 (문항 없음)", () => {
  assert.equal(formatSkillRate(5, 0), null);
  assert.equal(formatSkillRate(0, 0), null);
  assert.equal(formatSkillRate(5, -1), null);
  assert.equal(formatSkillRate(Number.NaN, 25), null);
  assert.equal(formatSkillRate(5, Number.NaN), null);
});

test("평균은 정확한 평균을 소수 첫째 자리에서 버린다 (합계의 부동소수점 오차가 끼지 않는다)", () => {
  assert.equal(formatAverage([]), "—");
  assert.equal(formatAverage([Number.NaN]), "—");
  assert.equal(formatAverage([74.5, 75.5]), "75");
  assert.equal(formatAverage([60, 61]), "60.5");
  assert.equal(formatAverage([0.1, 0.2]), "0.1", "0.15 → 0.1");
  assert.equal(formatAverage([0.7, 0.1, 0.1]), "0.3", "정확한 평균 0.3 (부동소수점 합은 0.29999…가 된다)");
  assert.equal(formatAverage([80.1, 80.2, 80.3]), "80.2");
  assert.equal(formatAverage([Number.NaN, 80, 70]), "75", "숫자가 아닌 값은 빼고 센다");
});

test("순위법(최근접 순위) 값은 정렬한 목록에서 ⌈p × 인원⌉번째이고 글자는 점수 표시 규칙을 따른다", () => {
  assert.equal(formatPercentile([], 0.9), "—");
  assert.equal(formatPercentile([Number.NaN], 0.9), "—");
  assert.equal(formatPercentile([90, 60, 80, 70], 0.9), "90");
  assert.equal(formatPercentile([90, 60, 80, 70], 0.75), "80");
  assert.equal(formatPercentile([90, 60, 80, 70], 0.5), "70");
  assert.equal(formatPercentile([90, 60, 80, 70], 0), "60");
  assert.equal(formatPercentile([74.995], 0.9), "74.9");
  assert.equal(formatPercentile([Number.NaN, 61, 60], 1), "61");
});

test("scoreDisplayOf: 점수 한 벌이 같은 규칙으로 글자가 된다 (바이브 대상 · 가점 있음)", () => {
  const score = computeScore({ stdField: "AA", mainRaw: 80, vibeConverted: 15, hasBonusCert: true });
  assert.deepEqual(scoreDisplayOf(score), {
    mainWeighted: "64", vibe: "15", combined: "79", certBonus: "5", rawTotal: "84", finalScore: "84", finalScoreValue: 84, pointsToNext: "6",
  });
});

test("scoreDisplayOf: 정확한 값이 74.995이면 본진단 · 합계는 74.9, 최종점수는 반올림한 75로 보이고 Advanced, 다음 등급까지 15점이다 (J113)", () => {
  const score = computeScore({ stdField: "Cloud", mainRaw: 74.995, vibeConverted: null, hasBonusCert: false });
  assert.equal(score.grade, "Advanced");
  assert.deepEqual(scoreDisplayOf(score), {
    mainWeighted: "74.9", vibe: "0", combined: "74.9", certBonus: "0", rawTotal: "74.9", finalScore: "75", finalScoreValue: 75, pointsToNext: "15",
  });
});

test("scoreDisplayOf: 상한 100을 넘는 합계는 합계 칸에 그대로, 최종 점수는 100으로 보인다 · Expert는 다음 등급이 없다", () => {
  const score = computeScore({ stdField: "Cloud", mainRaw: 99.5, vibeConverted: null, hasBonusCert: true });
  assert.equal(score.grade, "Expert");
  assert.deepEqual(scoreDisplayOf(score), {
    mainWeighted: "99.5", vibe: "0", combined: "99.5", certBonus: "5", rawTotal: "104.5", finalScore: "100", finalScoreValue: 100, pointsToNext: null,
  });
});

test("scoreDisplayOf: 모든 글자가 하나의 규칙(formatScore)을 거친다", () => {
  const score = computeScore({ stdField: "SW(APP)", mainRaw: 74.375, vibeConverted: 12.345, hasBonusCert: false });
  const shown = scoreDisplayOf(score);
  assert.equal(shown.mainWeighted, formatScore(score.mainWeighted));
  assert.equal(shown.vibe, formatScore(score.vibe));
  assert.equal(shown.combined, formatScore(score.combined));
  assert.equal(shown.certBonus, formatScore(score.certBonus));
  assert.equal(shown.rawTotal, formatScore(score.rawTotal));
  assert.equal(shown.finalScore, formatScore(score.finalScore));
  assert.equal(shown.finalScoreValue, scoreShown(score.finalScore));
  assert.equal(shown.pointsToNext, formatPointsToNext(score.pointsToNext));
});

test("본진단 비중(%)은 계산에 쓰인 가중 점수에서 구하고 원점수가 0이면 분야 구분의 기본값이다", () => {
  const vibe = computeScore({ stdField: "AA", mainRaw: 80, vibeConverted: 10, hasBonusCert: false });
  const plain = computeScore({ stdField: "Cloud", mainRaw: 80, vibeConverted: null, hasBonusCert: false });
  assert.equal(mainWeightPctOf(vibe, 80), 80);
  assert.equal(mainWeightPctOf(plain, 80), 100);
  assert.equal(mainWeightPctOf(vibe, 0), 80);
  assert.equal(mainWeightPctOf(plain, 0), 100);
  assert.equal(mainWeightPctOf({ ...vibe, mainWeighted: Number.NaN }, 80), 80);
  assert.equal(mainWeightPctOf({ ...plain, mainWeighted: Number.NaN }, 80), 100);
});

test("문항별 정답률은 소수 첫째 자리 아래를 버린다 (2/3 → 66.6, 반올림하지 않는다)", () => {
  const cases: [number, number, number, string][] = [
    [2, 3, 66.6, "66.6%"], [1, 3, 33.3, "33.3%"], [1, 6, 16.6, "16.6%"], [5, 6, 83.3, "83.3%"], [1, 8, 12.5, "12.5%"],
    [7, 9, 77.7, "77.7%"], [0, 5, 0, "0%"], [5, 5, 100, "100%"], [1, 1, 100, "100%"], [3, 4, 75, "75%"], [2, 7, 28.5, "28.5%"],
  ];
  for (const [correct, total, rate, text] of cases) {
    assert.equal(questionCorrectRate(correct, total), rate, `${correct}/${total}`);
    assert.equal(formatQuestionRate(rate), text, `${correct}/${total}`);
  }
});

test("문항별 정답률은 응답이 없거나 값이 잘못되면 숫자가 아니고 화면에는 「-」이다", () => {
  for (const [correct, total] of [[0, 0], [1, 0], [-1, 3], [4, 3], [1.5, 3]]) assert.ok(Number.isNaN(questionCorrectRate(correct, total)), `${correct}/${total}`);
  assert.equal(formatQuestionRate(Number.NaN), "-");
});

test("문항별 정답률은 응답 수를 바꿔도 같은 값이 같은 글자로 보인다 (이미 버린 값을 다시 버려도 그대로)", () => {
  for (let total = 1; total <= 60; total += 1) {
    for (let correct = 0; correct <= total; correct += 1) {
      const rate = questionCorrectRate(correct, total);
      assert.equal(Math.floor(correct * 1000 / total) / 10, rate, `${correct}/${total}`);
      assert.equal(formatQuestionRate(rate), `${formatScore(rate)}%`);
      assert.equal(scoreShown(rate), rate, `${correct}/${total}`);
    }
  }
});
