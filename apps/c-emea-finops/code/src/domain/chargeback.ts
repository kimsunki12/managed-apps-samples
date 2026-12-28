import { getSource } from '../data/index.ts'
import { COUNTRY_CODES, entityList, entityName, type CountryCode } from '../config/countries.ts'
import { blendedUnit, corpUnit, type Discounts } from './calc.ts'
import { getMonthCharges, sumCharges, costKnown, type ChargeTotals, type MonthCharge } from './billing.ts'
import { getClock, monthLabel, monthsBack } from './dates.ts'
import { fmtCredits, type DisplayCurrency } from './format.ts'
import { buildPeriods } from './periods.ts'
import { HISTORY_MONTHS, getCorpMonth, getPriceInfo } from './services.ts'
import { getUsageVolumes } from './volumes.ts'
import type { Notice } from './consumption.ts'

export interface ChargebackParams {
  month: string
  countries: CountryCode[]
  /** 법인별 계약 할인율 */
  discountRate: Discounts
}

/** 다른 법인 구독으로 청구된 정책 (①·②) — 경고만, 금액은 옮기지 않는다 */
export interface PolicyWarning {
  policy: string
  /** 그 정책을 청구한 법인 */
  to: CountryCode[]
  /** 그 정책을 쓴 다른 법인 */
  usedBy: CountryCode[]
  /** 선택한 법인과 선택 밖 법인 사이에 그 정책으로 오간, 이미 청구된 크레딧 (알 때만 · 선택 안끼리는 한 번만 센다) */
  credits?: number
}

export interface HistoryRow {
  month: string
  label: string
  partial: boolean
  /** null = 그 달 Azure 비용 값이 없는 법인 (0 이 아니라 모름) */
  perCountry: Record<CountryCode, number | null>
  /** 비용을 아는 법인들의 합 */
  p3Cost: number
  paygCost: number
  total: number
}

export interface ChargebackModel {
  month: string
  label: string
  partial: boolean
  rows: MonthCharge[]
  /** 비용을 아는 법인들만의 합 — 모르는 법인을 0 으로 더하지 않는다 */
  totals: ChargeTotals
  /** 비용을 모르는 법인 (Azure 비용 값 없음 · 크레딧이나 P3 있음) — 합계에서 빠진다 */
  costExcluded: CountryCode[]
  /** 선택한 법인 중 Azure 비용 값이 하나라도 있는가 */
  hasCost: boolean
  /** 선택한 법인의 이 달 비용에 반영된 마지막 사용일 — 그 뒤 사용분은 청구 대기 */
  billedThrough: string | null
  /** 선택한 법인 리스트에 수집기가 마지막으로 쓴 시각 (ISO) */
  lastUpdated: string | undefined
  policyWarnings: PolicyWarning[]
  history: HistoryRow[]
  historyTotals: { p3Cost: number; paygCost: number; total: number }
  /** 선택한 법인들의 단가 (사용량 가중 평균) */
  unit: number
  /** 사용자가 쓴 크레딧 × 법인 단가(정가 × (1 − 할인율)) 의 합 — Total chargeback 박스 금액. 법인 집합은 박스의 크레딧과 같다 (비용을 아는 법인, 하나도 없으면 전체) */
  usedCost: number
  notices: Notice[]
}

export async function buildChargeback(p: ChargebackParams): Promise<ChargebackModel> {
  const clock = getClock()
  const sel = p.countries
  const periods = buildPeriods(p.month, 'monthly', clock)
  const price = await getPriceInfo()
  const historyMonths = monthsBack(clock.currentMonth, HISTORY_MONTHS)

  const [charges, histCharges, volumes] = await Promise.all([
    getMonthCharges(p.month),
    Promise.all(historyMonths.map((m) => getMonthCharges(m))),
    getUsageVolumes(),
  ])
  const unit = blendedUnit(price.listPrice, p.discountRate, sel.map((c) => [c, volumes[c].avg] as const))

  const rows = sel.map((c) => charges[c])
  const known = rows.filter(costKnown)
  const costExcluded = rows.filter((r) => !costKnown(r)).map((r) => r.country)
  const hasCost = known.some((r) => r.hasCostData)
  const totals = sumCharges(known)
  const usedCost = (hasCost ? known : rows).reduce((s, r) => s + r.creditsUsed * corpUnit(price.listPrice, p.discountRate, r.country), 0)

  /** 비용 값에 반영된 마지막 사용일 — 법인마다 다르면 가장 이른 날 */
  const throughOf = (rs: MonthCharge[]): string | null => {
    const ds = (rs.some((r) => r.hasCostData) ? rs.filter((r) => r.hasCostData) : rs).map((r) => r.billedThrough).sort()
    return ds[0] ?? null
  }
  const billedThrough = throughOf(rows)
  const history: HistoryRow[] = historyMonths
    .map((m, i): HistoryRow | null => {
      const rs = sel.map((c) => histCharges[i][c])
      if (!rs.some((r) => r.hasCostData)) return null // 비용 값이 하나도 없는 달은 보여 줄 금액이 없다
      const ok = rs.filter(costKnown)
      const t = sumCharges(ok)
      const perCountry = {} as Record<CountryCode, number | null>
      for (const c of COUNTRY_CODES) perCountry[c] = !sel.includes(c) ? 0 : costKnown(histCharges[i][c]) ? histCharges[i][c].total : null
      return {
        month: m,
        label: monthLabel(m),
        partial: m === periods.month ? !periods.closed : m === clock.currentMonth,
        perCountry,
        p3Cost: t.p3Cost,
        paygCost: t.paygCost,
        total: t.total,
      }
    })
    .filter((r): r is HistoryRow => r !== null)
    .reverse()

  const historyTotals = {
    p3Cost: history.reduce((s, r) => s + r.p3Cost, 0),
    paygCost: history.reduce((s, r) => s + r.paygCost, 0),
    total: history.reduce((s, r) => s + r.total, 0),
  }

  // ①·② 다른 법인 구독으로 청구된 정책 — 정책별로 묶어 한 번만 알린다 (경고만, 금액은 옮기지 않는다)
  const byPolicy = new Map<string, PolicyWarning>()
  const warnOf = (policy: string) => {
    let w = byPolicy.get(policy)
    if (!w) byPolicy.set(policy, (w = { policy, to: [], usedBy: [] }))
    return w
  }
  const addAll = (list: CountryCode[], cs: CountryCode[]) => cs.forEach((c) => list.includes(c) || list.push(c))
  for (const r of rows) {
    for (const e of r.billedElsewhere) {
      const w = warnOf(e.policy)
      addAll(w.to, e.corps)
      addAll(w.usedBy, [r.country])
      if (e.credits !== undefined) w.credits = (w.credits ?? 0) + e.credits
    }
    for (const e of r.billedForOthers) {
      const w = warnOf(e.policy)
      addAll(w.to, [r.country])
      addAll(w.usedBy, e.corps)
      // 사용 법인도 선택돼 있으면 그 법인의 ① 에서 이미 셌다
      for (const [c, v] of Object.entries(e.byCorp ?? {}) as [CountryCode, number][]) if (!sel.includes(c)) w.credits = (w.credits ?? 0) + v
    }
  }
  const policyWarnings = [...byPolicy.values()].map((w) => ({ ...w, usedBy: w.usedBy.filter((c) => !w.to.includes(c)) })).filter((w) => w.usedBy.length > 0)

  const notices: Notice[] = []
  for (const w of policyWarnings) {
    const payer = w.to.map(entityName).join(' / ')
    const amount = w.credits !== undefined && w.credits > 0 ? ` (${fmtCredits(w.credits)} credits billed so far this month)` : ''
    notices.push({
      kind: 'warn',
      text: `Policy “${w.policy}” is billed to ${payer}’s Azure subscription but is also used by ${entityList(w.usedBy)} users${amount} — ${payer} pays for that usage. Check the policy’s group membership. Warning only: amounts are not moved between entities.`,
    })
  }
  for (const r of rows.filter((x) => x.unbilledCredits > 0)) {
    notices.push({
      kind: 'warn',
      text: `${entityName(r.country)}: ${fmtCredits(r.unbilledCredits)} credits consumed but no P3 or pay-as-you-go charge on ${entityName(r.country)}’s own Azure subscription — likely billed through another entity’s policy. Shown as “Not on this bill”, not as a zero cost.`,
    })
  }
  if (costExcluded.length > 0) {
    notices.push({
      kind: 'warn',
      text: hasCost
        ? `No Azure cost data yet for ${entityList(costExcluded)} — shown as “—” and left out of the totals.`
        : `No Azure cost data has been collected for this month yet (${entityList(costExcluded)}), so actual cost and the P3 / pay-as-you-go split aren't available. They appear once the collector reads each entity's Azure subscription.`,
    })
  }
  if (price.source === 'fallback') notices.push({ kind: 'warn', text: 'No unit price has been collected yet — using the list price from the guide (USD 0.01 per credit).' })
  for (const d of (await getSource()).diagnostics()) notices.push({ kind: 'warn', text: d })

  // 마지막 수집 시각: 이번 달 행은 매일 바뀌므로 보고 있는 달과 이번 달 중 늦은 쪽
  const stamps = await Promise.all(
    [...new Set([p.month, clock.currentMonth])].flatMap((m) => sel.map(async (c) => (await getCorpMonth(c, m)).lastModified)),
  )
  const lastUpdated = stamps.filter((s): s is string => Boolean(s)).sort().at(-1)

  return {
    month: p.month,
    label: `${monthLabel(p.month)}${periods.closed ? '' : ` (to ${periods.mtd.end.slice(5).replace('-', '/')})`}`,
    partial: !periods.closed,
    rows,
    totals,
    costExcluded,
    hasCost,
    billedThrough,
    lastUpdated,
    policyWarnings,
    history,
    historyTotals,
    unit,
    usedCost,
    notices,
  }
}

/**
 * Chargeback CSV. currency 를 주면 금액 열(비용 · 합계 · 크레딧당 단가 · 월별 이력)을 그 통화로 환산하고 열 이름도 그 통화로 쓴다 (화면 통화와 같게).
 * 주지 않으면 USD 그대로 — 저장 값과 같은 단위.
 */
export function chargebackCsv(model: ChargebackModel, currency: DisplayCurrency = { code: 'USD', rate: 1 }): string {
  const esc = (v: string | number) => {
    const s = String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const cur = currency.code
  const fx = currency.rate
  // 대시보드 전체와 같은 정수 규칙: 크레딧 · 금액은 반올림한 정수 (내보낼 때 한 번만 반올림, 계산은 원래 값). 크레딧당 단가(Effective <통화>/credit)만 소수 4자리
  const whole = (v: number) => String(Math.round(v))
  const cash = (v: number) => whole(v * fx)
  const money = (v: number | null) => (v === null ? '' : cash(v))
  const lines: (string | number)[][] = [
    ['Month', 'Entity', 'Subscription', 'P3 tier', 'Credits used', 'P3 covered credits', 'Unused P3 credits', 'PAYG credits', `P3 cost (${cur})`, `Unused P3 cost (${cur})`, `PAYG cost (${cur})`, `Total (${cur})`, `Effective ${cur}/credit`, 'Billed through', 'Pending billing credits', 'Credits billed to another entity', 'Credits used by other entities (in this cost)'],
    ...model.rows.map((r) => {
      // 비용을 모르는 법인은 비용 칸을 비운다 (0 으로 쓰면 실제로 0 원인 것처럼 읽힌다)
      const k = costKnown(r)
      return [
        model.month,
        r.country,
        r.subscriptionName,
        r.tier > 0 ? `Tier ${r.tier}` : 'None',
        whole(r.creditsUsed),
        k ? whole(r.coveredCredits) : '',
        k ? whole(r.unusedCredits) : '',
        k ? whole(r.paygCredits) : '',
        k ? cash(r.p3Cost) : '',
        k ? cash(r.unusedCost) : '',
        k ? cash(r.paygCost) : '',
        k ? cash(r.total) : '',
        k && r.effRate > 0 ? (r.effRate * fx).toFixed(4) : '',
        r.billedThrough,
        whole(r.pendingCredits),
        whole(r.billedElsewhereCredits),
        whole(r.billedForOthersCredits),
      ]
    }),
    [],
    ['Monthly history'],
    ['Month', ...COUNTRY_CODES, `P3 cost (${cur})`, `PAYG cost (${cur})`, `Total (${cur})`],
    ...model.history.map((h) => [h.month, ...COUNTRY_CODES.map((c) => money(h.perCountry[c])), cash(h.p3Cost), cash(h.paygCost), cash(h.total)]),
  ]
  return `\ufeff${lines.map((l) => l.map(esc).join(',')).join('\r\n')}\r\n`
}
