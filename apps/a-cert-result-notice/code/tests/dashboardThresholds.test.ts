// 대시보드 기준값(직급 Target · 점수 분포 구간 설정, 등급 하한 · 바이브 비율은 점수 규칙에서 읽기): 기본값 · 저장본 우선 · 읽기 실패 시 기본값과 안내 ·
// 입력 검사 · 파일 왕복 · 화면 계산 / 1인 1행 / 전체 구성원 다운로드가 같은 설정을 읽는지. 모든 값 · 이름 · 사번은 가상이다
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import { DEFAULT_RULES, type ScoreRules } from "../src/data/rules.ts";
import {
  DEFAULT_DASHBOARD_THRESHOLDS, currentDashboardThresholds, dashboardGradeFloor, dashboardThresholdsFileName, dashboardThresholdsFileText,
  dashboardThresholdsFileVersion, dashboardThresholdsLabel, dashboardThresholdsNotes, dashboardThresholdsOf, dashboardThresholdsOnError,
  dashboardThresholdsSaveRefusal, describeThresholdChanges, parseDashboardThresholdsFile, parseScoreBinEdges, processingThresholdsLabel,
  processingThresholdsOf, processingThresholdsOnError, publishDashboardThresholds, scoreBinModeLabel, thresholdProblems, tierTargetOf,
  type DashboardThresholdsRecord,
} from "../src/domain/dashboard/dashboardThresholds.ts";
import { gradeLines, matrixColumns, scoreBins } from "../src/domain/dashboard/fieldStatus.ts";
import { buildYearRows, type YearTaker } from "../src/domain/dashboard/memberRows.ts";
import { ALL_MEMBERS_HEADERS, memberCells } from "../src/domain/download/allMembersExport.ts";
import { member } from "./support/dashMember.ts";

const record = (version: number, over: Partial<DashboardThresholdsRecord> = {}): DashboardThresholdsRecord => ({
  version, tierTargets: { "Jr.Specialist": "Advanced", Specialist: "Expert", Professional: "Expert" }, scoreBinEdges: [0, 30, 70, 100],
  savedBy: "가상관리자", savedAt: "2026-11-10T00:00:00.000Z", note: "가상 사유", ...over,
});
const fakeRules = (): ScoreRules => ({ ...DEFAULT_RULES, rulesVersion: 7, gradeCuts: { Expert: 91, Advanced: 71, Basic: 51 } });
const apply = (latest: DashboardThresholdsRecord | null, rules: ScoreRules | null = null) =>
  publishDashboardThresholds({ kind: "ready", thresholds: dashboardThresholdsOf(latest, processingThresholdsOf(rules)) });

afterEach(() => publishDashboardThresholds({ kind: "loading" }));

test("저장본이 없으면 코드 기본값(직급 Target · 20점 단위)과 점수 규칙 기본 등급 하한을 쓴다", () => {
  const t = currentDashboardThresholds();
  assert.deepEqual([t.source, t.version], ["default", null]);
  assert.deepEqual(t.tierTargets, { "Jr.Specialist": "Basic", Specialist: "Basic", Professional: "Advanced" });
  assert.deepEqual(t.scoreBinEdges, [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(dashboardGradeFloor(), { 무등급: 0, Basic: DEFAULT_RULES.gradeCuts.Basic, Advanced: DEFAULT_RULES.gradeCuts.Advanced, Expert: DEFAULT_RULES.gradeCuts.Expert });
  assert.equal(dashboardThresholdsLabel(t), "지금 적용: 코드 기본값");
  assert.deepEqual(dashboardThresholdsNotes(t), []);
  assert.equal(scoreBinModeLabel(), "20점 단위");
  assert.ok(Object.isFrozen(DEFAULT_DASHBOARD_THRESHOLDS));
});

test("저장본이 있으면 저장본이 기본값보다 우선한다", () => {
  const t = dashboardThresholdsOf(record(3));
  assert.deepEqual([t.source, t.version, t.tierTargets.Specialist, t.scoreBinEdges], ["saved", 3, "Expert", [0, 30, 70, 100]]);
  assert.equal(dashboardThresholdsLabel(t), "지금 적용: 저장본 v3");
  apply(record(3));
  assert.equal(tierTargetOf("Jr.Specialist"), "Advanced");
  assert.equal(scoreBinModeLabel(), "설정 구간");
});

test("읽기에 실패하면 코드 기본값을 쓰고 대시보드 안내 줄로 알린다(기준값 · 점수 규칙 따로)", () => {
  const t = dashboardThresholdsOnError("가상 오류");
  assert.deepEqual([t.source, t.tierTargets, t.scoreBinEdges], ["default", DEFAULT_DASHBOARD_THRESHOLDS.tierTargets, DEFAULT_DASHBOARD_THRESHOLDS.scoreBinEdges]);
  assert.equal(dashboardThresholdsNotes(t).length, 1);
  assert.match(dashboardThresholdsNotes(t)[0], /대시보드 기준값 설정을 읽지 못해 코드 기본값.*가상 오류/);
  const p = processingThresholdsOnError("가상 규칙 오류");
  assert.deepEqual(p.gradeFloor, processingThresholdsOf(null).gradeFloor);
  const both = dashboardThresholdsOf(record(2), p);
  assert.equal(both.source, "saved", "점수 규칙 실패는 대시보드 기준값 저장본을 버리지 않는다");
  assert.equal(dashboardThresholdsNotes(both).length, 1);
  assert.match(dashboardThresholdsNotes(both)[0], /점수 규칙을 읽지 못해 등급 하한 기본값.*가상 규칙 오류/);
});

test("처리 기준표 값(읽기 전용): 등급 하한 · 바이브 비율은 점수 규칙 최신 저장본에서 읽는다", () => {
  const p = processingThresholdsOf(fakeRules());
  assert.deepEqual(p.gradeFloor, { 무등급: 0, Basic: 51, Advanced: 71, Expert: 91 });
  assert.equal(p.source, "saved");
  assert.ok(p.vibeWeights.length > 0, "바이브 대상 분야만 골라 싣는다");
  assert.ok(p.vibeWeights.every((v) => v.weight < 1));
  assert.match(processingThresholdsLabel(p), /^점수 규칙 v7 · 등급 하한 Basic 51 · Advanced 71 · Expert 91 · 바이브 대상 분야 본진단 반영 /);
  assert.match(processingThresholdsLabel(processingThresholdsOf(null)), /^점수 규칙 기본값/);
});

test("입력 검사: 정수 · 0 시작 · 100 끝 · 오름차순 · Target 등급 이름", () => {
  const ok = { tierTargets: DEFAULT_DASHBOARD_THRESHOLDS.tierTargets, scoreBinEdges: [0, 25, 50, 100] };
  assert.deepEqual(thresholdProblems(ok), []);
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [0, 50, 40, 100] }).some((p) => /오름차순/.test(p)));
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [0, 50, 50, 100] }).some((p) => /오름차순/.test(p)));
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [10, 50, 100] }).some((p) => /0에서 시작/.test(p)));
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [0, 50, 90] }).some((p) => /100에서 끝/.test(p)));
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [0, 50.5, 100] }).some((p) => /정수/.test(p)));
  assert.ok(thresholdProblems({ ...ok, scoreBinEdges: [0] }).some((p) => /2개 이상/.test(p)));
  assert.ok(thresholdProblems({ ...ok, tierTargets: { ...ok.tierTargets, Specialist: "무등급" } }).some((p) => /Specialist Target/.test(p)));
  assert.ok(thresholdProblems({ ...ok, tierTargets: undefined }).length > 0);
  assert.deepEqual(parseScoreBinEdges("0, 20 40·60\n80,100"), { edges: [0, 20, 40, 60, 80, 100], problems: [] });
  assert.match(parseScoreBinEdges("0, 가, 100").problems[0], /숫자가 아닌 값/);
  assert.ok(parseScoreBinEdges("0, 60, 30, 100").problems.length > 0);
});

test("바뀐 점 · 저장 거부 규칙", () => {
  const changes = describeThresholdChanges(DEFAULT_DASHBOARD_THRESHOLDS, record(1));
  assert.deepEqual(changes, [
    "Jr.Specialist Target Basic → Advanced", "Specialist Target Basic → Expert", "Professional Target Advanced → Expert",
    "점수 분포 구간 0·20·40·60·80·100 → 0·30·70·100",
  ]);
  assert.deepEqual(describeThresholdChanges(record(1), record(2)), []);
  assert.equal(dashboardThresholdsSaveRefusal(true, [], "사유", []), "바뀐 값이 없습니다.");
  assert.equal(dashboardThresholdsSaveRefusal(false, [], "사유", []), null, "처음 저장은 기본값과 같아도 v1로 확정할 수 있다");
  assert.equal(dashboardThresholdsSaveRefusal(true, changes, " ", []), "변경 사유를 적어 주세요.");
  assert.equal(dashboardThresholdsSaveRefusal(true, changes, "사유", ["가상 문제"]), "가상 문제");
});

test("설정 파일: 이름의 버전 · 형식 검사 · 왕복", () => {
  assert.equal(dashboardThresholdsFileName(4), "dashboard-thresholds-v4.json");
  assert.equal(dashboardThresholdsFileVersion("dashboard-thresholds-v12.json"), 12);
  assert.equal(dashboardThresholdsFileVersion("dashboard-excluded-v1.json"), null);
  assert.equal(dashboardThresholdsFileVersion("dashboard-thresholds-v0.json"), null);
  const r = record(5);
  const back = parseDashboardThresholdsFile(JSON.parse(dashboardThresholdsFileText(r)), 5);
  assert.deepEqual(back, r);
  assert.throws(() => parseDashboardThresholdsFile(JSON.parse(dashboardThresholdsFileText(r)), 6), /버전/);
  assert.throws(() => parseDashboardThresholdsFile({ ...r, scoreBinEdges: [0, 60, 30, 100] }, 5), /유효하지 않습니다/);
  assert.throws(() => parseDashboardThresholdsFile({ ...r, tierTargets: { ...r.tierTargets, Professional: "S" } }, 5), /유효하지 않습니다/);
  assert.throws(() => parseDashboardThresholdsFile([], 5), /객체가 아닙니다/);
});

test("② 점수 분포 · Target 매트릭스 · 등급 선이 같은 설정을 읽는다", () => {
  const rows = [member({ score: 10 }), member({ score: 30 }), member({ score: 69.9 }), member({ score: 100 }), member({ score: 55, grade: "Basic" })];
  apply(record(1), fakeRules());
  const bins = scoreBins(rows);
  assert.deepEqual(bins.map((b) => b.rows.length), [1, 3, 1], "설정 구간(가상 0 · 30 · 70 · 100)");
  assert.deepEqual(gradeLines(), [51, 71, 91]);
  assert.deepEqual(matrixColumns().map((c) => [c.key, c.target]), [["Jr.Specialist", "Advanced"], ["Specialist", "Expert"], ["Professional", "Expert"]]);
  publishDashboardThresholds({ kind: "loading" });
  assert.equal(scoreBins(rows).length, 5, "기본으로 돌리면 20점 단위 5구간");
});

const PM = { id: "2026-1-PM", year: 2026, round: 1, examDate: "2026.10.17", field: "PM" } as unknown as BatchRound;
const cand = (no: string, rank: string): CandidateRecord => ({
  id: no, name: `가상${no}`, email: `v${no}@example.test`, employeeNo: no, rank, dept: "가팀", track: "PM",
  profile: { 하위영역명: "가담당", 리더여부: "N", 주기술분야: "PM" }, mainExamRaw: 80, vibeConverted: null, certificates: [], skills: [],
}) as unknown as CandidateRecord;
const t = (no: string, rank = "Specialist"): YearTaker => ({ candidate: cand(no, rank), batch: PM });

test("1인 1행 Target · Target 달성과 전체 구성원 다운로드 7번 열이 같은 설정을 읽는다", () => {
  const before = buildYearRows({ year: 2026, takers: [t("900001")], notTaken: [] }).rows[0];
  assert.equal(before.targetGrade, "Basic");
  apply(record(1, { tierTargets: { "Jr.Specialist": "Basic", Specialist: "Expert", Professional: "Advanced" } }));
  const row = buildYearRows({ year: 2026, takers: [t("900001")], notTaken: [] }).rows[0];
  assert.equal(row.rankTier, "Specialist");
  assert.equal(row.targetGrade, "Expert");
  assert.equal(row.targetMet, row.grade === "Expert");
  const cells = memberCells(row, 2026, { settings: { jobChangeEmployeeNos: [] } as never });
  const at = ALL_MEMBERS_HEADERS.indexOf("직급 Target · Target 판정");
  assert.ok(at >= 0);
  assert.equal(cells[at].split(" · ")[0], "Expert");
});
