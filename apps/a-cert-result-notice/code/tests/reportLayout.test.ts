import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeOf } from "../src/domain/certRules.ts";
import { GRADE_BANDS, TREND_BAR_COLOR, TREND_TRACK_COLOR, fieldBreakGroups, gradeBarPoint, trendBarColor } from "../src/domain/reportLayout.ts";

// Contoso 11/9 시트 2 No.2 5항 검수 점수: 59.9 → 무등급 / 60.0 · 62.6 · 74.9 → Basic / 75.0 · 89.9 → Advanced / 90.0 → Expert 칸 안에 ▼
test("등급 막대 ▼는 Contoso 검수 점수 7개에서 본인 등급 칸 안의 (점수 − 칸 최솟값) ÷ 칸 점수 폭 위치에 온다 (시트 2 No.2)", () => {
  const cases: [number, string, number][] = [
    [59.9, "무등급", 59.9 / 60],
    [60.0, "Basic", 0],
    [62.6, "Basic", 2.6 / 15],
    [74.9, "Basic", 14.9 / 15],
    [75.0, "Advanced", 0],
    [89.9, "Advanced", 14.9 / 15],
    [90.0, "Expert", 0],
  ];
  for (const [score, grade, ratio] of cases) {
    const point = gradeBarPoint(score, gradeOf(score));
    assert.equal(point.band.grade, grade, `${score}점`);
    assert.ok(Math.abs(point.ratio - ratio) < 1e-9, `${score}점: ${point.ratio}`);
    assert.ok(point.ratio >= 0 && point.ratio < 1, `${score}점이 칸 밖`);
  }
  // 요청서 예: 62.6점 → Basic 칸 시작에서 약 17% 지점
  assert.equal(Math.round(gradeBarPoint(62.6, "Basic").ratio * 100), 17);
});

test("등급 막대 ▼는 점수가 아니라 본인 등급(진하게 칠한 칸)으로 칸을 고르고, 칸 밖으로 나가지 않는다", () => {
  // 등급은 정확한 값(59.96 → 무등급)으로, 점수 글자는 버린 값으로 정한다. 어느 쪽이 어긋나도 ▼는 강조된 칸 안에 둔다
  assert.deepEqual(gradeBarPoint(60, "무등급"), { band: GRADE_BANDS[0], ratio: 1 });
  assert.deepEqual(gradeBarPoint(0, "무등급"), { band: GRADE_BANDS[0], ratio: 0 });
  assert.deepEqual(gradeBarPoint(100, "Expert"), { band: GRADE_BANDS[3], ratio: 1 });
  assert.equal(gradeBarPoint(Number.NaN, "Basic").ratio, 0);
});

test("등급 막대 칸은 [0, 60) · [60, 75) · [75, 90) · [90, 100], 폭 비율 60:15:15:10이고 구간 글자는 범위(0~59 · 60~74 · 75~89 · 90~100)다 (J113)", () => {
  assert.deepEqual(
    GRADE_BANDS.map((b) => [b.grade, b.from, b.to, b.label]),
    [["무등급", 0, 60, "0~59"], ["Basic", 60, 75, "60~74"], ["Advanced", 75, 90, "75~89"], ["Expert", 90, 100, "90~100"]],
  );
});

// Contoso 11/9 시트 2 No.4 2항: 등급 × 역량평가 반영 여부로 막대 색을 고른다
test("연도별 점수 추이 막대 색은 등급별 진한 색(반영) · 연한 색(미반영)이고 빈 부분은 #F0F2F6이다 (시트 2 No.4)", () => {
  const cases: [string, boolean, string][] = [
    ["무등급", true, "#8D97AD"], ["무등급", false, "#CBD1DC"],
    ["Basic", true, "#638FDB"], ["Basic", false, "#B9CDEF"],
    ["Advanced", true, "#3270D6"], ["Advanced", false, "#A3BFED"],
    ["Expert", true, "#1F3D99"], ["Expert", false, "#9AA8D1"],
  ];
  for (const [grade, reflected, color] of cases) assert.equal(trendBarColor(grade as never, reflected), color, `${grade} ${reflected}`);
  assert.equal(TREND_TRACK_COLOR, "#F0F2F6");
  // 11/9 화면 문제: 반영 연도가 등급과 상관없이 #2B56C4, 미반영 연도가 #C9D6F5였다
  assert.ok(cases.every(([, , c]) => c !== "#2B56C4" && c !== "#C9D6F5"));
  // 연한 색 = 진한 색에 흰색 약 55% 혼합 (채널마다 ±3 이내)
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const { reflected, other } of Object.values(TREND_BAR_COLOR)) {
    const mixed = rgb(reflected).map((v) => v + (255 - v) * 0.55);
    rgb(other).forEach((v, i) => assert.ok(Math.abs(v - mixed[i]!) <= 3, `${reflected} → ${other}`));
  }
  // 등급이 높을수록 진하다 (밝기 내림차순)
  const lum = (h: string) => rgb(h).reduce((a, v) => a + v, 0);
  const order = ["무등급", "Basic", "Advanced", "Expert"] as const;
  for (let i = 1; i < order.length; i++) assert.ok(lum(TREND_BAR_COLOR[order[i]].reflected) < lum(TREND_BAR_COLOR[order[i - 1]].reflected));
});

// Contoso 11/16 L-1 · L-2: 긴 기술분야명은 괄호 앞(덩어리), 성장 Track 상자에서는 「/」 뒤(조각)에서만 줄을 바꾼다. 짧은 이름은 한 덩어리 그대로
test("기술분야명 줄바꿈 단위: 괄호 앞 덩어리 · 「/」 뒤 조각, 단어 중간에서는 나누지 않는다", () => {
  assert.deepEqual(fieldBreakGroups("Security(PC/서버/내부정보)"), [["Security"], ["(PC/", "서버/", "내부정보)"]]);
  assert.deepEqual(fieldBreakGroups("(Security(개인정보/컴플라이언스) 분야)"), [["(Security"], ["(개인정보/", "컴플라이언스) 분야)"]]);
  assert.deepEqual(fieldBreakGroups("ERP(FI)"), [["ERP"], ["(FI)"]]);
  assert.deepEqual(fieldBreakGroups("Cloud"), [["Cloud"]]);
  for (const name of ["Security(PC/서버/내부정보)", "SW(SE)(Web 개발)", "ERP(FI)"]) assert.equal(fieldBreakGroups(name).flat().join(""), name);
});
