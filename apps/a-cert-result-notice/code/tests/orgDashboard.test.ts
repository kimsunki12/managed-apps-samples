// ③ 조직별 현황 · ④ 담당 대시보드 · ⑤ 팀 대시보드 계산 (3_대시보드 수정 요청사항 Ⅲ-2 ③④⑤)
// 모든 자료는 가상이다 (사번 E001…, 이름 구성원1…, 조직 가담당 · 가1팀 …)
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import type { Grade } from "../src/domain/certRules.ts";
import { statOf } from "../src/domain/dashboard/aggregate.ts";
import {
  gradeSegments, holdingRate, nextGradeText, prevDeltaOf, prevIndexOf, rankLabelOf, scoreAverage, signedText, skillValueOf,
  type OrgRow, type RankTier,
} from "../src/domain/dashboard/orgCommon.ts";
import {
  bubbleAxis, ORG_STATUS_COLUMNS, orgBubbleParts, orgBubbles, orgGradeBars, orgGradeParts, orgGroups, orgHoldingCsv, orgHoldingTable, orgRateBars,
  orgRateParts, orgStatusCsv, orgStatusTable,
} from "../src/domain/dashboard/orgCompare.ts";
import { cardMembersCsv } from "../src/domain/dashboard/csv.ts";
import type { MemberRow } from "../src/domain/dashboard/contract.ts";
import { UNASSIGNED_ORG } from "../src/domain/dashboard/orgMapping.ts";
import {
  PAGE_SIZE, countDeltaText, kpiDownloadGroups, pageOf, promotionOf, promotionText, rankTargetCsv, scopeKpis, yearGradeMix, yearMixCsv,
} from "../src/domain/dashboard/division.ts";
import { rankStats } from "../src/domain/dashboard/companySummary.ts";
import {
  byFieldThenResult, byResultDesc, filterLines, lineHead, linesCsv, memberLines, nextGradeOf, targetStatusOf,
} from "../src/domain/dashboard/memberResult.ts";
import { fieldMaturities, maturityCsv, MATURITY_HEADER } from "../src/domain/dashboard/orgMaturity.ts";

interface Row extends OrgRow {
  field: string;
}

const UNMAPPED_DIVISION = UNASSIGNED_ORG;
const UNMAPPED_TEAM = UNASSIGNED_ORG;
const LAST = { last: [UNASSIGNED_ORG] };

const gradeOf = (s: number): Grade => (s >= 90 ? "Expert" : s >= 75 ? "Advanced" : s >= 60 ? "Basic" : "무등급");
const GRADE_RANK: Record<Grade, number> = { 무등급: 0, Basic: 1, Advanced: 2, Expert: 3 };

let seq = 0;
/** 가상 구성원. score가 null이면 미응시. prev = 직전 연도 결과 점수. 판정 칸(응시 · 취득 · Target · 최종 결과)은 공통 뼈대처럼 행에 미리 채운다 */
function m(p: Partial<Omit<Row, "finalScore">> & { score?: number | null; prev?: number | null } = {}): Row {
  seq += 1;
  const { score = 70, prev = null, ...rest } = p;
  const result = score === null ? prev : Math.max(score, prev ?? 0);
  const rankTier: RankTier = rest.isLeader ? "Professional" : rest.rankTier ?? "Specialist";
  const grade = score === null ? null : gradeOf(score);
  const targetGrade = rankTier === "Professional" ? "Advanced" : "Basic";
  const field = rest.field ?? "Cloud";
  const team = rest.team ?? "가1팀";
  return {
    key: `E:E${String(seq).padStart(3, "0")}`,
    year: 2026,
    empNo: `E${String(seq).padStart(3, "0")}`,
    name: `구성원${seq}`,
    email: "",
    dept: team,
    division: "가담당",
    team,
    org: team,
    rank: rankTier,
    isLeader: false,
    noticeField: field,
    stdField: "가상표준",
    fieldAssumed: false,
    noticeAssumed: false,
    orgAssumed: false,
    status: score === null ? "미응시" : "응시",
    attended: score !== null,
    notTakenKind: score === null ? "미신청" : null,
    batchKey: score === null ? null : "2026-1-가상",
    examDate: null,
    judgment: null,
    finalScore: score === null ? null : result,
    grade: score === null ? null : gradeOf(result!),
    inStdLevel: true,
    curScore: score,
    curGrade: grade,
    prevScore: prev,
    prevGrade: prev === null ? null : gradeOf(prev),
    resultScore: result,
    resultGrade: result === null ? null : gradeOf(result),
    resultBasis: result === null ? null : score === null ? "previousOnly" : prev !== null && prev > score ? "previous" : "current",
    acquired: score !== null && gradeOf(result!) !== "무등급",
    targetGrade,
    targetMet: score === null ? null : GRADE_RANK[gradeOf(result!)] >= GRADE_RANK[targetGrade],
    bonus: 0,
    skillRates: {},
    field,
    ...rest,
    rankTier,
  };
}

/** 직전 연도 행: 같은 사람(key)의 다른 점수 */
const before = (r: Row, score: number | null): Row => ({
  ...m({ division: r.division, team: r.team, field: r.field, rankTier: r.rankTier, isLeader: r.isLeader, score }),
  key: r.key, empNo: r.empNo, name: r.name,
});

const divOf = (r: Row) => r.division;
const teamOf = (r: Row) => r.team;
const fieldOf = (r: Row) => r.field;
const FIELD_ORDER = ["SW", "Cloud", "Infra"];

// ── 공통 ──
test("직급 글자: 3구분을 그대로 쓰고 리더는 (리더)를 덧붙인다", () => {
  assert.equal(rankLabelOf({ rankTier: "Professional", isLeader: true }), "Professional(리더)");
  assert.equal(rankLabelOf({ rankTier: "Jr.Specialist", isLeader: false }), "Jr.Specialist");
  assert.equal(m({ isLeader: true }).rankTier, "Professional");
});

test("Target 달성률 분모는 응시자다 (미응시자는 미달로 세지 않는다)", () => {
  const rows = [m({ score: 65 }), m({ score: 40 }), m({ score: null }), m({ score: null })];
  assert.equal(statOf(rows).targetRate, 50);
  assert.equal(statOf([m({ score: null })]).targetRate, null);
  // Professional · 리더는 Advanced 이상이어야 달성
  assert.equal(statOf([m({ rankTier: "Professional", score: 70 }), m({ isLeader: true, score: 80 })]).targetRate, 50);
});

test("묶음 집계: 응시율 = 응시 ÷ 대상, 취득률 = Basic 이상 ÷ 대상, 응시자 대비 취득률 = Basic 이상 ÷ 응시", () => {
  const s = statOf([m({ score: 95 }), m({ score: 61 }), m({ score: 30 }), m({ score: null })]);
  assert.deepEqual([s.target, s.attended, s.acquired, s.attendRate, s.acquireRate], [4, 3, 2, 75, 50]);
  assert.equal(Math.round(s.acquireRateOfAttended! * 10), 667);
  assert.deepEqual(s.grades, { Expert: 1, Advanced: 0, Basic: 1, 무등급: 1 });
});

test("기술보유율: 등급 점수 평균, 분모 = 대상자 전원(미응시 0점) 또는 응시자만", () => {
  const rows = [m({ score: 95 }), m({ score: 80 }), m({ score: 30 }), m({ score: null })];
  assert.equal(holdingRate(rows, "all"), 5 / 4);
  assert.equal(holdingRate(rows, "attended"), 5 / 3);
  assert.equal(holdingRate([m({ score: null })], "attended"), null);
  assert.equal(holdingRate([], "all"), null);
});

test("다음 등급까지: Expert는 최고 등급, 경계 바로 아래는 0.1, 미응시는 -", () => {
  assert.equal(nextGradeText(m({ score: 92 })), "최고 등급");
  assert.equal(nextGradeText(m({ score: 81 })), "Expert까지 9");
  assert.equal(nextGradeText(m({ score: 74.995 })), "Advanced까지 0.1");
  assert.equal(nextGradeText(m({ score: null })), "-");
});

test("다음 등급까지: 원천 기록이 있으면 결과지와 같은 점수 한 벌(처리의 등급 기준)을 쓰고, 없으면 행의 등급 바로 위 등급까지", () => {
  // 운영 기준표의 Advanced 하한이 70인 처리 결과(앱 기본 75와 다름): 68.5점 Basic, Advanced까지 1.5
  const candidate = {
    name: "가상", rank: "Specialist", track: "SW개발", mainExamRaw: 75, vibeConverted: 16, isVibeTrack: true, mainExamWeighted: 52.5,
    combinedScore: 68.5, certBonus: 0, rawTotalBeforeCap: 68.5, finalScore: 68.5, finalGrade: "Basic", nextGradeName: "Advanced", pointsToNextGrade: 1.5,
    certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  } as unknown as CandidateRecord;
  const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
  assert.equal(nextGradeText(m({ score: 68.5, source: { kind: "taker", candidate, batch } })), "Advanced까지 1.5");
  // 원천 기록 없이 등급 하한이 낮게 정해진 행(59.7점 Basic): 등급 글자와 어긋나지 않게 Basic 다음 등급을 보인다
  assert.equal(nextGradeText(m({ score: 59.7, grade: "Basic" })), "Advanced까지 15.3");
});

test("직전 대비: 직전 연도 자료가 없거나 올해 미응시면 '-', 직전에 응시 기록이 없으면 '신규', 있으면 ▲▼", () => {
  const a = m({ score: 81 });
  const b = m({ score: 70 });
  const c = m({ score: 60 });
  assert.equal(prevDeltaOf(a, null).text, "-");
  assert.equal(prevDeltaOf(a, null).kind, "noPrevYear");
  const prev = prevIndexOf([before(a, 73), before(b, 79), before(c, null)]);
  assert.equal(prevDeltaOf(a, prev).text, "▲8");
  assert.equal(prevDeltaOf(b, prev).text, "▼9");
  assert.equal(prevDeltaOf(c, prev).text, "신규");
  assert.equal(prevDeltaOf(m({ score: 70 }), prev).text, "신규");
  assert.equal(prevDeltaOf(m({ score: null }), prev).kind, "notAttended");
  assert.equal(prevDeltaOf(m({ score: null }), prev).text, "-");
});

test("직전 연도 연결: 공통 personIndex(사번 → 이메일 순) — 직전 연도에 사번이 없던 사람도 이메일로 잇는다", () => {
  const a = m({ score: 81, email: "member.a@example.test" });
  const lastYear = { ...before(a, 70), empNo: "", key: "M:member.a@example.test", email: " Member.A@example.test" };
  assert.equal(prevDeltaOf(a, prevIndexOf([lastYear])).text, "▲11");
  const b = m({ score: 80 });
  assert.equal(prevDeltaOf(b, prevIndexOf([{ ...before(b, 75), key: "E:other" }])).text, "▲5");
  assert.equal(prevDeltaOf(m({ score: 80, email: "nobody@example.test" }), prevIndexOf([lastYear])).text, "신규");
});

test("평균 · 차이 글자는 표시 함수와 같은 값이다", () => {
  assert.deepEqual(scoreAverage([m({ score: 68 }), m({ score: 69.5 }), m({ score: null })]), { n: 2, value: 68.7, text: "68.7" });
  assert.equal(scoreAverage([m({ score: null })]).text, "-");
  assert.equal(signedText(-4.1), "-4.1");
  assert.equal(signedText(0.7, "%p"), "+0.7%p");
  assert.equal(signedText(0), "0");
  assert.equal(skillValueOf([74.99]).text, "74");
  assert.equal(skillValueOf([74.99]).level, "보완");
});

test("등급 구성 조각 인원의 합은 대상 인원이고 조각 명단 인원 = 조각 숫자", () => {
  const rows = [m({ score: 95 }), m({ score: 80 }), m({ score: 61 }), m({ score: 30 }), m({ score: null })];
  const segs = gradeSegments(rows);
  assert.deepEqual(segs.map((s) => [s.grade, s.count]), [["미응시", 1], ["무등급", 1], ["Basic", 1], ["Advanced", 1], ["Expert", 1]]);
  for (const s of segs) assert.equal(s.members.length, s.count);
  assert.equal(segs.reduce((a, s) => a + s.count, 0), rows.length);
});

// ── ③ 조직별 현황 ──
const company = (): Row[] => [
  m({ division: "가담당", team: "가1팀", field: "Cloud", score: 92 }),
  m({ division: "가담당", team: "가1팀", field: "Cloud", score: 78 }),
  m({ division: "가담당", team: "가2팀", field: "Infra", score: 55 }),
  m({ division: "가담당", team: "가2팀", field: "Infra", score: null }),
  m({ division: "나담당", team: "나1팀", field: "SW", score: 65 }),
  m({ division: "나담당", team: "나1팀", field: "SW", score: null }),
  m({ division: "나담당", team: "나1팀", field: "Cloud", score: 88 }),
  m({ division: UNMAPPED_DIVISION, team: UNMAPPED_TEAM, field: "SW", score: 70 }),
];

test("조직 묶음: 매핑이 정한 순서를 먼저, 나머지는 가나다순, 미지정은 맨 끝", () => {
  const rows = company();
  assert.deepEqual(orgGroups(rows, divOf, { order: ["나담당"], ...LAST }).map((g) => g.key), ["나담당", "가담당", UNMAPPED_DIVISION]);
  assert.deepEqual(orgGroups(rows, divOf, LAST).map((g) => [g.key, g.stat.target]), [["가담당", 4], ["나담당", 3], [UNMAPPED_DIVISION, 1]]);
  // 비교 단위를 팀으로 바꾸면 같은 함수가 팀으로 묶는다 (값을 하드코딩하지 않는다)
  assert.deepEqual(orgGroups(rows, teamOf, LAST).map((g) => g.key), ["가1팀", "가2팀", "나1팀", UNMAPPED_TEAM]);
});

test("기술보유율 표: 분모 전환(대상자 전원 / 응시자만)과 셀 명단 인원 = 분모 인원, 총계 행 · 열", () => {
  const rows = company();
  const groups = orgGroups(rows, divOf, LAST);
  const all = orgHoldingTable(groups, rows, fieldOf, FIELD_ORDER, "all");
  assert.deepEqual(all.fields, ["SW", "Cloud", "Infra"]);
  const ga = all.rows.find((r) => r.key === "가담당")!;
  // 가담당 Infra: 무등급 55(0점) + 미응시(0점) → 0 / 2
  assert.equal(ga.cells.Infra.text, "0.0");
  assert.equal(ga.cells.Infra.members.length, 2);
  assert.equal(ga.cells.Infra.band, 0);
  // 가담당 Cloud: Expert 3 + Advanced 2 → 2.5
  assert.equal(ga.cells.Cloud.text, "2.5");
  assert.equal(ga.cells.Cloud.band, 2);
  assert.equal(ga.cells.SW.text, "-");
  assert.equal(ga.cells.SW.members.length, 0);
  // 가담당 총계: (3+2+0+0)/4 = 1.25 → 반올림 1.3(J80)
  assert.equal(ga.total.text, "1.3");
  assert.equal(all.total.total.members.length, rows.length);

  const att = orgHoldingTable(groups, rows, fieldOf, FIELD_ORDER, "attended");
  const gaAtt = att.rows.find((r) => r.key === "가담당")!;
  assert.equal(gaAtt.cells.Infra.members.length, 1);
  assert.equal(gaAtt.total.text, "1.7"); // (3+2+0)/3 = 1.666… → 반올림
  assert.equal(att.total.total.members.length, rows.filter((r) => r.status === "응시").length);

  const csv = orgHoldingCsv(all, "담당");
  assert.deepEqual(csv.header, ["담당", "SW", "Cloud", "Infra", "총계"]);
  assert.equal(csv.rows.at(-1)?.[0], "총계");
  assert.ok(csv.rows.every((r) => r.length === csv.header.length));
});

test("등급 분포 · 응시율 막대: 조각 합 = 대상, 왼쪽 % = 전체인원 대비 취득률, 응시율 막대 명단 = 응시자(분자), 취득률 명단 = Basic 이상", () => {
  const groups = orgGroups(company(), divOf, LAST);
  const ga = orgGradeBars(groups)[0];
  assert.equal(ga.segments.reduce((a, s) => a + s.count, 0), ga.targets);
  assert.equal(ga.acquireRate, 50);
  assert.equal(ga.acquired.length, 2);
  const rate = orgRateBars(groups)[0];
  assert.equal(rate.attendRate, 75);
  assert.equal(rate.attended.length, 3);
  assert.equal(rate.notTaken.length, 1);
  assert.equal(rate.acquired.length, 2);
  assert.equal(Math.round(rate.acquireRateOfAttended! * 10), 667);
});

test("응시 · 취득 현황 표: ② 표와 같은 열 순서, 전체 행 = 범위 전체에 같은 산식, 칸 명단 인원 = 칸 숫자(비율 칸은 분자)", () => {
  const rows = company();
  const t = orgStatusTable(orgGroups(rows, divOf, LAST), rows, "담당");
  assert.deepEqual(t.head, ["담당", ...ORG_STATUS_COLUMNS]);
  assert.deepEqual(t.head.slice(1), [
    "대상자", "응시자", "미응시", "응시율", "무등급", "Basic", "Advanced", "Expert", "취득자", "전체인원 대비 취득률", "응시자 대비 취득률",
  ]);
  const text = (cells: { text: string }[]) => cells.map((c) => c.text);
  assert.deepEqual(text(t.rows[0]), ["가담당", "4", "3", "1", "75.0%", "1", "0", "1", "1",   "2", "50.0%", "66.7%"]);
    assert.deepEqual(text(t.rows[1]), ["나담당", "3", "2", "1", "66.7%", "0", "1", "1", "0", "2", "66.7%", "100.0%"]);
  assert.equal(t.rows[2][0].text, UNMAPPED_DIVISION);
  // 전체 행은 조직 행의 평균이 아니라 8명 전체에 같은 산식: 응시 6 · 취득 5 → 75.0% · 62.5% · 83.3%
  assert.deepEqual(text(t.total), ["전체", "8", "6", "2", "75.0%", "1", "2", "2", "1", "5", "62.5%", "83.3%"]);
  for (const cells of [...t.rows, t.total]) {
    for (const [i, c] of cells.entries()) {
      const col = t.head[i];
      if (i === 0) assert.equal(c.rows.length, Number(cells[1].text), "이름 칸 = 대상자 전원");
      else if (col === "응시율") assert.equal(c.rows.length, Number(cells[2].text), "응시율 → 응시자");
      else if (col.endsWith("취득률")) assert.equal(c.rows.length, Number(cells[9].text), "취득률 → 취득자");
      else assert.equal(c.rows.length, Number(c.text), col);
    }
    // 대상자 = 응시자 + 미응시, 응시자 = 무등급 + Basic + Advanced + Expert, 취득자 = Basic + Advanced + Expert
    const n = cells.map((c) => Number(c.text));
    assert.equal(n[1], n[2] + n[3]);
    assert.equal(n[2], n[5] + n[6] + n[7] + n[8]);
    assert.equal(n[9], n[6] + n[7] + n[8]);
  }
  // 조직 행 대상자 합 = 전체 행 대상자 (미지정 포함)
  assert.equal(t.rows.reduce((a, cells) => a + cells[0].rows.length, 0), t.total[0].rows.length);
  const csv = orgStatusCsv(t);
  assert.deepEqual(csv[0], t.head);
  assert.deepEqual(csv.at(-1), ["전체", "8", "6", "2", "75.0", "1", "2", "2", "1", "5", "62.5", "83.3"]);
  assert.equal(csv.length, 1 + t.rows.length + 1);
  // 팀 단위도 같은 함수 (④ 팀별 표)
  assert.equal(orgStatusTable(orgGroups(rows, teamOf, LAST), rows, "팀").head[0], "팀");
});

test("그래프 카드 데이터 다운로드: 「구분」 + 명단 열, 행 수 = 그래프에 집계된 인원(한 사람 한 번)", () => {
  const rows = company();
  const groups = orgGroups(rows, divOf, LAST);
  const lines = (csv: string) => csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  for (const parts of [orgGradeParts(orgGradeBars(groups)), orgRateParts(orgRateBars(groups)), orgBubbleParts(orgBubbles(groups).points)]) {
    const keys = parts.flatMap((p) => p.rows.map((r) => r.key));
    assert.equal(keys.length, rows.length);
    assert.equal(new Set(keys).size, rows.length);
    const out = lines(cardMembersCsv(parts as never, 2026));
    assert.match(out[0], /^구분,/);
    assert.equal(out.length, 1 + rows.length);
  }
  const rate = orgRateParts(orgRateBars(groups)).filter((p) => p.label.startsWith("가담당"));
  assert.deepEqual(rate.map((p) => [p.label, p.rows.length]), [["가담당 · 응시(취득)", 2], ["가담당 · 응시(미취득)", 1], ["가담당 · 미응시", 1]]);
  assert.ok(orgGradeParts(orgGradeBars(groups)).some((p) => p.label === "가담당 · Expert" && p.rows.length === 1));
});

test("버블: 점선은 조직 값의 단순 평균(가중 평균 아님), y = 전체인원 대비 취득률, 크기 = 응시 인원", () => {
  const { points, meanX, meanY } = orgBubbles(orgGroups(company(), divOf, LAST));
  assert.equal(points.length, 3);
  assert.deepEqual(points.map((p) => p.size), [3, 2, 1]);
  assert.equal(meanX, (75 + (2 / 3) * 100 + 100) / 3);
  // 전체인원 대비 취득률: 가담당 2/4 · 나담당 2/3 · 미지정 1/1 (70점 Basic)
  assert.equal(meanY, (50 + (2 / 3) * 100 + 100) / 3);
});

test("버블 축: 값 범위에 여유를 두고 0~100 안, 눈금 5개 등간격 · 소수 첫째 자리 %", () => {
  const a = bubbleAxis([55, 61, 69]);
  assert.ok(a.lo < 55 && a.hi > 69);
  assert.equal(a.ticks.length, 5);
  assert.equal(a.ticks[0].value, a.lo);
  assert.equal(a.ticks[4].value, a.hi);
  assert.match(a.ticks[1].text, /^\d+\.\d%$/);
  const top = bubbleAxis([100, 100]);
  assert.equal(top.hi, 100);
  assert.ok(top.hi - top.lo >= 4);
  assert.deepEqual([bubbleAxis([]).lo, bubbleAxis([]).hi], [0, 100]);
});

// ── ④ 담당 · ⑤ 팀 대시보드 (v2) ──
const asMember = (rows: readonly Row[]) => rows as unknown as MemberRow[];
const inYear = (r: Row, year: number): Row => ({ ...r, year });

test("범위 KPI: 응시율 = 응시 ÷ 대상, Target 달성률 = 달성 ÷ 응시(미응시 제외), Expert 비중 = Expert ÷ 취득자, 전체인원 대비 취득률 = 취득 ÷ 대상", () => {
  const rows = [m({ score: 95 }), m({ score: 80 }), m({ score: 65 }), m({ score: 50 }), m({ score: null, prev: 92 })];
  const k = scopeKpis(rows, null);
  assert.equal(k.attend.rate, 80);
  assert.deepEqual([k.attend.attended.length, k.attend.notTaken.length, k.attend.targets], [4, 1, 5]);
  assert.equal(k.target.rate, 75);
  assert.deepEqual([k.target.met.length, k.target.unmet.length, k.target.attended], [3, 1, 4]);
  assert.equal(k.expert.members.length, 1);
  assert.equal(k.expert.acquired, 3);
  assert.ok(Math.abs(k.expert.share! - 100 / 3) < 1e-9);
  // 금년 미응시자의 직전 Expert(92)는 취득 · Expert로 세지 않는다(M10 최종 등급은 응시자만)
  assert.equal(k.acquire.rate, 60);
  assert.equal(k.acquire.acquired.length, 3);
  assert.deepEqual([k.expert.prevShare, k.expert.prevCount, k.expert.deltaPp, k.expert.deltaCount], [null, null, null, null]);
  const prev = [m({ score: 92 }), m({ score: 91 }), m({ score: 70 }), m({ score: 40 })];
  const d = scopeKpis(rows, prev);
  assert.equal(d.expert.prevCount, 2);
  assert.equal(d.expert.deltaCount, -1);
  assert.ok(d.expert.deltaPp !== null && d.expert.deltaPp < 0);
});

test("KPI 타일 다운로드(D60): 첫 구분 = 타일 숫자 인원, 구분 합 = 분모", () => {
  const rows = [m({ score: 95 }), m({ score: 80 }), m({ score: 65 }), m({ score: 50 }), m({ score: null, prev: 92 })];
  const k = scopeKpis(rows, null);
  const g = kpiDownloadGroups(k, rows);
  const sum = (gs: readonly { rows: readonly unknown[] }[]) => gs.reduce((n, x) => n + x.rows.length, 0);
  assert.deepEqual(g.attend.map((x) => x.label), ["응시", "미응시"]);
  assert.deepEqual([g.attend[0].rows.length, sum(g.attend)], [k.attend.attended.length, k.attend.targets]);
  assert.deepEqual([g.target[0].rows.length, sum(g.target)], [k.target.met.length, k.target.attended]);
  assert.deepEqual([g.expert[0].rows.length, sum(g.expert)], [k.expert.members.length, k.expert.acquired]);
  assert.deepEqual([g.acquire[0].rows.length, sum(g.acquire)], [k.acquire.acquired.length, k.acquire.targets]);
  // 응시했지만 Target 판정이 없는 구성원은 「판정 불가」로 따로 둬 분모(응시)가 맞게
  const odd = [...rows, { ...m({ score: 70 }), targetMet: null }];
  const ko = scopeKpis(odd, null);
  const go = kpiDownloadGroups(ko, odd);
  assert.equal(sum(go.target), ko.attend.attended.length);
  assert.equal(go.target.at(-1)!.label, "판정 불가");
});

test("인원 증감 글자: ▲ · ▼ · –", () => {
  assert.deepEqual([countDeltaText(1), countDeltaText(-2), countDeltaText(0), countDeltaText(1200)], ["▲1명", "▼2명", "–0명", "▲1,200명"]);
});

test("직급별 Target 표 다운로드: 화면 표와 같은 머리 · 직급 행 수", () => {
  const rows = [m({ rankTier: "Specialist", score: 70 }), m({ rankTier: "Professional", score: 80 }), m({ isLeader: true, score: 60 })];
  const csv = rankTargetCsv(rankStats(asMember(rows)));
  assert.deepEqual(csv[0], ["직급", "대상자", "응시율", "전체인원 대비 취득률", "Target", "Target 달성률"]);
  assert.deepEqual(csv.slice(1).map((r) => [r[0], r[1]]), [["Jr.Specialist", "0"], ["Specialist", "1"], ["Professional", "2"]]);
});

test("연도별 등급 구성: 범위 대상자가 있는 연도만 오래된 순, 조각 합 = 대상자, 다운로드 = 연도 × 등급", () => {
  const cur = [m({ score: 95 }), m({ score: 50 }), m({ score: null }), m({ division: "나담당", score: 80 })];
  const prev = [inYear(m({ score: 80 }), 2025), inYear(m({ score: null }), 2025)];
  const mix = yearGradeMix([{ year: 2026, rows: asMember(cur) }, { year: 2025, rows: asMember(prev) }, { year: 2024, rows: [] }], (r) => r.division === "가담당");
  assert.deepEqual(mix.map((y) => [y.year, y.targets]), [[2025, 2], [2026, 3]]);
  for (const y of mix) assert.equal(y.segments.reduce((s, g) => s + g.count, 0), y.targets);
  const csv = yearMixCsv(mix);
  assert.deepEqual(csv[0].slice(0, 2), ["연도", "대상자"]);
  assert.equal(csv[0].length, 2 + mix[0].segments.length * 2);
  assert.deepEqual(csv.slice(1).map((r) => r[0]), ["2025", "2026"]);
});

test("등급 상승: 두 해 모두 응시하고 등급이 오른 사람만, 직전 연도 자료가 없으면 「직전 회차 없음」 자리", () => {
  const a = m({ score: 80 });
  const b = m({ score: 80 });
  const c = m({ score: 95 });
  const n = m({ score: 72 });
  const prevAll = [{ ...before(a, 70), year: 2025 }, { ...before(b, 80), year: 2025 }, { ...before(c, 80), year: 2025 }, { ...before(n, null), year: 2025 }];
  const p = promotionOf(asMember(prevAll), asMember([a, b, c, n]), 2025, 2026);
  assert.equal(p.available, true);
  assert.deepEqual(p.members.map((r) => r.key).sort(), [a.key, c.key].sort());
  assert.equal(promotionText(p.rises), "Basic→Advanced 1 · Advanced→Expert 1");
  assert.deepEqual(promotionOf(null, asMember([a]), 2025, 2026), { available: false, members: [], rises: [] });
});

test("구성원 표: 직급 Target은 금년 응시자만 판정, 다음 등급까지는 최종 점수 기준", () => {
  assert.equal(targetStatusOf(m({ score: null, prev: 92 })), null);
  assert.equal(targetStatusOf(m({ score: 70 })), "양호");
  assert.equal(targetStatusOf(m({ rankTier: "Professional", score: 70 })), "보완 필요");
  assert.equal(nextGradeOf(m({ score: 93 })), "최고 등급");
  assert.equal(nextGradeOf(m({ score: null })), "-");
  assert.match(nextGradeOf(m({ score: null, prev: 68 })), /^Advanced까지 7/);
  assert.match(nextGradeOf(m({ score: 50, prev: 72 })), /^Advanced까지 3/);
  assert.match(nextGradeOf(m({ score: 72 })), /^Advanced까지/);
});

test("구성원 표 정렬 · 필터 · 다운로드: 최종 점수 순(결과 없음은 맨 아래), ⑤는 기술분야 순, 다운로드 인원 = 화면 인원", () => {
  const rows = [
    m({ score: 70, field: "Cloud" }), m({ score: null, prev: 80, field: "SW" }), m({ score: null, field: "Cloud", team: "가2팀" }), m({ score: 95, field: "Cloud" }),
  ];
  const lines = memberLines(rows, fieldOf, 2026);
  assert.deepEqual([...lines].sort(byResultDesc).map((l) => l.result.resultScore), [95, 80, 70, null]);
  assert.deepEqual([...lines].sort(byFieldThenResult(["SW", "Cloud"])).map((l) => [l.field, l.result.resultScore]), [["SW", 80], ["Cloud", 95], ["Cloud", 70], ["Cloud", null]]);
  assert.equal(lines[1].basisText !== "", true);
  assert.deepEqual(filterLines(lines, { team: "가2팀" }).map((l) => l.member.key), [rows[2].key]);
  assert.deepEqual(filterLines(lines, { grade: "결과 없음" }).map((l) => l.member.key), [rows[2].key]);
  assert.deepEqual(filterLines(lines, { grade: "Advanced" }).map((l) => l.member.key), [rows[1].key]);
  assert.deepEqual(filterLines(lines, { query: rows[3].empNo.toLowerCase() }).map((l) => l.member.key), [rows[3].key]);
  for (const cols of [{ team: true, next: false }, { team: false, next: true }]) {
    const csv = linesCsv(lines, 2026, cols);
    assert.equal(csv.rows.length, lines.length);
    assert.equal(csv.header.length, lineHead(2026, cols).length + 2);
    assert.ok(csv.header.includes("사번") && csv.header.includes("결정 기준"));
    assert.equal(csv.header.includes("팀"), cols.team);
    assert.equal(csv.header.includes("다음 등급까지"), cols.next);
    for (const r of csv.rows) assert.equal(r.length, csv.header.length);
  }
});

test("표 페이지: 15명씩, 범위를 넘으면 끝 페이지, 빈 목록은 0–0", () => {
  const list = Array.from({ length: 31 }, (_, i) => i);
  assert.equal(PAGE_SIZE, 15);
  assert.deepEqual(pageOf(list, 1).items, list.slice(0, 15));
  const last = pageOf(list, 9);
  assert.deepEqual([last.page, last.pages, last.items.length, last.from, last.to, last.total], [3, 3, 1, 31, 31, 31]);
  const empty = pageOf([], 2);
  assert.deepEqual([empty.page, empty.pages, empty.from, empty.to], [1, 1, 0, 0]);
});

test("핵심스킬 성숙도: 범위 응시자만, 응시 인원 순, 스킬 3개 이상 레이더 · 미만 막대, 점선 = 같은 분야 전사 평균", () => {
  const sk = (a: number, b: number, c?: number) => (c === undefined ? { S1: a, S2: b } : { S1: a, S2: b, S3: c });
  const rows = [
    m({ field: "Cloud", score: 80, skillRates: sk(80, 60, 40) }), m({ field: "Cloud", score: 70, skillRates: sk(60, 40, 20) }),
    m({ field: "SW", score: 90, skillRates: sk(90, 50) }), m({ field: "SW", score: null }),
  ];
  const company = [...rows, m({ division: "나담당", field: "Cloud", score: 60, skillRates: sk(10, 10, 10) })];
  const list = fieldMaturities(rows, company, fieldOf, fieldOf, FIELD_ORDER);
  assert.deepEqual(list.map((f) => [f.field, f.attended.length, f.shape]), [["Cloud", 2, "radar"], ["SW", 1, "bars"]]);
  const s1 = list[0].axes.find((a) => a.skill === "S1")!;
  assert.equal(s1.value.rate, 70);
  assert.equal(s1.company.rate, 50);
  assert.deepEqual([s1.levels.강점.length, s1.levels.보완.length, s1.levels["집중 보완"].length], [1, 1, 0]);
  const csv = maturityCsv(list);
  assert.deepEqual(csv.header, MATURITY_HEADER);
  assert.equal(csv.rows.length, 3 + 2);
});