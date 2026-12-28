// 기술전문성 최종 반영 점수 (요청서 1-2 점수표 · 멀티스킬 가점, 1-1 C표). 사례는 처리 쪽 시험(backend/test_competency_score.py)과 같은 파일을 읽는다. 값은 모두 가상이다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMPETENCY_SCALE, competencyRow, techWeightPct, type CompetencyLevel, type Grade, type RankGroup } from "../src/domain/certRules.ts";
import { judgeCase, type CaseCode, type JudgingFacts } from "../src/domain/caseJudging.ts";
import { competencyScoreFromTable, competencyScoreOf, type CompetencyScore } from "../src/domain/competencyScore.ts";
import { reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import { noticeValues } from "../src/domain/noticeMail.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

interface Expected {
  caseCode: CaseCode | null; rankGroup: RankGroup; targetGrade: Grade; target25Achieved: boolean;
  reflectedGrade: Grade | null; reflectedYear: number | null;
  score: Omit<CompetencyScore, "reflectedGrade" | "rankGroup"> | null;
}
interface Case { name: string; request?: { final: string }; facts: Partial<JudgingFacts>; expected: Expected }
interface Fixture {
  year: number;
  jobChangeEmployeeNos: string[];
  scale: CompetencyLevel[];
  weightPct: Record<RankGroup, number>;
  scoreTable: Record<RankGroup, { grade: Grade; base: number; multiskill: number | null }[]>;
  defaults: Omit<JudgingFacts, "year">;
  examples: Case[];
  cases: Case[];
}
const data = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/competencyScoreCases.json", import.meta.url)), "utf8")) as Fixture;
const settings = { jobChangeEmployeeNos: data.jobChangeEmployeeNos, version: 1, loaded: true };
const GROUPS: RankGroup[] = ["junior", "professional", "leader"];

const judge = (c: Case) => judgeCase({ ...data.defaults, ...c.facts, year: data.year } as JudgingFacts, settings);

function check(c: Case) {
  const j = judge(c);
  const e = c.expected;
  assert.equal(j.caseCode, e.caseCode, `${c.name}: Case`);
  assert.deepEqual([j.rankGroup, j.targetGrade, j.target25Achieved], [e.rankGroup, e.targetGrade, e.target25Achieved], `${c.name}: 직급 · Target`);
  assert.deepEqual([j.reflectedGrade, j.reflectedYear], [e.reflectedGrade, e.reflectedYear], `${c.name}: 반영 등급`);
  const score = competencyScoreOf(j);
  assert.deepEqual(score, e.score && { reflectedGrade: e.reflectedGrade, rankGroup: e.rankGroup, ...e.score }, `${c.name}: 점수`);
  return score;
}

test("공통 사례: 점수표 · 척도 · 가중치가 요청서 1-2 A표와 같다", () => {
  assert.deepEqual(COMPETENCY_SCALE, data.scale);
  for (const group of GROUPS) {
    assert.deepEqual(
      competencyRow(group).map((r) => ({ grade: r.grade, base: r.points, multiskill: r.multiskill?.points ?? null })),
      data.scoreTable[group], group);
    for (const r of competencyRow(group)) {
      assert.equal(r.level, data.scale[r.points - 1]);
      if (r.multiskill) assert.equal(r.multiskill.level, data.scale[r.multiskill.points - 1]);
    }
    assert.equal(techWeightPct(group), data.weightPct[group], group);
  }
});

test("공통 사례: 요청서 1-2 C 예시 5건의 최종 반영 점수가 표와 같다", () => {
  assert.equal(data.examples.length, 5);
  for (const c of data.examples) {
    const score = check(c);
    assert.ok(score && c.request);
    assert.equal(`${score.points}점 (${score.level})`, c.request.final, c.name);
  }
});

test("공통 사례: Case별(A · B1-1 · B1-2 · B2 · E · D2 · C · D1 · 판정 보류) 반영 점수", () => {
  for (const c of data.cases) check(c);
  const codes = new Set(data.cases.map((c) => c.expected.caseCode));
  for (const code of ["A", "B1-1", "B1-2", "B2", "E", "D2", "C", "D1", null]) assert.ok(codes.has(code as CaseCode | null), `${code} 사례가 있다`);
});

test("멀티스킬 +1은 B1-1만: 다른 Case는 multiskillEligible이 있어도 더하지 않고, Target 미달 등급은 점수표대로 가점이 없다", () => {
  const a = judge(data.cases[0]);
  assert.equal(competencyScoreOf({ ...a, multiskillEligible: true })?.bonusPoints, 0);
  assert.equal(competencyScoreFromTable("Basic", "professional", true).points, 2, "Professional Basic은 Target 미달 → 가점 없음");
  assert.equal(competencyScoreFromTable("Basic", "professional", true).multiskill, false);
  assert.equal(competencyScoreFromTable("무등급", "junior", true).points, 2);
  assert.deepEqual(competencyScoreFromTable("Advanced", "junior", true), {
    reflectedGrade: "Advanced", rankGroup: "junior", basePoints: 4, baseLevel: "우수", multiskill: true, bonusPoints: 1, capped: false, points: 5, level: "탁월", weightPct: 16,
  });
});

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const profile = (over: Record<string, string> = {}) => ({
  경력경로: "", 리더여부: "", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "DS", 주직무신청여부: "NO",
  "25년기술분야": "DS", "25년세부분야": "", "25년등급": "Advanced", 응시분야: "ERP-FI", ...over,
});
const candidate = (over: Partial<CandidateRecord> = {}) => ({
  name: "가", rank: "Professional", track: "ERP", mainExamRaw: 78, vibeConverted: 0, finalGrade: "Advanced",
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  employeeNo: "", profile: profile(), ...over,
}) as unknown as CandidateRecord;
const model = (over: Partial<CandidateRecord> = {}) => buildReportModel(reportInputFromCandidate(candidate(over), batch, settings));

test("결과지 모델: B1-1(Professional · 25년 Advanced + 타 분야 Advanced)은 기본 3점(양호) +1 → 최종 4점(우수)을 쓰고, 안내 메일도 최종 점수를 쓴다", () => {
  const m = model();
  assert.equal(m.judgment?.caseCode, "B1-1");
  assert.deepEqual(m.competency, { level: "우수", points: 4 });
  assert.deepEqual([m.competencyScore?.basePoints, m.competencyScore?.baseLevel, m.competencyScore?.bonusPoints], [3, "양호", 1]);
  assert.deepEqual(m.competencyScore, competencyScoreOf(m.judgment!), "결과지와 다운로드가 같은 함수 값");
  assert.ok(noticeValues(m)[4].startsWith("4점 (우수)"));
  assert.deepEqual(m.competencyRow.find((r) => r.grade === "Advanced"), { grade: "Advanced", level: "양호", points: 3, multiskill: { level: "우수", points: 4 } });
});

test("결과지 모델: 타 분야 Basic(요청서 1-2 C 예시 1)은 J113부터 B1-2 · 가점 없이 3점(양호), 반올림해 Advanced가 되면(74.5 → 75) B1-1", () => {
  const basic = model({ finalGrade: "Basic", mainExamRaw: 65 });
  assert.equal(basic.judgment?.caseCode, "B1-2");
  assert.deepEqual(basic.competency, { level: "양호", points: 3 });
  assert.deepEqual([basic.competencyScore?.multiskill, basic.competencyScore?.bonusPoints], [false, 0]);
  assert.ok(noticeValues(basic)[4].startsWith("3점 (양호)"));
  const rounded = model({ finalGrade: "Advanced", mainExamRaw: 74.5 });
  assert.equal(rounded.judgment?.caseCode, "B1-1");
  assert.deepEqual(rounded.competency, { level: "우수", points: 4 });
});

test("결과지 모델: C · 판정 보류는 competencyScore가 null(미반영), 판정이 없는 예전 자료는 점수표(가점 없음)", () => {
  const c = model({ profile: profile({ "26년평가대상자": "N" }) });
  assert.equal(c.judgment?.caseCode, "C");
  assert.equal(c.competencyScore, null);
  assert.equal(c.competencyHatched, true);
  const held = model({ profile: profile({ 주직무신청여부: "" }) });
  assert.equal(held.judgment?.status, "held");
  assert.equal(held.competencyScore, null);
  const old = model({ profile: { 리더여부: "N" } as Record<string, string>, finalGrade: "Advanced", mainExamRaw: 80 });
  assert.equal(old.judgment, null);
  assert.deepEqual([old.competencyScore?.points, old.competencyScore?.multiskill], [3, false]);
  assert.deepEqual(old.competency, { level: "양호", points: 3 });
});

test("가중치: 경력경로 Manager 리더는 10%(일반 16%), 리더여부 열이 N이어도 · 직급이 Specialist여도 리더 점수표를 쓴다", () => {
  const leader = model({ rank: "Specialist", profile: profile({ 경력경로: "Manager", 리더여부: "N" }) });
  assert.equal(leader.judgment?.leaderSource, "경력경로");
  assert.deepEqual([leader.group, leader.weightPct, leader.otherWeightPct, leader.competencyScore?.weightPct], ["leader", 10, 16, 10]);
  assert.deepEqual([leader.target, leader.competencyScore?.basePoints, leader.competencyScore?.points], ["Advanced", 3, 4]);
  const pro = model();
  assert.deepEqual([pro.group, pro.weightPct, pro.otherWeightPct, pro.competencyScore?.weightPct], ["professional", 16, 10, 16]);
  const junior = model({ rank: "Specialist", profile: profile({ 경력경로: "Engineer", 리더여부: "Y" }) });
  assert.equal(junior.judgment?.isLeader, false, "경력경로 열이 있으면 리더여부 열보다 먼저 본다");
  assert.deepEqual([junior.group, junior.weightPct, junior.otherWeightPct], ["junior", 16, 10]);
  assert.deepEqual([junior.competencyScore?.basePoints, junior.competencyScore?.points], [4, 5]);
});
