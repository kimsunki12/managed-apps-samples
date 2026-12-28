import { COUNTRY_CODES, type CountryCode } from '../config/countries.ts'
import { tierInfo } from '../config/p3Tiers.ts'
import { annualCost, bestTier, corpUnit, type Discounts } from './calc.ts'
import { getPriceInfo, getP3Purchases, getSubscriptions, type P3Purchase, type P3Result, type PriceInfo } from './services.ts'
import { getUsageVolumes, type Volume } from './volumes.ts'

export type Basis = 'usage' | 'budget'

export interface BudgetData {
  price: PriceInfo
  purchases: P3Result
  volumes: Record<CountryCode, Volume>
  subscriptionNames: Record<CountryCode, string>
}

export async function loadBudgetData(): Promise<BudgetData> {
  const [price, purchases, volumes, subs] = await Promise.all([getPriceInfo(), getP3Purchases(), getUsageVolumes(), getSubscriptions()])
  const subscriptionNames = {} as Record<CountryCode, string>
  for (const c of COUNTRY_CODES) subscriptionNames[c] = subs[c]?.subscriptionName ?? '—'
  return { price, purchases, volumes, subscriptionNames }
}

export interface PlanInputs {
  budgets: Record<CountryCode, number>
  plannedTier: Record<CountryCode, number>
  /** 법인별 계약 할인율 */
  discountRate: Discounts
}

export type PlanStatus = 'on-plan' | 'plan-differs' | 'planned-only' | 'none'

export interface CountryPlan {
  country: CountryCode
  subscriptionName: string
  budget: number
  purchase: P3Purchase | undefined
  plannedTier: number
  tier: number
  status: PlanStatus
  /** 이 법인의 단가 (정가 × (1 − 법인 할인율)) */
  unit: number
  p3Credits: number
  p3Price: number
  paygCredits: number
  annual: number
  volume: number
  recommendedTier: number
  recommendedAnnual: number
  currentAnnualOnBasis: number
  savings: number
  utilizationPct: number | undefined
}

export function buildPlans(data: BudgetData, inputs: PlanInputs, basis: Basis): Record<CountryCode, CountryPlan> {
  const out = {} as Record<CountryCode, CountryPlan>
  for (const country of COUNTRY_CODES) {
    const unit = corpUnit(data.price.listPrice, inputs.discountRate, country)
    const purchase = data.purchases.byCountry[country]
    const plannedTier = inputs.plannedTier[country] ?? 0
    const tier = purchase ? purchase.tier : plannedTier
    const info = tierInfo(tier)
    const p3Credits = purchase ? purchase.creditsPerMonth : (info?.creditsPerMonth ?? 0)
    const p3Price = purchase ? purchase.pricePerMonth : (info?.pricePerMonth ?? 0)
    const budget = inputs.budgets[country] ?? 0
    const paygCredits = Math.max(0, budget - p3Credits)
    const volume = basis === 'budget' ? budget : data.volumes[country].avg
    const rec = bestTier(volume, unit)
    const currentAnnualOnBasis = annualCost(tier, volume, unit)
    const util = purchase?.utilization.filter((u) => u.pct > 0).at(-1)
    out[country] = {
      country,
      subscriptionName: data.subscriptionNames[country],
      budget,
      purchase,
      plannedTier,
      tier,
      status: purchase ? (purchase.tier === plannedTier ? 'on-plan' : 'plan-differs') : plannedTier > 0 ? 'planned-only' : 'none',
      unit,
      p3Credits,
      p3Price,
      paygCredits,
      annual: 12 * (p3Price + paygCredits * unit),
      volume,
      recommendedTier: rec.tier,
      recommendedAnnual: rec.annual,
      currentAnnualOnBasis,
      savings: Math.max(0, currentAnnualOnBasis - rec.annual),
      utilizationPct: util?.pct,
    }
  }
  return out
}

export interface PlanTotals {
  budgetCredits: number
  budgetUsd: number
  p3Credits: number
  p3Usd: number
  paygCredits: number
  paygUsd: number
  annualUsd: number
  p3Share: number
  paygShare: number
  purchases: number
}

/** D31 월 총예산 · D32 월 P3 예산 · D33 월 PAYG 예산(= 총예산 − P3). USD = P3 금액 + PAYG 크레딧 × 법인 단가 */
export function summarizePlans(plans: CountryPlan[]): PlanTotals {
  const budgetCredits = plans.reduce((s, p) => s + p.budget, 0)
  const p3Credits = plans.reduce((s, p) => s + Math.min(p.p3Credits, p.budget), 0)
  const p3Usd = plans.reduce((s, p) => s + p.p3Price, 0)
  const paygCredits = plans.reduce((s, p) => s + p.paygCredits, 0)
  const paygUsd = plans.reduce((s, p) => s + p.paygCredits * p.unit, 0)
  return {
    budgetCredits,
    budgetUsd: p3Usd + paygUsd,
    p3Credits: plans.reduce((s, p) => s + p.p3Credits, 0),
    p3Usd,
    paygCredits,
    paygUsd,
    annualUsd: plans.reduce((s, p) => s + p.annual, 0),
    p3Share: budgetCredits > 0 ? p3Credits / budgetCredits : 0,
    paygShare: budgetCredits > 0 ? paygCredits / budgetCredits : 0,
    purchases: plans.filter((p) => p.tier > 0).length,
  }
}
