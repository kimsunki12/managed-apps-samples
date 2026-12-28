// Case 판정 (Contoso 2026-11-09 요청서 00 · 1-1). 사번은 모두 가짜 값이다
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CASE_CODES, CASE_LABEL, caseCounts, employeeNoKey, fieldGroupOf, grade25Of, judgeCase, judgmentSummary,
  NO_JUDGING_SETTINGS, unmatchedExceptions, yesNoOf, type JudgingFacts, type JudgingSettings,
} from "../src/domain/caseJudging.ts";
import { computeScore, type Grade } from "../src/domain/certRules.ts";

const LOADED: JudgingSettings = { jobChangeEmployeeNos: [], version: 1, loaded: true };
const withException = (...nos: string[]): JudgingSettings => ({ jobChangeEmployeeNos: nos, version: 3, loaded: true });

function facts(over: Partial<JudgingFacts> = {}): JudgingFacts {
  return {
    year: 2026, tookExam: true, employeeNo: "900001", rank: "Specialist", careerPath: "Specialist", leaderFlag: null,
    evalTarget: "Y", certEvalTarget: "Y", mainField: "SW(SE)", mainJobApplied: "OK", appliedField: "SW(SE)(Web 개발)",
    field25: "SW", detail25: "WEB", grade25: "Basic", grade26: "Advanced", ...over,
  };
}

test("판정 ①~⑤ 순서대로 8개 Case를 모두 낸다", () => {
  const cases: [string, Partial<JudgingFacts>, JudgingSettings, string][] = [
    ["A", {}, LOADED, "A"],
    ["B1-1", { mainJobApplied: "NO", appliedField: "AI(AI Agent)", grade25: "Basic", grade26: "Advanced" }, LOADED, "B1-1"],
    ["B1-2", { mainJobApplied: "NO", appliedField: "AI(AI Agent)", grade25: "Advanced", grade26: "무등급" }, LOADED, "B1-2"],
    ["B2", { mainJobApplied: "NO", appliedField: "AI(AI Agent)", grade25: "무등급", grade26: "Expert" }, LOADED, "B2"],
    ["E", { employeeNo: "900777", mainJobApplied: "NO", appliedField: "ERP-FI", grade26: "Basic" }, withException("900777"), "E"],
    ["C", { certEvalTarget: "N" }, LOADED, "C"],
    ["D2", { tookExam: false, grade26: null }, LOADED, "D2"],
    ["D1", { tookExam: false, grade26: null, evalTarget: "N" }, LOADED, "D1"],
  ];
  for (const [name, over, settings, expected] of cases) {
    const j = judgeCase(facts(over), settings);
    assert.equal(j.status, "decided", `${name}: ${j.holdReasons.join()}`);
    assert.equal(j.caseCode, expected, name);
    assert.equal(j.caseLabel, CASE_LABEL[j.caseCode!]);
  }
  assert.deepEqual([...CASE_CODES], ["A", "B1-1", "B1-2", "B2", "E", "C", "D2", "D1"]);
});

test("역량평가(PMDS) 반영 O/X · 결과지 발송 · 음영은 Case 표대로 정해진다", () => {
  const expected: Record<string, [string, boolean, boolean]> = {
    A: ["O", true, false], "B1-1": ["O", true, false], "B1-2": ["O", true, false], B2: ["O", true, false],
    E: ["O", true, false], C: ["X", true, true], D2: ["O", false, false], D1: ["X", false, true],
  };
  const samples: [Partial<JudgingFacts>, JudgingSettings][] = [
    [{}, LOADED],
    [{ mainJobApplied: "NO", grade26: "Advanced" }, LOADED],
    [{ mainJobApplied: "NO", grade26: "무등급" }, LOADED],
    [{ mainJobApplied: "NO", grade25: "#N/A" }, LOADED],
    [{ employeeNo: "900777" }, withException("900777")],
    [{ evalTarget: "N" }, LOADED],
    [{ tookExam: false, grade26: null }, LOADED],
    [{ tookExam: false, grade26: null, certEvalTarget: "N" }, LOADED],
  ];
  const seen = new Set<string>();
  for (const [over, settings] of samples) {
    const j = judgeCase(facts(over), settings);
    const [pmds, send, hatched] = expected[j.caseCode!];
    assert.equal(j.pmds, pmds, j.caseCode!);
    assert.equal(j.sendReport, send, j.caseCode!);
    assert.equal(j.hatched, hatched, j.caseCode!);
    seen.add(j.caseCode!);
  }
  assert.equal(seen.size, 8);
});

test("반영 등급: A · E = 25 · 26년 중 높은 것, B 계열 · D2 = 25년(없으면 무등급), C · D1 = 없음", () => {
  const a1 = judgeCase(facts({ grade25: "Advanced", grade26: "Basic" }), LOADED);
  assert.deepEqual([a1.reflectedGrade, a1.reflectedYear, a1.reflectedSource], ["Advanced", 2025, "previous"]);
  const a2 = judgeCase(facts({ grade25: "Basic", grade26: "Basic" }), LOADED);
  assert.deepEqual([a2.reflectedGrade, a2.reflectedYear, a2.reflectedSource], ["Basic", 2026, "current"], "같으면 26년");
  const a3 = judgeCase(facts({ grade25: "", grade26: "Expert" }), LOADED);
  assert.deepEqual([a3.reflectedGrade, a3.reflectedSource, a3.grade25Missing], ["Expert", "current", true]);

  const b11 = judgeCase(facts({ mainJobApplied: "NO", grade25: "Advanced", grade26: "Expert" }), LOADED);
  assert.deepEqual([b11.caseCode, b11.reflectedGrade, b11.reflectedYear, b11.reflectedSource], ["B1-1", "Advanced", 2025, "previous"]);
  assert.equal(b11.multiskillEligible, true);
  assert.equal(b11.otherFieldGrade26, "Expert");
  assert.equal(b11.otherFieldMultiskillGrade, true);

  const d2 = judgeCase(facts({ tookExam: false, grade26: null, grade25: "#N/A" }), LOADED);
  assert.deepEqual([d2.caseCode, d2.reflectedGrade, d2.reflectedSource, d2.grade25Missing], ["D2", "무등급", "previous", true]);

  const e = judgeCase(facts({ employeeNo: "900777", grade25: "Expert", grade26: "Basic" }), withException("900777"));
  assert.deepEqual([e.caseCode, e.reflectedGrade, e.reflectedYear, e.reflectedSource], ["E", "Expert", 2025, "previous"]);
  assert.equal(e.otherFieldGrade26, null, "E는 타 분야 등급으로 보지 않는다");

  for (const over of [{ evalTarget: "N" }, { tookExam: false, grade26: null, evalTarget: "N" }]) {
    const j = judgeCase(facts(over), LOADED);
    assert.equal(j.reflectedGrade, null, j.caseCode!);
    assert.equal(j.reflectedSource, null);
    assert.equal(j.reflectedTargetAchieved, null);
  }
});

// J116 (Contoso 고객 담당자 12/4 Teams): E는 26년 응시 분야 등급을 유효하게 보고 25년 등급과 비교해, A처럼 높은 등급(같으면 26년)을 반영한다.
// Contoso가 말한 E: 25년 주 · 응시 PM → 26년 주 SW(SE)로 바뀌었지만 26년도 PM으로 응시
test("J116: E 반영 등급은 A와 같이 25 · 26년 중 높은 등급, 같거나 25년이 무등급이면 26년", () => {
  const settings = withException("900777");
  const pm: Partial<JudgingFacts> = { employeeNo: "900777", mainField: "SW(SE)", mainJobApplied: "NO", appliedField: "PM", field25: "PM", detail25: "" };
  const rows: [string, string, Grade, Grade, number, string, boolean][] = [
    ["25 > 26 → 25년", "Expert", "Advanced", "Expert", 2025, "previous", false],
    ["25 < 26 → 26년", "Basic", "Advanced", "Advanced", 2026, "current", false],
    ["같으면 26년", "Advanced", "Advanced", "Advanced", 2026, "current", false],
    ["25년 빈칸(무등급) → 26년", "", "Basic", "Basic", 2026, "current", true],
    ["25년 #N/A(무등급) → 26년", "#N/A", "무등급", "무등급", 2026, "current", true],
  ];
  for (const [name, grade25, grade26, grade, year, source, missing] of rows) {
    const j = judgeCase(facts({ ...pm, grade25, grade26 }), settings);
    assert.deepEqual([j.status, j.caseCode, j.reflectedGrade, j.reflectedYear, j.reflectedSource, j.grade25Missing], ["decided", "E", grade, year, source, missing], name);
    assert.deepEqual([j.multiskillEligible, j.pmds, j.otherFieldGrade26], [false, "O", null], name);
    assert.deepEqual(j.warnings, [], `${name}: 25년 기술분야 = 응시 분야라 경고 없음`);
  }
  const held = judgeCase(facts({ ...pm, grade25: "S", grade26: "Advanced" }), settings);
  assert.deepEqual([held.status, held.caseCode, held.reflectedGrade], ["held", null, null], "25년 등급을 읽지 못하면 A처럼 보류");
  assert.match(held.holdReasons[0], /25년 등급 값 「S」/);
  // 25년 기술분야가 응시 분야와 다르면 Case는 그대로 두고 확인 필요만 남긴다 (주 기술분야와 다른 것은 E의 정의라 경고하지 않는다)
  const other25 = judgeCase(facts({ ...pm, field25: "SW", detail25: "WEB", grade25: "Advanced", grade26: "Basic" }), settings);
  assert.deepEqual([other25.caseCode, other25.reflectedGrade, other25.reflectedYear], ["E", "Advanced", 2025]);
  assert.deepEqual(other25.warnings, ["25년 기술분야(SW/WEB)가 응시 분야(PM)와 달라도 「3. 25년 등급」을 26년 응시 분야 등급과 비교했습니다 (Contoso 확인 필요)"]);
});

test("④ Target: Jr.Specialist · Specialist = Basic, Professional · 리더 = Advanced", () => {
  const junior = judgeCase(facts({ mainJobApplied: "NO", grade25: "Basic", grade26: "Advanced" }), LOADED);
  assert.deepEqual([junior.rankGroup, junior.targetGrade, junior.target25Achieved, junior.caseCode], ["junior", "Basic", true, "B1-1"]);
  const pro = judgeCase(facts({ rank: "Professional", mainJobApplied: "NO", grade25: "Basic", grade26: "Basic" }), LOADED);
  assert.deepEqual([pro.rankGroup, pro.targetGrade, pro.target25Achieved, pro.caseCode], ["professional", "Advanced", false, "B2"]);
  const lead = judgeCase(facts({ careerPath: "Manager", mainJobApplied: "NO", grade25: "Advanced", grade26: "무등급" }), LOADED);
  assert.deepEqual([lead.rankGroup, lead.targetGrade, lead.caseCode], ["leader", "Advanced", "B1-2"]);
  assert.equal(lead.reflectedTargetAchieved, true);
});

test("⑤ 멀티스킬 기준은 26년 응시 분야 Advanced 이상이다 (J113, Contoso 12/2 요청 5): Basic · 무등급은 B1-2, Advanced · Expert는 B1-1", () => {
  const other: Partial<JudgingFacts> = { mainJobApplied: "NO", appliedField: "ERP-FI", grade25: "Basic" };
  const rows: [Grade, string, boolean][] = [["무등급", "B1-2", false], ["Basic", "B1-2", false], ["Advanced", "B1-1", true], ["Expert", "B1-1", true]];
  for (const [grade26, code, multiskill] of rows) {
    const j = judgeCase(facts({ ...other, grade26 }), LOADED);
    assert.deepEqual([j.caseCode, j.multiskillEligible, j.otherFieldMultiskillGrade], [code, multiskill, multiskill], grade26);
    assert.ok(j.steps.includes(`⑤ 26년 응시 분야 ${grade26} ${multiskill ? "≥" : "<"} Advanced`), j.steps.join(" / "));
  }
  // 26년 등급은 반올림한 최종점수로 정한 등급이다 (요청 3): 74.5 → 75 → Advanced → B1-1, 74.4 → 74 → Basic → B1-2
  const rounded: [number, number, Grade, string][] = [[74.5, 75, "Advanced", "B1-1"], [74.4, 74, "Basic", "B1-2"]];
  for (const [mainRaw, finalScore, grade, code] of rounded) {
    const s = computeScore({ stdField: "ERP-FI", mainRaw, vibeConverted: null, hasBonusCert: false, isVibe: false });
    assert.deepEqual([s.finalScore, s.grade], [finalScore, grade], String(mainRaw));
    assert.equal(judgeCase(facts({ ...other, grade26: s.grade }), LOADED).caseCode, code, String(mainRaw));
  }
});

test("리더는 경력경로 Manager가 먼저다. 경력경로 열이 없을 때만 리더 여부 열을 본다", () => {
  const byPath = judgeCase(facts({ careerPath: "Manager", leaderFlag: false, rank: "Specialist" }), LOADED);
  assert.deepEqual([byPath.isLeader, byPath.leaderSource, byPath.rankGroup], [true, "경력경로", "leader"]);
  const notManager = judgeCase(facts({ careerPath: "Specialist", leaderFlag: true }), LOADED);
  assert.deepEqual([notManager.isLeader, notManager.leaderSource], [false, "경력경로"], "경력경로가 있으면 리더 여부 열은 무시");
  const blankPath = judgeCase(facts({ careerPath: "", leaderFlag: true }), LOADED);
  assert.equal(blankPath.isLeader, false, "경력경로 열이 있는데 빈 칸이면 리더 아님");
  const noColumn = judgeCase(facts({ careerPath: null, leaderFlag: true }), LOADED);
  assert.deepEqual([noColumn.isLeader, noColumn.leaderSource], [true, "리더여부"]);
  const nothing = judgeCase(facts({ careerPath: null, leaderFlag: null }), LOADED);
  assert.deepEqual([nothing.isLeader, nothing.leaderSource], [false, "없음"]);
});

test("주 직무 신청여부: OK · YES · Y = YES, NO · N = NO (Contoso 실제 파일 값 OK, 사용자 임시 기준)", () => {
  for (const v of ["OK", "ok", " YES ", "Y", "O"]) assert.equal(yesNoOf(v), true, v);
  for (const v of ["NO", "n", "X"]) assert.equal(yesNoOf(v), false, v);
  for (const v of ["", " ", "#N/A", null, undefined]) assert.equal(yesNoOf(v), null, String(v));
  assert.equal(yesNoOf("미정"), "invalid");
  assert.equal(judgeCase(facts({ mainJobApplied: "YES" }), LOADED).caseCode, "A");
});

test("25년 등급 #N/A · 빈 칸 = 무등급", () => {
  assert.deepEqual(grade25Of("#N/A"), { grade: "무등급", missing: true });
  assert.deepEqual(grade25Of(""), { grade: "무등급", missing: true });
  assert.deepEqual(grade25Of("advanced"), { grade: "Advanced", missing: false });
  assert.deepEqual(grade25Of("무등급"), { grade: "무등급", missing: false });
  assert.equal(grade25Of("2등급"), null);
  const b2 = judgeCase(facts({ mainJobApplied: "NO", grade25: "#N/A" }), LOADED);
  assert.deepEqual([b2.caseCode, b2.grade25, b2.target25Achieved], ["B2", "무등급", false]);
});

test("SW 안 트랙 이동(SW(SE) ↔ SW(BA))도 타 분야 응시다 (주 직무 신청여부 NO)", () => {
  const seToBa = judgeCase(facts({ mainField: "SW(SE)", appliedField: "SW(BA)", mainJobApplied: "NO", grade25: "Basic", grade26: "Advanced" }), LOADED);
  assert.equal(seToBa.caseCode, "B1-1");
  assert.equal(seToBa.mainFieldGroup, "SW(SE)");
  assert.equal(seToBa.appliedFieldGroup, "SW(BA)");
  assert.deepEqual(seToBa.warnings, [], "분야 묶음이 달라 경고가 없다");
  const baToSe = judgeCase(facts({ mainField: "SW(BA)", appliedField: "SW(SE)(Web 개발)", field25: "SW", detail25: "BA", mainJobApplied: "NO", grade25: "Basic", grade26: "무등급" }), LOADED);
  assert.equal(baToSe.caseCode, "B1-2");
  assert.equal(baToSe.field25MatchesMain, true);
});

test("분야 묶음 이름: 인사 기술분야 · 26년 신청 분야 · 25년 기술분야+세부분야", () => {
  const same: [string, string, string][] = [
    ["SW(SE)", "SW(SE)(Web 개발)", "SW(SE)"], ["SW(SE)", "SW(APP)", "SW(SE)"], ["SW(BA)", "SW(BA)", "SW(BA)"],
    ["ERP", "ERP-FI", "ERP"], ["Security", "Security(개인정보)", "Security"], ["AI", "AI(AI Agent)", "AI"],
    ["DBA", "DBA(Oracle)", "DBA"], ["DS", "DS(Data Analyst)", "DS"],
  ];
  for (const [a, b, group] of same) {
    assert.equal(fieldGroupOf(a), group, a);
    assert.equal(fieldGroupOf(b), group, b);
  }
  assert.equal(fieldGroupOf("SW", "WEB"), "SW(SE)");
  assert.equal(fieldGroupOf("SW", "BA"), "SW(BA)");
  assert.equal(fieldGroupOf("Network"), "N/W");
  assert.equal(fieldGroupOf("Data Engineering"), "DE");
  assert.equal(fieldGroupOf("Data Science"), "DS");
  assert.equal(fieldGroupOf("Data Architect"), "DA");
  assert.equal(fieldGroupOf(""), "");
});

test("직무변경 예외(③-0)는 설정 목록의 사번으로만 정한다", () => {
  const settings = withException("0900777", " 900888 ");
  assert.equal(judgeCase(facts({ employeeNo: "900777" }), settings).caseCode, "E", "앞의 0 · 공백 무시");
  assert.equal(judgeCase(facts({ employeeNo: "900888.0" }), settings).caseCode, "E", "Excel 숫자 표기");
  assert.equal(judgeCase(facts({ employeeNo: "900999" }), settings).caseCode, "A");
  const notTarget = judgeCase(facts({ employeeNo: "900777", evalTarget: "N" }), settings);
  assert.equal(notTarget.caseCode, "C", "② 평가 비대상이 먼저");
  const notTaken = judgeCase(facts({ employeeNo: "900777", tookExam: false, grade26: null }), settings);
  assert.equal(notTaken.caseCode, "D2", "① 미응시가 먼저");
  assert.equal(judgeCase(facts({ employeeNo: "900777" }), settings).exceptionsVersion, 3);
  assert.deepEqual(unmatchedExceptions(settings, ["900777", "123"]), [" 900888 "]);
  assert.equal(employeeNoKey(" 0012 "), "12");
});

test("예외 목록을 읽지 못하면 예외 없이 판정하고 경고를 남긴다", () => {
  const j = judgeCase(facts({ employeeNo: "900777" }), NO_JUDGING_SETTINGS);
  assert.equal(j.caseCode, "A");
  assert.equal(j.exceptionsLoaded, false);
  assert.ok(j.warnings.some((w) => w.includes("예외 목록")));
  assert.ok(!judgeCase(facts(), LOADED).warnings.some((w) => w.includes("예외 목록")));
});

test("판정에 필요한 값이 없으면 판정 보류 + 사유", () => {
  const blankTarget = judgeCase(facts({ evalTarget: "" }), LOADED);
  assert.deepEqual([blankTarget.status, blankTarget.caseCode, blankTarget.caseLabel, blankTarget.pmds], ["held", null, "판정 보류", null]);
  assert.match(blankTarget.holdReasons[0], /평가 대상 여부/);
  assert.equal(blankTarget.sendReport, true, "응시자는 결과지를 만들되 검수에서 확인");
  assert.equal(blankTarget.reflectedGrade, null);

  const blankBoth = judgeCase(facts({ tookExam: false, grade26: null, evalTarget: "", certEvalTarget: "N" }), LOADED);
  assert.equal(blankBoth.caseCode, "D1", "한쪽이 N이면 비대상으로 정해진다");

  const blankMainJob = judgeCase(facts({ mainJobApplied: "" }), LOADED);
  assert.equal(blankMainJob.status, "held");
  assert.match(blankMainJob.holdReasons[0], /주 직무 신청여부/);
  const oddMainJob = judgeCase(facts({ mainJobApplied: "보류" }), LOADED);
  assert.match(oddMainJob.holdReasons[0], /YES · NO/);
  assert.equal(judgeCase(facts({ mainJobApplied: "", evalTarget: "N" }), LOADED).caseCode, "C", "비대상이면 주직무는 보지 않는다");
  assert.equal(judgeCase(facts({ tookExam: false, grade26: null, mainJobApplied: "" }), LOADED).caseCode, "D2", "미응시자도 주직무는 보지 않는다");

  const oddGrade = judgeCase(facts({ grade25: "S" }), LOADED);
  assert.equal(oddGrade.status, "held");
  assert.match(oddGrade.holdReasons[0], /25년 등급/);

  const noGrade26 = judgeCase(facts({ grade26: null }), LOADED);
  assert.equal(noGrade26.status, "held");
  const notTakenHeld = judgeCase(facts({ tookExam: false, grade26: null, evalTarget: "" }), LOADED);
  assert.equal(notTakenHeld.sendReport, false);
  assert.match(judgmentSummary(blankTarget), /^판정 보류 · /);
});

test("평가 대상 두 칸(6 · 7번)이 모두 비면 평가 비대상 (Contoso 11/9 회신 7번)", () => {
  const blank = { evalTarget: "", certEvalTarget: " ", mainField: "", mainJobApplied: "" };
  const took = judgeCase(facts({ ...blank, appliedField: "SW(BA)" }), LOADED);
  assert.deepEqual([took.status, took.caseCode, took.evalTarget, took.sendReport, took.hatched, took.pmds], ["decided", "C", false, true, true, "X"]);
  assert.ok(took.steps.includes("② 평가 비대상(6·7번 빈칸, Contoso 회신 7번)"));
  const notTaken = judgeCase(facts({ ...blank, tookExam: false, grade26: null }), LOADED);
  assert.deepEqual([notTaken.caseCode, notTaken.sendReport], ["D1", false]);
  assert.ok(notTaken.steps.includes("② 평가 비대상(6·7번 빈칸, Contoso 회신 7번)"));
  assert.equal(judgeCase(facts({ evalTarget: "", certEvalTarget: "" }), LOADED).caseCode, "C", "주 기술분야가 있어도 두 칸이 비면 비대상");
  // 그대로: 하나라도 N이면 비대상, 한 칸만 비고 나머지가 Y이거나 Y · N이 아닌 값은 판정 보류
  const oneN = judgeCase(facts({ evalTarget: "", certEvalTarget: "N" }), LOADED);
  assert.deepEqual([oneN.caseCode, oneN.steps.includes("② 평가 비대상")], ["C", true]);
  assert.equal(judgeCase(facts({ evalTarget: "", certEvalTarget: "Y" }), LOADED).status, "held");
  assert.equal(judgeCase(facts({ evalTarget: "Y", certEvalTarget: "" }), LOADED).status, "held");
  assert.equal(judgeCase(facts({ evalTarget: "?", certEvalTarget: "" }), LOADED).status, "held");
  // 평가 대상 열이 인사 파일에 없으면 빈 칸을 비대상으로 보지 않는다
  assert.equal(judgeCase(facts({ ...blank, evalColumnsPresent: false }), LOADED).status, "held");
});

test("확인이 필요한 점은 경고로 남기되 Case는 바꾸지 않는다", () => {
  const mismatch25 = judgeCase(facts({ field25: "ERP", detail25: "", grade25: "Advanced" }), LOADED);
  assert.equal(mismatch25.caseCode, "A");
  assert.equal(mismatch25.field25MatchesMain, false);
  assert.ok(mismatch25.warnings.some((w) => w.includes("Contoso 확인 필요")));
  const yesButOther = judgeCase(facts({ appliedField: "AI(AI Agent)" }), LOADED);
  assert.equal(yesButOther.caseCode, "A");
  assert.ok(yesButOther.warnings.some((w) => w.includes("YES인데")));
  const noButSame = judgeCase(facts({ mainJobApplied: "NO", grade26: "Advanced" }), LOADED);
  assert.equal(noButSame.caseCode, "B1-1");
  assert.ok(noButSame.warnings.some((w) => w.includes("NO인데")));
});

test("Case별 인원 집계와 요약 문구", () => {
  const list = [judgeCase(facts(), LOADED), judgeCase(facts(), LOADED), judgeCase(facts({ evalTarget: "" }), LOADED), judgeCase(facts({ evalTarget: "N" }), LOADED)];
  const counts = caseCounts(list);
  assert.equal(counts.A, 2);
  assert.equal(counts.C, 1);
  assert.equal(counts.held, 1);
  assert.equal(counts.D1, 0);
  assert.equal(judgmentSummary(list[0]), "Case A · 주 기술분야 응시자 · 반영 등급 Advanced(2026년) · 역량평가(PMDS) 반영 O");
  assert.equal(judgmentSummary(list[3]), "Case C · 역량평가 비대상 응시자 · 역량평가 미반영 · 역량평가(PMDS) 반영 X");
});

// 요청서 1-1 시트 M30~M35 예상 결과지 이미지(01-③ · 01-④)의 예시를 판정 재료로 옮긴 것. 결과지가 그리는 값(카드 · 반영 등급 · 가점 · 음영)을 판정이 모두 담는지 본다
test("요청서 1-1 예상 결과지 이미지의 예시가 Case · 반영 등급 · 가점 · 음영을 이미지대로 낸다", () => {
  const pro = { rank: "Professional", careerPath: "Expert" };
  // A (M30): SW(WEB) 25 Basic 72 → 26 Advanced 85.6, 높은 26년 Advanced 반영
  const a = judgeCase(facts({ ...pro, mainField: "SW(SE)", appliedField: "SW(SE)(Web 개발)", grade25: "Basic", grade26: "Advanced" }), LOADED);
  assert.deepEqual([a.caseCode, a.reflectedGrade, a.reflectedYear, a.reflectedSource, a.targetGrade, a.hatched], ["A", "Advanced", 2026, "current", "Advanced", false]);
  // B1-1 (M31, J113 12/2 판정 표): 주 기술분야 DS 25 Advanced 82 반영, 응시 분야 ERP-FI Advanced 78 → 멀티스킬 +1 (11/9 그림의 Basic 68은 J113부터 B1-2)
  const b11 = judgeCase(facts({ ...pro, mainField: "DS", mainJobApplied: "NO", appliedField: "ERP-FI",   field25: "DS", detail25: "", grade25: "Advanced", grade26: "Advanced" }), LOADED);
  assert.deepEqual([b11.caseCode, b11.reflectedGrade, b11.reflectedYear, b11.reflectedSource, b11.multiskillEligible, b11.otherFieldGrade26, b11.mainField, b11.appliedField],
      ["B1-1", "Advanced", 2025, "previous", true, "Advanced", "DS", "ERP-FI"]);
  // B1-2 (M32): 같은 사람이 ERP-FI 무등급 52 → 가점 없음, 25년 Advanced 반영
  const b12 = judgeCase(facts({ ...pro, mainField: "DS", mainJobApplied: "NO", appliedField: "ERP-FI", field25: "DS", detail25: "", grade25: "Advanced", grade26: "무등급" }), LOADED);
  assert.deepEqual([b12.caseCode, b12.reflectedGrade, b12.multiskillEligible, b12.otherFieldMultiskillGrade], ["B1-2", "Advanced", false, false]);
  // B2 (M33): 주 기술분야 25 Basic 68 < Target Advanced, PM Advanced 80은 불인정 → 25년 Basic 반영
  const b2 = judgeCase(facts({ ...pro, mainField: "SW(BA)", mainJobApplied: "NO", appliedField: "PM", field25: "SW", detail25: "BA", grade25: "Basic", grade26: "Advanced" }), LOADED);
  assert.deepEqual([b2.caseCode, b2.reflectedGrade, b2.reflectedSource, b2.reflectedTargetAchieved, b2.multiskillEligible, b2.targetGrade], ["B2", "Basic", "previous", false, false, "Advanced"]);
  // E (M34, A와 같은 그림): 25 Basic < 26 Advanced라 26년 응시 분야 등급 반영(J116부터 높은 등급), 헤더는 응시 분야
  const e = judgeCase(facts({ ...pro, employeeNo: "900555", mainField: "DS", mainJobApplied: "NO", appliedField: "SW(SE)(Web 개발)", grade25: "Basic", grade26: "Advanced" }), withException("900555"));
  assert.deepEqual([e.caseCode, e.reflectedGrade, e.reflectedSource, e.appliedField, e.sendReport], ["E", "Advanced", "current", "SW(SE)(Web 개발)", true]);
  // C (M35): Jr.Specialist · Specialist 기준 Cloud 무등급, 평가 비대상 → 결과지는 발송하되 01-④ 음영, 반영 X
  const c = judgeCase(facts({ rank: "Specialist", careerPath: "Specialist", mainField: "Cloud", appliedField: "Cloud", grade25: "무등급", grade26: "무등급", certEvalTarget: "N" }), LOADED);
  assert.deepEqual([c.caseCode, c.rankGroup, c.hatched, c.sendReport, c.pmds, c.reflectedGrade], ["C", "junior", true, true, "X", null]);
});

test("평가 비대상 까닭은 Contoso 11/17 회신 표대로 6번만 · 7번만 · 둘 다로 나뉘고, 대상 · 판정 보류는 없다", () => {
  const rows: [string, string, string | null][] = [
    ["Y", "Y", null], ["N", "Y", "eval"], ["N", "", "eval"], ["Y", "N", "cert"], ["", "N", "cert"], ["N", "N", "both"], ["", "", "both"],
    ["Y", "", null], ["", "Y", null],
  ];
  for (const [evalTarget, certEvalTarget, reason] of rows) {
    const j = judgeCase(facts({ evalTarget, certEvalTarget }), LOADED);
    assert.equal(j.notTargetReason, reason, `6번 ${evalTarget || "빈칸"} · 7번 ${certEvalTarget || "빈칸"}`);
    assert.equal(j.hatched, reason !== null);
  }
});
