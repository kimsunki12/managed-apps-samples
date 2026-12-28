// 요구사항 감사 「부분」 대시보드 6건(J77) 시험. 사람 · 점수는 모두 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { byShownScoreDesc, METRIC_DEFINITIONS, sortRoster, statOf } from "../src/domain/dashboard/aggregate.ts";
import { metricLine } from "../src/domain/dashboard/companySummary.ts";
import type { DashData, MemberRow } from "../src/domain/dashboard/contract.ts";
import { rowsCsv } from "../src/domain/dashboard/csv.ts";
import { hrPrevYearRows, noStdCompareText, withHrPrevYear } from "../src/domain/dashboard/hrPrevYear.ts";
import { OFF_FIELD_POLICY } from "../src/domain/dashboard/memberRows.ts";
import { byScoreDesc } from "../src/domain/dashboard/orgCommon.ts";
import { fieldMaturities } from "../src/domain/dashboard/orgMaturity.ts";
import { fakeMember } from "./fixtures/yearTrendSample.ts";
import { absent, member } from "./support/dashMember.ts";

const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// ── 1. 다른 분야 응시자는 대시보드에서 뺀다 (Contoso Teams 11/9 19:44) ──
type Profile = Record<string, string>;
const p25 = (mark: string, field: string, grade: string, score: string): Profile => ({
  "25년응시": mark, "25년기술분야": field, "25년세부분야": "", "25년점수": score, "25년등급": grade,
});
const withProfile = (row: MemberRow, profile: Profile): MemberRow => ({
  ...row, source: { kind: "taker", candidate: { profile, track: "" } } as unknown as MemberRow["source"],
});

test("1. 다른 분야 응시 정책은 exclude, 비교 단위는 16개 분야(SW(SE) · SW(BA)는 서로 다른 분야)", () => {
  assert.deepEqual(OFF_FIELD_POLICY, { unit: "notice", handling: "exclude" });
  assert.match(METRIC_DEFINITIONS.target.definition, /다른 분야 응시자 제외/u);
});

test("1. 2025년(인사 25년 열)에는 2026년에 다른 분야로 응시해 뺀 사람도 25년 결과대로 대상이다. 특수 직급 · 평가 비대상은 그대로 뺀다", () => {
  const kept = withProfile(fakeMember({ empNo: "A1" }), p25("O", "SW", "Basic", "65"));
  const off = withProfile(fakeMember({ empNo: "A2", excludedReason: "offField" }), p25("O", "SW", "Advanced", "80"));
  const rank = withProfile(fakeMember({ empNo: "A3", excludedReason: "rank" }), p25("O", "SW", "Expert", "95"));
  const notEval = withProfile(fakeMember({ empNo: "A4", excludedReason: "notEvaluated" }), p25("X", "", "", ""));
  const data: DashData = { years: [{ year: 2026, rows: [kept], excluded: [off, rank, notEval] }], notes: [] };
  const y25 = withHrPrevYear(data).years.find((y) => y.year === 2025)!;
  assert.deepEqual(y25.rows.map((r) => r.empNo).sort(), ["A1", "A2"]);
  assert.deepEqual([statOf(y25.rows).target, statOf(y25.rows).attended, statOf(y25.rows).acquired], [2, 2, 2]);
  assert.equal(hrPrevYearRows([kept])!.rows.length, 1, "제외가 없으면 전과 같다");
});

test("1. 명단 CSV 비고: 제외 행에 남은 다른 분야 응시는 「대시보드 미반영」", () => {
  const off = fakeMember({
    empNo: "A5", excludedReason: "offField",
    offField: { batchKey: "2026-1-SW", noticeField: "SW(SE)", stdField: "SW(WEB)", score: 80, grade: "Advanced" },
  });
  assert.match(rowsCsv([off]).split("\r\n")[1], /다른 분야\(SW\(WEB\)\) 응시 — 대시보드 미반영/u);
});

// ── 2. ② 기술분야별 최저~최고점 카드 지표 정의에 평균 점수 ──
test("2. ② 「기술분야별 최저~최고점」 카드 지표 정의 = 최종 점수 · 평균 점수", () => {
  const fs = src("src/components/dashboard/screens/FieldStatus.tsx");
  const card = fs.match(/<DataCard[^>]*title="기술분야별 최저~최고점"[^>]*>/u)?.[0] ?? "";
  assert.match(card, /defs=\{\["finalScore", "meanScore"\]\}/u);
  assert.match(metricLine("finalScore", "meanScore"), /평균 점수 = 응시자 최종 점수 평균/u);
});

// ── 3. 명단 팝업은 화면에 보이는 최종점수(resultScore) 순 ──
const named = (row: MemberRow, name: string, key: string): MemberRow => ({ ...row, name, key });

test("3. 명단 팝업 정렬: 화면 「최종점수」(resultScore) 내림차순, 점수 없으면 맨 뒤, 같은 점수는 이름 · key 순. CSV도 같은 순서", () => {
  const prevOnly = (score: number, name: string, key: string) =>
    named({ ...absent(), prevScore: score, prevGrade: "Advanced", resultScore: score, resultGrade: "Advanced", resultBasis: "previousOnly" }, name, key);
  const rows = [
    named(absent(), "가", "k1"),
    named(member({ score: 60 }), "나", "k2"),
    prevOnly(88, "다", "k3"),
    named(member({ score: 75 }), "라", "k4"),
    prevOnly(75, "가", "k5"),
    named(absent(), "가", "k0"),
  ];
  const order = sortRoster(rows).map((r) => r.key);
  assert.deepEqual(order, ["k3", "k5", "k4", "k2", "k0", "k1"]);
  const csv = rowsCsv(sortRoster(rows)).split("\r\n").slice(1).filter((l) => l).map((l) => l.split(",")[1]);
  assert.deepEqual(csv, ["다", "가", "라", "나", "가", "가"]);
  assert.equal(byShownScoreDesc(null, null), 0);
  assert.ok(byShownScoreDesc(null, 0) > 0 && byShownScoreDesc(0, null) < 0);
  assert.ok(byShownScoreDesc(90, 80) < 0);
});

test("3. ③④⑤ 조직 명단(byScoreDesc)도 같은 최종점수 순", () => {
  const rows = [
    named(absent(), "가", "k1"),
    named({ ...absent(), resultScore: 91, resultBasis: "previousOnly" }, "나", "k2"),
    named(member({ score: 70 }), "다", "k3"),
  ];
  assert.deepEqual([...rows].sort(byScoreDesc).map((r) => r.key), ["k2", "k3", "k1"]);
});

// ── 4. ② 전 분야 소형 레이더 화면 폭에 맞춰 3~4열 ──
test("4. sf-mini-4는 넓으면 4열, 1400px 이하면 3열", () => {
  const css = src("src/components/dashboard/screens/summaryField.css");
  assert.match(css, /\.sf-mini-4\s*\{\s*grid-template-columns:\s*repeat\(4,/u);
  assert.match(css, /@media \(max-width: 1400px\)\s*\{\s*\.sf-mini-4\s*\{\s*grid-template-columns:\s*repeat\(3,/u);
  // 이 열 규칙은 ② 기술분야별 현황만 쓴다(④ · ⑤는 org-mini-grid)
  for (const f of ["CompanySummary.tsx", "DivisionDetail.tsx", "TeamDetail.tsx", "YearTrend.tsx"]) {
    assert.doesNotMatch(src(`src/components/dashboard/screens/${f}`), /sf-mini-4/u, f);
  }
});

// ── 5. ⑤ 팀 상세 레이더 타일 → 그 분야 팀원 전체 ──
test("5. 핵심스킬 성숙도 members = 그 분야 팀원 전원(미응시 포함), attended = 응시자만", () => {
  const rows = [
    member({ std: "Cloud", skillRates: { S1: 80, S2: 60, S3: 40 } }), absent({ std: "Cloud" }), absent({ std: "Cloud" }),
    member({ std: "SW", skillRates: { S1: 90 } }), absent({ std: "Infra" }),
  ];
  const fieldOf = (r: MemberRow) => r.noticeField;
  const list = fieldMaturities(rows, rows, fieldOf, fieldOf, ["SW", "Cloud", "Infra"]);
  assert.deepEqual(list.map((f) => [f.field, f.attended.length, f.members.length]), [["SW", 1, 1], ["Cloud", 1, 3]]);
  assert.deepEqual(list[1].members.map((r) => r.status), ["응시", "미응시", "미응시"]);
});

test("5. ⑤만 팀원 명단(roster=members), ④는 응시자 명단 그대로. 타일 전체 클릭 · 꼭짓점 클릭은 타일 클릭과 겹치지 않는다", () => {
  const team = src("src/components/dashboard/screens/TeamDetail.tsx");
  const div = src("src/components/dashboard/screens/DivisionDetail.tsx");
  const parts = src("src/components/dashboard/screens/detailParts.tsx");
  assert.match(team, /<MaturityCard[\s\S]*?roster="members"/u);
  assert.doesNotMatch(div, /roster="members"/u);
  assert.match(parts, /fm\.members/u);
  assert.match(parts, /org-mini-click/u);
  assert.ok((parts.match(/stopPropagation\(\)/gu) ?? []).length >= 3, "꼭짓점 · 막대 · 제목 버튼");
  assert.match(parts, /팀원 명단\(미응시 포함, 응시 여부 표시\)/u);
  assert.match(src("src/components/dashboard/screens/orgScreens.css"), /\.org-mini-click\s*\{[^}]*cursor:\s*pointer/u);
});

// ── 6. 27개 표준명 층위의 ④ · ⑤ 직전 비교 = 「비교할 수 없음」 ──
test("6. 27개 층위 + 표준명 없는 직전 연도(인사 열 2025) → 「비교하지 않음」 안내, 그 밖에는 null", () => {
  const prev = [fakeMember({ year: 2025, stdField: "", inStdLevel: false }), fakeMember({ year: 2025, stdField: "", inStdLevel: false })];
  assert.equal(noStdCompareText("std", 2025, prev), "2025년은 16개 분야까지만 나눠 27개 표준명으로 거를 수 없어 비교하지 않음");
  assert.equal(noStdCompareText("notice", 2025, prev), null);
  assert.equal(noStdCompareText("std", 2025, [fakeMember({ year: 2025 })]), null, "표준명이 있으면 비교한다");
  assert.equal(noStdCompareText("std", 2025, []), null, "직전 연도가 없으면 「직전 없음」 그대로");
  assert.equal(noStdCompareText("std", 2025, undefined), null);
});

test("6. ④ KPI Expert 직전 · ④-6 · ⑤ KPI · ⑤-4가 같은 안내를 쓴다", () => {
  const div = src("src/components/dashboard/screens/DivisionDetail.tsx");
  const team = src("src/components/dashboard/screens/TeamDetail.tsx");
  assert.match(div, /noStdCompareText\(level, prevYear,/u);
  assert.match(div, /noStdPrev \?\? NO_PREV_TEXT/u);
  assert.match(team, /noStdCompareText\(level, prevYear, prevAll\)/u);
  assert.match(team, /noStdPrev \?\? NO_PREV_TEXT/u);
  assert.match(team, /expertSub = noStdPrev\s*\?\?/u);
  // ⑥ 연도별 추이 안내와 같은 말
  assert.match(src("src/domain/dashboard/hrPrevYear.ts"), /16개 분야까지만 나눕니다\(27개 표준명/u);
});
