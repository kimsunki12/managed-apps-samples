import { test } from "node:test";
import assert from "node:assert/strict";
import { exportedScoreOf, reportInputFromCandidate, scoreOfCandidate, scoreViewOf, staleVibeOf } from "../src/domain/fromCandidate.ts";
import { rowsFromCandidates } from "../src/domain/dashboardRows.ts";
import { buildReportModel, MAIN_SCORE_LABEL, STALE_VIBE_WARNING } from "../src/domain/reportModel.ts";
import { personalBodyHtml } from "../src/domain/noticeBody.ts";
import type { BatchRound, CandidateRecord } from "../src/data/store.ts";

const batch = { year: 2026, round: 1, examDate: "2026.10.17" } as BatchRound;
// 바이브를 반영하는 연도. 처리가 저장한 바이브 가중 점수를 그대로 쓰는지 보는 시험은 이 연도로 한다 (2026은 J73·J83으로 바이브를 끈다)
const vibeBatch = { ...batch, year: 2027 } as BatchRound;
const candidate = (skills: Partial<CandidateRecord["skills"][number]>[]) => ({
  name: "가", rank: "Specialist", track: "AA (애플리케이션 아키텍트)", mainExamRaw: 80, vibeConverted: 0,
  certificates: [], yearlyTrend: [], aiSummaryComment: "", strengthBullets: [], weaknessBullets: [],
  skills: skills.map((s) => ({ title: "스킬", aiComment: "", ...s })),
}) as unknown as CandidateRecord;

test("서술형이 섞인 스킬도 원천 득점/배점으로 정답률을 낸다 (Codex 리뷰 ①)", () => {
  // 객·단 3문항 중 2개 정답 + 서술형 17/20 → earned 27, max 35, 만점 문항 2/4
  const input = reportInputFromCandidate(candidate([{ earned: 27, max: 35, correctCount: 2, totalCount: 4 }]), batch);
  const m = buildReportModel(input);
  assert.equal(m.skills[0].rateText, "77%");
  assert.equal(m.skills[0].level, "강점");
  assert.equal(m.skills[0].detail, "득점 27/35점 · 만점 문항 2/4개");
});

test("객관식만 있는 스킬: 정답률은 득점 기준 그대로", () => {
  const m = buildReportModel(reportInputFromCandidate(candidate([{ earned: 18, max: 25, correctCount: 3, totalCount: 5 }]), batch));
  assert.equal(m.skills[0].rateText, "72%");
  assert.equal(m.skills[0].level, "보완");
});

test("③ 스킬 카드 줄: 처리가 싣은 breakdown은 결과지 입력으로 넘어가 「객·단 ○/○개 · 서술형 ○/○점」으로 그려지고, 없는 스킬(옛 결과)은 득점/배점 줄이다", () => {
  const typed = { objCorrect: 2, objTotal: 3, essayEarned: 17, essayMax: 20 };
  const input = reportInputFromCandidate(candidate([
    { code: "A", earned: 27, max: 35, correctCount: 2, totalCount: 4, breakdown: typed },
    { code: "B", earned: 25, max: 25, correctCount: 5, totalCount: 5, breakdown: { objCorrect: 5, objTotal: 5, essayEarned: 0, essayMax: 0 } },
    { code: "C", earned: 18, max: 25, correctCount: 3, totalCount: 5 },
  ]), batch);
  assert.deepEqual(input.skills.map((s) => s.breakdown), [typed, { objCorrect: 5, objTotal: 5, essayEarned: 0, essayMax: 0 }, undefined]);
  assert.deepEqual(buildReportModel(input).skills.map((s) => s.detail), ["객·단 2/3개 · 서술형 17/20점", "객·단 5/5개", "득점 18/25점 · 만점 문항 3/5개"]);
});

test("직무명 괄호 설명은 떼고 표준명으로 본다", () => {
  assert.equal(reportInputFromCandidate(candidate([]), batch).stdField, "AA");
});

// 화면의 점수는 기본적으로 원점수에서 앱 규칙(정확한 값)으로 계산한다. 처리(Python)가 내보낸 값이 같은 규칙에서 나온 것으로 설명되지 않을 때만
// 처리 값을 그대로 보여 준다 (Wave 2 D1: 인사 시스템에 올라가는 점수의 기준은 처리). 운영 규칙 v1의 옛값(SW개발 가중치 0.7)으로 계산된 사례:
// 본진단 75 × 0.7 = 52.5, 바이브 16 → 68.5 Basic. 같은 입력을 앱의 기본 규칙(0.8)으로 다시 계산하면 76 Advanced가 되어 어긋난다
const python = (patch: Record<string, unknown> = {}) => ({
  ...candidate([]), track: "SW개발", mainExamRaw: 75, vibeConverted: 16, isVibeTrack: true, mainExamWeighted: 52.5, combinedScore: 68.5,
  certBonus: 0, rawTotalBeforeCap: 68.5, finalScore: 68.5, finalGrade: "Basic", nextGradeName: "Advanced", pointsToNextGrade: 6.5, ...patch,
}) as unknown as CandidateRecord;

test("처리가 계산한 점수·등급·다음 등급까지 점수가 앱 규칙으로 설명되지 않으면 처리 값을 그대로 쓴다 (앱의 기본 규칙으로 다시 계산하지 않음)", () => {
  const scored = scoreOfCandidate(python());
  assert.deepEqual({ ...scored }, { isVibe: true, mainWeighted: 52.5, vibe: 16, combined: 68.5, certBonus: 0, rawTotal: 68.5, finalScore: 68.5,
    grade: "Basic", nextGrade: "Advanced", pointsToNext: 6.5 });
  const m = buildReportModel(reportInputFromCandidate(python(), vibeBatch));
  assert.deepEqual([m.mainWeightedText, m.vibeText, m.finalScoreText, m.grade, m.nextGrade, m.pointsToNextText], ["52.5", "16", "68.5", "Basic", "Advanced", "6.5"]);
  assert.equal(m.staleVibe, false);
  const [row] = rowsFromCandidates([python()], batch);
  assert.deepEqual([row.finalScore, row.grade], [68.5, "Basic"]);
  const view = scoreViewOf(python());
  assert.deepEqual([view.shown.finalScore, view.shown.pointsToNext, view.weightPct], ["68.5", "6.5", 70]); // 비중은 계산에 실제로 쓰인 값(0.7)
  const recomputed = buildReportModel({ ...reportInputFromCandidate(python(), { ...batch, year: 2027 }), scored: undefined });
  assert.deepEqual([recomputed.finalScoreText, recomputed.grade], ["76", "Advanced"]);
  // 결정기록 J73: 2026년은 바이브를 반영하지 않아 다시 계산하면 본진단 100%(75)이다
  const off = buildReportModel({ ...reportInputFromCandidate(python(), batch), scored: undefined });
  assert.deepEqual([off.isVibe, off.finalScoreText, off.grade], [false, "75", "Advanced"]);
});

// 결정기록 J83: 2026년(바이브 미반영)인데 J73 이전 빌드가 바이브 대상(isVibeTrack true)으로 저장한 옛 결과.
// 저장된 바이브 가중 점수(68.5 Basic)를 그대로 보이지 않고, 바이브 양식도 보이지 않는다. 본진단 100%로 다시 계산해(75 Advanced) 보이며 「옛 처리 결과」 경고를 단다
test("2026년 옛 바이브 가중 결과: 결과지 · 메일 · 목록 점수는 본진단 100%로 다시 계산하고 바이브 양식 없이 경고를 단다 (J83)", () => {
  assert.equal(staleVibeOf(python(), 2026), true);
  assert.equal(staleVibeOf(python(), 2027), false);
  assert.equal(staleVibeOf(python({ isVibeTrack: false }), 2026), false);
  const input = reportInputFromCandidate(python(), batch);
  assert.equal(input.staleVibe, true);
  const m = buildReportModel(input);
  assert.deepEqual([m.isVibe, m.staleVibe, m.finalScoreText, m.grade, m.nextGrade, m.pointsToNextText], [false, true, "75", "Advanced", "Expert", "15"]);
  assert.equal(m.warnings[0], STALE_VIBE_WARNING);
  const mail = personalBodyHtml(m, {});
  assert.doesNotMatch(mail, /바이브/);
  assert.ok(mail.replace(/<[^>]+>/g, "").includes(MAIN_SCORE_LABEL));
  const view = scoreViewOf(python(), 2026);
  assert.deepEqual([view.score.isVibe, view.shown.finalScore, view.weightPct], [false, "75", 100]);
  // 연도를 모르는 곳(내려받기 · 대시보드)은 처리가 저장한 값을 그대로 쓴다. 남은 위험으로 결정기록 J83에 적었다
  assert.equal(scoreOfCandidate(python()).finalScore, 68.5);
  // 화면이 저장된 점수(scored)를 바로 넘겨도 2026이면 바이브 양식을 보이지 않고 옛 결과로 본다
  const direct = buildReportModel({ ...reportInputFromCandidate(python(), vibeBatch), year: 2026, staleVibe: undefined });
  assert.deepEqual([direct.isVibe, direct.staleVibe, direct.finalScoreText], [false, true, "75"]);
  // 같은 사람을 2027 회차로 보면 지금처럼 바이브 양식이다 (2027 이후는 바꾸지 않는다)
  const later = buildReportModel(reportInputFromCandidate(python(), vibeBatch));
  assert.deepEqual([later.isVibe, later.staleVibe, later.warnings.includes(STALE_VIBE_WARNING)], [true, false, false]);
  assert.match(personalBodyHtml(later, {}), /바이브코딩 점수/);
});

// 처리가 정확한 값을 d자리에서 버려 내보낸 경우(점수 규칙 명세 S-2·S-3): 앱은 원점수에서 다시 계산해 정확한 값으로 보인다.
// 처리가 소수 0자리로 거칠게 내보내도 화면의 본진단 점수가 65.6 대신 65로 어긋나지 않는다 (B5-12). 최종점수는 J113부터 반올림한 정수(85.6 → 86)다
const web = (patch: Record<string, unknown> = {}) => ({
  ...candidate([]), track: "SW(WEB)", mainExamRaw: 82, vibeConverted: 15, isVibeTrack: true, certificates: [{ name: "인정 자격증", recognized: true, bonusPoints: 5, note: "" }],
  mainExamWeighted: 65.6, combinedScore: 80.6, certBonus: 5, rawTotalBeforeCap: 85.6, finalScore: 86, finalGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 4, ...patch,
}) as unknown as CandidateRecord;

test("처리 값이 정확한 값을 d자리에서 버린 것이면 원점수에서 다시 계산한 값을 쓴다: 0자리로 내보내도 화면은 정확한 값 (B5-12)", () => {
  const coarse = web({ mainExamWeighted: 65, combinedScore: 80, rawTotalBeforeCap: 85 });
  const m = buildReportModel(reportInputFromCandidate(coarse, vibeBatch));
  assert.deepEqual([m.mainWeightedText, m.finalScoreText, m.grade, m.nextGrade, m.pointsToNextText], ["65.6", "86", "Advanced", "Expert", "4"]);
  assert.equal(scoreOfCandidate(coarse).rawTotal, 85.6);
  assert.equal(scoreOfCandidate(coarse).finalScore, 86);
  const [row] = rowsFromCandidates([coarse], batch);
  assert.deepEqual([row.finalScore, row.grade], [86, "Advanced"]);
});

test("옛 처리 값(소수 둘째 자리 반올림 75.00 · J113 이전 버림 74.99)은 처리 값 그대로 보이고, J113 처리 값(최종점수 75)이면 다시 계산한 값을 보인다", () => {
  const cloud = (patch: Record<string, unknown>) => ({
    ...candidate([]), track: "Cloud", mainExamRaw: 74.995, vibeConverted: null, isVibeTrack: false, certBonus: 0, ...patch,
  }) as unknown as CandidateRecord;
  const roundedByOldPython = cloud({ mainExamWeighted: 75, combinedScore: 75, rawTotalBeforeCap: 75, finalScore: 75, finalGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 15 });
  const old = buildReportModel(reportInputFromCandidate(roundedByOldPython, batch));
  assert.deepEqual([old.mainWeightedText, old.finalScoreText, old.grade, old.nextGrade, old.pointsToNextText], ["75", "75", "Advanced", "Expert", "15"]);
  // J113 이전(결정 A2) 처리는 최종점수도 버려 74.99 Basic이었다. 다시 처리할 때까지는 그 값을 그대로 보인다(라이브 반영 절차: 배포 전에 처리한 회차는 다시 처리)
  const truncatedBeforeJ113 = cloud({ mainExamWeighted: 74.99, combinedScore: 74.99, rawTotalBeforeCap: 74.99, finalScore: 74.99, finalGrade: "Basic", nextGradeName: "Advanced", pointsToNextGrade: 0.01 });
  const stale = buildReportModel(reportInputFromCandidate(truncatedBeforeJ113, batch));
  assert.deepEqual([stale.finalScoreText, stale.grade, stale.nextGrade, stale.pointsToNextText], ["74.9", "Basic", "Advanced", "0.1"]);
  const roundedByJ113 = cloud({ mainExamWeighted: 74.99, combinedScore: 74.99, rawTotalBeforeCap: 74.99, finalScore: 75, finalGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 15 });
  const fresh = buildReportModel(reportInputFromCandidate(roundedByJ113, batch));
  assert.deepEqual([fresh.mainWeightedText, fresh.finalScoreText, fresh.grade, fresh.nextGrade, fresh.pointsToNextText], ["74.9", "75", "Advanced", "Expert", "15"]);
});

test("처리가 정한 바이브 대상 여부가 앱의 직무 표기보다 우선한다 (바이브 비대상이면 환산점수는 0)", () => {
  const scored = scoreOfCandidate(python({ isVibeTrack: false, vibeConverted: 18, mainExamWeighted: 75, combinedScore: 75, rawTotalBeforeCap: 75, finalScore: 75, finalGrade: "Advanced", nextGradeName: "Expert", pointsToNextGrade: 15 }));
  assert.deepEqual([scored.isVibe, scored.vibe, scored.finalScore, scored.grade, scored.nextGrade, scored.pointsToNext], [false, 0, 75, "Advanced", "Expert", 15]);
});

test("최고 등급은 다음 등급이 없고, 알 수 없는 다음 등급 이름은 등급 순서로 보정한다", () => {
  const top = scoreOfCandidate(python({ mainExamWeighted: 100, rawTotalBeforeCap: 105, finalScore: 100, finalGrade: "Expert", nextGradeName: null, pointsToNextGrade: null }));
  assert.deepEqual([top.grade, top.nextGrade, top.pointsToNext, top.finalScore, top.rawTotal], ["Expert", null, null, 100, 105]);
  assert.equal(exportedScoreOf(python({ nextGradeName: "상급" }))?.nextGrade, "Advanced");
});

test("처리 값이 빠졌거나 서로 맞지 않으면 쓰지 않고 앱의 점수 규칙으로 계산한다", () => {
  assert.equal(exportedScoreOf(candidate([])), undefined);
  assert.equal(exportedScoreOf(python({ mainExamWeighted: undefined })), undefined);
  assert.equal(exportedScoreOf(python({ finalScore: Number.NaN })), undefined);
  assert.equal(exportedScoreOf(python({ finalGrade: "미정" })), undefined);
  assert.equal(exportedScoreOf(python({ nextGradeName: "Advanced", pointsToNextGrade: null })), undefined);
  assert.equal(exportedScoreOf(python({ nextGradeName: null, pointsToNextGrade: 6.5 })), undefined);
  const m = buildReportModel(reportInputFromCandidate(python({ pointsToNextGrade: null }), vibeBatch));
  assert.deepEqual([m.finalScoreText, m.grade], ["76", "Advanced"]);
  // 원점수가 숫자가 아니면 다시 계산할 수 없으므로 처리 값을 쓴다
  assert.equal(scoreOfCandidate(python({ mainExamRaw: Number.NaN })).finalScore, 68.5);
});
