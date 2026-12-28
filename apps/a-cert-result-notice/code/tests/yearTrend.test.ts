// ⑥ 연도별 추이 · 연도 사이 연결 시험. 사람 · 사번 · 이메일은 모두 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import { DASH_NOTICE_ORDER, fieldOf, statOf } from "../src/domain/dashboard/aggregate.ts";
import type { Grade, MemberRow } from "../src/domain/dashboard/contract.ts";
import {
  TREND_FIRST_YEAR, indexYears, normalizeEmpNo, previousResultCell, previousResultLookup, previousResultOf, previousYearRows, trendYears,
} from "../src/domain/dashboard/pastYears.ts";
import {
  MIX_ORDER, MOVE_ORDER, changeText, fieldTrend, fieldTrendCsv, gradeMembers, gradeMixTrend, gradeMoves, moveKindOf, pctInt,
  rateMembers, rateTrend, RATE_LINES, expertShareOf, rateGroups, mixGroups, moveGroups, trendMemberColumns, trendTable, trendDownload,
  FIELD_DEFINITION, MIX_DEFINITION, MOVE_DEFINITION, RATE_DEFINITION,
} from "../src/domain/dashboard/yearTrend.ts";
import { cardDownloadCsv, cardMemberColumns } from "../src/domain/dashboard/csv.ts";
import { fakeMember, sampleYears } from "./fixtures/yearTrendSample.ts";

const taken = (empNo: string, grade: Grade, o: Partial<MemberRow> = {}) => fakeMember({ empNo, grade, status: "응시", ...o });
const absent = (empNo: string, o: Partial<MemberRow> = {}) => fakeMember({ empNo, status: "미응시", ...o });

test("사번 정리: 숫자 · 소수점 · 앞자리 0 · 공백 · 빈 표시", () => {
  assert.equal(normalizeEmpNo(10234), "10234");
  assert.equal(normalizeEmpNo("010234"), "10234");
  assert.equal(normalizeEmpNo("10234.0"), "10234");
  assert.equal(normalizeEmpNo(" t 77 "), "T77");
  assert.equal(normalizeEmpNo("#N/A"), null);
  assert.equal(normalizeEmpNo(""), null);
  assert.equal(normalizeEmpNo(0), null);
  assert.equal(normalizeEmpNo(undefined), null);
});

test("직전 연도 결과(사번 색인): 직전 연도가 없으면 더 앞 연도로 건너뛰지 않는다", () => {
  const idx = indexYears([
    { year: 2024, rows: [taken("T1", "Expert")] },
    { year: 2025, rows: [taken("T1", "Advanced", { finalScore: 81.5 }), absent("T2")] },
    { year: 2026, rows: [taken("T1", "Expert"), taken("T2", "Basic"), taken("T3", "Basic"), taken("", "Basic")] },
  ]);
  assert.deepEqual(idx.years, [2024, 2025, 2026]);
  assert.equal(previousResultOf(idx, " t1 ", 2026).status, "found");
  assert.deepEqual(previousResultCell(previousResultOf(idx, "T1", 2026)), { score: "81.5", grade: "Advanced" });
  assert.equal(previousResultOf(idx, "T2", 2026).status, "notTaken");
  assert.deepEqual(previousResultCell(previousResultOf(idx, "T2", 2026)), { score: "", grade: "" });
  assert.equal(previousResultOf(idx, "T3", 2026).status, "notFound");
  assert.equal(previousResultOf(idx, "", 2026).status, "noEmpNo");
  assert.equal(previousResultOf(idx, "T1", 2024).status, "noPreviousYear");
  assert.equal(previousYearRows(idx, 2026)?.year, 2025);

  const gap = indexYears([{ year: 2024, rows: [taken("T1", "Expert")] }, { year: 2026, rows: [taken("T1", "Basic")] }]);
  assert.equal(previousResultOf(gap, "T1", 2026).status, "noPreviousYear");
  assert.equal(previousYearRows(gap, 2026), null);

  const twice = indexYears([{ year: 2025, rows: [absent("T1")] }, { year: 2025, rows: [taken("T1", "Basic"), taken("T5", "Expert")] }]);
  assert.equal(twice.rowsOf(2025).length, 3);
  assert.equal(twice.empNoClashes, 1);
  assert.equal(previousResultOf(twice, "T1", 2026).status, "found");
});

test("사번 앞자리 0이 연도마다 달라도 같은 사람으로 잇는다(사번 색인)", () => {
  const idx = indexYears([{ year: 2025, rows: [taken("000123", "Basic")] }, { year: 2026, rows: [taken("123", "Advanced")] }]);
  assert.equal(previousResultOf(idx, 123, 2026).status, "found");
});

test("직전 연도 결과(MemberRow): 사번 → 이메일, 양쪽 사번이 다르면 다른 사람", () => {
  const prev = [
    taken("T1", "Advanced", { finalScore: 81.5, email: "t1@example.test" }),
    absent("T2"),
    taken("", "Basic", { email: "m1@example.test", finalScore: 66 }),
    taken("K1", "Expert", { email: "k@example.test" }),
  ];
  const find = previousResultLookup(prev, 2025);
  assert.deepEqual(previousResultCell(find({ empNo: "T1", email: "" })), { score: "81.5", grade: "Advanced" });
  assert.equal(find({ empNo: "T2", email: "" }).status, "notTaken");
  assert.equal(find({ empNo: "Z9", email: "M1@Example.test" }).status, "found");
  assert.equal(find({ empNo: "K2", email: "k@example.test" }).status, "notFound");
  assert.equal(find({ empNo: "T3", email: "" }).status, "notFound");
  assert.equal(find({ empNo: "", email: "" }).status, "noEmpNo");
  assert.equal(previousResultLookup(null, 2025)({ empNo: "T1", email: "" }).status, "noPreviousYear");
});

test("그릴 연도: 2025 · 2026만(Contoso 회신 I8). 2024 이전 · 기준 연도 이후는 그리지 않는다", () => {
  assert.equal(TREND_FIRST_YEAR, 2025);
  assert.deepEqual(trendYears([2026], 2026), { shown: [2026], missing: [2025] });
  assert.deepEqual(trendYears([2025, 2026], 2026), { shown: [2025, 2026], missing: [] });
  assert.deepEqual(trendYears([2024, 2026], 2026), { shown: [2026], missing: [2025] });
  assert.deepEqual(trendYears([2026, 2025, 2024], 2026), { shown: [2025, 2026], missing: [] });
  assert.deepEqual(trendYears([2024, 2025, 2026], 2025), { shown: [2025], missing: [] });
  assert.deepEqual(trendYears([2025, 2026, 2027], 2026), { shown: [2025, 2026], missing: [] });
  assert.deepEqual(trendYears([], 2026), { shown: [], missing: [2025, 2026] });
});

test("변화 글자는 공통 deltaText 표기, 비교 값이 없으면 「-」", () => {
  assert.equal(changeText(0), "– 0.0%p");
  assert.equal(changeText(14.1), "▲ 14.1%p");
  assert.equal(changeText(-17.9), "▼ 17.9%p");
  assert.equal(changeText(null), "-");
  assert.equal(pctInt(1, 3), 33);
  assert.equal(pctInt(2, 3), 67); // 반올림(J80)
  assert.equal(pctInt(1, 8), 13); // 12.5 → 13 (0.5는 올림)
  assert.equal(pctInt(1, 40), 3); // 2.5 → 3
  assert.equal(pctInt(3, 40), 8); // 7.5 → 8
  assert.equal(pctInt(1, 200), 1); // 0.5 → 1
  assert.equal(pctInt(1, 201), 0); // 0.497… → 0
  assert.equal(pctInt(7, 7), 100);
  assert.equal(pctInt(0, 5), 0);
  assert.equal(pctInt(0, 0), null);
});

const Y2 = sampleYears([2025, 2026], 80, 7);

test("응시율 · 등급 구성: ① 전사 요약과 같은 statOf 값, 점 · 막대 칸 인원 = 명단 인원", () => {
  for (const pts of [rateTrend(Y2), rateTrend(Y2.slice(1)), rateTrend([])]) {
    for (const p of pts) {
      const rows = Y2.find((y) => y.year === p.year)!.rows;
      assert.deepEqual(p.stat, statOf(rows));
      assert.equal(rateMembers(rows, "attendRate").length, p.stat.attended);
      assert.equal(rateMembers(rows, "acquireRate").length, p.stat.acquired);
      assert.equal(rateMembers(rows, "acquireRateOfAttended").length, p.stat.acquired);
    }
  }
  assert.deepEqual(rateTrend([Y2[1], Y2[0]]).map((p) => p.year), [2025, 2026]);
  assert.deepEqual(RATE_LINES.map((l) => l.label), ["응시율", "전체인원 대비 취득률", "응시자 대비 취득률"]);
  const mix = gradeMixTrend(Y2);
  assert.deepEqual(mix.map((m) => m.year), [2025, 2026]);
  for (const m of mix) {
    const rows = Y2.find((y) => y.year === m.year)!.rows;
    assert.deepEqual(m.segs.map((s) => s.grade), [...MIX_ORDER]);
    assert.deepEqual(MIX_ORDER, ["미응시", "무등급", "Basic", "Advanced", "Expert"]);
    assert.equal(m.segs.reduce((a, s) => a + s.count, 0), m.target);
    for (const s of m.segs) {
      assert.equal(s.rows.length, s.count);
      assert.equal(gradeMembers(rows, s.grade).length, s.count);
    }
  }
});

test("등급 이동: 두 연도 모두 응시하고 같은 사람(사번 → 이메일)만, 상승 · 유지 · 하락 합 = 표 합", () => {
  const prev = [
    taken("A1", "Basic"), taken("A2", "Expert"), taken("A3", "Advanced"), absent("A4"), taken("A5", "무등급"),
    taken("A7", "Basic", { stdField: "SW(WEB)" }), taken("", "Basic", { email: "m1@example.test" }), taken("K1", "Expert", { email: "k@example.test" }),
  ];
  const cur = [
    taken("A1", "Advanced"), taken("A2", "Basic"), taken("A3", "Advanced"), taken("A4", "Basic"), taken("A5", "Expert"),
    taken("A6", "Basic"), taken("", "Expert"), absent("A8"), taken("A7", "Basic", { stdField: "Cloud" }),
    taken("Z9", "Advanced", { email: "M1@example.test" }), taken("K2", "Basic", { email: "k@example.test" }),
  ];
  const mv = gradeMoves(prev, cur, 2025, 2026);
  assert.equal(mv.linked, 6);
  assert.equal(mv.linkedByEmail, 1);
  assert.deepEqual([mv.up.length, mv.same.length, mv.down.length], [3, 2, 1]);
  assert.deepEqual(mv.excluded, { noKey: 1, notInPrev: 2, prevNotTaken: 1 });
  assert.equal(mv.cells.Basic.Advanced.length, 2);
  assert.equal(mv.cells.무등급.Expert[0].kind, "up");
  assert.equal(mv.cells.Expert.Basic[0].kind, "down");
  assert.equal(mv.cells.Basic.Basic[0].cur.stdField, "Cloud");
  assert.equal(moveKindOf("Advanced", "Advanced"), "same");
  assert.deepEqual(MOVE_ORDER, ["Expert", "Advanced", "Basic", "무등급"]);

  const big = gradeMoves(Y2[0].rows, Y2[1].rows, 2025, 2026);
  const cellSum = MOVE_ORDER.reduce((a, p) => a + MOVE_ORDER.reduce((b, c) => b + big.cells[p][c].length, 0), 0);
  assert.equal(cellSum, big.linked);
  assert.equal(big.up.length + big.same.length + big.down.length, big.linked);
  const curTaken = Y2[1].rows.filter((r) => r.status === "응시").length;
  assert.equal(big.linked + big.excluded.noKey + big.excluded.notInPrev + big.excluded.prevNotTaken, curTaken);
  assert.equal(gradeMoves([], Y2[1].rows, 2025, 2026).linked, 0);
});

test("기술분야별 추이: 공지 분야 순서, 변화, 과거에만 있는 키, Expert 비중 = Expert ÷ 취득자(M24), CSV", () => {
  const cloud = { stdField: "Cloud", noticeField: "Cloud" };
  const sw = { stdField: "SW(WEB)" };
  const years = [
    { year: 2025, rows: [taken("B1", "Basic", cloud), absent("B2", cloud), absent("B3", cloud), taken("B9", "Basic", { noticeField: "OldOnly" })] },
    { year: 2026, rows: [
      taken("B1", "Expert", cloud), taken("B2", "무등급", cloud), absent("B3", cloud),
      taken("B4", "Advanced", sw), taken("B5", "Expert", sw), taken("B6", "무등급", sw),
    ] },
  ];
  const rows = fieldTrend(years, 2026, (r) => fieldOf(r, "notice"), DASH_NOTICE_ORDER);
  assert.deepEqual(rows.map((r) => r.key), ["SW(SE)", "Cloud", "OldOnly"]);
  const c = rows.find((r) => r.key === "Cloud")!;
  assert.equal(c.byYear.get(2026)?.rows.length, 3);
  assert.equal(c.acquireChange, 0); // 33.3 − 33.3
  assert.equal(c.expertShare, 100); // Expert 1 ÷ 취득 1 (응시 2가 아니다)
  assert.equal(c.expertShareChange, 100);
  const s = rows.find((r) => r.key === "SW(SE)")!;
  assert.equal(s.expertShare, 50); // Expert 1 ÷ 취득 2 (÷ 응시 3이면 33.3)
  assert.equal(s.acquireChange, null);
  assert.equal(s.expertShareChange, null);
  assert.equal(rows.find((r) => r.key === "OldOnly")!.byYear.has(2026), false);
  assert.equal(expertShareOf(undefined), null);
  assert.equal(expertShareOf(statOf([taken("X1", "무등급")])), null);

  const csv = fieldTrendCsv(rows, [2025, 2026], 2026, "기술분야");
  assert.deepEqual(csv[0], [
    "기술분야", "전체인원 대비 취득률 2025년(%)", "전체인원 대비 취득률 2026년(%)", "전체인원 대비 취득률 변화(%p)", "Expert 비중 2026년(%)", "Expert 비중 변화(%p)",
    "대상자 2025년(명)", "대상자 2026년(명)",
  ]);
  assert.deepEqual(csv[1], ["SW(SE)", "", "66.7", "", "50.0", "", 0, 3]); // 2/3 반올림(J80)
  assert.deepEqual(csv[2], ["Cloud", "33.3", "33.3", 0, "100.0", 100, 3, 3]);
  assert.equal(FIELD_DEFINITION, "전체인원 대비 취득률 = 취득 ÷ 대상 · Expert 비중 = Expert ÷ 취득(M24)");
});

test("카드 [데이터 다운로드](D60): 구분 + 명단 열, 그래프 숫자와 같은 사람", () => {
  assert.match(RATE_DEFINITION, /응시율 = 응시 ÷ 대상 · 전체인원 대비 취득률 = 취득 ÷ 대상 · 응시자 대비 취득률 = 취득 ÷ 응시/);
  assert.match(MIX_DEFINITION, /최종 등급\(M10\)/);
  assert.match(MOVE_DEFINITION, /기준 연도 = 최종 등급\(M10\)/);
  const rg = rateGroups(Y2);
  assert.deepEqual(rg.map((g) => g.label).slice(0, 3), ["2025년 취득", "2025년 응시 · 미취득", "2025년 미응시"]);
  for (const p of rateTrend(Y2)) {
    const mine = rg.filter((g) => g.label.startsWith(`${p.year}년`));
    assert.equal(mine.reduce((a, g) => a + g.rows.length, 0), p.stat.target);
    assert.equal(mine[0].rows.length, p.stat.acquired);
    assert.equal(mine[0].rows.length + mine[1].rows.length, p.stat.attended);
  }
  const mg = mixGroups(Y2);
  assert.equal(mg.length, 2 * MIX_ORDER.length);
  assert.equal(mg.reduce((a, g) => a + g.rows.length, 0), Y2[0].rows.length + Y2[1].rows.length);
  const mv = gradeMoves(Y2[0].rows, Y2[1].rows, 2025, 2026);
  const vg = moveGroups(mv);
  assert.equal(vg.reduce((a, g) => a + g.rows.length, 0), mv.linked);
  assert.ok(vg.every((g) => /^2025년 \S+ → 2026년 \S+ \((상승|유지|하락)\)$/.test(g.label)));

  const v1 = taken("V1", "Expert", { year: 2026, curScore: 91, curGrade: "Expert", prevScore: 70, prevGrade: "Basic" });
  const v0 = taken("V0", "Advanced", { year: 2025, finalScore: 80, curScore: 80, curGrade: "Advanced" });
  const table = trendTable([{ label: "2026년 Expert", rows: [v1] }, { label: "2025년 Advanced", rows: [v0] }, { label: "빈 구분", rows: [] }], 2026);
  const cols = trendMemberColumns(2026);
  assert.deepEqual(table[0], ["구분", ...cols.map((c) => c.label)]);
  assert.equal(table.length, 3);
  // 공통 카드 명단 열(ⓐ cardMemberColumns)에 「연도」만 앞에 더하고, 「26년 응시 상태」는 행 연도의 「응시 상태」로 바꾼다
  assert.deepEqual(cols.map((c) => c.label), ["연도", ...cardMemberColumns(2026).map((c) => c.label.replace("26년 응시 상태", "응시 상태"))]);
  const at = (row: readonly unknown[], label: string) => row[1 + cols.findIndex((c) => c.label === label)];
  assert.deepEqual([at(table[1], "연도"), at(table[1], "25년 등급"), at(table[1], "26년 등급"), at(table[1], "26년 점수")], [2026, "Basic", "Expert", 91]);
  // 직전 연도 행: 그해 결과를 25년 칸에, 26년 칸은 비운다
  assert.deepEqual([at(table[2], "연도"), at(table[2], "25년 점수"), at(table[2], "25년 등급"), at(table[2], "26년 등급"), at(table[2], "응시 상태")], [2025, 80, "Advanced", null, "응시"]);
  const text = cardDownloadCsv(trendDownload("x.csv", () => rg, 2026));
  assert.equal(text.trim().split("\r\n").length, 1 + Y2[0].rows.length + Y2[1].rows.length);
});

test("등급 이동: 기준 연도는 최종 등급(M10 resultGrade)으로 센다", () => {
  const prev = [taken("R1", "Basic", { year: 2025 }), taken("R2", "Advanced", { year: 2025 })];
  // R1: 26년 무등급이지만 최종은 25년 Basic 유지 → 유지(하락 아님). R2: 26년 Expert → 상승
  const cur = [taken("R1", "Basic", { curGrade: "무등급", resultGrade: "Basic", resultBasis: "previous" }), taken("R2", "Expert")];
  const mv = gradeMoves(prev, cur, 2025, 2026);
  assert.deepEqual([mv.up.length, mv.same.length, mv.down.length], [1, 1, 0]);
  assert.equal(mv.cells.Basic.Basic.length, 1);
  assert.equal(mv.cells.Basic.무등급.length, 0);
});
test("기준 연도 하나뿐이어도 깨지지 않는다", () => {
  const only = [Y2[1]];
  const rows = fieldTrend(only, 2026, (r) => r.division);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.acquireChange === null && r.expertShareChange === null));
  assert.equal(gradeMixTrend(only).length, 1);
  assert.equal(fieldTrendCsv(rows, [2026], 2026, "담당")[0].length, 6);
});

test("조직 축: order 다음 나머지 가나다순(공통 sortKeys), last에 준 미지정 값은 맨 끝", () => {
  const rows2026 = [
    taken("C1", "Basic", { team: "팀 미지정" }), taken("C2", "Basic", { team: "담당 미지정" }),
    taken("C3", "Basic", { team: "다팀" }), taken("C4", "Basic", { team: "나팀" }), taken("C5", "Basic", { team: "나팀" }), taken("C6", "Basic", { team: "가팀" }),
  ];
  const rows = fieldTrend([{ year: 2026, rows: rows2026 }], 2026, (r) => r.team, ["가팀"], ["담당 미지정", "팀 미지정"]);
  assert.deepEqual(rows.map((r) => r.key), ["가팀", "나팀", "다팀", "담당 미지정", "팀 미지정"]);
});

test("예시 연도 데이터: 같은 seed면 같고, 연도마다 사번이 겹치지 않으며 등급이 고루 나온다", () => {
  const a = sampleYears();
  assert.deepEqual(a, sampleYears());
  assert.deepEqual(a.map((y) => y.year), [2026, 2025]);
  for (const { year, rows } of a) {
    const keys = rows.map((r) => r.empNo);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(rows.every((r) => r.year === year));
    for (const g of ["Expert", "Advanced", "Basic", "무등급"] as const) assert.ok(rows.some((r) => r.grade === g), g);
    assert.ok(rows.some((r) => r.status === "미응시"));
  }
  const moves = gradeMoves(a[1].rows, a[0].rows, 2025, 2026);
  assert.ok(moves.linked > 0);
  assert.equal(moves.up.length + moves.same.length + moves.down.length, moves.linked);
  const find = previousResultLookup(a[1].rows, 2025);
  assert.equal(a[0].rows.filter((r) => find(r).status === "found").length, a[0].rows.filter((r) => {
    const p = a[1].rows.find((q) => q.empNo === r.empNo);
    return p?.status === "응시";
  }).length);
});
