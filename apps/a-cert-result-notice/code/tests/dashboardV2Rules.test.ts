// v2 + 팀즈 19:44 + Contoso 20:00 회신 규칙(ⓐ 공통): 본인 분야 응시만 응시 · 특수 직급/평가 비대상 제외 · M10 최종 결과 · 취득 상수 · 카드 다운로드 · 지표 이름.
// 모든 이름 · 이메일 · 사번은 가상 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";
import type { NotTakenPerson } from "../src/domain/notTaken.ts";
import { EXCLUDE_REASON_LABEL, resultBasisLabel } from "../src/domain/dashboard/contract.ts";
import { METRIC_DEFINITIONS, metricDefinitionLine, statOf } from "../src/domain/dashboard/aggregate.ts";
import {
  ACQUIRE_COUNTS_PREVIOUS_ONLY, EXCLUDED_RANK_CODES, OFF_FIELD_POLICY, buildDashData, buildYearRows, exclusionOf, finalResultOf, heldFieldOf, isOwnField,
  previousResultOfProfile, type YearTaker,
} from "../src/domain/dashboard/memberRows.ts";
import { cardDownloadCsv, cardMemberColumns, cardMembersCsv, rowsCsv, tableCsv } from "../src/domain/dashboard/csv.ts";
import { allMembersOf, yearView } from "../src/domain/dashboard/years.ts";

const batchOf = (field: string, round = 1, examDate = "2026.10.17") => ({ id: `2026-${round}-${field}`, year: 2026, round, examDate, field }) as unknown as BatchRound;
const PM = batchOf("PM");
const SW = batchOf("SW", 1, "2026.10.24");
const cand = (id: string, o: Record<string, unknown> = {}, profile: Record<string, string> = {}): CandidateRecord => ({
  id, name: `가상${id}`, email: `v${id}@example.test`, employeeNo: `8${id.padStart(5, "0")}`, rank: "Specialist", dept: "가팀", track: "PM",
  profile: { 하위영역명: "가담당", 리더여부: "N", 주기술분야: "PM", ...profile }, mainExamRaw: 80, vibeConverted: null, certificates: [], skills: [], ...o,
}) as unknown as CandidateRecord;
const missing = (id: string, o: Partial<NotTakenPerson> = {}, profile: Record<string, string> = {}): NotTakenPerson => ({
  email: `v${id}@example.test`, name: `가상${id}`, dept: "가팀", rank: "Specialist", track: "PM", leader: false, reason: "NOT_APPLIED",
  profile: { 하위영역명: "가담당", 주기술분야: "PM", ...profile }, ...o,
});
const t = (candidate: CandidateRecord, batch: BatchRound = PM): YearTaker => ({ candidate, batch });

test("본인 기술분야 비교는 16개 분야 단위(기본값): SW(WEB) ↔ SW(APP) · SW(SE)는 같은 SW(SE), SW(SE) ↔ SW(BA) · PM ↔ SW는 다른 분야. 다른 분야 응시자는 대시보드에서 뺀다(J77 · Contoso 11/10)", () => {
  assert.deepEqual(OFF_FIELD_POLICY, { unit: "notice", handling: "exclude" });
  const sw = heldFieldOf("SW(SE)")!;
  assert.deepEqual([sw.notice, sw.std, [...sw.stds]], ["SW(SE)", null, ["SW(WEB)", "SW(APP)"]]);
  assert.deepEqual(heldFieldOf("SW(BA)"), { notice: "SW(BA)", std: "SW(BA)", stds: ["SW(BA)"] });
  assert.equal(heldFieldOf("#N/A"), null);
  assert.deepEqual(heldFieldOf("DS(Data Analyst)"), { notice: "DS", std: "DS", stds: ["DS"] });
  assert.equal(isOwnField(heldFieldOf("SW(WEB)")!, { notice: "SW(SE)", std: "SW(APP)" }), true);
  assert.equal(isOwnField(heldFieldOf("SW(WEB)")!, { notice: "SW(SE)", std: "SW(APP)" }, "std"), false, "비교 단위를 27개로 바꾸면 다른 분야");
  assert.equal(isOwnField(heldFieldOf("PM")!, { notice: "SW(SE)", std: "SW(WEB)" }), false);
  assert.equal(isOwnField(heldFieldOf("SW(SE)")!, { notice: "SW(BA)", std: "SW(BA)" }), false, "SW(SE) ↔ SW(BA)는 16개 분야에서 다른 분야(15개 때는 같은 SW)");
  assert.equal(isOwnField(heldFieldOf("SW(BA)")!, { notice: "SW(SE)", std: "SW(WEB)" }), false);
  // 인사 기술분야가 「SW」로만 적혀 있으면 SW(SE) · SW(BA) 어디에 응시해도 본인 분야, SW가 아닌 분야는 다른 분야
  const bare = heldFieldOf("SW")!;
  assert.deepEqual([bare.notice, bare.std, [...bare.stds]], [null, null, ["SW(WEB)", "SW(APP)", "SW(BA)"]]);
  assert.equal(isOwnField(bare, { notice: "SW(SE)", std: "SW(WEB)" }), true);
  assert.equal(isOwnField(bare, { notice: "SW(BA)", std: "SW(BA)" }), true);
  assert.equal(isOwnField(bare, { notice: "PM", std: "PM" }), false);
});

test("SW(SE) 인사 기술분야로 SW(BA)에 응시하면 16개 분야에서 다른 분야 응시(J77 제외), SW만 적힌 인사 기술분야는 SW 어디든 본인 분야", () => {
  const built = buildYearRows({
    year: 2026,
    takers: [
      t(cand("1", { track: "SW(BA)" }, { 주기술분야: "SW(SE)" }), SW),
      t(cand("2", { track: "SW(BA)" }, { 주기술분야: "SW" }), SW),
      t(cand("3", { track: "SW(WEB)" }, { 주기술분야: "SW" }), SW),
    ],
    notTaken: [],
  });
  assert.deepEqual(built.excluded.map((r) => [r.email, r.excludedReason, r.noticeField, r.offField?.noticeField]), [["v1@example.test", "offField", "SW(SE)", "SW(BA)"]]);
  assert.deepEqual(built.rows.map((r) => [r.email, r.noticeField, r.stdField]), [["v2@example.test", "SW(BA)", "SW(BA)"], ["v3@example.test", "SW(SE)", "SW(WEB)"]]);
});

test("다른 분야 응시(팀즈 11/9 19:44 「대시보드에서는 제외」, J77): 대상 · 응시 · 미응시 어디에도 세지 않고 excluded(사유 offField)에 응시자 행으로 둔다", () => {
  const built = buildYearRows({
    year: 2026,
    takers: [
      t(cand("1", { track: "SW(WEB)", mainExamRaw: 95 }), SW), // 인사 PM인데 SW 응시
      t(cand("2", { track: "SW(APP)" }, { 주기술분야: "SW(WEB)" }), SW), // 같은 SW → 본인 분야
      t(cand("3", { mainExamRaw: 65 }), PM), t(cand("3", { track: "SW(WEB)", mainExamRaw: 95 }), SW), // 본인 분야 응시가 있으면 다른 분야 응시는 버린다
    ],
    notTaken: [],
  });
  const of = (id: string) => built.rows.find((r) => r.email === `v${id}@example.test`);
  assert.equal(of("1"), undefined, "대상자 행에 없다");
  assert.equal(built.excluded.length, 1);
  const off = built.excluded[0];
  assert.equal(off.email, "v1@example.test");
  assert.equal(off.excludedReason, "offField");
  // 응시자 행: 응시 상태 · 응시 분야 점수 · Target이 서로 맞는다(다운로드 행 안에서 엇갈리지 않음). 기술분야는 본인(인사) 분야라 범위 다운로드는 본인 분야로 거른다
  assert.deepEqual([off.status, off.attended, off.notTakenKind, off.noticeField, off.stdField], ["응시", true, null, "PM", "PM"]);
  assert.ok(off.curScore !== null && off.curGrade !== null);
  assert.notEqual(off.targetMet, null);
  assert.equal(off.batchKey, "2026-1-SW");
  assert.deepEqual([off.offField?.noticeField, off.offField?.stdField, off.offField?.batchKey], ["SW(SE)", "SW(WEB)", "2026-1-SW"]);
  assert.equal(of("2")!.status, "응시");
  assert.deepEqual([of("3")!.status, of("3")!.noticeField, of("3")!.batchKey], ["응시", "PM", "2026-1-PM"], "본인 분야(PM) 결과");
  assert.deepEqual([built.counts.takers, built.counts.notTaken, built.counts.offField, built.counts.duplicatesDropped], [2, 0, 1, 1]);
  assert.ok(built.notes.some((n) => n.includes("본인 기술분야가 아닌 분야로 응시한 1명은 대시보드 집계에서 뺐습니다")));
  assert.ok(!built.notes.some((n) => n.includes("본인 분야 미응시로")));
  assert.deepEqual([statOf(built.rows).target, statOf(built.rows).attended], [2, 2]);
  assert.match(rowsCsv([off]).split("\r\n")[1], /다른 분야\(SW\(WEB\)\) 응시 — 대시보드 미반영/, "명단 CSV 비고도 대시보드 미반영");
});

test("다른 분야 응시자 제외(J77): 특수 직급 · 평가 비대상 사유가 먼저이고, 전체 구성원 다운로드(allMembersOf)에는 제외 행으로 남는다", () => {
  const data = buildDashData([{
    year: 2026,
    takers: [t(cand("1", { track: "SW(WEB)" }), SW), t(cand("2", { track: "SW(WEB)", rank: "KGP" }), SW), t(cand("3"))],
    notTaken: [missing("4")],
  }]);
  const year = data.years[0];
  assert.deepEqual(year.rows.map((r) => r.email), ["v3@example.test", "v4@example.test"]);
  assert.deepEqual(year.excluded?.map((r) => [r.email, r.excludedReason]), [["v1@example.test", "offField"], ["v2@example.test", "rank"]]);
  const view = yearView(data, 2026);
  assert.equal(allMembersOf(view.rows, view.excluded).length, 4);
  assert.equal(statOf(view.rows).target, 2);
});

test("대상 제외: 특수 직급 KGA · KGP · KGS와 평가 대상 · 기술분야가 모두 빈칸(회신 I11)은 rows에서 빼고 excluded에 사유와 함께 둔다", () => {
  assert.deepEqual([...EXCLUDED_RANK_CODES], ["KGA", "KGP", "KGS"]);
  assert.equal(exclusionOf("KGP", {}), "rank");
  assert.equal(exclusionOf("Specialist", { 포지션: "KGS" }), "rank");
  assert.equal(exclusionOf("Specialist", { 직급원문: "KGAX" }), null, "코드가 낱말로 있을 때만");
  const blankEval = { "26년평가대상자": "", "26년기술인증제평가대상자": "", 주기술분야: "" };
  assert.equal(exclusionOf("Specialist", blankEval), "notEvaluated");
  assert.equal(exclusionOf("Specialist", { ...blankEval, "26년평가대상자": "Y" }), null);
  assert.equal(exclusionOf("Specialist", { 주기술분야: "" }), null, "평가 대상 열이 없는 자료는 빼지 않는다");
  const data = buildDashData([{
    year: 2026,
    takers: [t(cand("1")), t(cand("2", { rank: "KGP" }))],
    notTaken: [missing("3"), missing("4", { track: "" }, blankEval), missing("5", { rank: "KGA" })],
  }]);
  const year = data.years[0];
  assert.deepEqual(year.rows.map((r) => r.email), ["v1@example.test", "v3@example.test"]);
  assert.deepEqual(year.excluded?.map((r) => [r.email, r.excludedReason]), [["v2@example.test", "rank"], ["v4@example.test", "notEvaluated"], ["v5@example.test", "rank"]]);
  assert.equal(EXCLUDE_REASON_LABEL.rank, "특수 직급 제외");
  const view = yearView(data, 2026);
  assert.equal(allMembersOf(view.rows, view.excluded).length, 5, "다운로드는 대상 + 제외 = 인사 전원");
  assert.equal(statOf(view.rows).target, 2);
});

test("직전 연도 결과: 인사 「25년등급」이 등급일 때만, 점수가 숫자가 아니면 null. 없으면 연도별 추이", () => {
  assert.deepEqual(previousResultOfProfile({ "25년등급": "Advanced", "25년점수": "81.5" }, 2026), { score: 81.5, grade: "Advanced" });
  assert.deepEqual(previousResultOfProfile({ "25년등급": "basic", "25년점수": "#N/A" }, 2026), { score: null, grade: "Basic" });
  assert.equal(previousResultOfProfile({ "25년등급": "#N/A", "25년점수": "70" }, 2026), null);
  assert.equal(previousResultOfProfile({ "25년등급": "X" }, 2026), null);
  assert.deepEqual(previousResultOfProfile({}, 2026, [{ year: 2025, score: 66, grade: "Basic" }] as never), { score: 66, grade: "Basic" });
});

test("M10 최종 결과: 높은 쪽(점수, 없으면 등급) / 금년만 / 직전만 / 공란 — 결정 기준 라벨", () => {
  assert.deepEqual(finalResultOf({ score: 70, grade: "Basic" }, { score: 80, grade: "Advanced" }), { score: 80, grade: "Advanced", basis: "previous" });
  assert.deepEqual(finalResultOf({ score: 90, grade: "Expert" }, { score: 80, grade: "Advanced" }), { score: 90, grade: "Expert", basis: "current" });
  assert.deepEqual(finalResultOf({ score: 80, grade: "Advanced" }, { score: 80, grade: "Advanced" }), { score: 80, grade: "Advanced", basis: "current" }, "같으면 금년");
  assert.deepEqual(finalResultOf({ score: 70, grade: "Basic" }, { score: null, grade: "Advanced" }), { score: 70, grade: "Advanced", basis: "previous" }, "직전 점수가 없으면 등급 비교");
  assert.deepEqual(finalResultOf({ score: 70, grade: "Basic" }, null), { score: 70, grade: "Basic", basis: "current" });
  assert.deepEqual(finalResultOf(null, { score: 80, grade: "Advanced" }), { score: 80, grade: "Advanced", basis: "previousOnly" });
  assert.deepEqual(finalResultOf(null, null), { score: null, grade: null, basis: null });
  assert.equal(resultBasisLabel("current", 2026), "26년 결과");
  assert.match(resultBasisLabel("previous", 2026), /^25년 결과/);
  assert.match(resultBasisLabel("previousOnly", 2026), /^25년 결과.*26년 미응시/);
  assert.equal(resultBasisLabel(null, 2026), "");
});

test("M10 · M11: 응시자는 최종 등급으로 취득 · Target, 금년 미응시 + 25년 취득은 상수가 false면 취득에 넣지 않는다", () => {
  assert.equal(ACQUIRE_COUNTS_PREVIOUS_ONLY, false);
  const built = buildYearRows({
    year: 2026,
    takers: [t(cand("1", { mainExamRaw: 30 }, { "25년등급": "Advanced", "25년점수": "82" })), t(cand("2", { mainExamRaw: 95 }, { "25년등급": "Basic", "25년점수": "61" }))],
    notTaken: [missing("3", {}, { "25년등급": "Advanced", "25년점수": "77" }), missing("4")],
  });
  const of = (id: string) => built.rows.find((r) => r.email === `v${id}@example.test`)!;
  const up = of("1");
  assert.deepEqual([up.curGrade, up.prevGrade, up.prevScore, up.finalScore, up.grade, up.resultBasis, up.acquired, up.targetMet], ["무등급", "Advanced", 82, 82, "Advanced", "previous", true, true]);
  assert.deepEqual([of("2").grade, of("2").resultBasis], ["Expert", "current"]);
  const prevOnly = of("3");
  assert.deepEqual([prevOnly.finalScore, prevOnly.grade, prevOnly.resultScore, prevOnly.resultGrade, prevOnly.resultBasis, prevOnly.acquired, prevOnly.targetMet], [null, null, 77, "Advanced", "previousOnly", false, null]);
  assert.deepEqual([of("4").resultGrade, of("4").resultBasis], [null, null]);
  assert.equal(built.counts.previousOnlyAcquired, 1);
  assert.equal(statOf(built.rows).acquired, 2, "취득 = 금년 응시자 중 최종 등급 Basic 이상");
});

test("카드 [데이터 다운로드](D60): 구분 + 명단 열, 연도 라벨은 기준 연도에서. rows · table 모양도 같은 CSV 함수", () => {
  const built = buildYearRows({ year: 2026, takers: [t(cand("1"))], notTaken: [missing("2")] });
  const [taker, absent] = built.rows;
  const csv = cardMembersCsv([{ label: "PM · 응시", rows: [taker] }, { label: "PM · 미응시", rows: [absent] }]);
  const lines = csv.replace("\uFEFF", "").trimEnd().split("\r\n");
  const head = lines[0].split(",");
  assert.deepEqual(head.slice(0, 3), ["구분", "사번", "이름"]);
  for (const label of ["26년 응시 상태", "25년 점수", "25년 등급", "26년 점수", "26년 등급", "최종 점수", "최종 등급", "최종 결정 기준"]) assert.ok(head.includes(label), label);
  assert.equal(head.length, cardMemberColumns(2026).length + 1);
  assert.deepEqual(lines.slice(1).map((l) => l.split(",")[0]), ["PM · 응시", "PM · 미응시"]);
  assert.ok(cardMemberColumns(2027).some((c) => c.label === "26년 점수"));
  assert.equal(cardDownloadCsv({ fileName: "x", groups: [{ label: "PM · 응시", rows: [taker] }, { label: "PM · 미응시", rows: [absent] }] }), csv);
  assert.match(cardDownloadCsv({ fileName: "x", rows: built.rows }).split("\r\n")[1], /^전체,/);
  assert.equal(cardDownloadCsv({ fileName: "x", table: () => [["연도", "응시율"], [2026, "50.0%"]] }), tableCsv([["연도", "응시율"], [2026, "50.0%"]]));
});

test("지표 이름(M12): 「전체인원 대비 취득률」로 통일하고 정의 한 줄을 만든다", () => {
  assert.equal(METRIC_DEFINITIONS.acquireRate.label, "전체인원 대비 취득률");
  assert.equal(metricDefinitionLine("attendRate", "acquireRate"), "응시율 = 응시 ÷ 대상 · 전체인원 대비 취득률 = 취득 ÷ 대상");
  assert.ok(Object.values(METRIC_DEFINITIONS).every((m) => m.definition.includes(" = ")));
});