// 결과지 화면 모델: 응시자 1명의 원천 값 → 결과지에 그릴 값
// 결과지 구성은 2026-10-23 「최종_표준명반영」 PDF 기준 (01_요구사항.md 6.7절)

import {
  computeScore, skillRate, skillLevel, skillLevelOf, rankGroupOf, RANK_GROUP_LABEL,
  targetGrade, targetAchieved, competencyOf, competencyRow, techWeightPct, reflectedGrade, rankAssumptions, SCORE_CAP,
  type Grade, type SkillLevel, type RankGroup, type CompetencyLevel, type ScoreResult,
} from "./certRules.ts";
import { buildGrowthPath, type GrowthPath } from "./growthPath.ts";
import { growthPathWarning, relatedPathsFor, type RelatedPath } from "./growthPathData.ts";
import { formatScore, formatSkillRate, scoreDisplayOf, scoreShown } from "./scoreDisplay.ts";
import { HELD_LABEL, type CaseJudgment, type NotTargetReason } from "./caseJudging.ts";
import { caseTrendOf, type TrendPoint } from "./reportCaseView.ts";
import { competencyScoreFromTable, competencyScoreOf, type CompetencyScore } from "./competencyScore.ts";
import { isVibeFieldInYear, vibeEnabledInYear } from "./vibeFields.ts";
import { HR_BONUS_CERT } from "../engine/convert/crConstants.ts";

/** 가점은 있는데 보일 자격증 이름이 없을 때(인사 「가점 반영 자격증」이 빈칸 · J98 전 처리 결과) 01-② 자격증 칸의 글 */
export const BONUS_HOLDER_LABEL = "가점 자격증 보유";

/** 결과지 · 결과 테이블에 보일 자격증 이름. 변환기가 이름 없이 넣은 HR_BONUS_CERT(J98 전 처리 결과는 가점 대상 모두)는 「가점 자격증 보유」로 바꾼다 */
export function bonusCertLabel(name: string): string {
  return name === HR_BONUS_CERT ? BONUS_HOLDER_LABEL : name;
}

/** 01-② 자격증 표의 이름 행. 가점이 0이면 이름이 있어도 빈 목록(「해당 없음 | 0」), 가점이 있는데 이름이 없으면 「가점 자격증 보유」 한 행 */
export function bonusCertRows(certBonus: number, certs: ReadonlyArray<{ name: string }>): string[] {
  if (!(certBonus > 0)) return [];
  const names: string[] = [];
  for (const c of certs) {
    const label = bonusCertLabel(c.name);
    if (!names.includes(label)) names.push(label);
  }
  return names.length ? names : [BONUS_HOLDER_LABEL];
}

export interface ReportSkillInput {
  /** 편집 대상을 찾는 키 (받은 앱의 스킬 code) */
  id?: string;
  name: string;
  /** 스킬 득점 / 배점. 정답률은 이 둘로만 낸다 */
  earned: number;
  max: number;
  /** 문항 유형별 내역. 원천이 문항 유형을 알려 줄 때만 넣는다 */
  breakdown?: { objCorrect: number; objTotal: number; essayEarned: number; essayMax: number };
  /** 유형 내역이 없을 때 보여 줄 만점 문항 수 / 문항 수 */
  fullMarks?: { count: number; total: number };
  comment: string;
}

export interface ReportInput {
  name: string;
  rank: string;
  /** 인사기본사항 리더 여부. 자료가 없으면 null (리더 아님으로 보고 가정으로 남긴다) */
  isLeader: boolean | null;
  /** 01-④ 역량평가 반영 영역을 회색 빗금으로 가린다(인사 「6.26년 평가 대상자」·「7.26년 기술인증제 평가 대상자」 중 하나라도 N, Contoso 2026-11-03). 없으면 false */
  competencyHatched?: boolean;
  /** 평가 비대상 까닭 (결과지 각주 사유 문구, Contoso 11/17). 판정이 있으면 판정 값을 쓴다. 없으면 null */
  competencyNotTarget?: NotTargetReason | null;
  /** Case 판정 결과 (domain/caseJudging.ts). 인사 파일에 판정 재료(주 직무 신청여부)가 있을 때만 있다.
   *  있으면 역량평가 반영 등급 · 01-④ 음영은 이 값을 따르고, 없으면(예전 자료 · 예시) 예전 방식 그대로다 */
  judgment?: CaseJudgment | null;
  stdField: string;
  roundLabel: string;
  mainRaw: number;
  vibeConverted: number | null;
  /** 화면에 쓸 점수·등급 한 벌. 후보자에서는 fromCandidate.ts의 scoreOfCandidate가 정한다(원점수에서 다시 계산한 값이 기본이고,
   *  처리의 값이 같은 규칙으로 설명되지 않으면 처리의 값). 없으면(예시·직접 입력) 점수 규칙(computeScore)으로 계산한다.
   *  글자로 바꾸는 것은 모두 scoreDisplay.ts 한 곳이다 */
  scored?: ScoreResult;
  /** 바이브를 반영하지 않는 연도(2026)인데 저장된 처리 결과가 바이브 대상인 옛 처리 결과 (fromCandidate.ts staleVibeOf, 결정기록 J83). 없으면 false */
  staleVibe?: boolean;
  bonusCerts: { name: string; points: number }[];
  lastYear: { year: number; score: number; grade: Grade } | null;
  /** 인사 「25년 점수」(주 기술분야 25년 점수). B 계열의 2025 주 기술분야 카드와, A에서 같은 분야 History 없이 25년 등급이 반영될 때 2025 카드 점수에 쓴다. 없으면 「-」 */
  score25?: number | null;
  year: number;
  skills: ReportSkillInput[];
  overallComment: string;
  strengths: string[];
  improvements: string[];
}

export interface ReportSkill {
  id: string;
  name: string;
  rate: number;
  rateText: string;
  level: SkillLevel;
  detail: string;
  comment: string;
}

export interface ReportModel {
  /** 시행 연도. 제목·꼬리말·역량평가 연도에 쓴다 */
  year: number;
  name: string;
  rank: string;
  stdField: string;
  roundLabel: string;
  /** 바이브 양식(결과지 통합 결과 · 메일 바이브 카드)을 그리는가. 바이브를 반영하지 않는 연도(2026)는 저장 값과 관계없이 늘 false (J73 · J83) */
  isVibe: boolean;
  /** 바이브를 반영하지 않는 연도인데 바이브 가중이 들어간 옛 처리 결과다. 점수는 본진단 100%로 다시 계산해 보이고,
   *  회차를 다시 처리하기 전에는 결과지 PDF · 발송 목록을 만들지 않는다 (결정기록 J83) */
  staleVibe: boolean;
  mainRaw: number;
  /** 본진단 원점수의 화면 글자 (소수 첫째 자리 버림) */
  mainRawText: string;
  mainWeightedText: string;
  vibeText: string;
  certBonus: number;
  /** 자격증 가점의 화면 글자 */
  certBonusText: string;
  bonusCerts: { name: string; points: number }[];
  /** 01-② 자격증 표의 이름 행(bonusCertRows). 비면 「해당 없음 | 0」 한 행, 있으면 이름마다 한 행에 「+5」는 한 번만(병합 칸) */
  certRows: string[];
  finalScoreText: string;
  finalScore: number;
  /** 본진단 + 가점이 100을 넘어 최종점수를 100으로 잘랐다. 01-② 최종점수 아래에 「(최대 100점)」 */
  scoreCapped: boolean;
  /** 최종점수가 소수 첫째 자리에서 반올림한 정수다(J113). 잘리지 않았을 때만 01-② 최종점수 아래에 「(소수점 첫째자리 반올림)」.
   *  다시 처리하지 않은 옛 결과(소수가 남은 최종점수)는 false라 문구를 붙이지 않는다 */
  scoreRounded: boolean;
  grade: Grade;
  gradeRangeText: string;
  nextGrade: Grade | null;
  pointsToNextText: string | null;
  group: RankGroup;
  groupLabel: string;
  /** 직급 구분에 쓴 가정. 결과지에는 싣지 않고 검수 화면·결과 테이블에만 보인다 */
  assumptions: string[];
  target: Grade;
  targetOk: boolean;
  /** 역량평가에 반영하는 연도·등급 (직전년도와 올해 중 높은 쪽). dot과 기준 줄 강조는 이 등급으로 한다 */
  reflected: { year: number; grade: Grade };
  /** 01-④ dot · 안내 메일의 최종 척도 · 점수 (멀티스킬 +1 포함, 최대 5점) = competencyScore의 level · points.
   *  competencyScore가 null(C · D1 · 판정 보류, 기술전문성 미반영)이면 반영 등급의 점수표 값이다 (C는 음영으로 가린다) */
  competency: { level: CompetencyLevel; points: number };
  /** 기술전문성 최종 반영 점수 (competencyScore.ts). 기본 점수 · 멀티스킬 +1 · 최종 점수를 함께 담는다. 다운로드도 같은 함수(competencyScoreOf)를 쓴다.
   *  판정이 없는 예전 자료 · 예시는 반영 등급 × 점수표(가점 없음). C · D1 · 판정 보류는 null */
  competencyScore: CompetencyScore | null;
  /** 직급 구분의 점수표 (요청서 1-2 A표). multiskill = 「멀티스킬 취득 시」 열, Target 미달 등급은 null */
  competencyRow: { grade: Grade; level: CompetencyLevel; points: number; multiskill: { level: CompetencyLevel; points: number } | null }[];
  /** 01-④ 영역 전체를 회색 빗금으로 가린다 (역량평가 미대상자) */
  competencyHatched: boolean;
  /** 평가 비대상 까닭. 있으면 01-④ 아래 각주를 사유 문구로 바꾼다 (reportCaseView) */
  competencyNotTarget: NotTargetReason | null;
  /** Case 판정 결과. 판정 재료가 없는 자료 · 예시는 null. 1-2(점수표) · 1-3(결과지 Case별 표시)이 이 값을 쓴다 */
  judgment: CaseJudgment | null;
  weightPct: number;
  otherWeightPct: number;
  /** 01-③ 연도별 점수 추이 카드. Case별 카드 · 태그 · 분야 줄은 reportCaseView.ts의 caseTrendOf가 정한다 (Contoso 11/9 시트 1-3) */
  trend: TrendPoint[];
  /** 문항이 없는 스킬은 뺀다 */
  skills: ReportSkill[];
  /** 03 성장경로 ① 분야 안에서의 성장. 개인별 값은 분야·현재 등급·다음 목표뿐 */
  growth: GrowthPath;
  /** 03 ① 「성장 가이드」 문단 = 저장된 AI 진단 문장(aiSummaryComment). **강조** 표기가 들어 있을 수 있다. 비면 문단을 그리지 않는다 */
  growthGuide: string;
  /** 03 ② 유관 기술분야 카드 1~2개 (Path A, B 순서, 카드 문구집 v7.3. 1개인 분야는 J114). 분야 데이터가 없으면 null이고 섹션을 숨긴다 */
  relatedPaths: RelatedPath[] | null;
  /** 결과지에는 싣지 않고 검수 화면에만 보일 경고 (성장경로 데이터 없음 등) */
  warnings: string[];
  /** 영속 필드 aiSummaryComment 값 그대로. 검수 편집창이 쓴다 */
  overallComment: string;
  strengths: string[];
  improvements: string[];
}

/** 결과지 꼬리말 문구 (2026-10-29 시안). 문의처·발행일은 싣지 않는다 */
export const REPORT_FOOTER = "본 결과지는 응시자 본인에게만 발송되며 외부 공유를 금합니다.";

/** 결과지 01 점수 산출식 첫 칸과 안내 메일 점수 카드의 이름 (Contoso 11/10 회신, 결정기록 J82). 띄어쓰기는 Contoso 원문 그대로다.
 *  칸이 좁으면 「기술인증제 / 본 진단점수」로만 줄을 바꾼다(「기술인증제 본 / 진단점수」로 끊기지 않게) */
export const MAIN_SCORE_LABEL_LINES = ["기술인증제", "본 진단점수"] as const;
export const MAIN_SCORE_LABEL = MAIN_SCORE_LABEL_LINES.join(" ");

/** 바이브를 반영하지 않는 연도인데 바이브 가중이 들어간 옛 처리 결과일 때 검수 화면에 보이는 경고 (결과지에는 싣지 않는다, J83) */
export const STALE_VIBE_WARNING = "옛 처리 결과입니다(2026년은 바이브코딩을 반영하지 않는데 바이브 가중 점수가 저장됨). 화면 점수는 본진단 100%로 다시 계산한 값이며, 회차를 다시 처리하기 전에는 결과지 PDF와 발송 목록을 만들 수 없습니다.";

const RANGE_TEXT: Record<Grade, string> = {
  무등급: "60점 미만",
  Basic: "60점 이상 75점 미만",
  Advanced: "75점 이상 90점 미만",
  Expert: "90점 이상",
};

export function buildReportModel(input: ReportInput): ReportModel {
  const nonVibe = () => computeScore({
    stdField: input.stdField,
    mainRaw: input.mainRaw,
    vibeConverted: null,
    hasBonusCert: input.bonusCerts.length > 0,
    isVibe: false,
  });
  const given = input.scored ?? computeScore({
    stdField: input.stdField,
    mainRaw: input.mainRaw,
    vibeConverted: input.vibeConverted,
    hasBonusCert: input.bonusCerts.length > 0,
    isVibe: isVibeFieldInYear(input.stdField, input.year),
  });
  // 바이브를 반영하지 않는 연도(J73)인데 받은 점수가 바이브 가중이면 옛 처리 결과다. 바이브 양식 · 가중 점수를 보이지 않고 본진단 100%로 다시 계산한다 (J83).
  // 2027년~은 받은 점수 그대로다
  const vibeOn = vibeEnabledInYear(input.year);
  const offYearVibe = !vibeOn && given.isVibe;
  const s = offYearVibe ? nonVibe() : given;
  const staleVibe = offYearVibe || input.staleVibe === true;
  const judgment = input.judgment ?? null;
  // 판정이 있으면 직급 구분(점수표 · Target · 가중치)은 판정의 리더 규칙(경력경로 Manager 우선)을 따른다
  const group = judgment ? judgment.rankGroup : rankGroupOf(input.rank, input.isLeader ?? false);
  const shown = scoreDisplayOf(s);
  const finalShown = shown.finalScoreValue;
  const skills: ReportSkill[] = [];
  for (const k of input.skills) {
    const rate = skillRate(k.earned, k.max);
    if (rate === null) continue;
    const b = k.breakdown;
    // 서술형만 있는 스킬은 「객·단 0/0개」 없이 서술형만 보이고, 두 유형 모두 없으면(문항 0개) 득점/배점 줄로 돌아간다
    const typed = b ? [...(b.objTotal > 0 ? [`객·단 ${b.objCorrect}/${b.objTotal}개`] : []), ...(b.essayMax > 0 ? [`서술형 ${b.essayEarned}/${b.essayMax}점`] : [])] : [];
    const parts = typed.length > 0
      ? typed
      : [`득점 ${k.earned}/${k.max}점`, ...(k.fullMarks ? [`만점 문항 ${k.fullMarks.count}/${k.fullMarks.total}개`] : [])];
    skills.push({
      id: k.id ?? k.name,
      name: k.name,
      rate,
      // 정답률 글자와 수준은 득점·배점에서 정확히 낸다 (14.25÷25×100이 56.99…가 되지 않게). rate는 차트용 실수 값이다
      rateText: formatSkillRate(k.earned, k.max) ?? `${Math.floor(rate)}%`,
      level: skillLevelOf(k.earned, k.max) ?? skillLevel(rate),
      detail: parts.join(" · "),
      comment: k.comment,
    });
  }
  // Case 판정이 반영 등급을 정했으면 그 값(A · E: 25 · 26년 중 높은 등급(E는 J116부터), B 계열 · D2: 25년 주 기술분야 등급)을 쓴다
  const judged = judgment?.status === "decided" && judgment.reflectedGrade !== null && judgment.reflectedYear !== null
    ? { year: judgment.reflectedYear, grade: judgment.reflectedGrade } : null;
  const reflected = judged ?? reflectedGrade(input.year, s.grade, input.lastYear);
  const competencyScore = judgment ? competencyScoreOf(judgment) : competencyScoreFromTable(reflected.grade, group, false);
  const trend = [...(input.lastYear ? [{ ...input.lastYear, score: scoreShown(input.lastYear.score) }] : []), { year: input.year, score: finalShown, grade: s.grade }]
    .map((t) => ({ ...t, scoreText: formatScore(t.score), reflected: t.year === reflected.year }));
  const warning = growthPathWarning(input.stdField);
  const judgingNotes = !judgment ? [] : judgment.status === "held"
    ? [`Case ${HELD_LABEL}: ${judgment.holdReasons.join(" · ")}`] : judgment.warnings.map((w) => `Case ${judgment.caseCode}: ${w}`);
  return {
    year: input.year,
    growth: buildGrowthPath({ field: input.stdField, grade: s.grade }),
    growthGuide: input.overallComment.trim(),
    relatedPaths: relatedPathsFor(input.stdField),
    warnings: [...(staleVibe ? [STALE_VIBE_WARNING] : []), ...(warning ? [warning] : []), ...judgingNotes],
    name: input.name,
    rank: input.rank,
    stdField: input.stdField,
    roundLabel: input.roundLabel,
    isVibe: vibeOn && s.isVibe,
    staleVibe,
    mainRaw: input.mainRaw,
    mainRawText: formatScore(input.mainRaw),
    mainWeightedText: shown.mainWeighted,
    vibeText: shown.vibe,
    certBonus: s.certBonus,
    certBonusText: shown.certBonus,
    bonusCerts: input.bonusCerts,
    certRows: bonusCertRows(s.certBonus, input.bonusCerts),
    finalScore: finalShown,
    finalScoreText: shown.finalScore,
    // 최종점수는 반올림한 정수라(J113) 「합계 > 최종점수」로는 잘렸는지 알 수 없다. 합계가 100점을 넘었는지로 본다
    scoreCapped: s.rawTotal > SCORE_CAP,
    scoreRounded: !(s.rawTotal > SCORE_CAP) && Number.isInteger(finalShown),
    grade: s.grade,
    gradeRangeText: RANGE_TEXT[s.grade],
    nextGrade: s.nextGrade,
    pointsToNextText: shown.pointsToNext,
    group,
    groupLabel: RANK_GROUP_LABEL[group],
    assumptions: rankAssumptions(input.rank, input.isLeader),
    target: targetGrade(group),
    targetOk: targetAchieved(s.grade, group),
    reflected,
    competency: competencyScore ? { level: competencyScore.level, points: competencyScore.points } : competencyOf(reflected.grade, group),
    competencyScore,
    competencyRow: competencyRow(group),
    competencyHatched: judgment ? judgment.hatched : input.competencyHatched ?? false,
    competencyNotTarget: judgment ? judgment.notTargetReason : input.competencyNotTarget ?? null,
    judgment,
    weightPct: techWeightPct(group),
    otherWeightPct: group === "leader" ? 16 : 10,
    trend: caseTrendOf(trend, { year: input.year, judgment, stdField: input.stdField, score25: input.score25 ?? null }),
    skills,
    overallComment: input.overallComment,
    strengths: input.strengths,
    improvements: input.improvements,
  };
}

/** 결과지에 아직 진단 글이 없을 때 보이는 자리 표시 */
export const HIGHLIGHT_PENDING = "(자료 수령 후)";
/** 모든 스킬이 잘한 점에 쓰여 따로 보완할 영역이 없는 경우 */
export const NO_IMPROVEMENT_TEXT = "따로 보완이 필요한 영역이 없습니다. 지금의 강점을 꾸준히 유지해 가시기를 권합니다.";

/**
 * 핵심 요약 두 칸에 보일 줄. 잘한 점은 스킬이 있으면 늘 채워지므로(Contoso 11/9 요청 2_결과지 6번) 비어 있으면 아직 글이 없는 것으로 보고 자리 표시를 보인다.
 * 「강점 기준에 이른 영역이 없습니다」 같은 부재 문장은 쓰지 않는다. 보완할 점만 비면 따로 보완할 영역이 없다는 안내 문구를 보인다.
 */
export function highlightLines(strengths: readonly string[], improvements: readonly string[]): { strengths: string[]; improvements: string[] } {
  if (!strengths.length && !improvements.length) return { strengths: [HIGHLIGHT_PENDING], improvements: [HIGHLIGHT_PENDING] };
  return {
    strengths: strengths.length ? [...strengths] : [HIGHLIGHT_PENDING],
    improvements: improvements.length ? [...improvements] : [NO_IMPROVEMENT_TEXT],
  };
}
