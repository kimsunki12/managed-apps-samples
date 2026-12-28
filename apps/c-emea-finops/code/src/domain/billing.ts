import { COUNTRY_CODES, type CountryCode } from '../config/countries.ts'
import { crossBilledCorps, type PolicyBillingEntry } from '../data/policyBilling.ts'
import { parseRowKey, policyIdOf, sumDaily, type UsageRow } from '../data/schema.ts'
import { ratio } from './calc.ts'
import { addDays, BILLING_LAG_DAYS, getClock, minDate } from './dates.ts'
import { buildPeriods } from './periods.ts'
import { getCorpMonth, getCountryUsage, getMonthCost, getP3Purchases, getSubscriptions, getUsageRows, type CorpMonth, type MonthCost, type P3Purchase } from './services.ts'

/** 다른 법인 구독으로 청구된 정책 (경고 전용 — 금액은 옮기지 않는다) */
export interface PolicyCross {
  /** 정책 이름 (못 맞춘 정책은 Azure 청구 계정 이름) */
  policy: string
  /** billedElsewhere: 그 정책을 청구한 법인 · billedForOthers: 그 정책을 함께 쓴 다른 법인 */
  corps: CountryCode[]
  /**
   * Azure 가 이미 청구한 크레딧 (사용 법인의 BilledThrough 까지).
   * billedElsewhere: 이 법인 사용자가 그 정책으로 쓴 부분 (다른 법인 비용에 들어 있다) · billedForOthers: 다른 법인 사용자가 쓴 부분 (이 법인 비용에 들어 있다).
   * 모르면 undefined (정책을 못 맞춤 · 사용 법인 리스트를 못 읽고 수집기 값도 없음 · 청구 법인이 둘 이상)
   */
  credits?: number
  /** billedForOthers 만: 사용 법인별 크레딧 (아는 법인만) */
  byCorp?: Partial<Record<CountryCode, number>>
}

// 나라 · 월 하나의 청구 분해 (Chargeback 국가 카드 · KPI · 월별 이력, Consumption 예산 사용률의 P3/PAYG 비율의 공통 근거)
export interface MonthCharge {
  country: CountryCode
  month: string
  subscriptionName: string
  purchase: P3Purchase | undefined
  tier: number
  p3CreditsPerMonth: number
  creditsUsed: number
  coveredCredits: number
  unusedCredits: number
  /** PAYG 로 청구된 크레딧 = 이 구독이 청구한 크레딧(billedCredits) − P3 충당 */
  paygCredits: number
  coveredCost: number
  unusedCost: number
  p3Cost: number
  paygCost: number
  total: number
  /** 총 청구액 ÷ 이 구독이 청구한 크레딧(billedCredits). 다른 법인 사용분 크레딧을 모르면 0 ("—") */
  effRate: number
  /** PAYG 로 실제 청구된 크레딧당 단가 (모르면 0) */
  paygRate: number
  /** P3 로 충당된 비율 (covered ÷ 이 구독이 청구했거나 청구할 크레딧) */
  coveragePct: number
  /** 법인 리스트에 그 달의 비용 값(P3CoveredCost · P3UnusedCost · PaygCost)이 있는지 (없으면 금액은 0 으로 보이므로 화면에서 표시) */
  hasCostData: boolean
  /** 이 달 비용 값에 반영된 마지막 사용일 (수집기 BilledThrough, 없으면 어제 − BILLING_LAG_DAYS) */
  billedThrough: string
  /** 청구 대기: billedThrough 뒤의 사용분 — Azure 가 아직 청구하지 않아 비용에 없다 (0 이 아니라 모름) */
  pendingCredits: number
  /** ①: 이 법인 사용자가 쓴 정책인데 다른 법인 구독으로 청구됨 */
  billedElsewhere: PolicyCross[]
  /** billedElsewhere 크레딧 합 (Azure 가 이미 청구한 부분, 다른 법인 비용에 들어 있다) */
  billedElsewhereCredits: number
  /** ②: 이 법인 구독으로 청구되는 정책인데 다른 법인 사용자도 씀 — 이 법인 비용에 그 사용분이 들어 있다 */
  billedForOthers: PolicyCross[]
  /** billedForOthers 크레딧 합 (아는 부분만) */
  billedForOthersCredits: number
  /**
   * 이 구독이 청구한 크레딧 = 이 법인 사용 − 청구 대기 − 다른 법인 구독으로 청구된 부분(①) + 다른 법인 사용자가 이 구독으로 쓴 부분(②).
   * 단가(effRate · paygRate)의 분모. 선택한 법인끼리 ①·② 는 같은 값이라 합계에서 서로 지워진다.
   */
  billedCredits: number
  /** ①·② 크레딧을 모두 아는가 (모르면 billedCredits 는 아는 부분만 · 단가는 0) */
  crossCreditsKnown: boolean
  /**
   * 청구됐어야 할 사용분인데 이 구독에 P3 · PAYG 비용이 전혀 없다 (P3 충당 0 · PAYG 0).
   * 다른 법인 정책으로 청구됐거나(정책을 못 맞춘 경우) 청구가 더 늦은 경우 — 0 으로 보이면 안 된다.
   */
  unbilledCredits: number
}

const isUserRow = (r: UsageRow) => Boolean(r.userId) && parseRowKey(r.rowKey)?.kind === 'user'
const maxDate = (a: string, b: string) => (a > b ? a : b)

export async function getMonthCharges(month: string): Promise<Record<CountryCode, MonthCharge>> {
  const clock = getClock()
  const periods = buildPeriods(month, 'monthly', clock)
  const [subs, p3, usage] = await Promise.all([getSubscriptions(), getP3Purchases(), getCountryUsage(periods.mtd)])
  const sumRows = (rs: UsageRow[], start: string, end: string) => rs.reduce((s, r) => s + sumDaily(month, r.dailyCredits, start, end), 0)

  // 1단계: 법인마다 행 · 청구 상태 (②의 크레딧은 사용 법인의 행으로 세므로 모든 법인을 먼저 읽는다)
  const base = {} as Record<CountryCode, { rows: UsageRow[]; userRows: UsageRow[]; cm: CorpMonth; mc: MonthCost | undefined; billedThrough: string }>
  await Promise.all(
    COUNTRY_CODES.map(async (country) => {
      const [mc, cm, rows] = await Promise.all([getMonthCost(country, month), getCorpMonth(country, month), getUsageRows(country, month)])
      // Azure 는 사용 다음 날로 청구한다 (BILLING_LAG_DAYS). 수집기가 적은 BilledThrough 가 없으면(옛 수집기) 어제 − 지연일로 본다.
      const billedThrough = cm.billedThrough ?? addDays(clock.dataThrough, -BILLING_LAG_DAYS)
      base[country] = { rows, userRows: rows.filter(isUserRow), cm, mc, billedThrough }
    }),
  )

  /**
   * 사용 법인(user)의 사용자가 그 정책으로 쓴, Azure 가 이미 청구한 크레딧 (사용 법인의 BilledThrough 까지).
   * 그 법인 리스트에 이 달 행이 없으면(읽을 수 없는 리스트 포함) 수집기가 청구 법인 요약 행에 적은 값(PolicyBilling credits), 그것도 없으면 모름.
   */
  const policyCredits = (user: CountryCode, e: PolicyBillingEntry): number | undefined => {
    const b = base[user]
    if (!e.id || b.rows.length === 0) return e.credits?.[user]
    const id = e.id.toLowerCase()
    return sumRows(b.userRows.filter((r) => policyIdOf(r)?.toLowerCase() === id), periods.mtd.start, minDate(b.billedThrough, periods.mtd.end))
  }

  const out = {} as Record<CountryCode, MonthCharge>
  for (const country of COUNTRY_CODES) {
    const { userRows, cm, mc, billedThrough } = base[country]
    const sub = subs[country]
    const purchase = p3.byCountry[country]
    const eff = purchase && purchase.creditsPerMonth > 0 ? purchase.pricePerMonth / purchase.creditsPerMonth : 0
    const pendingCredits = sumRows(userRows, maxDate(addDays(billedThrough, 1), periods.mtd.start), periods.mtd.end)

    const entries = cm.policyBilling ?? []
    const billedElsewhere = entries
      .filter((e) => e.usedBy.includes(country) && e.to.length > 0 && !e.to.includes(country))
      .map((e): PolicyCross => ({ policy: e.name ?? e.account, corps: e.to, credits: e.id ? policyCredits(country, e) : undefined }))
    const billedElsewhereCredits = billedElsewhere.reduce((s, e) => s + (e.credits ?? 0), 0)
    const billedForOthers = entries
      .filter((e) => e.to.includes(country))
      .map((e): PolicyCross => {
        const corps = crossBilledCorps(e)
        const byCorp: Partial<Record<CountryCode, number>> = {}
        // 청구 법인이 둘 이상이면 다른 법인 사용분이 어느 구독에 얼마나 갔는지 모른다
        if (e.to.length === 1)
          for (const c of corps) {
            const v = policyCredits(c, e)
            if (v !== undefined) byCorp[c] = v
          }
        const known = corps.length > 0 && corps.every((c) => byCorp[c] !== undefined)
        return { policy: e.name ?? e.account, corps, credits: known ? corps.reduce((s, c) => s + (byCorp[c] ?? 0), 0) : undefined, byCorp }
      })
      .filter((e) => e.corps.length > 0)
    const billedForOthersCredits = billedForOthers.reduce((s, e) => s + Object.values(e.byCorp ?? {}).reduce<number>((a, v) => a + (v ?? 0), 0), 0)
    const crossCreditsKnown = [...billedElsewhere, ...billedForOthers].every((e) => e.credits !== undefined)

    const coveredCost = mc?.p3Covered ?? 0
    const unusedCost = mc?.p3Unused ?? 0
    const paygCost = mc?.payg ?? 0
    const creditsUsed = usage.byCountry[country].credits
    const coveredCredits = eff > 0 ? coveredCost / eff : 0
    const unusedCredits = eff > 0 ? unusedCost / eff : 0
    // 이 구독이 청구한 크레딧 = 사용 − 청구 대기 − 다른 법인 구독으로 청구된 부분 + 다른 법인 사용자가 이 구독으로 쓴 부분
    const billedCredits = Math.max(0, creditsUsed - pendingCredits - billedElsewhereCredits) + billedForOthersCredits
    const paygCredits = paygCost > 0.005 ? Math.max(0, billedCredits - coveredCredits) : 0
    const unbilledCredits = mc && paygCost <= 0.005 && coveredCost <= 0.005 && billedCredits > 0.005 ? billedCredits : 0
    const p3Cost = coveredCost + unusedCost
    const total = p3Cost + paygCost

    out[country] = {
      country,
      month,
      subscriptionName: sub?.subscriptionName ?? '—',
      purchase,
      tier: purchase?.tier ?? 0,
      p3CreditsPerMonth: purchase?.creditsPerMonth ?? 0,
      creditsUsed,
      coveredCredits,
      unusedCredits,
      paygCredits,
      coveredCost,
      unusedCost,
      p3Cost,
      paygCost,
      total,
      effRate: crossCreditsKnown ? ratio(total, billedCredits) : 0,
      paygRate: crossCreditsKnown ? ratio(paygCost, paygCredits) : 0,
      coveragePct: ratio(coveredCredits, billedCredits + pendingCredits),
      hasCostData: Boolean(mc),
      billedThrough,
      pendingCredits,
      billedElsewhere,
      billedElsewhereCredits,
      billedForOthers,
      billedForOthersCredits,
      billedCredits,
      crossCreditsKnown,
      unbilledCredits,
    }
  }
  return out
}

/** 그 달 비용을 아는가: Azure 비용 값이 있거나, 크레딧도 P3 도 없어 비용이 0 일 수밖에 없을 때. 모르는 법인의 금액은 0 이 아니라 "—" 로 보여야 한다. */
export function costKnown(r: MonthCharge): boolean {
  return r.hasCostData || (r.creditsUsed <= 0 && r.tier === 0)
}

export interface ChargeTotals {
  creditsUsed: number
  coveredCredits: number
  unusedCredits: number
  paygCredits: number
  coveredCost: number
  unusedCost: number
  p3Cost: number
  paygCost: number
  total: number
  /** 청구 대기 크레딧 (비용에 아직 없음) */
  pendingCredits: number
  /** 다른 법인 구독으로 청구된 크레딧 (①) */
  billedElsewhereCredits: number
  /** 다른 법인 사용자가 이 구독들로 쓴 크레딧 (②) */
  billedForOthersCredits: number
  /** 이 구독들이 청구한 크레딧 (선택한 법인끼리의 ①·② 는 서로 지워진다) — 평균 단가의 분모 */
  billedCredits: number
  /** 선택 밖 법인 구독으로 청구된 크레딧 — 선택한 법인 사용자가 썼지만 이 합계 비용에 없다 */
  billedOutsideCredits: number
  billedOutsideCorps: CountryCode[]
  /** 선택 밖 법인 사용자가 쓴 크레딧 — 이 합계 비용에 들어 있다 */
  usedByOutsideCredits: number
  usedByOutsideCorps: CountryCode[]
  /** ①·② 크레딧을 모두 아는가 (모르면 effRate 0) */
  crossCreditsKnown: boolean
  /** 이 구독에 비용이 전혀 없는 크레딧 (MonthCharge.unbilledCredits) */
  unbilledCredits: number
  effRate: number
  coveragePct: number
}

export function sumCharges(rows: MonthCharge[]): ChargeTotals {
  const t = rows.reduce(
    (a, r) => ({
      creditsUsed: a.creditsUsed + r.creditsUsed,
      coveredCredits: a.coveredCredits + r.coveredCredits,
      unusedCredits: a.unusedCredits + r.unusedCredits,
      paygCredits: a.paygCredits + r.paygCredits,
      coveredCost: a.coveredCost + r.coveredCost,
      unusedCost: a.unusedCost + r.unusedCost,
      p3Cost: a.p3Cost + r.p3Cost,
      paygCost: a.paygCost + r.paygCost,
      total: a.total + r.total,
      pendingCredits: a.pendingCredits + r.pendingCredits,
      billedElsewhereCredits: a.billedElsewhereCredits + r.billedElsewhereCredits,
      billedForOthersCredits: a.billedForOthersCredits + r.billedForOthersCredits,
      billedCredits: a.billedCredits + r.billedCredits,
      unbilledCredits: a.unbilledCredits + r.unbilledCredits,
    }),
    { creditsUsed: 0, coveredCredits: 0, unusedCredits: 0, paygCredits: 0, coveredCost: 0, unusedCost: 0, p3Cost: 0, paygCost: 0, total: 0, pendingCredits: 0, billedElsewhereCredits: 0, billedForOthersCredits: 0, billedCredits: 0, unbilledCredits: 0 },
  )
  // 선택 안의 법인끼리 오간 크레딧은 한쪽에서 빼고 다른 쪽에서 더해 billedCredits 합에서 지워진다 — 선택 밖과 오간 것만 따로 보여 준다
  const sel = new Set(rows.map((r) => r.country))
  const outCorps = new Set<CountryCode>()
  const inCorps = new Set<CountryCode>()
  let billedOutsideCredits = 0
  let usedByOutsideCredits = 0
  for (const r of rows) {
    for (const e of r.billedElsewhere) {
      if (e.corps.some((c) => sel.has(c)) || !e.credits) continue
      billedOutsideCredits += e.credits
      e.corps.forEach((c) => outCorps.add(c))
    }
    for (const e of r.billedForOthers) {
      for (const [c, v] of Object.entries(e.byCorp ?? {}) as [CountryCode, number][]) {
        if (sel.has(c) || !v) continue
        usedByOutsideCredits += v
        inCorps.add(c)
      }
    }
  }
  const crossCreditsKnown = rows.every((r) => r.crossCreditsKnown)
  return {
    ...t,
    billedOutsideCredits,
    billedOutsideCorps: [...outCorps].sort(),
    usedByOutsideCredits,
    usedByOutsideCorps: [...inCorps].sort(),
    crossCreditsKnown,
    effRate: crossCreditsKnown ? ratio(t.total, t.billedCredits) : 0,
    coveragePct: ratio(t.coveredCredits, t.billedCredits + t.pendingCredits),
  }
}
