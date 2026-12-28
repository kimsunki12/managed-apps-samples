// P3(선구매) Tier 가격표 — D37 "MS 안내 Tier 가격표" (Tier 1~9 모두 MS 안내 표 값).
// MS 표는 1년 단위다: CCCU(Copilot Credit Commit Unit, 1 CCCU = $1 = 100 크레딧) · Copilot 크레딧 · 연간 가격(USD).
// 앱은 월 값을 쓴다: 월 크레딧 = 연 크레딧 ÷ 12, 월 금액 = 연간 가격 ÷ 12.
// https://learn.microsoft.com/en-us/azure/cost-management-billing/reservations/copilot-credit-p3
export interface P3Tier {
  tier: number
  /** 1년 구매 단위 수 (Azure 에서 P3 를 살 때 고르는 commit unit 수) */
  cccu: number
  creditsPerMonth: number
  pricePerMonth: number
  verified: boolean
}

const annualTier = (tier: number, cccu: number, creditsPerYear: number, pricePerYear: number): P3Tier => ({
  tier,
  cccu,
  creditsPerMonth: creditsPerYear / 12,
  pricePerMonth: pricePerYear / 12,
  verified: true,
})

export const P3_TIERS: readonly P3Tier[] = [
  // Tier · CCCU · Copilot 크레딧(연) · 연간 가격(USD) — MS 안내 표 그대로
  annualTier(1, 3_000, 300_000, 2_850),
  annualTier(2, 15_000, 1_500_000, 14_100),
  annualTier(3, 30_000, 3_000_000, 27_900),
  annualTier(4, 150_000, 15_000_000, 138_000),
  annualTier(5, 300_000, 30_000_000, 270_000),
  annualTier(6, 750_000, 75_000_000, 660_000),
  annualTier(7, 1_500_000, 150_000_000, 1_290_000),
  annualTier(8, 2_250_000, 225_000_000, 1_867_500),
  annualTier(9, 3_000_000, 300_000_000, 2_400_000),
]

export function tierInfo(tier: number): P3Tier | undefined {
  return P3_TIERS.find((t) => t.tier === tier)
}

/** 예약 SKU 이름(…Tier4) 또는 예약 수량(CCCU — P3 는 commit unit 단위로 1년치를 산다)으로 Tier 를 알아낸다. */
export function detectTier(skuName: string | undefined, quantity: number | undefined): number {
  const m = skuName?.match(/tier\s*_?(\d)/i)
  if (m) return Number(m[1])
  const byQty = P3_TIERS.find((t) => t.cccu === quantity)
  return byQty?.tier ?? 0
}
