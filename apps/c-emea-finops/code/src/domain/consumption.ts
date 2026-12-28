import { COUNTRY_CODES, entityList, entityName, type CountryCode } from '../config/countries.ts'
import { getSource } from '../data/index.ts'
import { blendedUnit, corpUnit, ratio, paceState, type Discounts, type PaceState } from './calc.ts'
import { getMonthCharges, costKnown, type MonthCharge } from './billing.ts'
import { addDays, addMonths, dayLabel, getClock, minDate, monthEnd, monthLabel, monthOf, monthStart, monthsBack, type Range } from './dates.ts'
import { fmtCredits, fmtInt, fmtLimit } from './format.ts'
import { buildPeriods, monthShareOf, rangePeriods, type Grain, type Periods } from './periods.ts'
import {
  getCorpMonth,
  getCountryUsage,
  getPolicies,
  getPriceInfo,
  getSubscriptions,
  getUserUsage,
  monthsOf,
} from './services.ts'

export interface ConsumptionParams {
  month: string
  /** 그래프만 바꾼다 (월별 / 주별). 카드 · 표는 항상 선택한 달 기준 */
  grain: Grain
  /** 주별 그래프의 마지막 주가 이 날로 끝난다 (같은 달, 데이터가 있는 날까지). 없으면 그 달의 마지막 데이터 날 */
  weekEnd?: string
  /**
   * 달력 From / To 로 고른 기간. 있으면 카드 · 표 · 새 패널이 이 기간 기준이고 month 는 To 가 속한 달로 본다.
   * 주별 그래프는 To 로 끝나는 8주, 월별 그래프는 To 의 달까지 6개월.
   */
  range?: Range
  /** 화면 필터 + 보기 권한이 반영된 나라 목록 */
  countries: CountryCode[]
  /** 법인별 계약 할인율 */
  discountRate: Discounts
  budgets: Record<CountryCode, number>
}

/** 월별 막대 하나의 청구 분해 (크레딧). 합 = 그 달 사용량 */
export interface ChartSplit {
  /** P3 로 충당된 사용분 */
  p3: number
  /** 자기 법인 구독에서 종량제로 청구된 사용분 */
  payg: number
  /** 다른 법인 구독이 청구한 사용분 */
  other: number
  /** 범례 "P3 or PAYG unknown": Azure 청구 금액이 없는 법인 · 달의 사용분이라 P3 / PAYG 로 나눌 수 없음 */
  unsplit: number
}

export interface ChartBucket {
  key: string
  label: string
  partial: boolean
  values: Record<CountryCode, number>
  total: number
  budget: number
  /** 월별 · 주별 모두 있다. 주별은 estimated (월 비율로 안분한 추정) */
  split?: ChartSplit
  /** true = 주별 막대의 분해는 Azure 비용이 월 값뿐이라 그 달의 비율로 안분한 추정이다 */
  estimated?: boolean
}

/** P3 카드: 선택한 달에 P3 크레딧을 얼마나 썼고 (충당된 크레딧), 그 달 P3 크레딧(Tier 의 연 크레딧 ÷ 12) 중 몇 %인가 */
export interface P3Usage {
  /** none = 선택한 법인에 P3 없음 · no-cost = P3 는 있지만 Azure 비용 값이 아직 없음 */
  kind: 'ok' | 'none' | 'no-cost'
  usedCredits: number
  totalCredits: number
  pct: number | null
  /** P3 는 있지만 비용 값이 없어 계산에서 빠진 법인 */
  excluded: CountryCode[]
}

export interface BurnRow {
  country: CountryCode
  used: number
  budget: number
  /** null = 예산 없음 (0% 가 아니다) */
  pct: number | null
  remaining: number
}

export interface PolicyRow {
  id: string
  name: string
  country: CountryCode | undefined
  /** 선택한 법인 중 이 정책 행이 있는 법인 (표 필터용) */
  corps: CountryCode[]
  status: string
  users: number
  credits: number
  limit: number | null
  /** 1인당 한도 (크레딧). null = 수집하지 않음 — 지금 리스트에는 정책 전체 한도(PolicyLimit)만 있다 */
  perUserLimit: number | null
  limitUsedPct: number | null
  estCost: number
}

export interface CountryRow {
  country: CountryCode
  /** 법인 하나 = 구독 하나 → 필터가 아니라 법인 옆 설명으로 보여 준다 */
  subscription: string
  activeUsers: number
  credits: number
  budget: number
  /** null = 예산 없음 */
  budgetPct: number | null
  estCost: number
  perUserCredits: number
}

export interface UserRow {
  id: string
  name: string
  mail: string
  country: CountryCode
  /** 부서. null = 수집하지 않음 (사용자 행에 부서 열이 아직 없다) */
  department: string | null
  /** 이 기간에 이 사용자가 쓴 정책 (표 필터용) */
  policyIds: string[]
  credits: number
  sessions: number
  shareOfCountry: number
  estCost: number
}

export interface Notice {
  kind: 'info' | 'warn'
  text: string
}

/** 선택한 법인 사용자가 다른 법인 구독으로 쓴 크레딧 (청구한 법인별 · 정책 하나의 청구 법인이 둘 이상이면 그 법인들을 함께) */
export interface OtherSubscriptionShare {
  corps: CountryCode[]
  /** 아는 크레딧 합 */
  credits: number
  /** 크레딧을 모르는 정책이 있다 (credits 에 들어 있지 않음) */
  unknown: boolean
}

export interface ConsumptionModel {
  periods: Periods
  listPrice: number
  /** 선택한 법인들의 단가(크레딧 가중 평균) = estCost ÷ credits. 한 법인이면 그 법인의 단가 */
  unit: number
  /** 크레딧을 쓴 법인들의 단가가 서로 다르다 — unit 은 평균이다 (Estimated cost 카드의 수식에서 "(average)" 로 표시) */
  unitMixed: boolean
  priceSource: 'list' | 'fallback'

  credits: number
  priorCredits: number
  deltaPct: number | null
  estCost: number
  /** 마감된 달 + 월간 보기에서만: Azure 실제 금액(P3 + PAYG) */
  actualCost: number | null
  /** 실제 금액 ÷ 선택한 구독들이 청구한 크레딧 (실제 금액이 없으면 추정 단가 · 다른 법인과 오간 크레딧을 모르면 0 = "—") */
  effRate: number

  /** 예산이 있는 법인들의 월 예산 합 */
  budget: number
  /** 예산이 있는 법인들의 사용량 (예산 없는 법인 사용량은 넣지 않는다 — 비율이 부풀지 않게) */
  budgetUsed: number
  /** null = 선택한 법인 중 예산이 있는 법인이 없음 */
  budgetPct: number | null
  pace: PaceState | null
  /** 예산이 없는 법인 (예산 사용률에서 빠짐) */
  unbudgeted: CountryCode[]
  elapsedPct: number
  /**
   * 선택한 법인 사용자가 쓴 크레딧을 P3 · 자기 법인 구독 PAYG · 다른 법인 구독으로 나눈 값 (세 칸 합 = 청구된 사용량).
   * other: 이 법인 사용자가 썼지만 다른 법인 구독이 청구한 크레딧 (그 구독에서 P3 로 처리됐을 수도 있어 PAYG 로 보지 않는다).
   */
  split: { p3Credits: number; paygCredits: number; other: OtherSubscriptionShare[]; otherCredits: number; p3Pct: number } | null
  /** P3 카드 */
  p3: P3Usage

  activeUsers: number
  /** 지출 정책 대상 인원 합 (Active / Configured %, 법인 요약 행 ConfiguredUsers). null = 그 달 값이 없음 (활성 사용자가 있는 선택 법인 중 하나라도 값이 없으면 null — 일부만 더한 % 는 보이지 않는다) */
  configuredUsers: number | null
  /** 선택한 법인별 활성 사용자 / 지출 정책 대상 인원 (Active users 카드 게이지 툴팁). configured null = 그 법인의 그 달 값이 없음 */
  userCoverage: { country: CountryCode; active: number; configured: number | null }[]
  perUserCredits: number
  perUserCost: number

  chart: ChartBucket[]
  burn: BurnRow[]
  policies: PolicyRow[]
  countryRows: CountryRow[]
  userRows: UserRow[]
  notices: Notice[]
}

/**
 * Active users 카드 게이지 툴팁. 활성 = 이 기간에 크레딧을 쓴 사용자, 전체 = 활성 사용자 지출 정책 대상 인원(ConfiguredUsers).
 * 법인 하나면 한 줄 ("1 of 1 configured users active in Entity 3"), 여럿이면 합계 한 줄 + 법인별 줄. 값이 없는 법인은 가짜 분모 없이 활성 수만 쓴다.
 */
export function userCoverageText(rows: readonly { country: CountryCode; active: number; configured: number | null }[], total: number | null, active: number): string {
  const line = (r: { active: number; configured: number | null }) => (r.configured === null ? `${fmtInt(r.active)} active (configured users not collected)` : `${fmtInt(r.active)} of ${fmtInt(r.configured)} configured users active`)
  if (rows.length === 1) return `${line(rows[0])} in ${entityName(rows[0].country)}`
  const head = total === null ? `${fmtInt(active)} active users` : `${fmtInt(active)} of ${fmtInt(total)} configured users active`
  const lines = rows.filter((r) => r.active > 0 || r.configured !== null).map((r) => `${entityName(r.country)}: ${line(r)}`)
  return [head, ...lines].join('\n')
}

/**
 * 사용자 보기의 "Per-user limit": 그 사용자가 이 기간에 크레딧을 쓴 정책들의 1인당 한도(PolicyPerUserLimit).
 * 정책이 하나면 그 값(없으면 Unlimited), 여럿이고 값이 같으면 한 값, 다르면 "최소 – 최대"(Unlimited 가 있으면 최대 쪽). 정책 없이 쓴 사용자는 한도를 알 수 없어 null.
 * title 에는 정책별 값을 모두 적는다.
 */
export function perUserLimitOf(policyIds: readonly string[], policies: readonly { id: string; name: string; perUserLimit: number | null }[]): { text: string; title: string; sortKey: number } | null {
  const used = policies.filter((p) => policyIds.includes(p.id))
  if (used.length === 0) return null
  const show = (n: number | null) => (n === null ? 'Unlimited' : `${fmtLimit(n)} credits/user`)
  const showExact = (n: number | null) => (n === null ? 'Unlimited' : `${fmtCredits(n)} credits/user`)
  const sorted = used.map((p) => p.perUserLimit).sort((a, b) => (a ?? Infinity) - (b ?? Infinity))
  const lo = sorted[0]
  const hi = sorted[sorted.length - 1]
  const text = lo === hi ? show(lo) : `${lo === null ? 'Unlimited' : fmtLimit(lo)} – ${show(hi)}`
  const per = used.length > 1 ? `Per policy: ${used.map((p) => `${p.name} ${showExact(p.perUserLimit)}`).join(' · ')}` : `Policy: ${used[0].name} ${showExact(used[0].perUserLimit)}`
  return { text, sortKey: hi ?? Infinity, title: `${per}. “Unlimited” = no per-user limit on the policy (or the month was collected before this value existed).` }
}

/**
 * 부서별 크레딧 (Usage details 위 "Top 10 departments by credit consumption" 패널). 부서가 없는 사용자(Entra ID 에 부서 없음 · 옛 행)는 null 로 한 줄.
 * 크레딧 큰 순으로 limit(기본 10)개만 — 비율(share)은 모든 부서를 합친 전체 대비다.
 */
export interface DepartmentRow {
  department: string | null
  credits: number
  users: number
  share: number
}

function groupDepartments(rows: readonly Pick<UserRow, 'department' | 'credits'>[]): DepartmentRow[] {
  const by = new Map<string | null, { credits: number; users: number }>()
  for (const r of rows) {
    if (r.credits <= 0) continue
    const d = r.department?.trim() || null
    const g = by.get(d) ?? { credits: 0, users: 0 }
    g.credits += r.credits
    g.users += 1
    by.set(d, g)
  }
  const total = [...by.values()].reduce((s, g) => s + g.credits, 0)
  return [...by.entries()].map(([department, g]) => ({ department, ...g, share: ratio(g.credits, total) })).sort((a, b) => b.credits - a.credits)
}

export function departmentTotals(rows: readonly Pick<UserRow, 'department' | 'credits'>[], limit = 10): DepartmentRow[] {
  return groupDepartments(rows).slice(0, limit)
}

/** 크레딧을 쓴 부서 수 (부서 없음 한 줄 포함) — 패널 부제 "top 10 of N" 에 쓴다 */
export function departmentCount(rows: readonly Pick<UserRow, 'department' | 'credits'>[]): number {
  return groupDepartments(rows).length
}

/** 크레딧 상위 n 명 (같으면 이름 순 — 순서가 매번 같게) */
export function topUsers<T extends Pick<UserRow, 'credits' | 'name'>>(rows: readonly T[], n = 10): T[] {
  return rows
    .filter((r) => r.credits > 0)
    .slice()
    .sort((a, b) => b.credits - a.credits || a.name.localeCompare(b.name))
    .slice(0, n)
}

/**
 * 이 법인 사용자의 사용분 기준 P3 · 자기 법인 구독 PAYG. 다른 법인 사용자가 이 구독으로 쓴 크레딧은 이 구독의 PAYG 에서 먼저, 남으면 P3 에서 뺀다
 * (그 크레딧은 쓴 법인의 "다른 법인 구독" 칸에 들어간다 — 전사 합계에서 두 번 세지 않게).
 */
function ownShare(ch: MonthCharge): { p3: number; payg: number } {
  const { coveredCredits, paygCredits, billedForOthersCredits: others } = ch
  const fromPayg = Math.min(paygCredits, others)
  return { p3: coveredCredits - Math.min(coveredCredits, others - fromPayg), payg: paygCredits - fromPayg }
}

/** 월별 막대 하나의 분해: 비용 값이 있는 법인은 P3 · PAYG · 다른 법인 구독으로, 없는 법인의 사용량은 "아직 못 나눔" 으로 둔다 (가짜로 나누지 않는다). */
function bucketSplit(sel: CountryCode[], charges: Record<CountryCode, MonthCharge>, usage: (c: CountryCode) => number): ChartSplit {
  const out: ChartSplit = { p3: 0, payg: 0, other: 0, unsplit: 0 }
  for (const c of sel) {
    const ch = charges[c]
    const used = usage(c)
    if (!ch.hasCostData) {
      out.unsplit += used
      continue
    }
    const own = ownShare(ch)
    const other = ch.billedElsewhere.reduce((s, e) => s + (e.credits ?? 0), 0)
    out.p3 += own.p3
    out.payg += own.payg
    out.other += other
    out.unsplit += Math.max(0, used - own.p3 - own.payg - other)
  }
  return out
}

/**
 * 주별 막대의 P3 / PAYG 분해 — 추정. Azure 비용은 월 값뿐이라(P3CoveredCost · PaygCost 는 달마다 하나) 주별로 정확히 나눌 수 없다.
 * 그래서 그 주의 크레딧(법인별)을 그 달의 분해 비율로 안분한다. 한 달 안의 주들을 합치면 그 달의 월별 분해와 같다.
 * 주가 두 달에 걸치면 날짜 범위를 달별로 나눠 각 달의 비율을 쓴다. 비용 값이 없는 달 · 법인의 크레딧은 월별 막대처럼 "아직 못 나눔" 이다.
 */
async function weeklySplits(sel: CountryCode[], buckets: { range: Range }[]): Promise<ChartSplit[]> {
  const dataThrough = getClock().dataThrough
  const partsOf = (r: Range) => {
    const out: { month: string; range: Range }[] = []
    for (let m = monthOf(r.start); m <= monthOf(r.end); m = addMonths(m, 1)) {
      const start = r.start > monthStart(m) ? r.start : monthStart(m)
      const end = r.end < monthEnd(m) ? r.end : monthEnd(m)
      out.push({ month: m, range: { start, end } })
    }
    return out
  }
  const weekParts = buckets.map((b) => partsOf(b.range))
  const months = [...new Set(weekParts.flat().map((x) => x.month))]
  const monthInfo = new Map(
    await Promise.all(
      months.map(async (m) => {
        const [charges, usage] = await Promise.all([getMonthCharges(m), getCountryUsage({ start: monthStart(m), end: minDate(monthEnd(m), dataThrough) })])
        return [m, { charges, usage }] as const
      }),
    ),
  )
  return Promise.all(
    weekParts.map(async (parts) => {
      const out: ChartSplit = { p3: 0, payg: 0, other: 0, unsplit: 0 }
      for (const part of parts) {
        const info = monthInfo.get(part.month)
        if (!info) continue
        const usage = await getCountryUsage(part.range)
        for (const c of sel) {
          const x = usage.byCountry[c].credits
          const total = info.usage.byCountry[c].credits
          if (x <= 0 || total <= 0) continue
          const s = bucketSplit([c], info.charges, () => total)
          const k = x / total
          out.p3 += s.p3 * k
          out.payg += s.payg * k
          out.other += s.other * k
          out.unsplit += s.unsplit * k
        }
      }
      return out
    }),
  )
}

function bucketRanges(p: ConsumptionParams, periods: Periods): { key: string; label: string; range: Range; partial: boolean; budgetScale: number }[] {
  const clock = getClock()
  if (p.grain === 'monthly') {
    return monthsBack(periods.month, 6).map((m) => {
      const end = minDate(monthEnd(m), clock.dataThrough)
      const start = monthStart(m)
      return {
        key: m,
        label: monthLabel(m, false),
        range: { start, end: end < start ? start : end },
        partial: end < monthEnd(m),
        budgetScale: 1,
      }
    })
  }
  const end = p.weekEnd && p.weekEnd >= periods.mtd.start ? minDate(p.weekEnd, periods.mtd.end) : periods.mtd.end
  return Array.from({ length: 8 }, (_, i) => {
    const e = addDays(end, -7 * (7 - i))
    const s = addDays(e, -6)
    return { key: s, label: dayLabel(s), range: { start: s, end: e }, partial: false, budgetScale: 12 / 52 }
  })
}

/** 카드에 쓰는 청구 분해 · P3 사용량 (선택한 법인 합). 기간이 여러 달에 걸치면 달마다 안분해서 더한다 */
interface ChargeSummary {
  covered: number
  payg: number
  other: OtherSubscriptionShare[]
  costUnknown: CountryCode[]
  hasCostData: boolean
  crossKnown: boolean
  billedCredits: number
  /** 기간이 걸친 달들의 Azure 실제 금액 합 (달 전체 값) */
  actualTotal: number
  /** 기간이 걸친 달을 모두 통째로 덮는다 (실제 금액을 그대로 쓸 수 있다) */
  wholeMonths: boolean
  p3: P3Usage
}

/**
 * 청구 분해 — 달마다: k = 그 법인의 그 달 사용량 중 이 기간 사용량의 비율(크레딧 비율), share = 그 달 날짜 중 이 기간 날짜 비율.
 * P3 충당 · PAYG · 다른 법인 구독 크레딧은 × k (Azure 비용은 월 값뿐이라 기간 분해는 추정), 월 P3 크레딧(총량)은 × share.
 * 월 보기(기간 = 그 달 1일 ~ 마지막 데이터 날)는 k = 1 · share = 1 이라 그 달의 값 그대로다.
 */
async function summarizeCharges(sel: CountryCode[], periods: Periods): Promise<ChargeSummary> {
  const dataThrough = getClock().dataThrough
  const parts = periods.custom
    ? await Promise.all(
        monthsOf(periods.mtd).map(async (m) => {
          const part: Range = { start: periods.mtd.start > monthStart(m) ? periods.mtd.start : monthStart(m), end: minDate(periods.mtd.end, monthEnd(m)) }
          const [charges, whole, inPart] = await Promise.all([getMonthCharges(m), getCountryUsage({ start: monthStart(m), end: minDate(monthEnd(m), dataThrough) }), getCountryUsage(part)])
          const k = (c: CountryCode) => (whole.byCountry[c].credits > 0 ? inPart.byCountry[c].credits / whole.byCountry[c].credits : 0)
          return { month: m, charges, k, share: monthShareOf(periods.mtd, m) }
        }),
      )
    : [{ month: periods.month, charges: await getMonthCharges(periods.month), k: () => 1, share: 1 }]

  let covered = 0
  let payg = 0
  let billedCredits = 0
  let actualTotal = 0
  let p3Total = 0
  let p3Used = 0
  const otherBy = new Map<string, OtherSubscriptionShare>()
  const costUnknown = new Set<CountryCode>()
  const p3Corps = new Set<CountryCode>()
  const p3Priced = new Set<CountryCode>()
  for (const { charges, k, share } of parts) {
    for (const c of sel) {
      const ch = charges[c]
      const kc = k(c)
      const own = ownShare(ch)
      covered += own.p3 * kc
      payg += own.payg * kc
      billedCredits += (ch.billedCredits + ch.pendingCredits) * kc
      actualTotal += ch.total
      if (!costKnown(ch)) costUnknown.add(c)
      // 이 법인 사용자가 썼지만 다른 법인 구독이 청구한 크레딧 — 청구한 법인별 (청구한 법인이 선택 안에 있어도 쓴 법인 쪽에 넣는다)
      for (const e of ch.billedElsewhere) {
        const corps = COUNTRY_CODES.filter((x) => e.corps.includes(x))
        const key = corps.join('|')
        const g = otherBy.get(key) ?? { corps, credits: 0, unknown: false }
        g.credits += (e.credits ?? 0) * kc
        g.unknown ||= e.credits === undefined && kc > 0
        otherBy.set(key, g)
      }
      // P3 카드: P3 가 있고 비용 값도 있는 법인만 (비용 값이 없으면 충당 크레딧을 모르므로 0 으로 세지 않고 뺀다)
      if (ch.tier > 0) {
        p3Corps.add(c)
        if (ch.hasCostData) {
          p3Priced.add(c)
          p3Total += ch.p3CreditsPerMonth * share
          p3Used += ch.coveredCredits * kc
        }
      }
    }
  }
  const p3: P3Usage =
    p3Corps.size === 0 || (p3Priced.size > 0 && p3Total <= 0)
      ? { kind: 'none', usedCredits: 0, totalCredits: 0, pct: null, excluded: [] }
      : p3Priced.size === 0
        ? { kind: 'no-cost', usedCredits: 0, totalCredits: 0, pct: null, excluded: [...p3Corps] }
        : { kind: 'ok', usedCredits: p3Used, totalCredits: p3Total, pct: ratio(p3Used, p3Total), excluded: [...p3Corps].filter((c) => !p3Priced.has(c)) }
  return {
    covered,
    payg,
    other: [...otherBy.values()].filter((g) => g.credits > 0.005 || g.unknown).sort((a, b) => b.credits - a.credits),
    costUnknown: sel.filter((c) => costUnknown.has(c)),
    hasCostData: parts.some(({ charges }) => sel.some((c) => charges[c].hasCostData)),
    crossKnown: parts.every(({ charges }) => sel.every((c) => charges[c].crossCreditsKnown)),
    billedCredits,
    actualTotal,
    wholeMonths: parts.every((x) => x.share === 1),
    p3,
  }
}

export async function buildConsumption(p: ConsumptionParams): Promise<ConsumptionModel> {
  // 카드 · 표는 선택한 달(월간 기간) 또는 달력 From / To 기간 기준. 월별 / 주별은 그래프에만 쓴다
  const periods = p.range ? rangePeriods(p.range) : buildPeriods(p.month, 'monthly')
  const month = periods.month
  const sel = p.countries
  const [subs, price, policies] = await Promise.all([getSubscriptions(), getPriceInfo(), getPolicies(month, periods.custom ? periods.mtd : undefined)])
  const unitOf = (c: CountryCode) => corpUnit(price.listPrice, p.discountRate, c)
  // 월 예산 (그래프 선) · 기간 예산 (카드 · 표) — 달력 기간이면 월 예산을 그 기간의 날짜 비율로 안분한다
  const monthlyBudgetOf = (c: CountryCode) => p.budgets[c] ?? 0
  const budgetFactor = periods.custom ? monthsOf(periods.mtd).reduce((s, m) => s + monthShareOf(periods.mtd, m), 0) : 1
  const budgetOf = (c: CountryCode) => monthlyBudgetOf(c) * budgetFactor
  const sumSel = (f: (c: CountryCode) => number) => sel.reduce((s, c) => s + f(c), 0)
  const buckets = bucketRanges(p, periods)

  const [win, prior, mtd, charges, userUsage, bucketUsage, bucketCharges] = await Promise.all([
    getCountryUsage(periods.window),
    getCountryUsage(periods.prior),
    getCountryUsage(periods.mtd),
    summarizeCharges(sel, periods),
    getUserUsage(periods.mtd),
    Promise.all(buckets.map((b) => getCountryUsage(b.range))),
    // 월별 막대의 P3 / PAYG 분해는 달마다 비용 값을 읽는다
    p.grain === 'monthly' ? Promise.all(buckets.map((b) => getMonthCharges(b.key))) : Promise.resolve(undefined),
  ])

  const credits = sumSel((c) => win.byCountry[c].credits)
  const priorCredits = sumSel((c) => prior.byCountry[c].credits)
  const activeUsers = sumSel((c) => win.byCountry[c].activeUsers)
  const corpMonths = await Promise.all(sel.map(async (c) => ({ c, v: (await getCorpMonth(c, month)).configuredUsers })))
  const configuredUsers =
    corpMonths.some((x) => x.v !== undefined) && corpMonths.every((x) => x.v !== undefined || win.byCountry[x.c].activeUsers === 0)
      ? corpMonths.reduce((s, x) => s + (x.v ?? 0), 0)
      : null
  const userCoverage = sel.map((c) => ({ country: c, active: win.byCountry[c].activeUsers, configured: corpMonths.find((x) => x.c === c)?.v ?? null }))
  const estCost = sumSel((c) => win.byCountry[c].credits * unitOf(c))
  const unit = blendedUnit(price.listPrice, p.discountRate, sel.map((c) => [c, win.byCountry[c].credits] as const))
  const usedUnits = sel.filter((c) => win.byCountry[c].credits > 0).map(unitOf)
  const unitMixed = usedUnits.some((u) => Math.abs(u - usedUnits[0]) > 1e-9)

  // 비용을 모르는 법인 = 크레딧이나 P3 가 있는데 Azure 비용 값이 없는 법인. 사용도 P3 도 없는 법인은 비용 0 으로 안다.
  const costUnknown = charges.costUnknown
  const costDataComplete = sel.length > 0 && costUnknown.length === 0 && charges.hasCostData
  // 실제 금액은 달 값이다 — 달력 기간이 달을 통째로 덮지 않으면 추정(크레딧 × 단가)만 보인다
  const actualCost = periods.closed && charges.wholeMonths && costDataComplete ? charges.actualTotal : null

  const budgeted = sel.filter((c) => budgetOf(c) > 0)
  const budget = sumSel(budgetOf)
  const budgetUsed = budgeted.reduce((s, c) => s + mtd.byCountry[c].credits, 0)
  const budgetPct = budget > 0 ? budgetUsed / budget : null

  const covered = charges.covered
  const payg = charges.payg
  const other = charges.other
  const otherCredits = other.reduce((s, g) => s + g.credits, 0)
  const splitTotal = covered + payg + otherCredits
  const split =
    costDataComplete && (splitTotal > 0 || other.length > 0)
      ? { p3Credits: covered, paygCredits: payg, other, otherCredits, p3Pct: ratio(covered, splitTotal) }
      : null
  // 실제 비용의 단가 분모 = 선택한 구독들이 청구한(또는 청구할) 크레딧. 다른 법인과 오간 크레딧을 모르면 단가를 보이지 않는다.
  const crossKnown = charges.crossKnown
  const billedCredits = charges.billedCredits
  const p3 = charges.p3

  const weeklySplit = p.grain === 'weekly' ? await weeklySplits(sel, buckets) : undefined
  const chart: ChartBucket[] = buckets.map((b, i) => {
    const values = {} as Record<CountryCode, number>
    for (const c of COUNTRY_CODES) values[c] = sel.includes(c) ? bucketUsage[i].byCountry[c].credits : 0
    return {
      key: b.key,
      label: b.label,
      partial: b.partial,
      values,
      total: sumSel((c) => values[c]),
      budget: sumSel(monthlyBudgetOf) * b.budgetScale,
      ...(bucketCharges ? { split: bucketSplit(sel, bucketCharges[i], (c) => values[c]) } : weeklySplit ? { split: weeklySplit[i], estimated: true } : {}),
    }
  })

  const burn: BurnRow[] = sel.map((c) => ({
    country: c,
    used: mtd.byCountry[c].credits,
    budget: budgetOf(c),
    pct: budgetOf(c) > 0 ? mtd.byCountry[c].credits / budgetOf(c) : null,
    remaining: Math.max(0, budgetOf(c) - mtd.byCountry[c].credits),
  }))

  const subName = (c: CountryCode) => subs[c]?.subscriptionName ?? '—'
  // 정책 ID 는 행의 RowKey 에서 온다. 선택한 법인 리스트에 행이 있는 정책만, 그 법인들의 크레딧으로 보여 준다.
  const policyRows: PolicyRow[] = policies
    .filter((pol) => sel.some((c) => pol.creditsByCountry[c] !== undefined))
    .map((pol): PolicyRow => {
      const corps = sel.filter((c) => pol.creditsByCountry[c] !== undefined)
      const creditsOfPolicy = corps.reduce((s, c) => s + (pol.creditsByCountry[c] ?? 0), 0)
      return {
        id: pol.id,
        name: pol.name,
        country: pol.country,
        corps,
        status: pol.status,
        users: pol.users,
        credits: creditsOfPolicy,
        limit: pol.periodLimit,
        perUserLimit: pol.perUserLimit,
        limitUsedPct: pol.periodLimit ? creditsOfPolicy / pol.periodLimit : null,
        estCost: corps.reduce((s, c) => s + (pol.creditsByCountry[c] ?? 0) * unitOf(c), 0),
      }
    })
    .sort((a, b) => b.credits - a.credits)

  const countryRows: CountryRow[] = sel.map((c) => {
    const u = mtd.byCountry[c]
    return {
      country: c,
      subscription: subName(c),
      activeUsers: u.activeUsers,
      credits: u.credits,
      budget: budgetOf(c),
      budgetPct: budgetOf(c) > 0 ? u.credits / budgetOf(c) : null,
      estCost: u.credits * unitOf(c),
      perUserCredits: ratio(u.credits, u.activeUsers),
    }
  })

  const userRows: UserRow[] = []
  for (const [id, u] of userUsage) {
    if (!sel.includes(u.country) || u.credits <= 0) continue
    userRows.push({
      id,
      name: u.name,
      mail: u.mail,
      country: u.country,
      department: u.department ?? null,
      policyIds: [...u.policyIds],
      credits: u.credits,
      sessions: u.sessions,
      shareOfCountry: ratio(u.credits, mtd.byCountry[u.country].credits),
      estCost: u.credits * unitOf(u.country),
    })
  }
  userRows.sort((a, b) => b.credits - a.credits)

  const notices: Notice[] = []
  if (price.source === 'fallback') notices.push({ kind: 'warn', text: 'No unit price has been collected yet — using the list price from the guide (USD 0.01 per credit).' })
  if (costUnknown.length > 0) {
    notices.push({
      kind: 'warn',
      text: `No Azure cost data yet for ${entityList(costUnknown)} — cost is estimated as credits × unit price. Actual cost and the P3 / pay-as-you-go split appear once the collector reads each entity's Azure subscription.`,
    })
  }
  for (const d of (await getSource()).diagnostics()) notices.push({ kind: 'warn', text: d })

  return {
    periods,
    listPrice: price.listPrice,
    unit,
    unitMixed,
    priceSource: price.source,
    credits,
    priorCredits,
    deltaPct: priorCredits > 0 ? (credits - priorCredits) / priorCredits : null,
    estCost,
    actualCost,
    effRate: actualCost === null ? unit : !crossKnown ? 0 : billedCredits > 0 ? actualCost / billedCredits : unit,
    budget,
    budgetUsed,
    budgetPct,
    pace: budgetPct === null ? null : paceState(budgetPct, periods.elapsedPct),
    unbudgeted: sel.filter((c) => budgetOf(c) <= 0),
    elapsedPct: periods.elapsedPct,
    split,
    p3,
    activeUsers,
    configuredUsers,
    userCoverage,
    perUserCredits: ratio(credits, activeUsers),
    perUserCost: ratio(estCost, activeUsers),
    chart,
    burn,
    policies: policyRows,
    countryRows,
    userRows,
    notices,
  }
}
