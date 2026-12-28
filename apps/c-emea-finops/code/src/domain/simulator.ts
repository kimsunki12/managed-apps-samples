import { tierInfo } from '../config/p3Tiers.ts'
import { annualCost, bestTier, type TierChoice } from './calc.ts'
import { fmtCredits, fmtUsd } from './format.ts'

/** Budget Planning "PAYG vs P3 simulator" — 한 법인의 연 비용을 PAYG 만 쓸 때와 P3 Tier + 넘는 분량 PAYG 일 때로 비교한다 (calc.ts 의 annualCost · bestTier 그대로) */

export const SCENARIOS = [
  { key: 'low', label: 'Low', pct: 0.7 },
  { key: 'expected', label: 'Expected', pct: 1 },
  { key: 'peak', label: 'Peak', pct: 1.5 },
] as const

export interface SimInput {
  /** 기준 월 사용량(크레딧) — 위쪽 반: 최근 3개월 평균, 아래쪽 반: 연 예산 ÷ 12 */
  expected: number
  /** 고른 P3 Tier (0 = No P3) */
  tier: number
  /** PAYGO 단가 ($ / 크레딧) */
  unit: number
}

export interface SimScenario {
  key: (typeof SCENARIOS)[number]['key']
  label: string
  pct: number
  credits: number
  payg: number
  tierAnnual: number
  best: TierChoice
}

export interface SimResult {
  /** P3 카드에 보이는 Tier: 고른 Tier, No P3 면 추천 Tier, 추천도 PAYG 면 Tier 1 */
  p3Tier: number
  payg: number
  p3: number
  /** P3 로 1년에 미리 사는 크레딧 · 그 위로 PAYG 로 내는 크레딧 (연) */
  prepaidYr: number
  overflowYr: number
  /** PAYG − P3 (양수 = P3 가 싸다) */
  saving: number
  recommended: TierChoice
  /** 고른 Tier 에서 다음 Tier 가 더 싸지는 월 사용량 (없으면 null) */
  switchAt: { tier: number; credits: number } | null
  scenarios: SimScenario[]
}

/**
 * Tier `tier`(0 = No P3) 보다 Tier `tier + 1` 이 싸지는 월 크레딧.
 * Tier N 비용 = P_N + (v − C_N) × u, Tier N+1 = P_{N+1} + max(0, v − C_{N+1}) × u (월) → v* = C_N + (P_{N+1} − P_N) ÷ u.
 * v* 가 Tier N+1 크레딧보다 크면 (단가가 너무 낮아) 다음 Tier 는 어느 사용량에서도 싸지지 않는다 → null. Tier 9 도 null.
 */
export function switchPoint(tier: number, unit: number): { tier: number; credits: number } | null {
  const next = tierInfo(tier + 1)
  if (!next || !(unit > 0)) return null
  const cur = tierInfo(tier)
  const credits = (cur?.creditsPerMonth ?? 0) + (next.pricePerMonth - (cur?.pricePerMonth ?? 0)) / unit
  return credits <= next.creditsPerMonth + 1e-6 ? { tier: next.tier, credits } : null
}

export function simulate(input: SimInput): SimResult {
  const v = Math.max(0, input.expected)
  const unit = Math.max(0, input.unit)
  const recommended = bestTier(v, unit)
  const p3Tier = input.tier > 0 ? input.tier : recommended.tier > 0 ? recommended.tier : 1
  const info = tierInfo(p3Tier)
  const payg = annualCost(0, v, unit)
  const p3 = annualCost(p3Tier, v, unit)
  const prepaidYr = 12 * (info?.creditsPerMonth ?? 0)
  return {
    p3Tier,
    payg,
    p3,
    prepaidYr,
    overflowYr: Math.max(0, 12 * v - prepaidYr),
    saving: payg - p3,
    recommended,
    switchAt: switchPoint(input.tier, unit),
    scenarios: SCENARIOS.map((s) => {
      const credits = v * s.pct
      return { key: s.key, label: s.label, pct: s.pct, credits, payg: annualCost(0, credits, unit), tierAnnual: annualCost(p3Tier, credits, unit), best: bestTier(credits, unit) }
    }),
  }
}

/**
 * 비교 배너 문구 — 어느 쪽이 이겨도 같은 형식(✓ + 연 절감액)이고 배너는 늘 초록이다.
 * P3 가 싸면 "Save $X / yr with P3 Tier N", PAYG 가 싸면 "Pay as you go saves $X / yr vs P3 Tier N", $1 미만 차이는 같은 비용.
 */
export function comparisonBanner(sim: Pick<SimResult, 'saving' | 'p3Tier'>): string {
  if (sim.saving >= 1) return `Save ${fmtUsd(sim.saving)} / yr with P3 Tier ${sim.p3Tier}`
  if (sim.saving <= -1) return `Pay as you go saves ${fmtUsd(-sim.saving)} / yr vs P3 Tier ${sim.p3Tier}`
  return `Pay as you go and P3 Tier ${sim.p3Tier} cost the same`
}

/**
 * 위 카드 중 RECOMMENDED 를 붙일 카드 — Tier 표의 RECOMMENDED 줄(sim.recommended, bestTier 의 동률 규칙 그대로)과 같은 선택일 때만.
 * PAYG 가 전체 최저면 PAYG 카드, P3 카드의 Tier 가 전체 최저 Tier 면 P3 카드, 아니면 어느 카드에도 붙이지 않는다.
 */
export function recommendedCard(sim: Pick<SimResult, 'recommended' | 'p3Tier'>): 'payg' | 'p3' | null {
  if (sim.recommended.tier === 0) return 'payg'
  return sim.p3Tier === sim.recommended.tier ? 'p3' : null
}

/** 예산(연)이 3개월 평균 × 12 와 ±5% 안이면 "맞다" */
export function budgetMatches(budgetYr: number, avgPerMonth: number): boolean {
  if (!(avgPerMonth > 0) || !(budgetYr > 0)) return false
  return Math.abs(budgetYr - 12 * avgPerMonth) <= 0.05 * 12 * avgPerMonth
}

/** Budget Planning 은 연 기준이다: 월 크레딧 → "36,072 credits / yr · ≈ 3,006 / mo" (월은 보조) */
export function yearlyText(perMonth: number): string {
  return `${fmtCredits(perMonth * 12)} credits / yr · ≈ ${fmtCredits(perMonth)} / mo`
}

/**
 * 위쪽 반 "3개월 평균 기준" 추천이 무엇을 기준으로 했는지 한 줄로 — 화면의 simulate({ expected: avg }) 가 쓴 값과 같은 기준을 말한다.
 * - avg > 0, months > 0: 최근 3개월 평균 / avg > 0, months = 0: 완료된 달이 없어 이번 달 속도
 * - 사용 기록이 없으면(avg = 0) 이 반쪽은 비교할 게 없어 null (예산 기준 반쪽만 남는다)
 * 예산 기준 추천은 아래쪽 반쪽이 따로 보여 주므로 여기서는 예산을 말하지 않는다.
 */
export function recommendationBasisNote(p: { avg: number; months: number }): string | null {
  if (!(p.avg > 0)) return null
  const what = p.months > 0 ? 'the 3-month average usage' : 'this month’s pace'
  return `Recommendation is based on ${what} (${yearlyText(p.avg)}).`
}

/** 아래쪽 반 "예산 기준" 추천의 기준 한 줄: 연 예산(크레딧) ÷ 12 를 월 사용량으로 놓는다. 예산이 없으면 null */
export function budgetBasisNote(budgetYr: number): string | null {
  return budgetYr > 0 ? `Recommendation is based on the yearly budget (${yearlyText(budgetYr / 12)}).` : null
}
