import { test } from "node:test";
import assert from "node:assert/strict";
import { statOf, byField, byRankGroup, attendBand, meanOf, pctText, type DashRow } from "../src/domain/dashboardModel.ts";
import { STD_FIELDS, NOTICE_FIELD_ORDER, noticeFieldOf } from "../src/domain/fields.ts";

const row = (o: Partial<DashRow>): DashRow => ({
  stdField: "Cloud", org: "A담당", rank: "Specialist", isLeader: false, attended: true, finalScore: 70, grade: "Basic", ...o,
});

test("표준명 27개, 공지 기술분야 15개", () => {
  assert.equal(STD_FIELDS.length, 27);
  assert.equal(NOTICE_FIELD_ORDER.length, 15);
  assert.equal(noticeFieldOf("DBA(MSSQL)"), "DB");
  assert.equal(noticeFieldOf("없는이름"), "없는이름");
});

test("응시율·취득율·응시인원 대비 취득율의 분모가 다르다", () => {
  const s = statOf("x", [
    row({ grade: "Expert", finalScore: 92 }),
    row({ grade: "무등급", finalScore: 40 }),
    row({ attended: false, grade: null, finalScore: null }),
    row({ attended: false, grade: null, finalScore: null }),
  ]);
  assert.equal(s.targets, 4);
  assert.equal(s.attended, 2);
  assert.equal(s.acquired, 1);
  assert.equal(s.attendRate, 50);
  assert.equal(s.acquireRate, 25);
  assert.equal(s.acquireRateOfAttended, 50);
  assert.equal(s.grades.미응시, 2);
  assert.equal(s.minScore, 40);
  assert.equal(s.maxScore, 92);
});

test("응시자가 없으면 비율과 점수 범위는 null", () => {
  const s = statOf("x", [row({ attended: false, grade: null, finalScore: null })]);
  assert.equal(s.acquireRateOfAttended, null);
  assert.equal(s.minScore, null);
  assert.equal(pctText(s.acquireRateOfAttended), "-");
});

test("기술분야 묶음: 공지 단위는 특화영역을 합친다", () => {
  const rows = [row({ stdField: "SW(WEB)" }), row({ stdField: "SW(APP)" }), row({ stdField: "PM" })];
  assert.deepEqual(byField(rows, "notice").map((s) => [s.key, s.targets]), [["SW", 2], ["PM", 1]]);
  assert.deepEqual(byField(rows, "std").map((s) => s.key), ["SW(WEB)", "SW(APP)", "PM"]);
});

test("직급 묶음: 리더가 직급보다 먼저", () => {
  const rows = [row({ rank: "Professional", isLeader: true }), row({ rank: "Professional" }), row({ rank: "Jr.Specialist" })];
  assert.deepEqual(byRankGroup(rows).map((s) => [s.key, s.targets]), [["junior", 1], ["professional", 1], ["leader", 1]]);
});

test("응시율 색 구간은 이상 기준(화면에 보이는 값으로), 표시값은 반올림한다", () => {
  assert.equal(attendBand(90), "high");
  assert.equal(attendBand(89.99), "high"); // 「90.0%」로 보이므로 high (J80)
  assert.equal(attendBand(89.94), "mid");
  assert.equal(attendBand(60), "mid");
  assert.equal(attendBand(59.9), "low");
  assert.equal(pctText(66.666), "66.7%");
  assert.equal(meanOf([10, null, 30]), 20);
});

test("기술보유율: 대상자 전원 분모는 미응시를 0점으로 넣는다", async () => {
  const { holdingRate, holdingBand, holdingMatrix } = await import("../src/domain/dashboardModel.ts");
  const rows = [
    row({ grade: "Expert" }), row({ grade: "Basic" }),
    row({ attended: false, grade: null, finalScore: null }), row({ attended: false, grade: null, finalScore: null }),
  ];
  assert.equal(holdingRate(rows, "all"), 1);
  assert.equal(holdingRate(rows, "attended"), 2);
  assert.equal(holdingBand(1), 1);
  assert.equal(holdingBand(0.99), 1, "화면 글자 「1.0」과 같은 구간(J80)");
  assert.equal(holdingBand(0.94), 0);
  assert.equal(holdingBand(2), 2);
  const m = holdingMatrix(rows, "notice", "attended");
  assert.equal(m.cells["A담당"]["Cloud"].rate, 2);
  assert.equal(m.cells["A담당"]["Cloud"].targets, 4);
});

test("점수 분포: 미응시 제외, 100점은 마지막 구간, 경계값은 위 구간", async () => {
  const { scoreHistogram } = await import("../src/domain/dashboardModel.ts");
  const rows = [row({ finalScore: 59.9 }), row({ finalScore: 60 }), row({ finalScore: 100 }), row({ attended: false, grade: null, finalScore: null })];
  const g = scoreHistogram(rows, "grade");
  assert.deepEqual(g.map((b) => [b.label, b.count]), [["0~59", 1], ["60~74", 1], ["75~89", 0], ["90~100", 1]]);
  const t = scoreHistogram(rows, "ten");
  assert.equal(t.length, 10);
  assert.equal(t[9].count, 1);
  assert.equal(t[5].count, 1);
});

test("핵심스킬 성숙도: 스킬 값이 있는 응시자만 평균한다", async () => {
  const { skillMaturity } = await import("../src/domain/dashboardModel.ts");
  const rows = [
    row({ stdField: "SW(WEB)", skillRates: { "AX 역량": 80, "웹 기반 개발자(SQL)": 60 } }),
    row({ stdField: "SW(APP)", skillRates: { "AX 역량": 40, "앱기반 개발자": 90 } }),
    row({ stdField: "SW(APP)", attended: false, grade: null, finalScore: null }),
  ];
  const m = Object.fromEntries(skillMaturity(rows, "SW", "notice").map((s) => [s.name, [s.rate, s.n]]));
  assert.deepEqual(m["AX 역량"], [60, 2]);
  assert.deepEqual(m["앱기반 개발자"], [90, 1]);
  assert.equal(skillMaturity(rows, "SW(WEB)", "std").length, 2);
});
