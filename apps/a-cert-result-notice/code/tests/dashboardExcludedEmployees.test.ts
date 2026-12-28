// 대시보드 제외(특수 직급) 사번: 코드 기본값 · 저장본 우선 · 빈 저장본 · 읽기 실패 시 기본값 · 대상자 제외.
// 모든 이름 · 이메일 · 사번은 가상 값이다(실제 기본 사번은 상수 한 곳에만 두고 여기서는 상수를 참조만 한다)
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import type { NotTakenPerson } from "../src/domain/notTaken.ts";
import {
  DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, currentDashboardExclusions, dashboardExcludedFileName, dashboardExcludedFileText, dashboardExcludedFileVersion,
  dashboardExcludedSaveRefusal, dashboardExclusionsLabel, dashboardExclusionsNotes, dashboardExclusionsOf, dashboardExclusionsOnError, excludedEmployeeMatcher,
  parseDashboardExcludedFile, publishDashboardExclusions, type DashboardExcludedRecord,
} from "../src/domain/dashboard/excludedEmployees.ts";
import { buildDashData, buildYearRows, type YearTaker } from "../src/domain/dashboard/memberRows.ts";
import { allMembersOf } from "../src/domain/dashboard/years.ts";

const PM = { id: "2026-1-PM", year: 2026, round: 1, examDate: "2026.10.17", field: "PM" } as unknown as BatchRound;
const cand = (no: string): CandidateRecord => ({
  id: no, name: `가상${no}`, email: `v${no}@example.test`, employeeNo: no, rank: "Specialist", dept: "가팀", track: "PM",
  profile: { 하위영역명: "가담당", 리더여부: "N", 주기술분야: "PM" }, mainExamRaw: 80, vibeConverted: null, certificates: [], skills: [],
}) as unknown as CandidateRecord;
const missing = (no: string): NotTakenPerson => ({
  email: `v${no}@example.test`, name: `가상${no}`, employeeNo: no, dept: "가팀", rank: "Specialist", track: "PM", leader: false, reason: "NOT_APPLIED",
  profile: { 하위영역명: "가담당", 주기술분야: "PM" },
}) as unknown as NotTakenPerson;
const t = (no: string): YearTaker => ({ candidate: cand(no), batch: PM });
const record = (version: number, employeeNos: string[]): DashboardExcludedRecord => ({ version, employeeNos, savedBy: "가상관리자", savedAt: "2026-11-10T00:00:00.000Z", note: "가상 사유" });

test("저장본이 없으면 코드 기본값을 쓴다", () => {
  const e = dashboardExclusionsOf(null);
  assert.deepEqual([e.source, e.version, e.employeeNos], ["default", null, DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS]);
  assert.ok(DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS.length > 0);
  assert.equal(dashboardExclusionsLabel(e), `지금 적용: 코드 기본값 ${DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS.length}명`);
  assert.deepEqual(dashboardExclusionsNotes(e), []);
  assert.deepEqual(currentDashboardExclusions().employeeNos, DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, "읽기 전에도 기본값");
});

test("저장본이 있으면 저장본이 기본값보다 우선한다", () => {
  const e = dashboardExclusionsOf(record(3, ["900001", "900002"]));
  assert.deepEqual([e.source, e.version, [...e.employeeNos]], ["saved", 3, ["900001", "900002"]]);
  assert.equal(dashboardExclusionsLabel(e), "지금 적용: 저장본 v3 2명");
});

test("빈 목록 저장본은 「제외 없음」이다(기본값으로 돌아가지 않는다)", () => {
  const e = dashboardExclusionsOf(record(2, []));
  assert.deepEqual([e.source, e.employeeNos.length], ["saved", 0]);
  assert.equal(dashboardExclusionsLabel(e), "지금 적용: 저장본 v2 0명");
  const built = buildYearRows({ year: 2026, takers: [t("900001")], notTaken: [], excludedEmployeeNos: e.employeeNos });
  assert.deepEqual([built.rows.length, built.excluded.length], [1, 0]);
});

test("읽기에 실패하면 코드 기본값을 쓰고 대시보드 안내 줄로 알린다", () => {
  const e = dashboardExclusionsOnError("가상 오류");
  assert.deepEqual([e.source, e.employeeNos], ["default", DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS]);
  const notes = dashboardExclusionsNotes(e);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /읽지 못해 코드 기본값 \d+명을 뺐습니다.*가상 오류/);
});

test("설정 파일: 이름의 버전 · 형식 검사 · 다시 쓰기", () => {
  assert.equal(dashboardExcludedFileName(4), "dashboard-excluded-v4.json");
  assert.equal(dashboardExcludedFileVersion("dashboard-excluded-v12.json"), 12);
  assert.equal(dashboardExcludedFileVersion("judging-exceptions-v1.json"), null, "같은 폴더의 다른 설정은 무시");
  assert.equal(dashboardExcludedFileVersion("dashboard-excluded-v0.json"), null);
  const rec = record(1, ["900001", "900002"]);
  assert.deepEqual(parseDashboardExcludedFile(JSON.parse(dashboardExcludedFileText(rec)), 1), rec);
  assert.deepEqual(parseDashboardExcludedFile({ ...rec, employeeNos: [] }, 1).employeeNos, []);
  assert.throws(() => parseDashboardExcludedFile(rec, 2), /버전/);
  assert.throws(() => parseDashboardExcludedFile({ ...rec, employeeNos: "900001" }, 1), /문자열 목록/);
  assert.throws(() => parseDashboardExcludedFile({ ...rec, employeeNos: ["가상!"] }, 1), /유효하지 않습니다/);
  assert.equal(typeof dashboardExcludedSaveRefusal, "function");
});

test("사번 비교는 앞자리 0 · 공백 · 「.0」을 무시한다", () => {
  const isOut = excludedEmployeeMatcher(["0900001", " 900002 "]);
  assert.equal(isOut("900001"), true);
  assert.equal(isOut("900002.0"), true);
  assert.equal(isOut("00900002"), true);
  assert.equal(isOut("900003"), false);
  assert.equal(isOut(""), false);
  assert.equal(isOut(null), false);
});

test("목록에 있는 사번은 응시 · 미응시 모두 대상자에서 빠져 excluded(rank)에 들어가고, 전체 구성원 다운로드에는 남는다", () => {
  const built = buildYearRows({
    year: 2026,
    takers: [t("900001"), t("900002")],
    notTaken: [missing("900003"), missing("900004")],
    excludedEmployeeNos: ["900002", "0900004"],
  });
  assert.deepEqual(built.rows.map((r) => r.email).sort(), ["v900001@example.test", "v900003@example.test"]);
  assert.deepEqual(built.excluded.map((r) => [r.email, r.excludedReason]).sort(), [["v900002@example.test", "rank"], ["v900004@example.test", "rank"]]);
  assert.deepEqual([built.counts.takers, built.counts.notTaken], [1, 1]);
  assert.ok(built.notes.some((n) => n.includes("특수 직급 2명")));
  assert.equal(allMembersOf(built.rows, built.excluded).length, 4);
});

test("excludedEmployeeNos를 생략하면 지금 적용값(관리 탭 저장본)을 쓴다", () => {
  try {
    publishDashboardExclusions({ kind: "ready", exclusions: dashboardExclusionsOf(record(5, ["900001"])) });
    const data = buildDashData([{ year: 2026, takers: [t("900001"), t("900002")], notTaken: [] }]);
    assert.deepEqual([data.years[0].rows.length, data.years[0].excluded?.length], [1, 1]);
  } finally {
    publishDashboardExclusions({ kind: "loading" });
  }
});
