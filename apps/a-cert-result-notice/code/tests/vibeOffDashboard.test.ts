// 대시보드 C24 · C25 (결정기록 J73): 2026년은 바이브 대상 분야(WEB · APP · AA · BA)도 일반 산식이다.
// 대시보드 행과 전체 구성원 다운로드 18번 열에 바이브 점수가 없고 본진단 100%로 나오는지, 기준값 안내 줄이 「바이브 미적용」인지 본다.
// 사람은 모두 가상 인물이다
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import { buildYearRows } from "../src/domain/dashboard/memberRows.ts";
import { ALL_MEMBERS_HEADERS, buildAllMembersRows } from "../src/domain/download/allMembersExport.ts";
import { processingThresholdsLabel, processingThresholdsOf, vibeShownInYear } from "../src/domain/dashboard/dashboardThresholds.ts";
import { scoreViewOf } from "../src/domain/fromCandidate.ts";
import type { JudgingSettings } from "../src/domain/caseJudging.ts";

const YEAR = 2026;
const settings: JudgingSettings = { jobChangeEmployeeNos: [], version: null, loaded: true };
const FIELDS = [
  { track: "SW(WEB)", main: "SW(SE)", y25: "SW", d25: "WEB" },
  { track: "SW(APP)", main: "SW(SE)", y25: "SW", d25: "APP" },
  { track: "AA", main: "AA", y25: "AA", d25: "" },
  { track: "SW(BA)", main: "SW(BA)", y25: "SW", d25: "BA" },
];

/** 2026년 처리가 내보낸 모양: 바이브 대상 아님(isVibeTrack false) · 본진단 100% · 바이브 점수 없음 */
const candidate = (i: number, f: (typeof FIELDS)[number]): CandidateRecord => ({
  id: `P-vibe-off-${i}`, name: `가상${i}`, email: `vibe${i}@example.test`, employeeNo: `99070${i}`, rank: "Specialist", dept: "가상 담당 · 가상 팀",
  track: f.track, isVibeTrack: false, examDate: "2026.10.17",
  mainExamRaw: 82, mainExamWeighted: 82, vibeRaw: null, vibeConverted: null, vibeStatus: "해당없음", combinedScore: 82,
  certBonus: 0, rawTotalBeforeCap: 82, finalScore: 82, finalGrade: "Advanced", effectiveGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 8,
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  profile: {
    하위영역명: "가상 담당", 경력경로: "", 리더여부: "N", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: f.main, 주직무신청여부: "YES",
    "25년기술분야": f.y25, "25년세부분야": f.d25, "25년등급": "Basic", "25년점수": "65", 응시분야: f.track,
  },
}) as unknown as CandidateRecord;

test("2026년 바이브 분야 4개(WEB · APP · AA · BA): 대시보드 행과 다운로드 18번 열이 일반 산식(본진단 100%, 바이브 점수 없음)", () => {
  const batch = { id: "2026-1", year: YEAR, round: 1, examDate: "2026.10.17" } as unknown as BatchRound;
  const takers = FIELDS.map((f, i) => ({ candidate: candidate(i + 1, f), batch }));
  const built = buildYearRows({ year: YEAR, takers, notTaken: [], settings, excludedEmployeeNos: [] });
  assert.equal(built.rows.length, FIELDS.length);
  for (const r of built.rows) {
    assert.equal(r.status, "응시", r.stdField);
    assert.equal(r.curScore, 82, `${r.stdField}: 금년 점수 = 본진단 원점수(100%)`);
    assert.equal(r.curGrade, "Advanced", r.stdField);
  }
  const col18 = ALL_MEMBERS_HEADERS.indexOf("본 진단 점수 · 바이브코딩 점수 · 자격증 가점");
  const col19 = ALL_MEMBERS_HEADERS.indexOf("26년 점수 · 26년 등급");
  assert.equal(col18, 17, "18번 열");
  const cells = buildAllMembersRows({ year: YEAR, members: built.rows, settings });
  takers.forEach(({ candidate: c }, i) => {
    const { score } = scoreViewOf(c);
    assert.equal(score.isVibe, false, c.track);
    assert.equal(score.mainWeighted, 82, `${c.track} 본진단 100%`);
    assert.equal(score.vibe, 0, c.track);
    const row = cells.find((r) => r[0] === c.employeeNo);
    assert.ok(row, `가상 ${i + 1}`);
    assert.doesNotMatch(row[col18], /환산|바이브/, `${c.track}: 18번 열에 바이브 점수가 없다`);
    assert.match(row[col18], /^82/, `${c.track}: 18번 열은 본진단 점수로 시작한다`);
    assert.match(row[col19], /82/, c.track);
  });
});

test("기준값 안내 줄: 기준 연도가 바이브 미적용(2026)이면 「2026년 바이브 미적용(본진단 100%)」, 2027은 반영 비율", () => {
  const p = processingThresholdsOf(null);
  assert.equal(vibeShownInYear(2026), false);
  assert.equal(vibeShownInYear(2027), true);
  assert.equal(vibeShownInYear(undefined), true);
  assert.match(processingThresholdsLabel(p, 2026), / · 2026년 바이브 미적용\(본진단 100%\)$/);
  assert.doesNotMatch(processingThresholdsLabel(p, 2026), /본진단 반영 80%/);
  assert.match(processingThresholdsLabel(p, 2027), / · 바이브 대상 분야 본진단 반영 80%$/);
  assert.equal(processingThresholdsLabel(p), processingThresholdsLabel(p, 2027), "연도를 넘기지 않으면 예전 글자 그대로");
});
