// ② 기술분야별 현황 계산 시험. 이름 · 사번 · 이메일 없는 가상 행만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FIELD_TABLE_HEAD,
  matrixColumns,
  bubbleData,
  fieldHistograms,
  fieldStatOf,
  fieldStatus,
  fieldTableCsv,
  fieldTableRow,
  matrixBand,
  matrixCsv,
  scoreBins,
  scoreRanges,
  targetMatrix,
} from "../src/domain/dashboard/fieldStatus.ts";
import { statOf } from "../src/domain/dashboard/aggregate.ts";
import type { MemberRow } from "../src/domain/dashboard/contract.ts";
import { DEFAULT_DASHBOARD_THRESHOLDS } from "../src/domain/dashboard/dashboardThresholds.ts";
import { assumedNote, assumedRowsAt, levelDroppedRows } from "../src/domain/dashboard/segments.ts";
import { absent, member } from "./support/dashMember.ts";

const sample = (): MemberRow[] => [
  member({ std: "SW(WEB)", grade: "Expert", score: 95, tier: "Professional" }),
  member({ std: "SW(APP)", grade: "무등급", score: 40, tier: "Jr.Specialist" }),
  absent({ std: "SW(WEB)" }),
  member({ std: "PM", grade: "Advanced", score: 80, tier: "Professional" }),
  member({ std: "PM", grade: "Basic", score: 60, tier: "Professional", leader: true }),
  absent({ std: "PM" }),
  absent({ std: "PM", fieldAssumed: true }),
];

test("16개 분야 / 27개 표준명 전환: 같은 행을 층위에 맞게 다시 묶는다(16개 = SW(WEB) · SW(APP) → SW(SE), SW(BA)는 따로)", () => {
  const n = fieldStatus(sample(), "notice");
  assert.deepEqual(n.fields.map((f) => [f.key, f.stat.target]), [["SW(SE)", 3], ["PM", 4]]);
  const s = fieldStatus(sample(), "std");
  assert.deepEqual(s.fields.map((f) => [f.key, f.stat.target]), [["SW(WEB)", 2], ["SW(APP)", 1], ["PM", 4]]);
  assert.deepEqual(n.total.stat, s.total.stat, "두 층위 모두 전체 행은 같다");
});

test("분야 행의 합 = 전체 행 = 공통 집계, 응시 분야로 대신 센 인원은 층위별로 따로 센다", () => {
  const rows = sample();
  const st = fieldStatus(rows, "notice");
  assert.equal(st.assumedRows.length, 0, "표준명만 대신 정했으면 16개 분야 층위에서는 세지 않는다");
  assert.equal(fieldStatus(rows, "std").assumedRows.length, 1);
  assert.equal(st.fields.reduce((a, f) => a + f.stat.target, 0), st.total.stat.target);
  assert.deepEqual(st.total.stat, statOf(rows));
  assert.equal(st.total.stat.target, 7);
  assert.equal(st.total.stat.attended, 4);
});

test("층위 주석: 16개 분야 → noticeAssumed, 27개 표준명 → fieldAssumed 인원 · 27개 층위에서 뺀 인원", () => {
  const rows = [
    member({ std: "PM" }),
    member({ std: "PM", fieldAssumed: true }),
    member({ std: "SW(WEB)", noticeAssumed: true }),
    absent({ std: "Cloud" }),
  ];
  assert.equal(fieldStatus(rows, "notice").assumedRows.length, 1);
  assert.equal(fieldStatus(rows, "std").assumedRows.length, 2);
  assert.deepEqual(assumedRowsAt(rows, "notice"), fieldStatus(rows, "notice").assumedRows);
  assert.equal(assumedNote(rows, "notice"), "인사 기술분야가 빈칸이라 응시 분야로 센 응시자 1명이 포함돼 있습니다(명단에 * 표시).");
  assert.equal(assumedNote(rows, "std", 3),
    "인사 기술분야가 빈칸이라 응시 분야로 센 응시자 2명이 포함돼 있습니다(명단에 * 표시). 27개 표준명이 정해지지 않는 미응시 3명은 이 층위에서 뺐습니다(16개 분야 층위에서는 셉니다).");
  assert.equal(assumedNote(rows.slice(0, 1), "notice"), undefined, "알릴 인원이 없으면 주석 없음");
});

test("「분야 미정」은 맨 끝 줄, 27개 층위는 inStdLevel=false 행을 빼고 뺀 인원은 필터 범위 안에서만 센다", () => {
  const rows = [
    member({ std: "PM" }),
    absent({ std: "분야 미정", notice: "분야 미정" }),
    absent({ std: "ERP", notice: "ERP", inStdLevel: false }),
    absent({ std: "ERP", notice: "ERP", inStdLevel: false, division: "나담당" }),
    member({ std: "Cloud" }),
  ];
  assert.deepEqual(fieldStatus(rows, "notice").fields.map((f) => f.key), ["PM", "Cloud", "ERP", "분야 미정"], "16개 분야는 Contoso 11/10 그림 순서(… PM … Cloud · ERP …)");
  const std = fieldStatus(rows, "std");
  assert.deepEqual(std.fields.map((f) => f.key), ["PM", "Cloud", "분야 미정"], "27개 층위는 표준명이 없는 ERP 미응시 2명을 뺀다");
  const all = (_r: MemberRow) => true;
  const onlyGa = (r: MemberRow) => r.division === "가담당";
  assert.equal(levelDroppedRows(rows, "std", all).length, 2);
  assert.equal(levelDroppedRows(rows, "std", onlyGa).length, 1);
  assert.equal(levelDroppedRows(rows, "notice", all).length, 0);
});

test("등급 분포 막대: 미응시 → Expert 순서, 칸 합 = 대상, 응시율 색 구간", () => {
  const [sw, pm] = fieldStatus(sample(), "notice").fields;
  assert.deepEqual(sw.bar.map((b) => [b.label, b.count]), [["미응시", 1], ["무등급", 1], ["Basic", 0], ["Advanced", 0], ["Expert", 1]]);
  assert.equal(sw.bar.reduce((a, b) => a + b.count, 0), sw.stat.target);
  assert.equal(sw.band, "mid");
  assert.equal(pm.band, "low");
});

test("현황 표: v2 열 순서(D86), 칸 글자와 명단 인원이 같고, CSV는 머리 + 분야 + 전체", () => {
  assert.deepEqual(FIELD_TABLE_HEAD, ["기술분야", "대상자", "응시자", "미응시", "응시율", "무등급", "Basic", "Advanced", "Expert", "취득자", "전체인원 대비 취득률", "응시자 대비 취득률"]);
  const st = fieldStatus(sample(), "notice");
  const pm = fieldTableRow(st.fields[1]);
  assert.deepEqual(pm.map((c) => c.text), ["PM", "4", "2", "2", "50.0%", "0", "1", "1", "0", "2", "50.0%", "100.0%"]);
  for (const c of pm.slice(1)) if (/^\d+$/.test(c.text)) assert.equal(c.rows.length, Number(c.text));
  assert.equal(pm[4].rows.length, 2, "비율 칸 명단 = 분자(응시자)");
  assert.equal(pm[0].rows.length, 4, "분야 이름 칸 = 대상자 명단");
  const csv = fieldTableCsv(st);
  assert.equal(csv.length, 4);
  assert.equal(csv[0][11], "응시자 대비 취득률");
  assert.deepEqual(csv[3].slice(0, 5), ["전체", "7", "4", "3", "57.1"]);
});

test("현황 표 행은 담당 · 팀 묶음에도 그대로 쓴다(③ · ④ 공용: fieldStatOf · fieldTableRow, 첫 칸 = 묶음 이름)", () => {
  const rows = sample();
  const row = fieldTableRow(fieldStatOf({ key: "가담당", rows, stat: statOf(rows) }));
  assert.equal(row.length, FIELD_TABLE_HEAD.length);
  assert.equal(row[0].text, "가담당");
  assert.deepEqual(row.slice(1).map((c) => c.text), fieldTableRow(fieldStatus(rows, "notice").total).slice(1).map((c) => c.text));
});

test("현황 표 CSV: 천 단위 쉼표는 빼고 숫자만", () => {
  const rows = Array.from({ length: 1001 }, () => member({ std: "PM" }));
  const csv = fieldTableCsv(fieldStatus(rows, "notice"));
  assert.equal(csv[1][1], "1001");
});

test("최저~최고점: 응시자 점수만, 평균점 포함", () => {
  const r = scoreRanges(fieldStatus(sample(), "notice").fields);
  assert.deepEqual(r.map((x) => [x.key, x.min, x.max, x.mean, x.label]), [["SW(SE)", 40, 95, 67.5, "40~95"], ["PM", 60, 80, 70, "60~80"]]);
  assert.equal(r[0].rows.length, 2);
});

test("점수 분포: 20점 구간(D90), 경계값은 위 구간, 100점은 마지막, 응시자만", () => {
  const rows = [member({ score: 19.9 }), member({ score: 20 }), member({ score: 59.9 }), member({ score: 60 }), member({ score: 75 }), member({ score: 100 }), absent()];
  assert.deepEqual(DEFAULT_DASHBOARD_THRESHOLDS.scoreBinEdges, [0, 20, 40, 60, 80, 100]);
  const g = scoreBins(rows);
  assert.deepEqual(g.map((b) => [b.label, b.rows.length]), [["0~19", 1], ["20~39", 1], ["40~59", 1], ["60~79", 2], ["80~100", 1]]);
  const custom = scoreBins(rows, [0, 60, 75, 90, 100]);
  assert.deepEqual(custom.map((b) => [b.label, b.rows.length]), [["0~59", 3], ["60~74", 1], ["75~89", 1], ["90~100", 1]]);
  assert.equal(scoreBins([member({ score: null, grade: null })]).reduce((n, b) => n + b.rows.length, 0), 0, "점수 없는 응시자는 넣지 않는다");
});

test("분야별 소형 히스토그램: 모든 분야 칸, 오른쪽 위 응시 인원, 막대 합 = 점수 있는 응시자", () => {
  const rows = [...sample(), absent({ std: "DB" })];
  const h = fieldHistograms(fieldStatus(rows, "notice").fields);
  assert.deepEqual(h.map((x) => [x.key, x.attended, x.bins.reduce((n, b) => n + b.rows.length, 0)]), [["SW(SE)", 2, 2], ["PM", 2, 2], ["DB", 0, 0]]);
  assert.ok(h.every((x) => x.bins.length === DEFAULT_DASHBOARD_THRESHOLDS.scoreBinEdges.length - 1));
});

test("응시율 × 취득률: 점선은 분야 값의 단순 평균, 크기는 응시 인원, 누르면 분야 대상 전원", () => {
  const b = bubbleData(fieldStatus(sample(), "notice").fields);
  assert.deepEqual(b.points.map((p) => [p.key, p.size, p.rows.length]), [["SW(SE)", 2, 3], ["PM", 2, 4]]);
  assert.ok(Math.abs((b.meanX ?? 0) - (200 / 3 + 50) / 2) < 1e-9);
  assert.ok(Math.abs((b.meanY ?? 0) - (100 / 3 + 50) / 2) < 1e-9);
});

test("기술분야 × 직급 Target: 계약의 rankTier · targetMet 기준, 응시자만, 색 구간 75 · 50", () => {
  const m = targetMatrix(fieldStatus(sample(), "notice").fields);
  assert.deepEqual(matrixColumns().map((c) => [c.key, c.target]), [["Jr.Specialist", "Basic"], ["Specialist", "Basic"], ["Professional", "Advanced"]]);
  const pm = m[1].cells;
  // PM Professional: Advanced(O) + 리더 Basic(X) → 50%
  assert.deepEqual(pm.map((c) => [c.tier, c.attendedRows.length, c.rate]), [["Jr.Specialist", 0, null], ["Specialist", 0, null], ["Professional", 2, 50]]);
  assert.equal(pm[2].band, "mid");
  assert.equal(pm[2].metRows.length, 1);
  assert.equal(m[0].cells[0].rate, 0);
  assert.equal(matrixBand(75), "high");
  assert.equal(matrixBand(74.96), "high", "「75.0%」로 보이면 high (J80)");
  assert.equal(matrixBand(74.9), "mid");
  assert.equal(matrixBand(49.96), "mid");
  assert.equal(matrixBand(49.9), "low");
  assert.equal(matrixBand(null), null);
});

test("기술분야 × 직급 다운로드: 화면 표 그대로(직급마다 달성률 · 응시자 · 달성자)", () => {
  const csv = matrixCsv(targetMatrix(fieldStatus(sample(), "notice").fields));
  assert.deepEqual(csv[0].slice(0, 4), ["기술분야", "Jr.Specialist Target 달성률(%)", "Jr.Specialist 응시자", "Jr.Specialist 달성자"]);
  assert.equal(csv[0].length, 1 + 3 * matrixColumns().length);
  assert.deepEqual(csv[2], ["PM", "", "0", "0", "", "0", "0", "50.0", "2", "1"]);
  assert.deepEqual(csv[1].slice(0, 4), ["SW(SE)", "0.0", "1", "0"]);
});
