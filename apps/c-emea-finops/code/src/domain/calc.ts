import type { CountryCode } from '../config/countries.ts'
import { P3_TIERS, tierInfo } from '../config/p3Tiers.ts'

/** 종량제(PAYG) 단가 = 종량제 정가 × (1 − 종량제 할인율) — D06. P3 Tier 금액에는 할인을 적용하지 않는다 */
export function unitPrice(listPrice: number, discountRate: number): number {
  return listPrice * (1 - Math.min(Math.max(discountRate, 0), 1))
}

/**
 * 화면에서 입력한 PAYG 단가 → 저장하는 할인율 (unitPrice 의 역). 저장 구조는 그대로 할인율(DiscountRate)이다.
 * 정가보다 비싼 단가는 할인 0, 0 이하는 할인 100% 로 자른다. 소수 오차가 저장되지 않게 6자리에서 반올림한다.
 */
export function discountFromUnitPrice(listPrice: number, unit: number): number {
  if (!(listPrice > 0)) return 0
  const rate = Math.min(Math.max(1 - unit / listPrice, 0), 1)
  return Math.round(rate * 1e6) / 1e6
}

/** 법인별 종량제(PAYG) 계약 할인율 (FinOps_Inputs_<법인>.DiscountRate). 없는 법인 = 0 */
export type Discounts = Partial<Record<CountryCode, number>>

export function corpUnit(listPrice: number, discounts: Discounts, country: CountryCode): number {
  return unitPrice(listPrice, discounts[country] ?? 0)
}

/** 여러 법인을 합칠 때의 단가: 가중치(크레딧 · 사용량) 평균. 가중치가 모두 0 이면 단순 평균, 법인이 없으면 정가. */
export function blendedUnit(listPrice: number, discounts: Discounts, weights: readonly (readonly [CountryCode, number])[]): number {
  if (weights.length === 0) return listPrice
  const total = weights.reduce((s, [, w]) => s + Math.max(w, 0), 0)
  if (total <= 0) return weights.reduce((s, [c]) => s + corpUnit(listPrice, discounts, c), 0) / weights.length
  return weights.reduce((s, [c, w]) => s + Math.max(w, 0) * corpUnit(listPrice, discounts, c), 0) / total
}

/**
 * 한 달에 `volume` 크레딧을 쓴다고 할 때의 1년 비용.
 * P3 Tier 금액(미사용 포함) + P3 를 넘는 분량은 PAYG 단가. tier 0 이면 전부 PAYG.
 */
export function annualCost(tier: number, volume: number, unit: number): number {
  const info = tierInfo(tier)
  if (!info) return 12 * volume * unit
  return 12 * (info.pricePerMonth + Math.max(0, volume - info.creditsPerMonth) * unit)
}

export interface TierChoice {
  tier: number
  annual: number
}

/** 사용량으로 Tier 별 연 비용을 계산해 가장 싼 Tier 를 고른다 — D37. 동률이면 작은 Tier. */
export function bestTier(volume: number, unit: number): TierChoice {
  let best: TierChoice = { tier: 0, annual: annualCost(0, volume, unit) }
  for (const t of P3_TIERS) {
    const annual = annualCost(t.tier, volume, unit)
    if (annual < best.annual - 0.005) best = { tier: t.tier, annual }
  }
  return best
}

export type PaceState = 'over' | 'ahead' | 'on' | 'under'

/** 예산 사용률 vs 월 경과율 */
export function paceState(usedPct: number, elapsedPct: number): PaceState {
  if (usedPct > 1) return 'over'
  if (usedPct > elapsedPct + 0.1) return 'ahead'
  if (usedPct < elapsedPct - 0.15) return 'under'
  return 'on'
}

export function ratio(part: number, total: number): number {
  return total > 0 ? part / total : 0
}
