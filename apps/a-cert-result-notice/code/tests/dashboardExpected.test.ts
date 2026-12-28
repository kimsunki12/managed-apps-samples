// 결과 대시보드 기대값 테스트: 손으로 계산한 가상 데이터 16명 (실제 인물·조직 아님)
// 계산 정의는 2025 결과 보고서의 정의만 따랐다 (수치·표는 가져오지 않았다)
//   응시율 = 응시자 ÷ 대상자, 취득율 = 취득자(Basic 이상) ÷ 대상자, 응시인원 대비 취득율 = 취득자 ÷ 응시자
//   기술보유율 = 등급 점수(Expert 3 · Advanced 2 · Basic 1 · 무등급 0)의 평균
// 기존 tests/dashboardModel.test.ts는 단순한 입력으로 함수별 동작을 본다. 이 파일은 한 데이터로 합계·분류·표시가 서로 맞는지 본다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ATTEND_BAND_EDGES, ATTEND_BAND_LABEL, DEFAULT_HOLDING_BASE, RATE_ROUNDING,
  attendBand, byField, byOrg, byRankGroup, holdingBand, holdingMatrix, holdingRate, meanOf, pctText, rateTenth, scoreHistogram, skillMaturity, statOf,
  tenthText, type DashRow,
} from "../src/domain/dashboardModel.ts";
import { gradeOf } from "../src/domain/certRules.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import { rowsFromCandidates, sampleRows } from "../src/domain/dashboardRows.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const near = (actual: number | null, expected: number, eps = 1e-9) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < eps, `${actual} ≠ ${expected}`);

const [가, 나, 다] = ["가 담당", "나 담당", "다 담당"];
// [id, 표준명, 조직, 직급, 리더, 최종점수(미응시 null), 등급, 스킬별 정답률]
type Spec = [string, string, string, string, boolean, number | null, DashRow["grade"], Record<string, number>?];
const specs: Spec[] = [
  ["w1", "SW(WEB)", 가, "Specialist", false, 95.0, "Expert", { 스킬A: 100, 스킬B: 80 }],
  ["w2", "SW(WEB)", 가, "Specialist", false, 80.0, "Advanced", { 스킬A: 50, 스킬B: 60 }],
  ["w3", "SW(WEB)", 가, "Jr.Specialist", false, 61.5, "Basic", { 스킬A: 0 }],
  ["w4", "SW(WEB)", 가, "Jr.Specialist", false, null, null, { 스킬A: 100 }], // 미응시: 스킬 값이 있어도 평균에 넣지 않는다
  ["a1", "SW(APP)", 나, "Professional", false, 77.0, "Advanced", { 스킬A: 70 }],
  ["a2", "SW(APP)", 나, "Professional", false, 59.9, "무등급", { 스킬C: 40 }],
  ["a3", "SW(APP)", 나, "Specialist", false, null, null],
  ["p1", "PM", 나, "Professional", true, 90.0, "Expert"],
  ["p2", "PM", 나, "Specialist", false, 60.0, "Basic"],
  ["p3", "PM", 다, "Specialist", false, null, null],
  ["p4", "PM", 다, "Jr.Specialist", false, 45.0, "무등급"],
  ["p5", "PM", 다, "Professional", false, null, null],
  ["d1", "DA", 다, "Specialist", false, 74.9, "Basic"],
  ["d2", "DA", 다, "Specialist", false, 75.0, "Advanced"],
  ["d3", "DA", 다, "Jr.Specialist", false, null, null],
  ["d4", "DA", 가, "Professional", true, 100, "Expert"],
];
const rows: DashRow[] = specs.map(([, stdField, org, rank, isLeader, finalScore, grade, skillRates]) => ({
  stdField, org, rank, isLeader, attended: finalScore !== null, finalScore, grade, skillRates,
}));

const keysAndCounts = (stats: ReturnType<typeof byField>) => stats.map((s) => [s.key, s.targets, s.attended, s.acquired]);

test("가상 데이터의 전제: 응시자의 등급은 점수에서 나온 등급과 같고, 미응시는 점수·등급이 없다", () => {
  assert.equal(rows.length, 16);
  assert.equal(rows.filter((r) => r.attended).length, 11);
  for (const r of rows) {
    if (r.attended) assert.equal(gradeOf(r.finalScore as number), r.grade, `${r.stdField} ${r.finalScore}`);
    else assert.deepEqual([r.finalScore, r.grade], [null, null]);
  }
});

test("전체 합계: 응시율 · 취득율 · 응시인원 대비 취득율과 등급 분포", () => {
  const t = statOf("전체", rows);
  assert.deepEqual([t.targets, t.attended, t.acquired], [16, 11, 9]);
  assert.equal(t.attendRate, 68.75); // 11 ÷ 16
  assert.equal(t.acquireRate, 56.25); // 9 ÷ 16
  near(t.acquireRateOfAttended, 81.81818181818183); // 9 ÷ 11
  assert.deepEqual(t.grades, { 미응시: 5, 무등급: 2, Basic: 3, Advanced: 3, Expert: 3 });
  assert.deepEqual([t.minScore, t.maxScore], [45, 100]);
});

test("보고서 정의: 응시 인원 = 레벨 취득 + 무등급(응시), 총 인원 = 응시 + 미응시. 어느 묶음이든 성립한다", () => {
  const groups = [
    statOf("전체", rows), ...byField(rows, "std"), ...byField(rows, "notice"), ...byRankGroup(rows), ...byOrg(rows),
  ];
  for (const s of groups) {
    assert.equal(s.attended, s.grades.Expert + s.grades.Advanced + s.grades.Basic + s.grades.무등급, s.key);
    assert.equal(s.targets, s.attended + s.grades.미응시, s.key);
    assert.equal(s.acquired, s.grades.Expert + s.grades.Advanced + s.grades.Basic, s.key);
  }
});

test("기술분야별: 표준명 단위와 공지 단위, 순서", () => {
  assert.deepEqual(keysAndCounts(byField(rows, "std")), [["SW(WEB)", 4, 3, 3], ["SW(APP)", 3, 2, 1], ["PM", 5, 3, 2], ["DA", 4, 3, 3]]);
  assert.deepEqual(keysAndCounts(byField(rows, "notice")), [["SW", 7, 5, 4], ["PM", 5, 3, 2], ["DA", 4, 3, 3]]);
  const std = byField(rows, "std");
  assert.deepEqual(std.map((s) => s.attendRate?.toFixed(3)), ["75.000", "66.667", "60.000", "75.000"]);
  assert.deepEqual(std.map((s) => s.acquireRateOfAttended?.toFixed(3)), ["100.000", "50.000", "66.667", "100.000"]);
  const sw = byField(rows, "notice")[0]; // SW = SW(WEB) + SW(APP)
  near(sw.attendRate, 500 / 7); // 5 ÷ 7
  near(sw.acquireRate, 400 / 7); // 4 ÷ 7
  assert.equal(sw.acquireRateOfAttended, 80); // 4 ÷ 5
});

test("직급별 · 조직별: 묶음 기준과 순서 (리더 먼저, 조직은 대상자 많은 순)", () => {
  assert.deepEqual(keysAndCounts(byRankGroup(rows)), [["junior", 11, 7, 6], ["professional", 3, 2, 1], ["leader", 2, 2, 2]]);
  assert.deepEqual(keysAndCounts(byOrg(rows)), [[다, 6, 3, 2], [가, 5, 4, 4], [나, 5, 4, 3]]);
  const [junior, professional, leader] = byRankGroup(rows);
  near(junior.attendRate, 700 / 11); // 7 ÷ 11
  near(professional.attendRate, 200 / 3); // 2 ÷ 3
  assert.equal(leader.attendRate, 100);
});

test("묶음의 대상자 합은 전체와 같다 (빠지거나 겹치는 행이 없다)", () => {
  for (const stats of [byField(rows, "std"), byField(rows, "notice"), byRankGroup(rows), byOrg(rows)]) {
    assert.equal(stats.reduce((a, s) => a + s.targets, 0), 16);
    assert.equal(stats.reduce((a, s) => a + s.attended, 0), 11);
    assert.equal(stats.reduce((a, s) => a + s.acquired, 0), 9);
  }
});

test("응시율 색 구간(Q5): 경계값은 위 구간, 묶음이 정확히 경계에 걸리는 경우", () => {
  const groupOf = (n: number, attended: number): DashRow[] =>
    Array.from({ length: n }, (_, i): DashRow => ({
      stdField: "DA", org: 가, rank: "Specialist", isLeader: false,
      attended: i < attended, finalScore: i < attended ? 70 : null, grade: i < attended ? "Basic" : null,
    }));
  const band = (n: number, attended: number) => attendBand(statOf("x", groupOf(n, attended)).attendRate);
  assert.equal(band(10, 9), "high"); // 정확히 90%
  assert.equal(band(100, 89), "mid"); // 89%
  assert.equal(band(5, 3), "mid"); // 정확히 60% (위 데이터의 PM과 같다)
  assert.equal(band(100, 59), "low");
  assert.equal(attendBand(statOf("PM", rows.filter((r) => r.stdField === "PM")).attendRate), "mid");
  for (const [edge, upper, lower] of [[ATTEND_BAND_EDGES.high, "high", "mid"], [ATTEND_BAND_EDGES.mid, "mid", "low"]] as const) {
    assert.equal(attendBand(edge), upper);
    assert.equal(attendBand(edge - 0.05), upper, "반올림하면 경계값으로 보이므로 위 구간(J80)");
    assert.equal(attendBand(edge - 0.06), lower);
  }
  assert.equal(band(2000, 1799), "high"); // 89.95% → 「90.0%」
  assert.equal(band(2000, 1798), "mid"); // 89.9%
  assert.equal(attendBand(null), "low");
});

test("응시율 색 구간 설명 글자는 경계 상수에서 나온다 (화면에 보이던 글자와 같다)", () => {
  assert.deepEqual(ATTEND_BAND_LABEL, { high: "90% 이상", mid: "60% 이상 90% 미만", low: "60% 미만" });
});

test("비율 표시: 소수 첫째 자리에서 반올림한다(Contoso 11/10 회신, J80). 버림과 달라지는 값을 함께 적어 둔다", () => {
  const t = statOf("전체", rows);
  assert.equal(pctText(t.attendRate), "68.8%"); // 68.75 → 반올림 68.8, 예전 버림이면 68.7
  assert.equal(pctText(t.acquireRate), "56.3%"); // 56.25 → 반올림 56.3, 예전 버림이면 56.2
  assert.equal(pctText(byField(rows, "std")[1].attendRate), "66.7%"); // 2/3 → 반올림 66.7, 예전 버림이면 66.6
  assert.equal(rateTenth(68.75, "floor"), 68.7);
  assert.equal(rateTenth(68.75, "round"), 68.8);
  assert.equal(rateTenth(56.25, "round"), 56.3);
  assert.equal(rateTenth(68.75), 68.8);
  assert.equal(tenthText(200 / 3, "floor"), "66.6");
  assert.equal(tenthText(200 / 3, "round"), "66.7");
  assert.equal(pctText(null), "-");
  assert.equal(pctText(t.attendRate), `${tenthText(t.attendRate as number, RATE_ROUNDING)}%`);
});

test("비율 표시: 부동소수점 오차로 한 칸 내려가지 않는다 (29 ÷ 100 × 100 = 28.999999999999996)", () => {
  const groupOf = (attended: number): DashRow[] =>
    Array.from({ length: 100 }, (_, i): DashRow => ({
      stdField: "DA", org: 가, rank: "Specialist", isLeader: false,
      attended: i < attended, finalScore: i < attended ? 70 : null, grade: i < attended ? "Basic" : null,
    }));
  assert.ok((statOf("x", groupOf(29)).attendRate as number) < 29);
  assert.equal(pctText(statOf("x", groupOf(29)).attendRate), "29.0%");
  assert.equal(pctText(statOf("x", groupOf(57)).attendRate), "57.0%");
});

test("기술보유율(Q3): 분모 두 가지를 손계산과 맞춘다 (전원 분모는 미응시를 0점으로)", () => {
  const all = holdingMatrix(rows, "std", "all");
  const att = holdingMatrix(rows, "std", "attended");
  assert.deepEqual(all.fields, ["SW(WEB)", "SW(APP)", "PM", "DA"]);
  assert.deepEqual(all.orgs, [다, 가, 나]);
  const fieldRates = (m: typeof all) => all.fields.map((f) => m.fieldTotal[f]);
  assert.deepEqual(fieldRates(all).map((v) => v?.toFixed(4)), ["1.5000", "0.6667", "0.8000", "1.5000"]); // 6/4 · 2/3 · 4/5 · 6/4
  assert.deepEqual(fieldRates(att).map((v) => v?.toFixed(4)), ["2.0000", "1.0000", "1.3333", "2.0000"]); // 6/3 · 2/2 · 4/3 · 6/3
  assert.equal(all.total, 18 / 16);
  near(att.total, 18 / 11);
  assert.deepEqual(all.orgs.map((o) => all.orgTotal[o]), [0.5, 1.8, 1.2]); // 다 3/6 · 가 9/5 · 나 6/5
  assert.deepEqual(att.orgs.map((o) => att.orgTotal[o]), [1, 2.25, 1.5]); // 다 3/3 · 가 9/4 · 나 6/4
  assert.deepEqual(all.cells[다].PM, { rate: 0, targets: 3 });
  assert.deepEqual(all.cells[가].PM, { rate: null, targets: 0 }); // 그 조직에 그 분야 대상자가 없으면 빈칸
  const swAll = holdingMatrix(rows, "notice", "all");
  near(swAll.fieldTotal.SW, 8 / 7);
  assert.equal(holdingMatrix(rows, "notice", "attended").fieldTotal.SW, 1.6);
});

test("기술보유율: 합산은 보여 주는 칸의 값과 같은 규칙 (holdingRate가 한 곳)", () => {
  const sw = rows.filter((r) => r.stdField === "SW(APP)");
  near(holdingRate(sw, "all"), 2 / 3);
  assert.equal(holdingRate(sw, "attended"), 1);
  assert.equal(holdingRate([], "all"), null);
  assert.equal(holdingRate(rows.filter((r) => !r.attended), "attended"), null);
});

test("기술보유율 색 구간: 0~1 / 1~2 / 2~3, 경계값은 위 구간. 화면 글자(소수 첫째 자리 반올림)로 가른다", () => {
  assert.equal(holdingBand(0.94), 0);
  assert.equal(holdingBand(0.95), 1); // 「1.0」으로 보인다 (J80)
  assert.equal(holdingBand(1), 1);
  assert.equal(holdingBand(1.94), 1);
  assert.equal(holdingBand(1.9999), 2); // 「2.0」으로 보인다
  assert.equal(holdingBand(2), 2);
  assert.equal(holdingBand(3), 2);
  assert.equal(holdingBand(null), null);
  for (let i = 0; i <= 3000; i++) {
    const v = i / 1000;
    const shown = Number(tenthText(v));
    assert.equal(holdingBand(v), shown >= 2 ? 2 : shown >= 1 ? 1 : 0, `${v} → ${shown}`);
  }
  const att = holdingMatrix(rows, "std", "attended");
  assert.equal(holdingBand(att.fieldTotal["SW(WEB)"]), 2); // 정확히 2.0
  assert.equal(holdingBand(att.fieldTotal["SW(APP)"]), 1); // 정확히 1.0
  assert.equal(holdingBand(att.orgTotal[다]), 1); // 정확히 1.0
});

test("기술보유율 표시: 소수 첫째 자리에서 반올림한다 (J80)", () => {
  assert.equal(tenthText(2 / 3), "0.7");
  assert.equal(tenthText(18 / 11), "1.6");
  assert.equal(tenthText(2 / 3, "floor"), "0.6");
  assert.equal(tenthText(1.25), "1.3"); // x.x5 경계는 올린다 (예: 등급 점수 합 25 ÷ 20명 = 1.25)
});

test("점수 분포: 응시자 11명의 손계산 구간별 인원", () => {
  const grade = scoreHistogram(rows, "grade");
  assert.deepEqual(grade.map((b) => [b.label, b.count]), [["0~59", 2], ["60~74", 3], ["75~89", 3], ["90~100", 3]]);
  const ten = scoreHistogram(rows, "ten");
  assert.deepEqual(ten.map((b) => b.count), [0, 0, 0, 0, 1, 1, 2, 3, 1, 3]);
  assert.equal(ten[9].label, "90~100");
  // 59.9는 아래 구간, 60.0 · 75.0 · 90.0은 위 구간, 100은 마지막 구간
  assert.equal(ten.reduce((a, b) => a + b.count, 0), 11);
  assert.equal(grade.reduce((a, b) => a + b.count, 0), statOf("전체", rows).attended);
});

test("핵심스킬 성숙도: 응시자 중 값이 있는 사람만, 사람별 정답률의 평균", () => {
  const web = skillMaturity(rows, "SW(WEB)", "std");
  assert.deepEqual(web, [{ name: "스킬A", rate: 50, n: 3 }, { name: "스킬B", rate: 70, n: 2 }]);
  const sw = skillMaturity(rows, "SW", "notice");
  assert.deepEqual(sw, [{ name: "스킬A", rate: 55, n: 4 }, { name: "스킬B", rate: 70, n: 2 }, { name: "스킬C", rate: 40, n: 1 }]);
  assert.deepEqual(skillMaturity(rows, "PM", "std"), []);
  // 합친 점수 비율(1/12)이 아니라 사람별 비율의 평균(25)이다. 대시보드는 사람별 정답률만 받는다
  const two: DashRow[] = [{ ...rows[0], skillRates: { X: 50 } }, { ...rows[0], skillRates: { X: 0 } }];
  assert.deepEqual(skillMaturity(two, "SW(WEB)", "std"), [{ name: "X", rate: 25, n: 2 }]);
});

test("(알려진 차이) 버블 차트 평균선은 그룹 값의 단순 평균이라 전체 응시율(가중)과 다르다", () => {
  const notice = byField(rows, "notice");
  const total = statOf("전체", rows);
  const simple = meanOf(notice.map((s) => s.attendRate)) as number;
  near(simple, (500 / 7 + 60 + 75) / 3); // 68.81
  assert.equal(total.attendRate, 68.75); // 보고서 정의의 전체선(전체 응시 ÷ 전체 인원)
  assert.ok(Math.abs(simple - 68.75) > 0.05);
});

test("결정 값의 현재 값: 바꾸면 이 테스트와 결정기록(docs)도 같이 고친다", () => {
  assert.equal(RATE_ROUNDING, "round"); // Contoso 11/10 회신 「반올림 해주십시오」(J80, K1 해결)
  assert.equal(DEFAULT_HOLDING_BASE, "all");
  assert.deepEqual({ ...ATTEND_BAND_EDGES }, { high: 90, mid: 60 });
});

test("내림·반올림 식은 dashboardModel.ts(rateTenth · scaledRatio)에만 있다. 화면 컴포넌트와 연도 추이는 직접 계산하지 않는다", () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  for (const file of ["components/dashboard/DashboardShell.tsx", "components/dashboard/ui.tsx", "components/dashboard/RosterModal.tsx"]) {
    assert.doesNotMatch(read(file), /Math\.(floor|trunc)\(/, file);
  }
  assert.doesNotMatch(read("domain/dashboard/yearTrend.ts"), /Math\.(floor|round|trunc|ceil)\(/, "pctInt는 scaledRatio를 지난다");
  assert.equal((read("domain/dashboardModel.ts").match(/Math\.floor\(/g) ?? []).length, 1);
});

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const candidate = (o: Record<string, unknown>) => ({
  name: "가", rank: "Specialist", dept: 가, track: "PM (프로젝트 매니저)", mainExamRaw: 80, vibeConverted: null,
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [], ...o,
}) as unknown as CandidateRecord;

test("받은 앱의 응시자로 만든 행: 점수·등급은 점수 규칙으로 다시 계산하고, 전원 응시로 본다", () => {
  const built = rowsFromCandidates([
    // AA는 바이브코딩 분야: 80 × 0.8 + 10 = 74 → Basic
    candidate({ track: "AA (애플리케이션 아키텍트)", mainExamRaw: 80, vibeConverted: 10, profile: { 리더여부: "N" },
      skills: [{ code: "S1", title: "스킬1", earned: 18, max: 25 }, { code: "S2", title: "스킬2", earned: 0, max: 0 }] }),
    // 직무명 「SW개발」은 SW(WEB): 100 × 0.8 + 20 + 가점 5 = 105 → 100점으로 제한 → Expert
    candidate({ track: "SW개발", mainExamRaw: 100, vibeConverted: 20, profile: { 리더여부: "Y" }, rank: "Professional",
      certificates: [{ name: "자격증", recognized: true, bonusPoints: 5 }] }),
    // PM은 일반 분야: 89.9 → 최종점수는 반올림한 90 → Expert (J113), 리더 여부 자료가 없으면 리더 아님
    candidate({ mainExamRaw: 89.9 }),
  ], batch);
  assert.deepEqual(built.map((r) => [r.stdField, r.org, r.rank, r.isLeader, r.attended, r.finalScore, r.grade]), [
    ["AA", 가, "Specialist", false, true, 74, "Basic"],
    ["SW(WEB)", 가, "Professional", true, true, 100, "Expert"],
    ["PM", 가, "Specialist", false, true, 90, "Expert"],
  ]);
  assert.deepEqual(built[0].skillRates, { 스킬1: 72 }); // 만점 0인 스킬은 뺀다
  const s = statOf("현재 회차", built);
  assert.equal(s.attendRate, 100); // notTaken(미응시자 목록)을 넘기지 않으면 응시자만 대상이라 응시율이 100% (미응시를 더하는 경우는 tests/notTaken.test.ts)
  assert.equal(s.grades.미응시, 0);
});

test("예시 데이터(가상 600명): 같은 seed는 같은 결과이고 점수와 등급이 서로 맞는다", () => {
  const a = sampleRows(600, 2026);
  assert.deepEqual(a, sampleRows(600, 2026));
  assert.notDeepEqual(a, sampleRows(600, 7));
  assert.equal(a.length, 600);
  for (const r of a) {
    assert.ok(STD_FIELD_ORDER.includes(r.stdField));
    if (r.attended) {
      assert.ok((r.finalScore as number) >= 0 && (r.finalScore as number) <= 100);
      assert.equal(r.grade, gradeOf(r.finalScore as number));
    } else assert.deepEqual([r.finalScore, r.grade], [null, null]);
  }
});
