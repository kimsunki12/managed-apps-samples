import { test } from "node:test";
import assert from "node:assert/strict";
import { REPORT_FOOTER, buildReportModel, type ReportInput } from "../src/domain/reportModel.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";

const base: ReportInput = {
  name: "김민수", rank: "Professional", isLeader: false, stdField: "SW(WEB)", roundLabel: "1차 (26.10.21)",
  mainRaw: 82, vibeConverted: 15, bonusCerts: [{ name: "PCCP Lv.3", points: 5 }],
  lastYear: { year: 2025, score: 72, grade: "Basic" }, year: 2026,
  skills: [
    { name: "방법론·프로세스 모델링 분석", earned: 20, max: 20, breakdown: { objCorrect: 4, objTotal: 4, essayEarned: 0, essayMax: 0 }, comment: "" },
    { name: "화면설계·프로세스 모델링 설계", earned: 27, max: 35, breakdown: { objCorrect: 2, objTotal: 3, essayEarned: 17, essayMax: 20 }, comment: "" },
    { name: "업무 컨설팅 및 사업화 전략 수립", earned: 0, max: 0, comment: "" },
  ],
  overallComment: "", strengths: [], improvements: [],
};

// 결정기록 J73: 2026년은 바이브를 반영하지 않아 바이브 양식 샘플은 바이브를 반영하는 2027년으로 본다
test("대상자 샘플 값이 결과지와 같다", () => {
  const m = buildReportModel({ ...base, year: 2027 });
  assert.equal(m.mainWeightedText, "65.6");
  assert.equal(m.finalScoreText, "86");
  assert.equal(m.grade, "Advanced");
  assert.equal(m.gradeRangeText, "75점 이상 90점 미만");
  assert.equal(m.targetOk, true);
  assert.equal(m.competency.level, "양호");
  assert.equal(m.pointsToNextText, "4");
  assert.deepEqual(m.trend.map((t) => t.score), [72, 86]);
  const off = buildReportModel(base);
  assert.deepEqual([off.isVibe, off.mainWeightedText, off.finalScoreText, off.grade], [false, "82", "87", "Advanced"], "2026년: 본진단 100% + 가점, 바이브 없음");
});

test("문항 없는 스킬은 빠지고, 서술형 포함 정답률은 점수 기준 (화면설계 27/35 = 77% 강점)", () => {
  const m = buildReportModel(base);
  assert.equal(m.skills.length, 2);
  const s = m.skills[1];
  assert.equal(s.rateText, "77%");
  assert.equal(s.level, "강점");
  assert.equal(s.detail, "객·단 2/3개 · 서술형 17/20점");
});

test("리더는 가중치 10%, Target Advanced", () => {
  const m = buildReportModel({ ...base, rank: "Specialist", isLeader: true, mainRaw: 70, vibeConverted: 0, bonusCerts: [] });
  assert.equal(m.weightPct, 10);
  assert.equal(m.target, "Advanced");
  assert.equal(m.targetOk, false);
});

test("유형 내역이 없으면 득점/배점과 만점 문항 수만 보여 준다", () => {
  const m = buildReportModel({ ...base, skills: [{ name: "x", earned: 27, max: 35, fullMarks: { count: 2, total: 4 }, comment: "" }] });
  assert.equal(m.skills[0].rateText, "77%");
  assert.equal(m.skills[0].detail, "득점 27/35점 · 만점 문항 2/4개");
});

test("③ 카드 줄: 서술형만 있는 스킬은 「객·단 0/0개」 없이 서술형만, 객·단만 있으면 객·단만, 두 유형이 모두 비어 있으면 득점/배점 줄로 돌아간다", () => {
  const m = buildReportModel({ ...base, skills: [
    { name: "a", earned: 20, max: 20, breakdown: { objCorrect: 0, objTotal: 0, essayEarned: 20, essayMax: 20 }, fullMarks: { count: 1, total: 1 }, comment: "" },
    { name: "b", earned: 25, max: 25, breakdown: { objCorrect: 5, objTotal: 5, essayEarned: 0, essayMax: 0 }, comment: "" },
    { name: "c", earned: 3, max: 5, breakdown: { objCorrect: 0, objTotal: 0, essayEarned: 0, essayMax: 0 }, fullMarks: { count: 0, total: 1 }, comment: "" },
  ] });
  assert.deepEqual(m.skills.map((s) => s.detail), ["서술형 20/20점", "객·단 5/5개", "득점 3/5점 · 만점 문항 0/1개"]);
});

test("연도는 입력 연도를 따른다 (Codex 리뷰 ③)", () => {
  const m = buildReportModel({ ...base, year: 2030, lastYear: null });
  assert.equal(m.year, 2030);
  assert.deepEqual(m.trend.map((t) => t.year), [2030]);
});

test("역량평가 반영 연도: 직전년도 등급이 높으면 직전년도로 dot (01 6.2.1)", () => {
  const m = buildReportModel({ ...base, stdField: "PM", mainRaw: 70, vibeConverted: null, bonusCerts: [], lastYear: { year: 2025, score: 80, grade: "Advanced" } });
  assert.equal(m.grade, "Basic");
  assert.deepEqual(m.reflected, { year: 2025, grade: "Advanced" });
  assert.equal(m.competency.level, "양호");
  assert.deepEqual(m.trend.map((t) => [t.year, t.reflected]), [[2025, true], [2026, false]]);
});

test("역량평가 반영 연도: 같으면 올해, 직전년도 기록이 없거나 더 오래되면 올해", () => {
  const same = buildReportModel({ ...base, lastYear: { year: 2025, score: 80, grade: "Advanced" } });
  assert.deepEqual(same.reflected, { year: 2026, grade: "Advanced" });
  const lower = buildReportModel(base);
  assert.deepEqual(lower.reflected, { year: 2026, grade: "Advanced" });
  const none = buildReportModel({ ...base, lastYear: null });
  assert.equal(none.reflected.year, 2026);
  const old = buildReportModel({ ...base, mainRaw: 50, vibeConverted: 0, bonusCerts: [], lastYear: { year: 2024, score: 92, grade: "Expert" } });
  assert.deepEqual(old.reflected, { year: 2026, grade: "무등급" });
  assert.equal(old.competency.level, "미흡");
});

test("D4: 리더 여부가 없으면 리더 아님으로 보고 가정으로 남긴다, 내부 직급 KGP는 Professional", () => {
  const unknown = buildReportModel({ ...base, isLeader: null });
  assert.equal(unknown.group, "professional");
  assert.deepEqual(unknown.assumptions, ["리더 여부 자료 없음 → 리더 아님으로 봄"]);
  const kgp = buildReportModel({ ...base, rank: "KGP", isLeader: false });
  assert.equal(kgp.group, "professional");
  assert.deepEqual(kgp.assumptions, []);
  const kga = buildReportModel({ ...base, rank: "KGA", isLeader: false });
  assert.equal(kga.group, "junior");
  assert.deepEqual(kga.assumptions, []);
  const manager = buildReportModel({ ...base, rank: "Manager", isLeader: false });
  assert.equal(manager.group, "junior");
  assert.deepEqual(manager.assumptions, ["직급 「Manager」 → Jr.Specialist·Specialist 기준으로 봄"]);
  assert.deepEqual(buildReportModel({ ...base, rank: "Manager", isLeader: true }).assumptions, []);
});

test("성장경로 03①: 개인 값은 분야·현재 등급·다음 목표뿐이고, Expert의 다음 목표는 Tech Master", () => {
  const adv = buildReportModel(base);
  assert.deepEqual([adv.growth.field, adv.growth.grade, adv.growth.nextGoal], ["SW(WEB)", "Advanced", "Expert"]);
  const expert = buildReportModel({ ...base, mainRaw: 95 });
  assert.deepEqual([expert.growth.grade, expert.growth.nextGoal], ["Expert", "Tech Master"]);
  assert.deepEqual(expert.growth.track.master, { title: "Tech Master", sub: "(SW(WEB) 분야)" });
  assert.deepEqual(expert.growth.track.director, { title: "Tech Director", sub: "(전문위원)" });
  assert.deepEqual(buildReportModel({ ...base, mainRaw: 10, vibeConverted: 0, bonusCerts: [] }).growth.track, adv.growth.track);
});

test("성장 가이드는 진단 종합 문장(overallComment)을 다듬어 쓰고, 비면 빈 문자열이다", () => {
  const text = "현재 **Advanced 등급**에서 꾸준히 성장하셨습니다.";
  assert.equal(buildReportModel({ ...base, overallComment: `  ${text}\n` }).growthGuide, text);
  assert.equal(buildReportModel({ ...base, overallComment: "   " }).growthGuide, "");
  assert.equal(buildReportModel(base).growthGuide, "");
  assert.equal(buildReportModel({ ...base, overallComment: "  가  " }).overallComment, "  가  ");
});

test("03② 유관 기술분야 카드: 27개 분야 모두 2장(카드 문구집 v7.3)이고 경고가 없으며, 표준 분야가 아니면 null과 경고를 남긴다", () => {
  const pm = buildReportModel({ ...base, stdField: "PM", vibeConverted: null });
  assert.deepEqual(pm.relatedPaths?.map((p) => p.path), ["A", "B"]);
  assert.deepEqual(pm.warnings, []);
  for (const field of STD_FIELD_ORDER) {
    const model = buildReportModel({ ...base, stdField: field, vibeConverted: null });
    assert.deepEqual(model.relatedPaths?.map((p) => p.path), ["A", "B"], field);
    assert.deepEqual(model.warnings, [], field);
  }
  const unknown = buildReportModel({ ...base, stdField: "모르는 분야", vibeConverted: null });
  assert.equal(unknown.relatedPaths, null);
  assert.deepEqual(unknown.warnings, ["성장경로 데이터 없음: 모르는 분야"]);
  const other = buildReportModel({ ...base, stdField: "PM", mainRaw: 30, vibeConverted: null, bonusCerts: [] });
  assert.deepEqual(other.relatedPaths, pm.relatedPaths);
});

test("결과지 모델에는 임시 문구 표시가 없다 (카드·경고·모델 어디에도)", () => {
  const confirmed = buildReportModel({ ...base, stdField: "PM", vibeConverted: null });
  for (const field of STD_FIELD_ORDER) {
    const model = buildReportModel({ ...base, stdField: field, vibeConverted: null });
    assert.deepEqual(model.warnings, [], field);
    assert.equal(model.relatedPaths?.length, 2, field);
    assert.doesNotMatch(JSON.stringify(model), /provisional|임시|견본/i, field);
    assert.deepEqual(Object.keys(model).sort(), Object.keys(confirmed).sort(), field);
  }
});

test("푸터는 시안 문구뿐이다 (문의·발행일 없음)", () => {
  assert.equal(REPORT_FOOTER, "본 결과지는 응시자 본인에게만 발송되며 외부 공유를 금합니다.");
  assert.doesNotMatch(REPORT_FOOTER, /문의|발행일|인재육성팀|XX/);
});

// Contoso 11/9 시트 2 No.1: 바이브코딩 진단 대상(SW(SE) · AA)은 같은 통합 양식이다. 데이터상 SW(WEB) · SW(APP)도 SW(SE)에 들어간다
test("SW(WEB) · SW(APP) · AA 응시자는 바이브를 반영하는 연도에 모두 바이브코딩 통합 양식(본 진단 80% + 바이브 20점)으로 나온다 (시트 2 No.1, 2026년은 일반 양식)", () => {
  for (const field of ["SW(WEB)", "SW(APP)", "AA"]) {
    const m = buildReportModel({ ...base, year: 2027, stdField: field, mainRaw: 68, vibeConverted: 8.2, bonusCerts: [] });
    assert.equal(m.isVibe, true, field);
    assert.deepEqual([m.mainWeightedText, m.vibeText, m.finalScoreText], ["54.4", "8.2", "63"], field);
    // 결정기록 J73: 2026년은 같은 사람도 비대상과 같은 일반 양식(본진단 100%, 바이브 없음)
    const off = buildReportModel({ ...base, year: 2026, stdField: field, mainRaw: 68, vibeConverted: 8.2, bonusCerts: [] });
    assert.equal(off.isVibe, false, field);
    assert.deepEqual([off.mainWeightedText, off.finalScoreText, off.weightPct], ["68", "68", 16], field);
  }
  const general = buildReportModel({ ...base, stdField: "Cloud", mainRaw: 68, vibeConverted: null, bonusCerts: [] });
  assert.equal(general.isVibe, false);
  assert.equal(general.finalScoreText, "68");
});