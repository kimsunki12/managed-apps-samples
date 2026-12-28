// 받은 앱의 CandidateRecord → 결과지 입력. 실제 원천 파서가 생기기 전까지 쓰는 다리
// 리더 여부는 Case 판정 재료가 있으면 판정(경력경로 Manager 우선, caseJudging.ts)을, 없으면 채점 결과의 인사 열(profile.리더여부 Y/N)을 쓴다. 둘 다 없으면 null(가정). 직무명 「SW개발」은 표준명 SW(WEB)로 본다 (vibeFields.ts)
// 스킬 카드 줄: 처리(process_inputs.py)가 해설지의 「문항 유형」으로 스킬마다 breakdown(객·단 맞힌 개수/개수 · 서술형 득점/배점)을 싣는 경우
// 「객·단 ○/○개 · 서술형 ○/○점」으로 그리고, 유형을 알 수 없는 옛 결과·원천은 breakdown이 없으므로 득점/배점(+ 만점 문항 수) 줄로 그린다.
// correctCount는 만점 받은 문항 수(서술형 포함)이다
import type { BatchRound, CandidateRecord } from "../data/store";
import { GRADE_ORDER, computeScore, type Grade, type ScoreResult } from "./certRules.ts";
import { add, ceilAt, cmp, dec, toNumber, truncateAt } from "./exactDecimal.ts";
import type { ReportInput } from "./reportModel";
import { mainWeightPctOf, scoreDisplayOf, type ScoreDisplay } from "./scoreDisplay.ts";
import { staleVibeScore, standardVibeField } from "./vibeFields.ts";
import { judgeCase, notTargetReasonOf, type CaseJudgment, type JudgingFacts, type JudgingSettings, type NotTargetReason } from "./caseJudging.ts";
import { currentJudgingSettings } from "./judgingExceptions.ts";
import type { NotTakenPerson } from "./notTaken.ts";

// 바이브 대상 분야의 별칭(SW개발·SW(SE))은 vibeFields.ts가 정한다. 여기에는 그 밖의 별칭만 둔다
const FIELD_ALIAS: Record<string, string> = { BA: "SW(BA)" };

/** 직무명 → 표준 기술분야명. 「 (…)」 꼬리는 떼고 본다. 빈 이름은 빈 이름 그대로다 (미응시자의 분야가 비어 있을 수 있다) */
export function stdFieldOf(track: string): string {
  const name = track.split(" (")[0];
  return standardVibeField(name) ?? FIELD_ALIAS[name] ?? name;
}

/** 응시자의 표준 기술분야 (결과지 입력의 stdField와 같은 값). 설명 링크 · 운영 현황 · 분야별 안내가 같은 기준으로 쓴다 */
export const stdFieldOfCandidate = (c: CandidateRecord): string => stdFieldOf(c.track);

/** 리더여부 표기: Y · O → true, N · X → false, 그 밖과 빈 값 → null (처리 단계 leaderFlag와 같은 값 집합. 예전 표기는 「O」, 요청서 1-1 A10) */
export function leaderFlagOf(value: string | null | undefined): boolean | null {
  const v = (value ?? "").trim().toUpperCase();
  return v === "Y" || v === "O" ? true : v === "N" || v === "X" ? false : null;
}

/** 인사기본사항 리더 여부: Y · O → true, N · X → false, 열이 없으면 null */
export function leaderOf(c: CandidateRecord): boolean | null {
  return leaderFlagOf(c.profile?.["리더여부"]);
}

/** 인사 「6.26년 평가 대상자」·「7.26년 기술인증제 평가 대상자」 중 하나라도 N이면 역량평가 미대상이다 → 결과지 01-④를 빗금으로 가린다 (Contoso 2026-11-03) */
export const COMPETENCY_TARGET_COLUMNS = ["26년평가대상자", "26년기술인증제평가대상자"] as const;
export function competencyHatchedOf(c: CandidateRecord): boolean {
  return COMPETENCY_TARGET_COLUMNS.some((key) => c.profile?.[key]?.trim().toUpperCase() === "N");
}
/** 판정이 없는 예전 자료의 비대상 까닭. competencyHatchedOf와 같이 N인 칸만 본다 (두 칸 모두 빈칸은 예전처럼 비대상으로 보지 않는다) */
export function competencyNotTargetOf(c: CandidateRecord): NotTargetReason | null {
  const [a, b] = COMPETENCY_TARGET_COLUMNS.map((key) => c.profile?.[key]?.trim().toUpperCase() === "N" ? false : null);
  return notTargetReasonOf(a, b, false);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 인사 「25년 점수」(주 기술분야 25년 점수). 01-③ 2025 주 기술분야 카드에 쓴다 (Contoso 11/9 시트 1-3). 열이 없거나 숫자가 아니면 null */
export function score25Of(c: Pick<CandidateRecord, "profile">): number | null {
  const raw = c.profile?.["25년점수"]?.trim().replace(/,/g, "");
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** 처리(process_inputs.py)가 내보낸 점수·등급 그대로. 값이 빠졌거나 서로 맞지 않으면 undefined */
export function exportedScoreOf(c: CandidateRecord): ScoreResult | undefined {
  const grade = GRADE_ORDER.find((name) => name === c.finalGrade);
  if (!grade || typeof c.isVibeTrack !== "boolean" || !isNumber(c.mainExamWeighted) || !isNumber(c.certBonus) ||
    !isNumber(c.rawTotalBeforeCap) || !isNumber(c.finalScore)) return undefined;
  const named = c.nextGradeName ?? null;
  const nextGrade: Grade | null = named === null ? null
    : GRADE_ORDER.find((name) => name === named) ?? GRADE_ORDER[GRADE_ORDER.indexOf(grade) + 1] ?? null;
  const points = c.pointsToNextGrade ?? null;
  if ((nextGrade === null) !== (points === null) || (points !== null && !isNumber(points))) return undefined;
  const vibe = c.isVibeTrack && isNumber(c.vibeConverted) ? c.vibeConverted : 0;
  return {
    isVibe: c.isVibeTrack, mainWeighted: c.mainExamWeighted, vibe,
    combined: isNumber(c.combinedScore) ? c.combinedScore : toNumber(add(dec(c.mainExamWeighted), dec(vibe))),
    certBonus: c.certBonus, rawTotal: c.rawTotalBeforeCap, finalScore: c.finalScore, grade, nextGrade, pointsToNext: points,
  };
}

/** 원점수·바이브 점수·인정 자격증에서 앱의 점수 규칙(certRules.ts)으로 다시 계산한 값. 반올림하지 않은 정확한 값이다.
 *  바이브 대상 여부는 처리가 내보낸 isVibeTrack을 따른다(바이브를 반영하지 않는 연도는 모든 분야가 비대상. 결정기록 J73) */
export function recomputedScoreOf(c: CandidateRecord): ScoreResult {
  return computeScore({
    stdField: stdFieldOf(c.track), mainRaw: c.mainExamRaw, vibeConverted: c.vibeConverted ?? null,
    hasBonusCert: c.certificates.some((x) => x.recognized),
    isVibe: typeof c.isVibeTrack === "boolean" ? c.isVibeTrack : undefined,
  });
}

/** 처리가 점수를 내보낼 때 정확한 값을 자르는 소수 자릿수 (운영 기준표 decimal_places. 보통 2, 규칙 파일은 0~4) */
const EXPORT_PLACES = [0, 1, 2, 3, 4, 5, 6];

const matchesAt = (exact: number, exported: number, places: number, cut: typeof truncateAt): boolean =>
  cmp(cut(dec(exact), places), dec(exported)) === 0;

/** 내보낸 값이 같은 규칙에서 나온 것인가: 등급·바이브 대상·가점이 같고, 모든 점수가 정확한 값을 같은 소수 자리에서 버린 값
 *  (다음 등급까지 남은 점수는 올린 값)이다 (점수 규칙 명세 S-2·S-3). 처리가 아직 옛 방식(반올림)이거나 운영 기준표·규칙 파일의 가중치·가산점이
 *  앱 기본값과 다르면 이 조건이 깨진다 */
function exportFollowsRules(exported: ScoreResult, exact: ScoreResult): boolean {
  const compared = [exact.mainWeighted, exact.combined, exact.rawTotal, exact.finalScore, ...(exact.pointsToNext === null ? [] : [exact.pointsToNext])];
  if (!compared.every(Number.isFinite)) return false;
  if (exported.isVibe !== exact.isVibe || exported.grade !== exact.grade || exported.nextGrade !== exact.nextGrade ||
    exported.certBonus !== exact.certBonus || (exported.pointsToNext === null) !== (exact.pointsToNext === null)) return false;
  return EXPORT_PLACES.some((places) =>
    matchesAt(exact.mainWeighted, exported.mainWeighted, places, truncateAt) &&
    matchesAt(exact.combined, exported.combined, places, truncateAt) &&
    matchesAt(exact.rawTotal, exported.rawTotal, places, truncateAt) &&
    matchesAt(exact.finalScore, exported.finalScore, places, truncateAt) &&
    (exact.pointsToNext === null || matchesAt(exact.pointsToNext, exported.pointsToNext as number, places, ceilAt)));
}

/** 화면·결과지·메일이 쓰는 점수 한 벌 (모든 표시의 출발점).
 *  기본은 원점수에서 다시 계산한 정확한 값이다. 처리는 점수를 소수 몇째 자리에서 잘라 내보내는데(decimal_places) 앱은 그 자릿수를 모르고,
 *  0자리처럼 거칠게 잘린 값으로 「남은 점수」를 보이면 어긋나기 때문이다 (명세 S-10, B5-12).
 *  다만 처리가 내보낸 값이 같은 규칙에서 나온 것으로 설명되지 않으면(운영 기준표의 가중치·가산점이 앱 기본값과 다름, 처리가 아직 옛 반올림 방식 등)
 *  인사 시스템에 올라가는 처리의 값을 그대로 따른다 (D1: 점수·등급의 기준은 처리). 처리 값이 없으면 다시 계산한 값이다.
 *  year를 주면, 바이브를 반영하지 않는 연도(2026)인데 저장된 결과가 바이브 대상인 옛 처리 결과(staleVibeOf)는
 *  저장된 바이브 가중 점수 대신 본진단 100%로 다시 계산한 값을 돌려준다. 화면 · 결과지 · 메일 미리보기에 바이브 양식이 나오지 않게 하려는 것이며,
 *  그런 회차는 다시 처리하기 전까지 결과지 PDF · 발송 목록을 만들지 않는다 (결정기록 J83) */
export function scoreOfCandidate(c: CandidateRecord, year?: number): ScoreResult {
  if (year !== undefined && staleVibeOf(c, year)) {
    return computeScore({
      stdField: stdFieldOf(c.track), mainRaw: c.mainExamRaw, vibeConverted: null,
      hasBonusCert: c.certificates.some((x) => x.recognized), isVibe: false,
    });
  }
  const recomputed = recomputedScoreOf(c);
  const exported = exportedScoreOf(c);
  if (!exported) return recomputed;
  if (!isNumber(c.mainExamRaw)) return exported;
  return exportFollowsRules(exported, recomputed) ? recomputed : exported;
}

/** 한 사람의 점수와 그 화면 글자. 목록 · 상세 · A4 · 메일 미리보기가 모두 이것을 쓴다 */
export interface ScoreView {
  score: ScoreResult;
  shown: ScoreDisplay;
  /** 본진단 비중(%) */
  weightPct: number;
}

/** 바이브를 반영하지 않는 연도(2026)인데 저장된 처리 결과가 바이브 대상인가: J73 이전 빌드로 처리해 바이브 가중이 들어간 옛 결과 (결정기록 J83) */
export function staleVibeOf(c: Pick<CandidateRecord, "isVibeTrack">, year: number): boolean {
  return staleVibeScore(c.isVibeTrack, year);
}

/** year는 회차의 시행 연도. 주면 결과지 · 메일 미리보기와 같은 점수(scoreOfCandidate(c, year))를 쓴다 */
export function scoreViewOf(c: CandidateRecord, year?: number): ScoreView {
  const score = scoreOfCandidate(c, year);
  return { score, shown: scoreDisplayOf(score), weightPct: mainWeightPctOf(score, c.mainExamRaw) };
}

/** 회차의 시험일이 비어 있으면(원본 그대로 방식, J60) 응시자 줄의 시험일을 쓰고, 그것도 없으면 차수만 적는다. 「(미설정)」은 결과지 · 메일에 나가지 않게 한다 */
export function roundLabelOf(batch: BatchRound, c: CandidateRecord): string {
  const date = batch.examDate === "미설정" ? (typeof c.examDate === "string" ? c.examDate.trim() : "") : batch.examDate;
  return date ? `${batch.round}차 (${date})` : `${batch.round}차`;
}

// ── Case 판정 (요청서 00 · 1-1). 판정 자체는 domain/caseJudging.ts 한 곳이고, 여기는 응시자 · 미응시자 자료를 판정 재료로 옮기기만 한다 ──
/** 판정 재료가 있는 자료인가: 인사 파일에 「주 직무 신청여부」 열이 있었으면 profile에 그 키가 있다 (값이 비어 있어도 키는 있다) */
export const hasJudgingFacts = (profile: Record<string, string> | undefined): profile is Record<string, string> =>
  !!profile && Object.prototype.hasOwnProperty.call(profile, "주직무신청여부");

function factsOfProfile(profile: Record<string, string>, base: Pick<JudgingFacts, "year" | "tookExam" | "employeeNo" | "rank" | "grade26"> & { track: string }): JudgingFacts {
  const value = (key: string) => profile[key] ?? "";
  return {
    ...base,
    careerPath: Object.prototype.hasOwnProperty.call(profile, "경력경로") ? value("경력경로") : null,
    leaderFlag: leaderFlagOf(profile["리더여부"]),
    evalTarget: value("26년평가대상자"),
    certEvalTarget: value("26년기술인증제평가대상자"),
    evalColumnsPresent: ["26년평가대상자", "26년기술인증제평가대상자"].every((key) => Object.prototype.hasOwnProperty.call(profile, key)),
    mainField: value("주기술분야"),
    mainJobApplied: value("주직무신청여부"),
    appliedField: value("응시분야").trim() || base.track,
    field25: value("25년기술분야"),
    detail25: value("25년세부분야"),
    grade25: value("25년등급"),
  };
}

/** 응시자의 판정 재료. 판정 재료가 없는 자료면 null */
export function factsOfCandidate(c: CandidateRecord, year: number): JudgingFacts | null {
  if (!hasJudgingFacts(c.profile)) return null;
  return factsOfProfile(c.profile, {
    year, tookExam: true, employeeNo: c.employeeNo ?? "", rank: c.rank, track: c.track,
    grade26: GRADE_ORDER.find((name) => name === c.finalGrade) ?? null,
  });
}

/** 미응시자(notTaken)의 판정 재료. 판정 재료가 없는 자료면 null */
export function factsOfNotTaken(p: NotTakenPerson, year: number): JudgingFacts | null {
  if (!hasJudgingFacts(p.profile)) return null;
  return factsOfProfile(p.profile, { year, tookExam: false, employeeNo: p.employeeNo ?? "", rank: p.rank, track: p.track, grade26: null });
}

/** 응시자의 Case 판정. 판정 재료가 없는 자료면 null (예전 방식 그대로). 설정을 넘기지 않으면 「관리」 탭에서 읽은 지금 값을 쓴다 */
export function judgmentOfCandidate(c: CandidateRecord, year: number, settings: JudgingSettings = currentJudgingSettings()): CaseJudgment | null {
  const facts = factsOfCandidate(c, year);
  return facts ? judgeCase(facts, settings) : null;
}
export function judgmentOfNotTaken(p: NotTakenPerson, year: number, settings: JudgingSettings = currentJudgingSettings()): CaseJudgment | null {
  const facts = factsOfNotTaken(p, year);
  return facts ? judgeCase(facts, settings) : null;
}

export function reportInputFromCandidate(c: CandidateRecord, batch: BatchRound, settings: JudgingSettings = currentJudgingSettings()): ReportInput {
  const year = batch.year;
  const judgment = judgmentOfCandidate(c, year, settings);
  const prev = c.yearlyTrend.filter((t) => t.year < year).sort((a, b) => b.year - a.year)[0] ?? null;
  return {
    name: c.name,
    rank: c.rank,
    // 판정 재료가 있으면 리더는 판정(경력경로 Manager 우선)을 따른다
    isLeader: judgment ? judgment.isLeader : leaderOf(c),
    competencyHatched: judgment ? judgment.hatched : competencyHatchedOf(c),
    competencyNotTarget: judgment ? judgment.notTargetReason : competencyNotTargetOf(c),
    judgment,
    stdField: stdFieldOf(c.track),
    roundLabel: roundLabelOf(batch, c),
    mainRaw: c.mainExamRaw,
    vibeConverted: c.vibeConverted,
    scored: scoreOfCandidate(c, year),
    staleVibe: staleVibeOf(c, year),
    bonusCerts: c.certificates.filter((x) => x.recognized).map((x) => ({ name: x.name, points: x.bonusPoints })),
    lastYear: prev ? { year: prev.year, score: prev.score, grade: prev.grade } : null,
    score25: score25Of(c),
    year,
    skills: c.skills.map((s) => ({
      id: s.code,
      name: s.title,
      earned: s.earned,
      max: s.max,
      ...(s.breakdown ? { breakdown: s.breakdown } : {}),
      fullMarks: { count: s.correctCount, total: s.totalCount },
      comment: s.aiComment,
    })),
    overallComment: c.aiSummaryComment,
    strengths: c.strengthBullets,
    improvements: c.weaknessBullets,
  };
}
