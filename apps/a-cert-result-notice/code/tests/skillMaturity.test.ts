// 기술분야별 핵심스킬 성숙도 계산 시험 (v2 ② 4 · M18 · M21 · M22). 이름 · 사번 · 이메일 없는 가상 행만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { MATURITY_TABLE_HEAD, RADAR_MIN_SKILLS, fieldMaturity, maturityTable, maturityText, oneDecimal, skillMaturity } from "../src/domain/dashboard/skillMaturity.ts";
import { absent, member } from "./support/dashMember.ts";

const four = (a: number, b: number, c: number, d: number) => ({ 설계: a, 구현: b, 시험: c, 운영: d });

test("꼭짓점 = 그 분야 응시자의 스킬 정답률 평균, 위 = 응시자 최종 점수 평균(버림 한 자리)", () => {
  const rows = [
    member({ std: "PM", score: 80, skillRates: four(80, 60, 40, 100) }),
    member({ std: "PM", score: 70.55, skillRates: four(70, 50, 45, 90) }),
    absent({ std: "PM" }),
  ];
  const m = fieldMaturity("PM", rows);
  assert.equal(m.attendedRows.length, 2);
  assert.equal(m.meanText, "75.2");
  assert.equal(m.shape, "radar");
  assert.deepEqual(m.skills.map((s) => [s.skill, s.rate, s.measuredRows.length]), [["설계", 75, 2], ["구현", 55, 2], ["시험", 42.5, 2], ["운영", 95, 2]]);
  assert.deepEqual(m.skills.map((s) => maturityText(s.rate)), ["75.0", "55.0", "42.5", "95.0"]);
});

test("수준 인원: 75 이상 강점 · 50~75 보완 · 50 미만 집중 보완 (경계는 위 수준)", () => {
  const rows = [75, 74.9, 50, 49.9].map((v) => member({ std: "PM", skillRates: { 설계: v } }));
  const [s] = fieldMaturity("PM", rows).skills;
  assert.deepEqual([s.levels.강점.length, s.levels.보완.length, s.levels["집중 보완"].length], [1, 2, 1]);
});

test("모양: 스킬 3개 이상 레이더, 1~2개 막대, 없으면 none (응시자 없음 · 매핑 없음 구분은 attendedRows)", () => {
  assert.equal(RADAR_MIN_SKILLS, 3);
  assert.equal(fieldMaturity("A", [member({ skillRates: { 가: 50, 나: 60, 다: 70 } })]).shape, "radar");
  assert.equal(fieldMaturity("A", [member({ skillRates: { 가: 50, 나: 60 } })]).shape, "bars");
  const unmapped = fieldMaturity("A", [member({ skillRates: undefined })]);
  assert.deepEqual([unmapped.shape, unmapped.attendedRows.length], ["none", 1]);
  const nobody = fieldMaturity("A", [absent()]);
  assert.deepEqual([nobody.shape, nobody.attendedRows.length, nobody.meanScore, nobody.meanText], ["none", 0, null, "—"]);
});

test("응시자만 · 숫자가 아닌 정답률은 뺀다 · 스킬 축 순서는 처음 나온 순서", () => {
  const rows = [
    member({ std: "PM", skillRates: { 나: 10, 가: Number.NaN } }),
    member({ std: "PM", skillRates: { 가: 30, 다: 90 } }),
    { ...absent({ std: "PM" }), skillRates: { 가: 0 } },
  ];
  const m = fieldMaturity("PM", rows);
  assert.deepEqual(m.skills.map((s) => [s.skill, s.rate, s.measuredRows.length]), [["나", 10, 1], ["가", 30, 1], ["다", 90, 1]]);
});

test("전 분야 한 화면: 층위대로 분야마다 따로(분야끼리 합산 안 함), 응시자 없는 분야도 칸을 둔다", () => {
  const rows = [
    member({ std: "SW(WEB)", skillRates: { 웹: 80 } }),
    member({ std: "SW(APP)", skillRates: { 앱: 40 } }),
    absent({ std: "DB" }),
  ];
  assert.deepEqual(skillMaturity(rows, "notice").map((f) => [f.key, f.skills.map((s) => s.skill)]), [["SW(SE)", ["웹", "앱"]], ["DB", []]]);
  assert.deepEqual(skillMaturity(rows, "std").map((f) => [f.key, f.skills.length]), [["SW(WEB)", 1], ["SW(APP)", 1], ["DB", 0]]);
});

test("다운로드: 기술분야 · 핵심스킬 · 응시자 수 · 평균 정답률 · 강점 / 보완 / 집중 보완 인원, 스킬 없는 분야는 빠진다", () => {
  const rows = [
    member({ std: "PM", skillRates: { 설계: 80, 구현: 40 } }),
    member({ std: "PM", skillRates: { 설계: 60 } }),
    absent({ std: "DB" }),
  ];
  const t = maturityTable(skillMaturity(rows, "notice"));
  assert.deepEqual(t[0], [...MATURITY_TABLE_HEAD]);
  assert.deepEqual(t[0], ["기술분야", "핵심스킬", "응시자 수", "평균 정답률(%)", "강점(75 이상)", "보완(50~75)", "집중 보완(50 미만)"]);
  assert.deepEqual(t.slice(1), [["PM", "설계", "2", "70.0", "1", "1", "0"], ["PM", "구현", "1", "40.0", "0", "0", "1"]]);
});

test("평균 점수 알약은 소수점 한 자리: 끝 0이 빠진 정수는 .0을 붙이고 나머지는 그대로", () => {
  assert.equal(oneDecimal("63"), "63.0");
  assert.equal(oneDecimal("63.4"), "63.4");
  assert.equal(oneDecimal("—"), "—");
  assert.equal(fieldMaturity("SW", [member({ std: "SW", score: 60 }), member({ std: "SW", score: 66 })]).meanText, "63.0");
});
