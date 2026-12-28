// 기술전문성 최종 반영 점수 (Contoso 2026-11-09 최종 요청서 시트 1-2 「점수 · 멀티스킬 가점 기준」, 시트 1-1 C표 「역량평가 반영」)
// 점수 = 반영 등급 × 직급 구분 점수표(certRules.ts competencyOf) + 멀티스킬 +1(Case B1-1만), 최대 5점.
// 결과지(reportModel.ts) · 대시보드 · 전체 구성원 결과 다운로드는 모두 이 함수 하나의 값을 쓴다. 필드 설명은 docs/판정결과_필드.md 「최종 반영 점수」
import {
  COMPETENCY_MAX_POINTS, MULTISKILL_BONUS, competencyOf, multiskillCompetencyOf, techWeightPct,
  type CompetencyLevel, type Grade, type RankGroup,
} from "./certRules.ts";
import type { CaseJudgment } from "./caseJudging.ts";

export interface CompetencyScore {
  /** 반영 등급 (CaseJudgment.reflectedGrade) */
  reflectedGrade: Grade;
  /** 직급 구분 (리더 = 경력경로 Manager가 먼저) */
  rankGroup: RankGroup;
  /** 점수표 기본 점수 · 척도 (가점 전) */
  basePoints: number;
  baseLevel: CompetencyLevel;
  /** 멀티스킬 +1 인정 (Case B1-1). 주 기술분야 Expert처럼 이미 5점이어도 true */
  multiskill: boolean;
  /** 실제로 더해진 점수 (points - basePoints). 0 또는 1 */
  bonusPoints: number;
  /** 멀티스킬 +1을 인정했지만 최대 5점이라 점수가 오르지 않았음 (예: Expert 5점 + 1 → 5점) */
  capped: boolean;
  /** 최종 반영 점수 · 척도 (가점 포함, 최대 5점). 역량평가(PMDS)에 보내는 값 */
  points: number;
  level: CompetencyLevel;
  /** 가중치 표시(%): 리더 10, 그 밖 16. 계산에는 쓰지 않는다 */
  weightPct: number;
}

/** 등급 × 직급 구분 × 멀티스킬 인정 여부로 점수표를 찾는다. 판정 결과가 없는 예전 자료 · 예시도 이 함수로 낸다.
 *  multiskill이 true여도 주 기술분야 Target 미달 등급이면 점수표(1-2 A표)대로 가점이 없다 */
export function competencyScoreFromTable(reflectedGrade: Grade, rankGroup: RankGroup, multiskill: boolean): CompetencyScore {
  const base = competencyOf(reflectedGrade, rankGroup);
  const bonus = multiskill ? multiskillCompetencyOf(reflectedGrade, rankGroup) : null;
  const final = bonus ?? base;
  return {
    reflectedGrade,
    rankGroup,
    basePoints: base.points,
    baseLevel: base.level,
    multiskill: bonus !== null,
    bonusPoints: final.points - base.points,
    capped: bonus !== null && base.points + MULTISKILL_BONUS > COMPETENCY_MAX_POINTS,
    points: final.points,
    level: final.level,
    weightPct: techWeightPct(rankGroup),
  };
}

/** 점수에 필요한 판정 결과 필드 */
export type CompetencyJudgment = Pick<CaseJudgment, "status" | "caseCode" | "rankGroup" | "reflectedGrade" | "multiskillEligible" | "pmds">;

/** Case 판정 결과의 최종 반영 점수. 1-1 C표대로 A · E · B1-2 · B2 · D2는 점수표, B1-1은 점수표 + 1(최대 5점).
 *  기술전문성을 반영하지 않는 C · D1과 판정 보류는 null */
export function competencyScoreOf(judgment: CompetencyJudgment): CompetencyScore | null {
  if (judgment.status !== "decided" || judgment.caseCode === null || judgment.pmds !== "O" || judgment.reflectedGrade === null) return null;
  return competencyScoreFromTable(judgment.reflectedGrade, judgment.rankGroup, judgment.caseCode === "B1-1" && judgment.multiskillEligible);
}
