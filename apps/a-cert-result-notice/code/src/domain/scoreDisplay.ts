// 점수를 화면 글자로 바꾸는 곳은 이 파일 하나다 (Wave 3 T12, 점수 규칙 명세 docs/점수_규칙_명세.md S-10·S-11).
// 목록 · 상세 · 결과지(PDF) · 메일 · A4 미리보기 · 통계가 모두 여기를 지나므로 같은 점수는 어디서나 같은 글자로 보인다.
//  - 점수: 정확한 값을 소수 첫째 자리에서 버린다 (74.995 → 74.9, 60 → 60)
//  - 다음 등급까지 남은 점수: 정확한 값을 소수 첫째 자리까지 올린다 (0.005 → 0.1. 남았는데 0.0점으로 보이지 않게)
//  - 핵심스킬 정답률: 득점 ÷ 배점 × 100을 정수로 버린다 (14.25 ÷ 25 → 57%)
//  - 문항별 정답률: 맞힌 응시자 ÷ 응답한 응시자 × 100을 소수 첫째 자리에서 버린다 (2/3 → 66.6%)
// 모두 십진수(BigInt)로 계산해 부동소수점 오차가 없다. 점수를 글자로 만드는 다른 코드를 두지 않는다
// (tests/scoreDisplaySites.test.ts가 화면 코드가 후보자의 점수 필드를 그대로 찍지 않는지 검사한다).
import type { ScoreResult } from "./certRules.ts";
import { add, ceilAt, dec, floorDiv, mul, toNumber, toText, truncateAt } from "./exactDecimal.ts";

/** 화면에 보이는 점수의 소수 자리 */
export const SHOWN_PLACES = 1;
/** 숫자가 아니라 보여 줄 수 없을 때의 글자 */
export const NO_VALUE_TEXT = "-";

/** 점수 → 글자. 정확한 값을 소수 첫째 자리에서 버린다 */
export function formatScore(value: number): string {
  return Number.isFinite(value) ? toText(truncateAt(dec(value), SHOWN_PLACES)) : NO_VALUE_TEXT;
}

/** 화면에 보이는 점수 값(숫자). 정렬 · 막대 위치 · 추이처럼 글자가 아닌 곳에서 쓴다. formatScore와 항상 같은 값이다 */
export function scoreShown(value: number): number {
  return Number.isFinite(value) ? toNumber(truncateAt(dec(value), SHOWN_PLACES)) : Number.NaN;
}

/** 다음 등급까지 남은 점수 → 글자. 정확한 값을 소수 첫째 자리까지 올린다. 다음 등급이 없으면 null */
export function formatPointsToNext(value: number | null): string | null {
  if (value === null) return null;
  return Number.isFinite(value) ? toText(ceilAt(dec(value), SHOWN_PLACES)) : NO_VALUE_TEXT;
}

/** 핵심스킬 정답률 → 글자. 득점 ÷ 배점 × 100을 정수로 버린다. 배점이 0 이하이거나 숫자가 아니면 null (문항 없음) */
export function formatSkillRate(earned: number, max: number): string | null {
  if (!Number.isFinite(earned) || !Number.isFinite(max) || max <= 0) return null;
  return `${floorDiv(mul(dec(earned), dec(100)), dec(max))}%`;
}

/** 문항별 정답률(%) = 맞힌 응시자 ÷ 응답한 응시자 × 100을 소수 첫째 자리에서 버린다 (2/3 → 66.6, 반올림하지 않는다). 응답이 없으면 NaN */
export function questionCorrectRate(correct: number, total: number): number {
  if (!Number.isInteger(correct) || !Number.isInteger(total) || total <= 0 || correct < 0 || correct > total) return Number.NaN;
  return toNumber({ int: floorDiv(mul(dec(correct), dec(100 * 10 ** SHOWN_PLACES)), dec(total)), scale: SHOWN_PLACES });
}

/** 문항별 정답률 → 글자. 이미 버린 값을 같은 규칙으로 다시 버려 어느 화면에서나 같은 글자가 된다 */
export function formatQuestionRate(rate: number): string {
  return Number.isFinite(rate) ? `${formatScore(rate)}%` : NO_VALUE_TEXT;
}

/** 점수들의 평균 → 글자. 정확한 평균을 소수 첫째 자리에서 버린다. 숫자가 하나도 없으면 「—」 */
export function formatAverage(values: readonly number[]): string {
  const usable = values.filter((value) => Number.isFinite(value));
  if (!usable.length) return "—";
  const sum = usable.reduce((total, value) => add(total, dec(value)), dec(0));
  return toText({ int: floorDiv(mul(sum, dec(10 ** SHOWN_PLACES)), dec(usable.length)), scale: SHOWN_PLACES });
}

/** 점수 목록에서 순위법(최근접 순위)으로 고른 값 → 글자. p는 0~1. 목록이 비면 「—」 */
export function formatPercentile(values: readonly number[], p: number): string {
  const usable = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return usable.length ? formatScore(usable[Math.max(0, Math.ceil(p * usable.length) - 1)]) : "—";
}

/** 한 사람의 점수 한 벌을 화면 글자로 바꾼 것. 결과지 모델 · 목록 · A4 · 메일 미리보기가 모두 이것을 쓴다 */
export interface ScoreDisplay {
  mainWeighted: string;
  /** 바이브 대상이 아니면 0 */
  vibe: string;
  /** 종합점수 = 본진단 가중 점수 + 바이브 (가점 전) */
  combined: string;
  certBonus: string;
  /** 상한 적용 전 합계 */
  rawTotal: string;
  finalScore: string;
  /** finalScore 글자가 나타내는 값(숫자) */
  finalScoreValue: number;
  /** 다음 등급이 없으면 null */
  pointsToNext: string | null;
}

export function scoreDisplayOf(score: ScoreResult): ScoreDisplay {
  return {
    mainWeighted: formatScore(score.mainWeighted),
    vibe: formatScore(score.vibe),
    combined: formatScore(score.combined),
    certBonus: formatScore(score.certBonus),
    rawTotal: formatScore(score.rawTotal),
    finalScore: formatScore(score.finalScore),
    finalScoreValue: scoreShown(score.finalScore),
    pointsToNext: formatPointsToNext(score.pointsToNext),
  };
}

/** 본진단 비중(%). 계산에 실제로 쓰인 가중 점수에서 구한다. 원점수가 0이면 비율을 알 수 없어 분야 구분의 기본값(바이브 대상 80 · 그 밖 100) */
export function mainWeightPctOf(score: ScoreResult, mainRaw: number): number {
  if (mainRaw > 0 && Number.isFinite(score.mainWeighted)) return Math.round((score.mainWeighted / mainRaw) * 100);
  return score.isVibe ? 80 : 100;
}
