// 전체 구성원 결과 다운로드 파일 (v2 요청서 Ⅳ, 1-1 시트 C 표). 이름 · 사번 · 이메일은 가짜 값만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_MEMBERS_HEADERS, ALL_MEMBERS_SHEET, COMPANY_UNIT, allMembersFileName, allMembersXlsx, buildAllMembersRows, downloadUnitOf, joinParts, judgmentForExport, memberCells,
  narrowsUnit, sortMembersForExport, unitMembers, unitName, unitScopeLabel, type ExportMember,
} from "../src/domain/download/allMembersExport.ts";
import { competencyScoreOf } from "../src/domain/competencyScore.ts";
import type { MemberRow } from "../src/domain/dashboard/contract.ts";
import { CASE_CODES, HELD_LABEL, PMDS_LABEL, type CaseJudgment, type JudgingSettings } from "../src/domain/caseJudging.ts";
import { judgmentOfCandidate, judgmentOfNotTaken, scoreViewOf } from "../src/domain/fromCandidate.ts";
import { parseNotTaken, type NotTakenPerson } from "../src/domain/notTaken.ts";
import { techWeightPct } from "../src/domain/certRules.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const YEAR = 2026;
const batch = { year: YEAR, round: 1, examDate: "2026.10.17" } as BatchRound;
const settings: JudgingSettings = { jobChangeEmployeeNos: ["990005"], version: 3, loaded: true };
const noExceptions: JudgingSettings = { jobChangeEmployeeNos: [], version: null, loaded: true };

const profile = (over: Record<string, string> = {}) => ({
  경력경로: "", 리더여부: "N", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "AA", 주직무신청여부: "YES",
  "25년기술분야": "AA", "25년세부분야": "", "25년등급": "Advanced", "25년점수": "72.53", 응시분야: "AA", ...over,
});
const candidate = (employeeNo: string, over: Partial<CandidateRecord> = {}, prof: Record<string, string> = profile()) => ({
  name: "가", rank: "Specialist", track: "DE (데이터 엔지니어)", mainExamRaw: 50, vibeConverted: 0, vibeRaw: null, isVibeTrack: false, finalGrade: "무등급",
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [],
  skills: [{ title: "설계", earned: 3, max: 4 }, { title: "구현", earned: 1, max: 3 }],
  employeeNo, profile: prof, ...over,
}) as unknown as CandidateRecord;

const base = (over: Partial<ExportMember>): ExportMember => ({
  empNo: "", name: "가", email: "x@example.com", dept: "시험부서", division: "시험담당", team: "시험팀", rank: "Specialist", rankTier: "Specialist",
  isLeader: false, noticeField: "AA", stdField: "AA", fieldAssumed: false, noticeAssumed: false, orgAssumed: false, status: "응시", notTakenKind: null,
  targetGrade: "Basic", targetMet: null, ...over,
});
const taker = (c: CandidateRecord, over: Partial<ExportMember> = {}): ExportMember =>
  base({ empNo: c.employeeNo ?? "", email: `${c.employeeNo}@example.com`, source: { kind: "taker", candidate: c, batch }, ...over });
const notTaken = (p: NotTakenPerson, over: Partial<ExportMember> = {}): ExportMember =>
  base({ empNo: p.employeeNo ?? "", email: p.email, status: "미응시", notTakenKind: p.reason === "NO_RESULT" ? "결과 없음" : "미신청", source: { kind: "notTaken", person: p }, ...over });

const { people } = parseNotTaken([
  { email: "d2@example.com", name: "다", dept: "", rank: "Specialist", track: "", leader: "N", reason: "NO_RESULT", employeeNo: "990007", profile: profile() },
  { email: "d1@example.com", name: "라", dept: "", rank: "Jr.Specialist", track: "", leader: "N", reason: "NOT_APPLIED", employeeNo: "990008", profile: profile({ "26년평가대상자": "N" }) },
]);

/** Case 8종 + 판정 보류 + 판정 재료 없음 (요청서 1-1 시트 C 표 순서) */
const members: ExportMember[] = [
  taker(candidate("990001")),
  taker(candidate("990002", { finalGrade: "Advanced", mainExamRaw: 78 } as Partial<CandidateRecord>, profile({ 주직무신청여부: "NO", 응시분야: "DE" }))),
  taker(candidate("990003", {}, profile({ 주직무신청여부: "NO", 응시분야: "DE" }))),
  taker(candidate("990004", {}, profile({ 주직무신청여부: "NO", "25년등급": "무등급" }))),
  taker(candidate("990005", { finalGrade: "Advanced", mainExamRaw: 78 } as Partial<CandidateRecord>, profile({ 주직무신청여부: "NO", 응시분야: "DE" }))),
  taker(candidate("990006", {}, profile({ "26년평가대상자": "N" }))),
  notTaken(people[0]),
  notTaken(people[1], { rank: "Jr.Specialist", rankTier: "Jr.Specialist" }),
  taker(candidate("990009", {}, profile({ 주직무신청여부: "" }))),
  taker(candidate("990010", {}, { 리더여부: "N" })),
];
const EXPECTED_CASES = [...CASE_CODES, HELD_LABEL, ""];
const col = (name: string) => {
  const i = ALL_MEMBERS_HEADERS.indexOf(name);
  assert.ok(i >= 0, name);
  return i;
};

test("열 이름 33개: v2 요청서 Ⅳ-2 B196~B228 순서 · 이름 그대로, 30번은 「역량평가(PMDS) 반영 여부」", () => {
  assert.deepEqual(ALL_MEMBERS_HEADERS, [
    "사번", "성명", "이메일", "소속", "담당 · 팀", "직급(변환)", "직급 구분", "리더 여부",
    "6.26년 평가 대상자", "7.26년 기술인증제 평가 대상자", "주 기술분야", "25년 기술분야 · 25년 등급",
    "회차", "26년 응시 여부 · 응시 상태", "26년 응시 분야 · 주 직무 신청여부", "기술분야 층위",
    "25년 점수 (직전 연도)", "본 진단 점수 · 바이브코딩 점수 · 자격증 가점", "26년 점수 · 26년 등급",
    "최종 점수 · 26년 최종 등급", "최종 결정 기준", "Case", "역량평가 반영 등급",
    "기본 척도 · 점수", "멀티스킬 구분", "멀티스킬 분야 · 등급", "멀티스킬 가점",
    "최종 반영 척도 · 점수", "기술전문성 가중치", "역량평가(PMDS) 반영 여부", "결과지 발송 여부 · 표시 유형",
    "직급 Target · Target 판정", "비고",
  ]);
  assert.equal(ALL_MEMBERS_HEADERS.length, 33);
  assert.equal(ALL_MEMBERS_HEADERS[29], PMDS_LABEL);
  assert.equal(ALL_MEMBERS_SHEET, "역량평가반영");
});

test("1인 1행 · 33칸, 최종 점수 높은 순(여기는 모두 점수 없음 → 이름 · 사번 순 = 입력 순서). Case 8종(A ~ D1)과 판정 보류 · 판정 재료 없음이 모두 나온다", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  assert.equal(rows.length, members.length);
  for (const r of rows) assert.equal(r.length, 33);
  assert.deepEqual(rows.map((r) => r[0]), members.map((m) => m.empNo));
  assert.deepEqual(rows.map((r) => r[col("Case")]), EXPECTED_CASES);
  assert.ok(rows.every((r) => r[col("회차")] === "2026년"));
});

test("Case · 반영 등급 · 역량평가(PMDS) 반영 여부 · 결과지 발송은 결과지와 같은 판정 함수의 값이다", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  members.forEach((m, i) => {
    const j = m.source?.kind === "taker" ? judgmentOfCandidate(m.source.candidate, YEAR, settings) : m.source?.kind === "notTaken" ? judgmentOfNotTaken(m.source.person, YEAR, settings) : null;
    assert.deepEqual(judgmentForExport(m, YEAR, settings), j, `${i}`);
    const decided = j?.status === "decided";
    assert.equal(rows[i][col("Case")], j ? (decided ? j.caseCode : HELD_LABEL) : "");
    assert.equal(rows[i][col(PMDS_LABEL)], decided ? j!.pmds : "");
    if (decided && j!.reflectedGrade) assert.ok(rows[i][col("역량평가 반영 등급")].startsWith(j!.reflectedGrade), `${i}`);
  });
  const byCase = Object.fromEntries(rows.map((r) => [r[col("Case")], r]));
  assert.deepEqual(CASE_CODES.map((c) => byCase[c][col(PMDS_LABEL)]), ["O", "O", "O", "O", "O", "X", "O", "X"]);
  assert.equal(byCase.A[col("역량평가 반영 등급")], "Advanced (25년)");
  assert.equal(byCase.E[col("역량평가 반영 등급")], "Advanced (26년)");
  assert.equal(byCase.D2[col("역량평가 반영 등급")], "Advanced (25년)");
  assert.equal(byCase.C[col("역량평가 반영 등급")], "", "C는 역량평가 미반영이라 반영 등급이 없다");
  assert.equal(byCase.D1[col("역량평가 반영 등급")], "");
  // 결과지: D1 · D2는 만들지 않고 이 파일에만 들어간다 (1-1 시트 M36 · M37)
  assert.equal(byCase.D1[col("결과지 발송 여부 · 표시 유형")], "미발송");
  assert.equal(byCase.D2[col("결과지 발송 여부 · 표시 유형")], "미발송");
  assert.equal(byCase.A[col("결과지 발송 여부 · 표시 유형")], "발송 · 기본");
  assert.equal(byCase.E[col("결과지 발송 여부 · 표시 유형")], "발송 · 기본");
  assert.equal(byCase["B1-1"][col("결과지 발송 여부 · 표시 유형")], "발송 · 멀티스킬 +1");
  assert.equal(byCase["B1-2"][col("결과지 발송 여부 · 표시 유형")], "발송 · 멀티스킬 미취득");
  assert.equal(byCase.B2[col("결과지 발송 여부 · 표시 유형")], "발송 · 타분야 불인정");
  assert.equal(byCase.C[col("결과지 발송 여부 · 표시 유형")], "발송 · 음영");
  assert.equal(rows[9][col("결과지 발송 여부 · 표시 유형")], "", "판정 재료가 없으면 공란");
});

test("멀티스킬: 구분은 B 계열만 취득 · 미취득 · 불인정, 분야 · 등급은 B1-1 · B1-2만, 가점은 B1-1만 +1", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  const byCase = Object.fromEntries(rows.map((r) => [r[col("Case")], r]));
  assert.deepEqual(CASE_CODES.map((c) => byCase[c][col("멀티스킬 구분")]), ["해당 없음", "취득", "미취득", "불인정", "해당 없음", "해당 없음", "해당 없음", "해당 없음"]);
  assert.equal(byCase["B1-1"][col("멀티스킬 분야 · 등급")], "DE · Advanced");
  assert.equal(byCase["B1-2"][col("멀티스킬 분야 · 등급")], "DE · 무등급");
  for (const c of ["A", "B2", "E", "C", "D2", "D1"]) assert.equal(byCase[c][col("멀티스킬 분야 · 등급")], "", c);
  assert.deepEqual(CASE_CODES.map((c) => byCase[c][col("멀티스킬 가점")]), ["", "+1", "0", "0", "", "", "", ""]);
  assert.equal(rows[8][col("멀티스킬 구분")], "", "판정 보류는 공란");
});

test("내려받는 시점의 판정 설정으로 다시 판정한다: 직무변경 예외를 넣으면 같은 사람이 E가 된다", () => {
  const e = members[4];
  const stale = { ...e, judgment: { caseCode: "A" } as CaseJudgment };
  assert.equal(memberCells(stale, YEAR, { settings })[col("Case")], "E");
  assert.equal(memberCells(stale, YEAR, { settings: noExceptions })[col("Case")], "B1-1");
  // 원천이 없는 행은 행에 실린 판정을 쓴다
  const judged = judgmentOfCandidate(e.source!.kind === "taker" ? e.source.candidate : (null as never), YEAR, settings);
  assert.equal(memberCells({ ...e, source: undefined, judgment: judged }, YEAR, { settings: noExceptions })[col("Case")], "E");
});

test("인사 열 · 공통 열: 응시 상태 · 직급 구분 · 리더 · 기술분야 층위 · 평가 대상자", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  assert.equal(rows[0][col("26년 응시 여부 · 응시 상태")], "Y · 응시");
  assert.equal(rows[6][col("26년 응시 여부 · 응시 상태")], "N · 미응시", "신청 후 결과 없음도 미응시 하나로 (D195 · E219)");
  assert.equal(rows[7][col("26년 응시 여부 · 응시 상태")], "N · 미응시", "미신청도 미응시 하나로");
  assert.ok(rows.every((r) => !/미신청|결과 없음/u.test(r.join("\t"))), "세부 사유는 다른 열 · 비고에도 싣지 않는다");
  assert.equal(rows[7][col("직급 구분")], "Jr.Specialist");
  assert.equal(rows[0][col("직급 구분")], "Specialist");
  assert.equal(rows[0][col("리더 여부")], "X");
  assert.equal(rows[0][col("6.26년 평가 대상자")], "Y");
  assert.equal(rows[5][col("6.26년 평가 대상자")], "N");
  assert.equal(rows[0][col("기술분야 층위")], "AA · AA");
  assert.equal(rows[0][col("담당 · 팀")], "시험담당 · 시험팀");
  assert.equal(rows[0][col("26년 응시 분야 · 주 직무 신청여부")], "AA · YES");
  assert.equal(rows[0][col("25년 기술분야 · 25년 등급")], "AA · Advanced");
  // 경력경로 Manager → 리더(O) · Professional (요청서 D189), 인사 「리더여부」가 N이어도
  const leader = taker(candidate("990011", { rank: "Specialist" } as Partial<CandidateRecord>, profile({ 경력경로: "Manager" })));
  const cells = memberCells(leader, YEAR, { settings });
  assert.equal(cells[col("리더 여부")], "O");
  assert.equal(cells[col("직급 구분")], "Professional");
  assert.equal(cells[col("직급 Target · Target 판정")].split(" · ")[0], "Advanced");
  // 사번이 행에 없으면 원천의 사번
  assert.equal(memberCells({ ...members[0], empNo: "" }, YEAR, { settings })[0], "990001");
});

const PARTS = "본 진단 점수 · 바이브코딩 점수 · 자격증 가점";
const RESULT26 = "26년 점수 · 26년 등급";
const FINAL = "최종 점수 · 26년 최종 등급";
const BASIS = "최종 결정 기준";
const PREV = "25년 점수 (직전 연도)";

test("18 · 19번 점수 열은 결과지와 같은 표시 함수(scoreViewOf), 미응시자는 공란. 바이브 대상은 본 진단 · 바이브 원점수와 환산점수를 나눠 적는다", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  const c = members[0].source!.kind === "taker" ? members[0].source.candidate : (null as never);
  const view = scoreViewOf(c);
  assert.equal(rows[0][col(PARTS)], joinParts([view.shown.mainWeighted, "", view.shown.certBonus]));
  assert.ok(rows[0][col(PARTS)].includes(" · - · "));
  assert.equal(rows[0][col(RESULT26)], joinParts([view.shown.finalScore, view.score.grade]));
  for (const i of [6, 7]) {
    assert.equal(rows[i][col(PARTS)], "");
    assert.equal(rows[i][col(RESULT26)], "", "26년 미응시는 공란");
  }
  const vibe = taker(candidate("990012", { track: "AA (애플리케이션 아키텍트)", isVibeTrack: true, vibeConverted: 16, mainExamRaw: 80 } as Partial<CandidateRecord>));
  const cells = memberCells(vibe, YEAR, { settings });
  assert.equal(cells[col(PARTS)], "80 (환산 64) · - (환산 16) · 0");
  assert.equal(cells[col(RESULT26)].split(" · ")[0], "80");
  assert.ok(ALL_MEMBERS_HEADERS.every((h) => !/직전 회차|핵심스킬/u.test(h)), "v1의 직전 회차 · 핵심스킬별 정답률 열은 뺐다");
});

test("20 · 21번 최종 점수 · 등급 · 결정 기준은 공통 행(resultScore · resultGrade · resultBasisLabel) 값을 그대로 싣고(따로 계산하지 않음), 없으면 공란", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  assert.ok(rows.every((r) => r[col(FINAL)] === "" && r[col(BASIS)] === ""));
  const cells = memberCells({ ...members[0], resultScore: 72.53, resultGrade: "Advanced", resultBasis: "previous" }, YEAR, { settings });
  assert.equal(cells[col(FINAL)], "72.5 · Advanced");
  assert.equal(cells[col(BASIS)], "25년 결과");
  const gradeOnly = memberCells({ ...members[6], resultScore: null, resultGrade: "Advanced", resultBasis: "previousOnly" }, YEAR, { settings });
  assert.equal(gradeOnly[col(FINAL)], "- · Advanced", "25년 점수가 없으면 점수 자리는 「-」, 등급만 (M9)");
  assert.equal(gradeOnly[col(BASIS)], "25년 결과(26년 미응시)");
});

test("Target 판정: 응시자는 Target · 양호/보완 필요(최종 등급이 있으면 최종 등급 기준), 미응시자는 판정 자리가 「-」", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  assert.equal(rows[0][col("직급 Target · Target 판정")], "Basic · 보완 필요");
  assert.equal(rows[1][col("직급 Target · Target 판정")], "Basic · 양호");
  assert.equal(rows[6][col("직급 Target · Target 판정")], "Basic · -");
  const lifted = memberCells({ ...members[0], resultScore: 72.53, resultGrade: "Advanced", resultBasis: "previous" }, YEAR, { settings });
  assert.equal(lifted[col("직급 Target · Target 판정")], "Basic · 양호", "M16: 최종 등급(M10) ≥ Target");
  const notTakenFinal = memberCells({ ...members[6], resultScore: null, resultGrade: "Advanced", resultBasis: "previousOnly" }, YEAR, { settings });
  assert.equal(notTakenFinal[col("직급 Target · Target 판정")], "Basic · -", "금년 미응시자는 판정 제외");
  const current = memberCells({ ...members[0], resultScore: 50, resultGrade: "무등급", resultBasis: "current" }, YEAR, { settings });
  assert.equal(current[col(BASIS)], "26년 결과");
});

test("제외자 · 다른 분야 응시자도 한 줄씩 싣고 비고에 까닭을 적는다. 다른 분야 응시자(J77 exclude)는 응시자 행이라 응시 · Target 판정이 점수 칸과 맞는다", () => {
  const excluded = memberCells({ ...members[6], excludedReason: "notEvaluated" }, YEAR, { settings });
  assert.equal(excluded.length, ALL_MEMBERS_HEADERS.length);
  assert.match(excluded[col("비고")], /대시보드 집계 제외: 평가 대상 아님/u);
  const offField = { batchKey: "2026-1-DE", noticeField: "DE", stdField: "DE", score: 70, grade: "Basic" } as const;
  const off = memberCells({ ...members[0], offField, excludedReason: "offField", resultScore: 72.53, resultGrade: "Advanced", resultBasis: "previous", targetMet: true }, YEAR, { settings });
  assert.equal(off[col("26년 응시 여부 · 응시 상태")], "Y · 응시", "26년 점수 칸과 엇갈리지 않는다");
  assert.notEqual(off[col("26년 점수 · 26년 등급")], "");
  assert.equal(off[col("직급 Target · Target 판정")], "Basic · 양호", "최종 등급(M10)으로 판정");
  assert.match(off[col("비고")], /대시보드 집계 제외: 다른 분야 응시 제외\(응시 분야 DE\)/u);
  assert.doesNotMatch(off[col("비고")], /미응시로 집계/u);
  // 되돌리기(asNotTaken): 다른 분야 응시자가 대상자 행의 「미응시」면 예전 비고 그대로
  const asNotTaken = memberCells({ ...members[0], status: "미응시", notTakenKind: "미신청", offField }, YEAR, { settings });
  assert.equal(asNotTaken[col("26년 응시 여부 · 응시 상태")], "N · 미응시");
  assert.equal(asNotTaken[col("직급 Target · Target 판정")], "Basic · -");
  assert.match(asNotTaken[col("비고")], /다른 분야 응시\(DE\): 본인 기술분야 미응시로 집계/u);
  assert.doesNotMatch(asNotTaken[col("비고")], /대시보드 집계 제외/u);
});

test("24 · 27 · 28 · 29번은 결과지와 같은 1-2 점수 함수(competencyScoreOf) 값. 역량평가 미반영(C · D1) · 판정 보류 · 판정 재료 없음은 공란", () => {
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  members.forEach((m, i) => {
    const j = judgmentForExport(m, YEAR, settings);
    const cs = j ? competencyScoreOf(j) : null;
    assert.equal(rows[i][col("기본 척도 · 점수")], cs ? `${cs.baseLevel} · ${cs.basePoints}` : "", `${i}`);
    assert.equal(rows[i][col("최종 반영 척도 · 점수")], cs ? `${cs.level} · ${cs.points}` : "", `${i}`);
    assert.equal(rows[i][col("기술전문성 가중치")], cs ? `${cs.weightPct}%` : "", `${i}`);
  });
  const byCase = Object.fromEntries(rows.map((r) => [r[col("Case")], r]));
  for (const c of ["A", "B1-1", "B1-2", "B2", "E", "D2"]) assert.notEqual(byCase[c][col("최종 반영 척도 · 점수")], "", c);
  for (const c of ["C", "D1"]) {
    assert.equal(byCase[c][col("기본 척도 · 점수")], "", c);
    assert.equal(byCase[c][col("최종 반영 척도 · 점수")], "", c);
    assert.equal(byCase[c][col("기술전문성 가중치")], "", c);
  }
  assert.equal(byCase.A[col("기본 척도 · 점수")], "우수 · 4", "Specialist · 25년 Advanced 반영");
  assert.equal(byCase.A[col("기술전문성 가중치")], `${techWeightPct("junior")}%`);
  assert.equal(byCase["B1-1"][col("최종 반영 척도 · 점수")], "탁월 · 5", "점수표 4점 + 멀티스킬 1");
  assert.equal(rows[8][col("최종 반영 척도 · 점수")], "", "판정 보류");
  assert.equal(rows[9][col("최종 반영 척도 · 점수")], "", "판정 재료 없음");
});

test("멀티스킬 +1이 최대 5점에 걸리면 가점 +1 · 최종 5점 그대로 · 비고에 표시", () => {
  const expert = taker(candidate("990012", { finalGrade: "Advanced", mainExamRaw: 78 } as Partial<CandidateRecord>, profile({ 주직무신청여부: "NO", 응시분야: "DE", "25년등급": "Expert" })));
  const cells = memberCells(expert, YEAR, { settings: noExceptions });
  assert.equal(cells[col("Case")], "B1-1");
  assert.equal(cells[col("멀티스킬 가점")], "+1");
  assert.equal(cells[col("기본 척도 · 점수")], "탁월 · 5");
  assert.equal(cells[col("최종 반영 척도 · 점수")], "탁월 · 5");
  assert.match(cells[col("비고")], /최대 5점/);
});

test("25년 점수(17번): 적재된 직전 연도가 있으면 사번 → 이메일 순으로 찾고 없거나 미응시면 공란, 적재가 없으면 인사기본사항 25년 점수", () => {
  const prevRow = (empNo: string, email: string, grade: "Basic" | "Advanced" | null, finalScore: number | null) =>
    ({ year: YEAR - 1, empNo, email, status: grade ? "응시" : "미응시", grade, finalScore }) as unknown as MemberRow;
  const prevYearRows = [
    prevRow("990001", "", "Advanced", 81.27),
    prevRow("", " D2@Example.com", "Basic", 65),
    prevRow("990003", "", null, null),
    prevRow("880004", "990004@example.com", "Advanced", 90),
  ];
  const withPrev = buildAllMembersRows({ year: YEAR, members, settings, prevYearRows });
  assert.equal(withPrev[0][col(PREV)], "81.2");
  assert.equal(withPrev[6][col(PREV)], "65", "사번으로 못 찾으면 이메일");
  assert.equal(withPrev[3][col(PREV)], "", "양쪽 사번이 다르면 이메일이 같아도 다른 사람");
  assert.equal(withPrev[1][col(PREV)], "");
  assert.equal(withPrev[2][col(PREV)], "", "직전 연도 미응시는 공란");
  const fallback = buildAllMembersRows({ year: YEAR, members, settings, prevYearRows: null });
  assert.equal(fallback[0][col(PREV)], "72.5", "2025년 = 인사기본사항 25년 점수 (Ⅲ-4 S7)");
  assert.equal(fallback[0][col("25년 기술분야 · 25년 등급")], "AA · Advanced", "25년 등급은 12번 열");
  assert.equal(fallback[9][col(PREV)], "", "인사 열이 없으면 공란");
  assert.ok(fallback.every((r) => !/직전 회차/u.test(r[col("비고")])));
});

test("해당 없는 값은 공란, 엑셀 오류 글자(#N/A)는 비우고, 임시 배정 · 판정 보류 · 판정 재료 없음은 비고에 적는다", () => {
  const cells = memberCells({ ...members[0], dept: "#N/A", orgAssumed: true, fieldAssumed: true, noticeAssumed: false }, YEAR, { settings });
  assert.equal(cells[col("소속")], "");
  assert.match(cells[col("비고")], /담당 · 팀 임시 배정 \(Ⅵ-4\)/);
  assert.match(cells[col("비고")], /기술분야\(27개\) 임시 배정 \(Ⅵ-2\)/);
  const both = memberCells({ ...members[0], fieldAssumed: true, noticeAssumed: true }, YEAR, { settings })[col("비고")];
  assert.match(both, /기술분야\(16개 · 27개\) 임시 배정 \(Ⅵ-2\)/);
  assert.doesNotMatch(both, /기술분야\(27개\)/, "16개까지 임시면 한 번만 적는다");
  const rows = buildAllMembersRows({ year: YEAR, members, settings });
  assert.match(rows[8][col("비고")], new RegExp(`${HELD_LABEL}: 주 직무 신청여부가 비어 있습니다`));
  assert.match(rows[9][col("비고")], /판정 재료 없음/);
  for (const name of ["Case", "역량평가 반영 등급", PMDS_LABEL, "멀티스킬 구분"]) assert.equal(rows[9][col(name)], "", name);
  assert.equal(joinParts(["", null, " "]), "");
  assert.equal(joinParts(["a", "", "c"]), "a · - · c");
});

test("파일 이름 · 형식: 기술인증제_역량평가반영_YYYYMMDD.xlsx, 현재 범위는 뒤에 표시, .xlsx(zip) 바이트", () => {
  assert.equal(allMembersFileName(new Date(2026, 10, 9, 23, 59)), "기술인증제_역량평가반영_20261109.xlsx");
  assert.equal(allMembersFileName(new Date(2027, 0, 2), true), "기술인증제_역량평가반영_20270102_현재범위.xlsx");
  assert.equal(allMembersFileName(new Date(2026, 10, 9), false, COMPANY_UNIT), "기술인증제_역량평가반영_20261109.xlsx", "전사 파일 이름은 예전 그대로");
  const bytes = allMembersXlsx({ year: YEAR, members, settings });
  assert.deepEqual([...bytes.slice(0, 2)], [0x50, 0x4b]);
  assert.ok(bytes.length > 1000);
});

test("J89 파일 이름: 담당 · 팀은 단위 이름을 넣고(파일에 못 쓰는 글자 · 빈칸은 _), 「현재 범위만」은 뒤에 _현재범위", () => {
  const day = new Date(2026, 10, 10);
  assert.equal(allMembersFileName(day, false, { kind: "division", division: "가상 담당" }), "기술인증제_역량평가반영_담당_가상_담당_20261110.xlsx");
  assert.equal(allMembersFileName(day, true, { kind: "division", division: "가상담당" }), "기술인증제_역량평가반영_담당_가상담당_20261110_현재범위.xlsx");
  assert.equal(allMembersFileName(day, false, { kind: "team", division: "가상담당", team: "가상/팀" }), "기술인증제_역량평가반영_팀_가상_팀_20261110.xlsx");
});

/** 점수 정렬용 최소 행 (가짜 이름 · 사번) */
const scored = (empNo: string, resultScore: number | null | undefined, over: Partial<ExportMember> = {}): ExportMember =>
  base({ empNo, email: `${empNo}@example.com`, resultScore, ...over });

test("J89 정렬: 전사 · 담당 · 팀 파일 모두 최종 점수(20번 열 · 대시보드 「최종점수」) 높은 순, 점수 없는 사람은 뒤, 같은 점수는 이름 → 사번", () => {
  const input = [
    scored("990101", null, { name: "나", status: "미응시", notTakenKind: "미신청" }),
    scored("990102", 72.5, { name: "다" }),
    scored("990103", 88, { name: "라" }),
    scored("990104", undefined, { name: "가", status: "미응시", notTakenKind: "결과 없음" }),
    scored("990105", 72.5, { name: "가" }),
    scored("990106", Number.NaN, { name: "마" }),
    scored("990107", 0, { name: "바" }),
  ];
  const order = ["990103", "990105", "990102", "990107", "990104", "990101", "990106"];
  assert.deepEqual(sortMembersForExport(input).map((m) => m.empNo), order);
  assert.deepEqual(input.map((m) => m.empNo).slice(0, 2), ["990101", "990102"], "입력 배열은 그대로 둔다");
  const rows = buildAllMembersRows({ year: YEAR, members: input, settings: noExceptions });
  assert.deepEqual(rows.map((r) => r[0]), order, "파일 행도 같은 순서");
  for (const unit of [COMPANY_UNIT, { kind: "division", division: "시험담당" } as const, { kind: "team", division: "시험담당", team: "시험팀" } as const]) {
    assert.deepEqual(buildAllMembersRows({ year: YEAR, members: unitMembers(input, unit), settings: noExceptions }).map((r) => r[0]), order, unit.kind);
  }
});

test("J89 단위: 담당(하위영역명) · 팀(부서)으로만 거른 전 구성원 — 응시자 · 미응시자 · 집계 제외자 모두, 기술분야는 보지 않는다", () => {
  const people = [
    scored("990201", 90, { division: "가담당", team: "가팀", noticeField: "AA" }),
    scored("990202", null, { division: "가담당", team: "가팀", status: "미응시", notTakenKind: "미신청", noticeField: "DE" }),
    scored("990203", 70, { division: "가담당", team: "나팀", excludedReason: "notEvaluated" as ExportMember["excludedReason"] }),
    scored("990204", 80, { division: "나담당", team: "가팀" }),
    scored("990205", 60, { division: "나담당", team: "다팀" }),
  ];
  const emp = (xs: readonly ExportMember[]) => xs.map((m) => m.empNo);
  assert.deepEqual(emp(unitMembers(people, COMPANY_UNIT)), emp(people));
  assert.deepEqual(emp(unitMembers(people, { kind: "division", division: "가담당" })), ["990201", "990202", "990203"]);
  assert.deepEqual(emp(unitMembers(people, { kind: "team", division: "가담당", team: "가팀" })), ["990201", "990202"], "다른 담당의 같은 이름 팀은 빼고");
  assert.deepEqual(emp(unitMembers(people, { kind: "team", division: null, team: "가팀" })), ["990201", "990202", "990204"], "담당을 모르면 팀 이름만");
  assert.deepEqual(emp(unitMembers(people, { kind: "division", division: "없는담당" })), []);
});

test("J89 화면 → 단위 · 이름 · 「현재 범위만」 여부", () => {
  const f = (over: Partial<{ field: string | null; division: string | null; team: string | null }> = {}) => ({ field: null, division: null, team: null, ...over });
  assert.deepEqual(downloadUnitOf("summary", f({ division: "가담당" })), COMPANY_UNIT, "전사 요약은 필터와 상관없이 전사");
  assert.deepEqual(downloadUnitOf("division", f({ division: "가담당", team: "가팀" })), { kind: "division", division: "가담당" });
  assert.equal(downloadUnitOf("division", f()), null, "담당을 고르기 전에는 버튼 없음");
  assert.deepEqual(downloadUnitOf("team", f({ division: "가담당", team: "가팀" })), { kind: "team", division: "가담당", team: "가팀" });
  assert.equal(downloadUnitOf("team", f({ division: "가담당" })), null, "팀을 고르기 전에는 버튼 없음");
  for (const screen of ["field", "org", "trend"] as const) assert.equal(downloadUnitOf(screen, f({ division: "가담당", team: "가팀" })), null, screen);

  assert.equal(unitName(COMPANY_UNIT), "전사");
  assert.equal(unitName({ kind: "division", division: "가담당" }), "가담당");
  assert.equal(unitName({ kind: "team", division: "가담당", team: "가팀" }), "가담당 · 가팀");
  assert.equal(unitScopeLabel(COMPANY_UNIT), null);
  assert.equal(unitScopeLabel({ kind: "division", division: "가담당" }), "담당: 가담당");
  assert.equal(unitScopeLabel({ kind: "team", division: "가담당", team: "가팀" }), "팀: 가담당 · 가팀");

  const division = { kind: "division", division: "가담당" } as const;
  const team = { kind: "team", division: "가담당", team: "가팀" } as const;
  assert.equal(narrowsUnit(f(), COMPANY_UNIT), false);
  assert.equal(narrowsUnit(f({ division: "가담당" }), COMPANY_UNIT), true);
  assert.equal(narrowsUnit(f({ division: "가담당" }), division), false, "담당 화면에서 담당만 골랐으면 단위 전체와 같다");
  assert.equal(narrowsUnit(f({ division: "가담당", team: "가팀" }), division), true);
  assert.equal(narrowsUnit(f({ division: "가담당", field: "AA" }), division), true);
  assert.equal(narrowsUnit(f({ division: "가담당", team: "가팀" }), team), false);
  assert.equal(narrowsUnit(f({ division: "가담당", team: "가팀", field: "AA" }), team), true);
});
