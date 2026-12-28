// 결과지 Case별 표시 (Contoso 11/9 최종 요청서 시트 1-3 「B. 표시 유형별 규칙」 · 시트 1-1 C표 예상 이미지). 이름 · 사번은 가짜 값만 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { CASE_CODES, type JudgingSettings } from "../src/domain/caseJudging.ts";
import { reportInputFromCandidate, score25Of } from "../src/domain/fromCandidate.ts";
import { buildReportModel } from "../src/domain/reportModel.ts";
import {
  DISPLAY_TYPE_OF_CASE, FOOTNOTE_BASIC, caseTrendOf, competencyColumnOf, footnoteMainOnly, footnoteMultiskill, footnoteNotTarget,
  reportCaseView, reportDisplayType, type CaseViewInput,
} from "../src/domain/reportCaseView.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
const settings: JudgingSettings = { jobChangeEmployeeNos: [], version: null, loaded: true };
const profile = (over: Record<string, string> = {}) => ({
  경력경로: "", 리더여부: "N", "26년평가대상자": "Y", "26년기술인증제평가대상자": "Y", 주기술분야: "Cloud", 주직무신청여부: "YES",
  "25년기술분야": "Cloud", "25년세부분야": "", "25년등급": "Basic", "25년점수": "", 응시분야: "Cloud", ...over,
});
const candidate = (over: Partial<CandidateRecord> = {}) => ({
  name: "가상인물", rank: "Professional", track: "Cloud", mainExamRaw: 68, vibeConverted: null, finalGrade: "Basic",
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [], skills: [],
  employeeNo: "900801", profile: profile(), ...over,
}) as unknown as CandidateRecord;
const modelOf = (c: CandidateRecord, s: JudgingSettings = settings) => buildReportModel(reportInputFromCandidate(c, batch, s));
const cards = (m: ReturnType<typeof modelOf>) => m.trend.map((t) => [t.year, t.grade, t.scoreText, t.reflected, t.tone, t.tag, t.label]);

// 시트 1-1 C표 B1-1 · B1-2 · B2 예시: 주 기술분야 DS(25년), 26년 ERP-FI 응시
const otherField = (over: Record<string, string>, finalGrade: string, mainExamRaw: number) => candidate({
  track: "ERP-FI", finalGrade, mainExamRaw,
  profile: profile({ 주기술분야: "DS", 주직무신청여부: "NO", "25년기술분야": "DS", "25년등급": "Advanced", "25년점수": "82", 응시분야: "ERP-FI", ...over }),
} as Partial<CandidateRecord>);

test("Case → 표시 유형: A · E 기본, B1-1 멀티스킬 +1, B1-2 미취득, B2 타분야 불인정, C 음영, D1 · D2는 결과지가 없다", () => {
  assert.deepEqual(Object.keys(DISPLAY_TYPE_OF_CASE).sort(), [...CASE_CODES].sort());
  assert.deepEqual(CASE_CODES.map((code) => [code, reportDisplayType({ status: "decided", caseCode: code })]), [
    ["A", "basic"], ["B1-1", "multiskillPlus"], ["B1-2", "multiskillNone"], ["B2", "otherFieldRejected"], ["E", "basic"], ["C", "hatched"], ["D2", null], ["D1", null],
  ]);
  assert.equal(reportDisplayType(null), null);
  assert.equal(reportDisplayType({ status: "held", caseCode: null }), null, "판정 보류는 지금 그림 그대로");
});

test("판정 재료가 없는 예전 자료는 카드 · 문구 · dot이 예전 그대로다 (분야 줄 없음, 같은 분야 직전년도 · 올해 중 높은 쪽에 태그)", () => {
  const m = buildReportModel(reportInputFromCandidate(candidate({
    profile: { 리더여부: "N" }, yearlyTrend: [{ year: 2025, score: 81.6, grade: "Advanced" }],
  } as unknown as Partial<CandidateRecord>), batch, settings));
  assert.equal(m.judgment, null);
  assert.deepEqual(cards(m), [[2025, "Advanced", "81.6", true, "reflected", "2026년 역량평가 반영", null], [2026, "Basic", "68", false, null, null, null]]);
  const v = reportCaseView(m);
  assert.deepEqual([v.type, v.headerField, v.ruleCaption, v.ruleNote, v.footnote], [null, "Cloud", "Professional 기준", null, FOOTNOTE_BASIC]);
  assert.deepEqual(v.marks, { level: m.competency.level, baseLevel: null, plus: false });
});

test("[기본] A: 25 · 26년 중 높은 등급 카드에 금색 태그, 두 카드 모두 분야 줄. 같은 분야 History가 없으면 인사 25년 등급 · 점수로 2025 카드를 채운다", () => {
  const withHistory = modelOf(candidate({ yearlyTrend: [{ year: 2025, score: 81.6, grade: "Advanced" }], profile: profile({ "25년등급": "Advanced" }) } as unknown as Partial<CandidateRecord>));
  assert.equal(withHistory.judgment?.caseCode, "A");
  assert.deepEqual(cards(withHistory), [[2025, "Advanced", "81.6", true, "reflected", "2026년 역량평가 반영", "Cloud"], [2026, "Basic", "68", false, null, null, "Cloud"]]);

  const noHistory = modelOf(candidate({ finalGrade: "무등급", mainExamRaw: 47, profile: profile({ "25년등급": "Advanced", "25년점수": "82.4" }) } as Partial<CandidateRecord>));
  assert.deepEqual(noHistory.reflected, { year: 2025, grade: "Advanced" });
  assert.deepEqual(cards(noHistory), [[2025, "Advanced", "82.4", true, "reflected", "2026년 역량평가 반영", "Cloud"], [2026, "무등급", "47", false, null, null, "Cloud"]]);

  const thisYear = modelOf(candidate({ finalGrade: "Advanced", mainExamRaw: 80, profile: profile({ "25년점수": "70.2" }) }));
  assert.deepEqual(cards(thisYear), [[2025, "Basic", "70.2", false, null, null, "Cloud"], [2026, "Advanced", "80", true, "reflected", "2026년 역량평가 반영", "Cloud"]], "26년이 반영돼도 같은 분야 인사 25년 자료가 있으면 2025 카드(연한 색)를 채운다");
  const v = reportCaseView(thisYear);
  assert.deepEqual([v.type, v.headerField, v.ruleCaption, v.ruleNote, v.footnote], ["basic", "Cloud", "Professional 기준", null, FOOTNOTE_BASIC]);

  const blank25 = modelOf(candidate({ finalGrade: "Advanced", mainExamRaw: 80, profile: profile({ "25년등급": "" }) }));
  assert.deepEqual(cards(blank25), [[2026, "Advanced", "80", true, "reflected", "2026년 역량평가 반영", "Cloud"]], "인사 25년 등급이 비어 있으면 2025 카드를 지어내지 않는다");
});

test("[기본] E(직무변경 예외, J116): 25년 · 26년 응시 분야 등급 중 높은 쪽 카드에 태그, 헤더는 응시 분야", () => {
  // Contoso 12/4: 25년 주 · 응시 PM → 26년 주 기술분야는 SW(SE)로 바뀌었지만 26년에도 PM으로 응시
  const s = { ...settings, jobChangeEmployeeNos: ["900801"] };
  const jobChange = (grade25: string, score25: string) => candidate({
    track: "PM", finalGrade: "Advanced", mainExamRaw: 79,
    profile: profile({ 주기술분야: "SW(SE)", 주직무신청여부: "NO", "25년기술분야": "PM", "25년등급": grade25, "25년점수": score25, 응시분야: "PM" }),
  } as Partial<CandidateRecord>);

  const higher25 = modelOf(jobChange("Expert", "88.5"), s);
  assert.equal(higher25.judgment?.caseCode, "E");
  assert.deepEqual(higher25.reflected, { year: 2025, grade: "Expert" });
  assert.deepEqual(cards(higher25), [[2025, "Expert", "88.5", true, "reflected", "2026년 역량평가 반영", "PM"], [2026, "Advanced", "79", false, null, null, "PM"]]);
  assert.deepEqual(higher25.competency, { level: "탁월", points: 5 }, "Professional Expert 5점");
  const v = reportCaseView(higher25);
  assert.deepEqual([v.type, v.headerField, v.ruleNote, v.footnote], ["basic", "PM", null, FOOTNOTE_BASIC]);

  const higher26 = modelOf(jobChange("Basic", "64.2"), s);
  assert.deepEqual(higher26.reflected, { year: 2026, grade: "Advanced" });
  assert.deepEqual(cards(higher26), [[2025, "Basic", "64.2", false, null, null, "PM"], [2026, "Advanced", "79", true, "reflected", "2026년 역량평가 반영", "PM"]]);
  assert.deepEqual(higher26.competency, { level: "양호", points: 3 }, "Professional Advanced 3점, 멀티스킬 가점 없음");
  assert.equal(reportCaseView(higher26).headerField, "PM");
});

test("[멀티스킬 +1] B1-1: 2025 주 기술분야 카드(금색 · 반영) + 2026 응시 분야 카드(남색 · 멀티스킬 +1 · 진한 막대), 헤더 병기 · 패널 남색 상자 · 각주", () => {
  // J113(Contoso 12/2 요청 5 판정 표): 타 기술분야 Advanced 78 → 멀티스킬 +1
  const m = modelOf(otherField({}, "Advanced", 78));
  assert.equal(m.judgment?.caseCode, "B1-1");
  assert.deepEqual(cards(m), [
    [2025, "Advanced", "82", true, "reflected", "2026년 역량평가 반영", "주 기술분야 · DS"],
    [2026, "Advanced", "78", true, "multiskill", "멀티스킬 +1", "응시 분야 · ERP-FI"],
  ]);
  const v = reportCaseView(m);
  assert.equal(v.type, "multiskillPlus");
  assert.equal(v.headerField, "DS / ERP-FI");
  assert.equal(v.ruleCaption, "Professional 기준 · 주 기술분야(DS)");
  assert.equal(v.footnote, "역량평가에는 주 기술분야(DS) 등급이 반영되며, 주 기술분야 Target 등급을 달성 시, 타 기술분야에서 Advanced 이상을 취득한 경우 역량평가 반영 결과에 1점이 가점됩니다 (최대 5점).");
  assert.equal(v.ruleNote?.tone, "multiskill");
  assert.deepEqual(v.ruleNote?.lines, [{ text: "멀티스킬 가점 · ERP-FI Advanced 취득" }, { text: "3점 (양호) ", emph: "+1 → 4점 (우수)" }], "1-2 점수표: Professional Advanced 3점 + 1");
  assert.deepEqual(v.marks, { level: "우수", baseLevel: "양호", plus: true });
  assert.deepEqual(m.competency, { level: "우수", points: 4 });
});

test("[멀티스킬 +1] 01-④ dot: 기본 칸 점선 원 → 최종 칸 ● + 「+1」. 이미 5점(주 기술분야 Expert)이면 칸이 옮겨지지 않는다", () => {
  const base: CaseViewInput = {
    judgment: modelOf(otherField({}, "Advanced", 78)).judgment, stdField: "ERP-FI", groupLabel: "Professional", grade: "Advanced",
    competency: { level: "우수", points: 4 },
    competencyScore: { basePoints: 3, baseLevel: "양호", points: 4, level: "우수", bonusPoints: 1, multiskill: true, capped: false },
  };
  const moved = reportCaseView(base);
  assert.deepEqual(moved.marks, { level: "우수", baseLevel: "양호", plus: true });
  assert.deepEqual(moved.ruleNote?.lines[1], { text: "3점 (양호) ", emph: "+1 → 4점 (우수)" });
  assert.deepEqual(["미흡", "개선필요", "양호", "우수", "탁월"].map((l) => competencyColumnOf(moved.marks, l as never)), [null, null, "base", "final", null]);

  const capped = reportCaseView({ ...base, competency: { level: "탁월", points: 5 }, competencyScore: { basePoints: 5, baseLevel: "탁월", points: 5, level: "탁월", bonusPoints: 0, multiskill: true, capped: true } });
  assert.deepEqual(capped.marks, { level: "탁월", baseLevel: null, plus: false });
  assert.deepEqual(capped.ruleNote?.lines[1], { text: "5점 (탁월) ", emph: "+1 → 5점 (탁월) (최대 5점)" });

  // 주 기술분야 Expert(25년)인 실제 모델: 1-2 점수표가 capped로 돌려준다
  const expert = modelOf(otherField({ "25년등급": "Expert" }, "Advanced", 78));
  assert.equal(expert.judgment?.caseCode, "B1-1");
  assert.deepEqual(reportCaseView(expert).marks, { level: "탁월", baseLevel: null, plus: false });

  const noScore = reportCaseView({ ...base, competencyScore: null });
  assert.deepEqual(noScore.marks, { level: "우수", baseLevel: null, plus: false });
  assert.deepEqual(noScore.ruleNote?.lines[1], { text: "4점 (우수)" }, "점수표 값이 없으면 +1 셈을 지어내지 않는다");
});

test("[멀티스킬 미취득] B1-2: 2026 응시 분야 카드는 회색 · 연한 막대, 패널 회색 상자 「Advanced 미만으로 가점 없음」(J113)", () => {
  const m = modelOf(otherField({}, "무등급", 52));
  assert.equal(m.judgment?.caseCode, "B1-2");
  assert.deepEqual(cards(m), [
    [2025, "Advanced", "82", true, "reflected", "2026년 역량평가 반영", "주 기술분야 · DS"],
    [2026, "무등급", "52", false, "excluded", "멀티스킬 미취득", "응시 분야 · ERP-FI"],
  ]);
  const v = reportCaseView(m);
  assert.equal(v.headerField, "DS / ERP-FI");
  assert.deepEqual(v.marks, { level: m.competency.level, baseLevel: null, plus: false });
  assert.deepEqual(v.ruleNote, { tone: "excluded", lines: [{ text: "멀티스킬 · ERP-FI 무등급" }, { text: `Advanced 미만으로 가점 없음 → ${m.competency.points}점 (${m.competency.level})` }] });
  assert.equal(v.footnote, footnoteMultiskill("DS"));
});

test("[멀티스킬 미취득] J113(Contoso 12/2 요청 5): 타 기술분야 Basic은 B1-2(가점 없음)이고, 26년 등급은 반올림한 최종점수로 정한다(74.5 → 75 Advanced → B1-1)", () => {
  // 판정 표 B1-2: 「멀티스킬 · ○○ Basic / Advanced 미만으로 가점 없음 → 3점 (양호)」. 카드 · 상자 디자인은 B1-2 그대로다
  const basic = modelOf(otherField({}, "Basic", 68));
  assert.equal(basic.judgment?.caseCode, "B1-2");
  assert.deepEqual(cards(basic)[1], [2026, "Basic", "68", false, "excluded", "멀티스킬 미취득", "응시 분야 · ERP-FI"]);
  const v = reportCaseView(basic);
  assert.equal(v.type, "multiskillNone");
  assert.deepEqual(v.ruleNote, { tone: "excluded", lines: [{ text: "멀티스킬 · ERP-FI Basic" }, { text: "Advanced 미만으로 가점 없음 → 3점 (양호)" }] });
  assert.deepEqual(v.marks, { level: "양호", baseLevel: null, plus: false });
  assert.deepEqual(basic.competency, { level: "양호", points: 3 });
  assert.equal(v.footnote, "역량평가에는 주 기술분야(DS) 등급이 반영되며, 주 기술분야 Target 등급을 달성 시, 타 기술분야에서 Advanced 이상을 취득한 경우 역량평가 반영 결과에 1점이 가점됩니다 (최대 5점).");

  const rounded = modelOf(otherField({}, "Advanced", 74.5));
  assert.equal(rounded.judgment?.caseCode, "B1-1");
  assert.deepEqual(cards(rounded)[1], [2026, "Advanced", "75", true, "multiskill", "멀티스킬 +1", "응시 분야 · ERP-FI"]);
  assert.deepEqual(rounded.competency, { level: "우수", points: 4 });
});

test("[타분야 불인정] B2: 25년 주 기술분야 Target 미달 → 응시 분야 카드 회색 「멀티스킬 불인정」, 패널 안내 · 각주는 주 기술분야만", () => {
  const m = modelOf(otherField({ 주기술분야: "SW(BA)", "25년기술분야": "SW(BA)", "25년등급": "Basic", "25년점수": "68" }, "Advanced", 80));
  assert.equal(m.judgment?.caseCode, "B2");
  assert.deepEqual(m.reflected, { year: 2025, grade: "Basic" });
  assert.deepEqual(cards(m), [
    [2025, "Basic", "68", true, "reflected", "2026년 역량평가 반영", "주 기술분야 · SW(BA)"],
    [2026, "Advanced", "80", false, "excluded", "멀티스킬 불인정", "응시 분야 · ERP-FI"],
  ]);
  const v = reportCaseView(m);
  assert.equal(v.ruleCaption, "Professional 기준 · 주 기술분야(SW(BA))");
  assert.deepEqual(v.ruleNote, {
    tone: "excluded",
    lines: [{ text: "주 기술분야 Target 등급(Advanced) 달성 후 응시한 타 기술분야만 멀티스킬로 인정됩니다. 이번 ERP-FI 결과는 역량평가에 반영되지 않습니다." }],
  });
  assert.equal(v.footnote, footnoteMainOnly("SW(BA)"));
  assert.equal(v.footnote, "역량평가에는 주 기술분야(SW(BA)) 등급이 반영됩니다.");
});

test("[음영] C: 기본 규칙대로 그리고(태그 · 금색 열) 음영 표시를 켠다. 각주는 비대상 사유 문구다", () => {
  const m = modelOf(candidate({
    rank: "Specialist", finalGrade: "무등급", mainExamRaw: 55,
    yearlyTrend: [{ year: 2025, score: 47, grade: "무등급" }], profile: profile({ "26년평가대상자": "N", "25년등급": "무등급" }),
  } as unknown as Partial<CandidateRecord>));
  assert.equal(m.judgment?.caseCode, "C");
  assert.equal(m.competencyHatched, true);
  assert.deepEqual(cards(m), [[2025, "무등급", "47", false, null, null, "Cloud"], [2026, "무등급", "55", true, "reflected", "2026년 역량평가 반영", "Cloud"]]);
  const v = reportCaseView(m);
  assert.deepEqual([v.type, v.headerField, v.ruleCaption, v.ruleNote, v.footnote, v.footnoteMark], ["hatched", "Cloud", "Jr.Specialist · Specialist 기준", null, footnoteNotTarget("eval", 2026), "※"]);

  // 시트 1-1 C표 Case C 예시: 같은 분야 History가 없어도 인사 25년 등급 · 점수로 2025 카드를 채우고, 같은 등급이면 올해 카드에 태그
  const noHistory = (grade25: string, over: Record<string, string> = {}) => modelOf(candidate({
    rank: "Specialist", finalGrade: "무등급", mainExamRaw: 55, profile: profile({ "26년평가대상자": "N", "25년등급": grade25, "25년점수": "47", ...over }),
  } as Partial<CandidateRecord>));
  assert.deepEqual(cards(noHistory("무등급")), [[2025, "무등급", "47", false, null, null, "Cloud"], [2026, "무등급", "55", true, "reflected", "2026년 역량평가 반영", "Cloud"]]);
  assert.deepEqual(cards(noHistory("Basic")), [[2025, "Basic", "47", true, "reflected", "2026년 역량평가 반영", "Cloud"], [2026, "무등급", "55", false, null, null, "Cloud"]], "25년이 높으면 2025 카드에 태그");
  assert.deepEqual(cards(noHistory("Basic", { "25년기술분야": "DS" })).map((c) => c[0]), [2026], "25년 기술분야가 다르면 2025 카드를 채우지 않는다");
  assert.deepEqual(cards(noHistory("", { "25년점수": "" })).map((c) => c[0]), [2026], "인사 25년 등급이 비어 있으면 채우지 않는다");
});

test("2025 주 기술분야 카드 점수는 인사 「25년 점수」(없거나 숫자가 아니면 「-」), 화면 점수 규칙(소수 첫째 자리 아래 버림)을 따른다", () => {
  assert.equal(score25Of({ profile: { "25년점수": " 1,082.9 " } }), 1082.9);
  assert.equal(score25Of({ profile: { "25년점수": "-" } }), null);
  assert.equal(score25Of({ profile: {} }), null);
  assert.equal(score25Of({}), null);
  const blank = modelOf(otherField({ "25년점수": "" }, "Basic", 68));
  assert.deepEqual([blank.trend[0].scoreText, blank.trend[0].score], ["-", 0]);
  const judgment = blank.judgment;
  const trend = caseTrendOf([{ year: 2026, score: 68, scoreText: "68", grade: "Basic", reflected: false }], { year: 2026, judgment, stdField: "ERP-FI", score25: 79.99 });
  assert.equal(trend[0].scoreText, "79.9");
});

// Contoso 고객 담당자 11/17 회신(E-1): 비대상자는 기본 각주 대신 까닭별 사유 문구(「※」)를 쓴다. 대상자(Y · Y)는 지금 각주 그대로
test("평가 비대상자 각주는 6 · 7번 값에 따른 Contoso 회신 문구이고, 연도는 결과지 연도다 (E-1)", () => {
  const footOf = (a: string, b: string) => {
    const v = reportCaseView(modelOf(candidate({ profile: profile({ "26년평가대상자": a, "26년기술인증제평가대상자": b }) })));
    return `${v.footnoteMark} ${v.footnote}`;
  };
  const EVAL = "※ 2026년 역량평가 대상자가 아니므로 이번 기술인증제 결과는 역량평가에 반영되지 않습니다.";
  const CERT = "※ 2026년 기술인증제 평가 대상자가 아니므로 이번 기술인증제 결과는 역량평가에 반영되지 않습니다.";
  const BOTH = "※ 2026년 역량평가 및 기술인증제 평가 대상자가 아니므로 이번 기술인증제 결과는 역량평가에 반영되지 않습니다.";
  assert.equal(footOf("Y", "Y"), `* ${FOOTNOTE_BASIC}`);
  for (const [a, b, text] of [["N", "Y", EVAL], ["N", "", EVAL], ["Y", "N", CERT], ["", "N", CERT], ["N", "N", BOTH], ["", "", BOTH]]) assert.equal(footOf(a, b), text, `${a || "빈칸"} · ${b || "빈칸"}`);
  assert.equal(footnoteNotTarget("cert", 2027), "2027년 기술인증제 평가 대상자가 아니므로 이번 기술인증제 결과는 역량평가에 반영되지 않습니다.");
  // 판정이 없는 예전 자료도 N인 칸에 따라 같은 문구를 쓴다
  const legacy = reportCaseView(modelOf(candidate({ profile: profile({ 주직무신청여부: "", "26년평가대상자": "Y", "26년기술인증제평가대상자": "N" }) })));
  assert.deepEqual([legacy.footnoteMark, legacy.footnote], ["※", footnoteNotTarget("cert", 2026)]);
});
