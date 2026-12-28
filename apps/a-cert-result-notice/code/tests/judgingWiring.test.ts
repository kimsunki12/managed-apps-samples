// Case 판정 연결: 판정 예외(직무변경) 설정 · 응시자/미응시자 → 판정 재료 · 결과지 모델 (요청서 00 · 1-1). 사번은 가짜 값만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  describeExceptionChanges, judgingExceptionsFileName, judgingExceptionsFileText, judgingExceptionsFileVersion, judgingSaveRefusal,
  judgingSettingsOf, parseEmployeeNoList, parseJudgingExceptionsFile, currentJudgingSettings, publishJudgingSettings,
} from "../src/domain/judgingExceptions.ts";
import { NO_JUDGING_SETTINGS } from "../src/domain/caseJudging.ts";
import { factsOfCandidate, judgmentOfNotTaken, reportInputFromCandidate } from "../src/domain/fromCandidate.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import { parseNotTaken } from "../src/domain/notTaken.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const profile = (over: Record<string, string> = {}) => ({
  경력경로: "", 리더여부: "N", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "AA", 주직무신청여부: "OK",
  "25년기술분야": "AA", "25년세부분야": "", "25년등급": "Advanced", 응시분야: "AA", ...over,
});
const candidate = (over: Partial<CandidateRecord> = {}) => ({
  name: "가", rank: "Specialist", track: "AA (애플리케이션 아키텍트)", mainExamRaw: 50, vibeConverted: 0, finalGrade: "무등급",
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  employeeNo: "900701", profile: profile(), ...over,
}) as unknown as CandidateRecord;

test("판정 예외 파일: 이름 · 버전 · 내용을 엄격히 읽고, 쓴 글을 그대로 되읽는다", () => {
  assert.equal(judgingExceptionsFileName(3), "judging-exceptions-v3.json");
  assert.equal(judgingExceptionsFileVersion("judging-exceptions-v12.json"), 12);
  assert.equal(judgingExceptionsFileVersion("notice-recipients-v1.json"), null);
  assert.equal(judgingExceptionsFileVersion("judging-exceptions-v0.json"), null);
  const record = { version: 2, jobChangeEmployeeNos: ["900701", "900702"], savedBy: "t:o", savedAt: "2026-11-09T00:00:00Z", note: "시험" };
  assert.deepEqual(parseJudgingExceptionsFile(JSON.parse(judgingExceptionsFileText(record)), 2), record);
  assert.throws(() => parseJudgingExceptionsFile({ ...record, version: 1 }, 2), /버전/);
  assert.throws(() => parseJudgingExceptionsFile({ ...record, jobChangeEmployeeNos: "900701" }, 2), /목록/);
  assert.throws(() => parseJudgingExceptionsFile({ ...record, jobChangeEmployeeNos: ["9007 01;x!"] }, 2), /유효하지/);
});

test("사번 입력: 줄바꿈 · 쉼표 · 공백으로 나누고 앞의 0이 다른 같은 사번은 한 번만, 형식이 틀리면 저장을 막는다", () => {
  assert.deepEqual(parseEmployeeNoList("900701\n0900701, 900702 ;900703"), { list: ["900701", "900702", "900703"], problems: [] });
  const bad = parseEmployeeNoList("900701 가나다");
  assert.equal(bad.problems.length, 1);
  assert.equal(judgingSaveRefusal(true, ["추가 1명: 900703"], "사유", bad.problems), bad.problems[0]);
  assert.deepEqual(describeExceptionChanges(["900701", "900702"], ["900702", "900703"]), ["추가 1명: 900703", "삭제 1명: 900701"]);
  assert.equal(judgingSaveRefusal(true, [], "사유", []), "바뀐 사번이 없습니다.");
  assert.equal(judgingSaveRefusal(false, [], "", []), "변경 사유를 적어 주세요.");
  assert.equal(judgingSaveRefusal(false, [], "예외 없음 확정", []), null, "처음 저장은 빈 목록도 된다");
});

test("실행 중 설정: 읽기 전 · 읽기 실패면 예외 없는 설정(loaded false), 읽으면 그 값. 저장 이력이 없으면 예외 없음으로 확정", () => {
  assert.deepEqual(judgingSettingsOf(null), { jobChangeEmployeeNos: [], version: null, loaded: true });
  publishJudgingSettings({ kind: "error", message: "x" });
  assert.equal(currentJudgingSettings(), NO_JUDGING_SETTINGS);
  publishJudgingSettings({ kind: "ready", settings: { jobChangeEmployeeNos: ["900701"], version: 4, loaded: true } });
  assert.deepEqual(currentJudgingSettings().jobChangeEmployeeNos, ["900701"]);
  const input = reportInputFromCandidate(candidate({ profile: profile({ 주직무신청여부: "NO" }) }), batch);
  assert.equal(input.judgment?.caseCode, "E", "설정을 넘기지 않으면 지금 설정을 쓴다");
  assert.equal(input.judgment?.exceptionsVersion, 4);
  publishJudgingSettings({ kind: "loading" });
});

test("판정 재료가 없는 예전 자료는 judgment가 null이고 리더 · 음영 · 반영 등급이 예전 그대로다", () => {
  const old = candidate({ profile: { 리더여부: "Y", "26년평가대상자": "N" } as Record<string, string> });
  assert.equal(factsOfCandidate(old, 2026), null);
  const input = reportInputFromCandidate(old, batch, NO_JUDGING_SETTINGS);
  assert.equal(input.judgment, null);
  assert.equal(input.isLeader, true);
  assert.equal(input.competencyHatched, true);
  const model = buildReportModel(input);
  assert.equal(model.judgment, null);
  assert.deepEqual(model.reflected, { year: 2026, grade: "무등급" });
});

test("응시자: 판정이 반영 등급 · 리더(경력경로 Manager 우선) · 음영을 정하고, 점수 · 등급은 바꾸지 않는다", () => {
  const settings = { jobChangeEmployeeNos: [], version: null, loaded: true };
  // A: 26년 무등급, 25년 Advanced → 높은 쪽 25년 Advanced 반영
  const a = buildReportModel(reportInputFromCandidate(candidate(), batch, settings));
  assert.equal(a.judgment?.caseCode, "A");
  assert.equal(a.grade, "무등급", "26년 등급은 그대로");
  assert.deepEqual(a.reflected, { year: 2025, grade: "Advanced" });
  assert.equal(a.trend.find((t) => t.year === 2026)?.reflected, false);
  // 경력경로 Manager면 리더 여부 열이 N이어도 리더
  const leader = buildReportModel(reportInputFromCandidate(candidate({ profile: profile({ 경력경로: "Manager", 리더여부: "N" }) }), batch, settings));
  assert.equal(leader.group, "leader");
  assert.equal(leader.judgment?.leaderSource, "경력경로");
  // C: 평가 대상 아님 → 음영, 반영 등급은 예전 계산
  const c = buildReportModel(reportInputFromCandidate(candidate({ profile: profile({ "26년평가대상자": "N" }) }), batch, settings));
  assert.equal(c.judgment?.caseCode, "C");
  assert.equal(c.competencyHatched, true);
  assert.equal(c.judgment?.pmds, "X");
  // 판정 보류(주 직무 신청여부 빈칸)는 검수 경고로 보인다
  const held = buildReportModel(reportInputFromCandidate(candidate({ profile: profile({ 주직무신청여부: "" }) }), batch, settings));
  assert.equal(held.judgment?.status, "held");
  assert.ok(held.warnings.some((w) => w.startsWith("Case 판정 보류")));
  // 평가 대상 두 칸이 모두 빈칸이면 비대상 C (Contoso 11/9 회신 7번). 두 열이 profile에 없으면 빈칸으로 보지 않고 보류
  const blank = buildReportModel(reportInputFromCandidate(candidate({ profile: profile({ "26년평가대상자": "", "26년기술인증제평가대상자": "", 주기술분야: "", 주직무신청여부: "" }) }), batch, settings));
  assert.equal(blank.judgment?.caseCode, "C");
  assert.equal(blank.judgment?.sendReport, true);
  assert.ok(blank.judgment?.steps.some((s) => s.includes("Contoso 회신 7번")));
  const { "26년평가대상자": _a, "26년기술인증제평가대상자": _b, ...noEval } = profile();
  const missing = reportInputFromCandidate(candidate({ profile: noEval }), batch, settings);
  assert.equal(missing.judgment?.status, "held");
});

test("미응시자: notTaken의 사번 · profile을 읽어 D1 · D2로 판정한다", () => {
  const { people, issues } = parseNotTaken([
    { email: "a@example.com", name: "가", dept: "", rank: "Specialist", track: "", leader: "N", reason: "NOT_APPLIED", employeeNo: "900711", profile: profile({ "26년평가대상자": "N" }) },
    { email: "b@example.com", name: "나", dept: "", rank: "Specialist", track: "", leader: "N", reason: "NO_RESULT", employeeNo: "900712", profile: profile() },
    { email: "c@example.com", name: "다", dept: "", rank: "Specialist", track: "", leader: "N", reason: "NO_RESULT" },
  ]);
  assert.deepEqual(issues, []);
  assert.equal(people[0].employeeNo, "900711");
  const settings = { jobChangeEmployeeNos: [], version: null, loaded: true };
  assert.deepEqual(people.map((p) => judgmentOfNotTaken(p, 2026, settings)?.caseCode ?? null), ["D1", "D2", null]);
  const d2 = judgmentOfNotTaken(people[1], 2026, settings)!;
  assert.deepEqual([d2.reflectedGrade, d2.reflectedYear, d2.sendReport, d2.pmds], ["Advanced", 2025, false, "O"]);
});
