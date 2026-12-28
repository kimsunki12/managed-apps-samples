// ① 전사 요약 계산 시험. 이름 · 사번 · 이메일 없는 가상 행만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attendParts,
  gaugeCaption,
  KPI_LABEL,
  KPI_DEFS,
  kpiFraction,
  kpiGroups,
  METRIC,
  METRIC_LINES,
  metricLine,
  RANK_TABLE_HEAD,
  rankAcquireGroups,
  rankAttendGroups,
  rankStackGroups,
  rankStats,
  rankTableCsv,
  rankTableRow,
  rankTargetGroups,
  summaryGradeParts,
  summaryKpis,
  targetBoxLines,
} from "../src/domain/dashboard/companySummary.ts";
import { METRIC_DEFINITIONS, metricDefinitionLine, statOf } from "../src/domain/dashboard/aggregate.ts";
import { groupedCount } from "../src/domain/dashboard/cardDownload.ts";
import { cardDownloadCsv } from "../src/domain/dashboard/csv.ts";
import type { MemberRow } from "../src/domain/dashboard/contract.ts";
import { absent, member } from "./support/dashMember.ts";

const sample = (): MemberRow[] => [
  member({ tier: "Jr.Specialist", grade: "Basic" }),
  member({ tier: "Jr.Specialist", grade: "무등급", score: 40 }),
  absent({ tier: "Jr.Specialist" }),
  member({ tier: "Specialist", grade: "Advanced", score: 80 }),
  absent({ tier: "Specialist" }),
  member({ tier: "Professional", grade: "Basic", score: 65 }),
  member({ tier: "Professional", grade: "Expert", score: 95 }),
  member({ tier: "Professional", leader: true, grade: "Advanced", score: 77 }),
];

test("KPI 4종: 공통 집계(statOf)와 같은 분자 · 분모, 직전 연도가 없으면 증감은 null", () => {
  const rows = sample();
  const k = summaryKpis(rows, null);
  assert.equal(k.hasPrev, false);
  const v = Object.fromEntries(k.items.map((i) => [i.key, [i.numerator, i.denominator, i.delta, i.rows.length]]));
  assert.deepEqual(v.attend, [6, 8, null, 6]);
  assert.deepEqual(v.acquire, [5, 8, null, 5]);
  assert.deepEqual(v.acquireOfAttended, [5, 6, null, 5]);
  // Target: Jr Basic O, Jr 무등급 X, Spec Advanced O, Pro Basic X, Pro Expert O, 리더 Advanced O → 4 / 6
  assert.deepEqual(v.target, [4, 6, null, 4]);
  assert.deepEqual(k.items.map((i) => i.compares), [true, true, true, false]);
  const s = statOf(rows);
  assert.deepEqual(k.items.map((i) => i.value), [s.attendRate, s.acquireRate, s.acquireRateOfAttended, s.targetRate]);
  assert.equal(summaryKpis(rows, []).hasPrev, false, "직전 연도 행이 비어 있어도 직전 회차 없음");
});

test("KPI 증감: 화면에 보이는 값끼리 뺀 %p", () => {
  const prev = [member(), absent(), absent(), absent()];
  const k = summaryKpis(sample(), prev);
  assert.equal(k.hasPrev, true);
  assert.equal(k.items[0].delta, 50); // 응시율 75.0 - 25.0
  assert.equal(k.items[1].delta, 37.5); // 취득률 62.5 - 25.0
  assert.equal(k.items[3].delta, null);
});

test("KPI 타일 [데이터 다운로드]: 첫 묶음 = 타일 분자 인원, 합 = 분모 인원, 지표 정의 줄이 있다 (D60)", () => {
  const rows = sample();
  const expect = { attend: ["응시자", "미응시", 6, 2], acquire: ["취득자", "미취득", 5, 3], acquireOfAttended: ["취득자", "미취득", 5, 1], target: ["Target 이상", "Target 미달", 4, 2] };
  for (const k of summaryKpis(rows, null).items) {
    const g = kpiGroups(k, rows);
    assert.deepEqual([g[0].label, g[1].label, g[0].rows.length, g[1].rows.length], expect[k.key], k.key);
    assert.equal(g[0].rows.length, k.numerator, `${k.key} 분자`);
    assert.equal(groupedCount(g), k.denominator, `${k.key} 분모`);
    assert.equal(new Set([...g[0].rows, ...g[1].rows]).size, k.denominator, `${k.key} 겹치는 사람 없음`);
    assert.ok(metricLine(...KPI_DEFS[k.key]).length > 0);
    const csv = cardDownloadCsv({ fileName: "k", year: 2026, groups: g }).split("\r\n").filter(Boolean);
    assert.equal(csv.length, 1 + k.denominator, `${k.key} CSV 행 = 머리 + 분모`);
  }
  assert.ok(metricLine(...KPI_DEFS.attend).includes(METRIC_DEFINITIONS.attendRate.definition));
});

test("응시 현황 · 등급 구성: 조각 인원 합 = 대상, 조각 행 = 명단", () => {
  const rows = sample();
  const a = attendParts(rows);
  assert.deepEqual(a.map((s) => [s.label, s.count]), [["응시", 6], ["미응시", 2]]);
  const g = summaryGradeParts(rows);
  assert.deepEqual(g.map((s) => [s.label, s.count]), [["Expert", 1], ["Advanced", 2], ["Basic", 2], ["무등급(응시)", 1], ["무등급(미응시)", 2]]);
  assert.equal(g.reduce((n, s) => n + s.rows.length, 0), rows.length);
  assert.equal(g[4].share, 25);
});

test("등급 구성: 응시했는데 등급이 비면 무등급(응시)로 넣어 합이 어긋나지 않는다", () => {
  const g = summaryGradeParts([member({ grade: null, score: null }), absent()]);
  assert.deepEqual(g.map((s) => s.count), [0, 0, 0, 1, 1]);
});

test("직급별: 계약의 rankTier 그대로 3구분, 누적 막대 4칸 합 = 대상, 클릭 명단", () => {
  const r = rankStats(sample());
  assert.deepEqual(r.map((s) => [s.key, s.stat.target, s.stat.attended]), [["Jr.Specialist", 3, 2], ["Specialist", 2, 1], ["Professional", 3, 3]]);
  const pro = r[2];
  assert.equal(pro.target, "Advanced");
  assert.deepEqual(pro.stack.map((s) => [s.label, s.count]), [["Expert", 1], ["Advanced", 1], ["Basic", 1], ["무등급(미응시 포함)", 0]]);
  assert.equal(pro.unmetRows.length, 1);
  assert.equal(pro.stat.targetMet, 2);
  const jr = r[0];
  assert.equal(jr.target, "Basic");
  assert.equal(jr.stack[3].count, 2);
  assert.equal(jr.absentRows.length, 1);
  assert.equal(jr.acquiredRows.length, 1);
  for (const s of r) assert.equal(s.stack.reduce((n, x) => n + x.count, 0), s.stat.target);
});

test("직급별: rank 글자가 아니라 rankTier를 쓴다(판정 경력경로 Manager → Professional)", () => {
  const row = { ...member({ tier: "Professional", grade: "Basic" }), rank: "Specialist" };
  const r = rankStats([row]);
  assert.deepEqual(r.map((s) => s.stat.target), [0, 0, 1]);
  assert.equal(r[2].unmetRows.length, 1);
  assert.equal(r[0].stat.attendRate, null);
});

test("직급 Target 표: 등급별 인원 없이 대상자 · 응시율 · 전체인원 대비 취득률 · Target · 달성률, 칸 명단 = 분자", () => {
  const r = rankStats(sample());
  assert.deepEqual(RANK_TABLE_HEAD, ["직급", "대상자", "응시율", "전체인원 대비 취득률", "Target", "Target 달성률"]);
  const pro = rankTableRow(r[2]);
  assert.deepEqual(pro.map((c) => c.text), ["Professional", "3", "100.0%", "100.0%", "Advanced 이상", "66.7%"]); // 2/3 반올림(J80)
  assert.deepEqual(pro.map((c) => c.rows.length), [3, 3, 3, 3, 0, 2]);
  assert.equal(r[2].metRows.length + r[2].unmetRows.length, r[2].attendedRows.length);
  const csv = rankTableCsv(r);
  assert.equal(csv.length, 4);
  assert.deepEqual(csv[1], ["Jr.Specialist", "3", "66.7", "33.3", "Basic 이상", "50.0"]);
});

test("KPI 타일 아래 「분자 ÷ 분모」: Target 타일은 응시자 분모", () => {
  const k = summaryKpis(sample(), null);
  assert.deepEqual(k.items.map(kpiFraction), [
    "응시자 6명 ÷ 대상자 8명",
    "취득자 5명 ÷ 대상자 8명",
    "취득자 5명 ÷ 응시자 6명",
    "Target 이상 4명 ÷ 응시자 6명",
  ]);
  assert.deepEqual(k.items.map((i) => i.label), ["응시율", "전체인원 대비 취득률", "응시자 대비 취득률", "직급 Target 달성률"]);
});

test("지표 정의: 두 줄, 이름은 「전체인원 대비 취득률」, 정의는 모두 METRIC에 있다", () => {
  assert.equal(METRIC_LINES.length, 2);
  const all = METRIC_LINES.flat();
  for (const k of all) assert.ok(METRIC[k], k);
  assert.equal(METRIC.acquireRate, METRIC_DEFINITIONS.acquireRate.definition, "공통 지표 글은 ⓐ METRIC_DEFINITIONS 그대로");
  assert.equal(METRIC.finalScore, METRIC_DEFINITIONS.finalResult.definition);
  assert.ok(METRIC.acquireRate.startsWith("전체인원 대비 취득률 = "));
  assert.equal(KPI_LABEL.acquire, METRIC_DEFINITIONS.acquireRate.label);
  assert.equal(metricLine("attendRate", "acquireRate"), metricDefinitionLine("attendRate", "acquireRate"));
  assert.ok(!Object.values(METRIC).some((t) => t.includes("분야 미정")));
});

test("Target 등급 상자 · 게이지 아래 글자 (시안 r77)", () => {
  assert.deepEqual(targetBoxLines(), ["Jr.Specialist · Specialist = Basic", "Professional(리더 포함) = Advanced"]);
  const r = rankStats(sample());
  assert.equal(gaugeCaption(r[2]), "Target Advanced · 달성 2 / 응시 3명");
  assert.equal(gaugeCaption(r[0]), "Target Basic · 달성 1 / 응시 2명");
});

test("직급 Target: 응시했는데 Target 판정이 비어도 미달로 넣어 달성 + 미달 = 응시", () => {
  const rows = [{ ...member({ tier: "Specialist", grade: "Basic" }), targetMet: null }, member({ tier: "Specialist", grade: "Basic" })];
  const spec = rankStats(rows)[1];
  assert.equal(spec.metRows.length + spec.unmetRows.length, spec.attendedRows.length);
  assert.equal(spec.unmetRows.length, 1);
});

test("그래프 카드 다운로드 구분: 합치면 그 카드의 분모 인원(대상자 · 응시자)", () => {
  const rows = sample();
  const ranks = rankStats(rows);
  const s = statOf(rows);
  assert.equal(groupedCount(rankAttendGroups(ranks)), s.target);
  assert.equal(groupedCount(rankAcquireGroups(ranks)), s.attended);
  assert.equal(groupedCount(rankStackGroups(ranks)), s.target);
  assert.equal(groupedCount(rankTargetGroups(ranks)), s.target);
  assert.deepEqual(rankAttendGroups(ranks).slice(0, 2).map((g) => [g.label, g.rows.length]), [["Jr.Specialist · 응시", 2], ["Jr.Specialist · 미응시", 1]]);
  assert.deepEqual(rankStackGroups(ranks).slice(8).map((g) => [g.label, g.rows.length]), [["Professional · Expert", 1], ["Professional · Advanced", 1], ["Professional · Basic", 1], ["Professional · 무등급(미응시 포함)", 0]]);
  const table = cardDownloadCsv({ fileName: "x", groups: rankTargetGroups(ranks) }).replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
  assert.equal(table.length, 1 + s.target, "머리 + 대상자 한 줄씩");
  assert.ok(table[0].startsWith("구분,"));
});
