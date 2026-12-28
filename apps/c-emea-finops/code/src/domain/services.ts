import { COUNTRY_CODES, countryFromPolicyName, emptyByCountry, type CountryCode } from '../config/countries.ts'
import { tierInfo } from '../config/p3Tiers.ts'
import { getSource } from '../data/index.ts'
import { parsePolicyBilling, type PolicyBillingEntry } from '../data/policyBilling.ts'
import { ORG_TOTAL, latestModified, monthlyValueOf, parseRowKey, policyIdOf, sumDaily, type RegionRow, type UsageRow } from '../data/schema.ts'
import { addMonths, getClock, monthOf, monthsBack, type Range } from './dates.ts'

// 법인 리스트(FinOps_<법인>)의 행 → 화면 계산에 쓰는 값.
// 모든 함수는 리스트 행만 입력으로 받는다 (API 를 직접 부르지 않는다). 규칙: docs/sharepoint-list-schema.md
const cache = new Map<string, Promise<unknown>>()

function memo<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let hit = cache.get(key) as Promise<T> | undefined
  if (!hit) {
    hit = fn().catch((e) => {
      cache.delete(key)
      throw e
    })
    cache.set(key, hit)
  }
  return hit
}

export function resetCache(): void {
  cache.clear()
}

export const HISTORY_MONTHS = 6
export const FALLBACK_LIST_PRICE = 0.01

/** 법인 리스트에서 한 달 행 읽기 (Month 로 읽는다) */
export function getUsageRows(corp: CountryCode, month: string): Promise<UsageRow[]> {
  return memo(`usage|${corp}|${month}`, async () => (await getSource()).readUsage(corp, month))
}

export function monthsOf(r: Range): string[] {
  const out: string[] = []
  for (let m = monthOf(r.start); m <= monthOf(r.end); m = addMonths(m, 1)) out.push(m)
  return out
}

const isUserRow = (r: UsageRow) => parseRowKey(r.rowKey)?.kind === 'user'

/** 월 값(모든 행에 반복되는 값)은 합치지 않고, 그 값이 있는 행 중 가장 최근에 바뀐 행에서 읽는다 (수집기의 FinOps_AllOrg 계산과 같은 규칙). */
const monthlyValue = monthlyValueOf

// ── 법인 월 값 (구독 · P3 · 단가 · 비용) ───────────────────────────────────
export interface CorpMonth {
  subscriptionName?: string
  p3Tier?: number
  p3Expiry?: string
  unitPrice?: number
  p3CoveredCost?: number
  p3UnusedCost?: number
  paygCost?: number
  p3Utilization?: number
  /** 법인 요약 행: 이 달 비용에 반영된 마지막 사용일 (Azure 는 하루 늦게 청구 — 그 뒤 사용분은 청구 대기). 없으면 옛 수집기 데이터 */
  billedThrough?: string
  /** 법인 요약 행: 정책별 청구 법인 · 사용 법인 (다른 법인 정책 경고용). undefined = 아직 수집 안 됨 */
  policyBilling?: PolicyBillingEntry[]
  /** 법인 요약 행: 지출 정책 대상 인원 (Active / Configured %). undefined = 그 달에 수집 안 됨 */
  configuredUsers?: number
  /** 그 달 행 중 가장 최근에 바뀐 시각 (= 마지막으로 수집기가 쓴 시각) */
  lastModified?: string
}

export const getCorpMonth = (corp: CountryCode, month: string): Promise<CorpMonth> =>
  memo(`corpMonth|${corp}|${month}`, async () => {
    const rows = await getUsageRows(corp, month)
    const corpRow = latestModified(rows.filter((r) => parseRowKey(r.rowKey)?.kind === 'corp'))
    return {
      billedThrough: latestModified(rows.filter((r) => r.billedThrough))?.billedThrough,
      policyBilling: parsePolicyBilling(corpRow?.policyBilling),
      configuredUsers: latestModified(rows.filter((r) => parseRowKey(r.rowKey)?.kind === 'corp' && r.configuredUsers !== undefined))?.configuredUsers,
      lastModified: latestModified(rows.filter((r) => r.modified))?.modified,
      subscriptionName: monthlyValue(rows, 'subscriptionName'),
      p3Tier: monthlyValue(rows, 'p3Tier'),
      p3Expiry: monthlyValue(rows, 'p3Expiry'),
      unitPrice: monthlyValue(rows, 'unitPrice'),
      p3CoveredCost: monthlyValue(rows, 'p3CoveredCost'),
      p3UnusedCost: monthlyValue(rows, 'p3UnusedCost'),
      paygCost: monthlyValue(rows, 'paygCost'),
      p3Utilization: monthlyValue(rows, 'p3Utilization'),
    }
  })

/** 최근 달부터 거슬러 올라가며 처음 값이 있는 달의 값 */
async function recentValue<T>(corp: CountryCode, pick: (m: CorpMonth) => T | undefined): Promise<T | undefined> {
  for (const m of [...monthsBack(getClock().currentMonth, HISTORY_MONTHS)].reverse()) {
    const v = pick(await getCorpMonth(corp, m))
    if (v !== undefined) return v
  }
  return undefined
}

// ── 구독 (D02) ──────────────────────────────────────────────────────────────
export const getSubscriptions = (): Promise<Partial<Record<CountryCode, { subscriptionName: string }>>> =>
  memo('subscriptions', async () => {
    const out: Partial<Record<CountryCode, { subscriptionName: string }>> = {}
    await Promise.all(
      COUNTRY_CODES.map(async (c) => {
        const name = await recentValue(c, (m) => m.subscriptionName)
        if (name) out[c] = { subscriptionName: name }
      }),
    )
    return out
  })

// ── 사용량 (D04 · D11 · D13 · D14 · D22) ───────────────────────────────────
export interface UserUsage {
  credits: number
  /** ERD 2 에는 세션 수가 없다 → 항상 0 */
  sessions: number
  name: string
  /** ERD 2 에는 메일이 없다 → 빈 값 */
  mail: string
  country: CountryCode
  /** 부서 (Entra ID) — 가장 최근에 바뀐 행 중 값이 있는 행. 없으면 undefined */
  department?: string
  /** department 를 읽은 행의 Modified (가장 최근 값을 고르는 데만 쓴다) */
  departmentModified?: string
  /** 이 기간에 크레딧을 쓴 정책들 (정책 없는 사용은 빠진다) */
  policyIds: Set<string>
}

/** 기간 안의 사용자별 크레딧. 정책이 바뀐 사용자는 여러 행(정책별)을 합친다. 기간에 일별 키가 하나라도 있는 사용자 = 활성 사용자. */
export const getUserUsage = (r: Range): Promise<Map<string, UserUsage>> =>
  memo(`uu|${r.start}|${r.end}`, async () => {
    const months = monthsOf(r)
    const parts = await Promise.all(COUNTRY_CODES.flatMap((c) => months.map(async (m) => ({ c, m, rows: await getUsageRows(c, m) }))))
    const out = new Map<string, UserUsage>()
    for (const { c, m, rows } of parts) {
      for (const row of rows) {
        if (!row.userId || !isUserRow(row)) continue
        const credits = sumDaily(m, row.dailyCredits, r.start, r.end)
        if (credits <= 0) continue
        const policyId = policyIdOf(row)
        const prev = out.get(row.userId)
        if (prev) {
          prev.credits += credits
          if (row.userName) prev.name = row.userName
          if (row.department && (!prev.departmentModified || (row.modified ?? '') >= prev.departmentModified)) {
            prev.department = row.department
            prev.departmentModified = row.modified ?? ''
          }
          if (policyId) prev.policyIds.add(policyId)
        } else {
          out.set(row.userId, { credits, sessions: 0, name: row.userName ?? row.userId, mail: '', country: c, policyIds: new Set(policyId ? [policyId] : []), ...(row.department ? { department: row.department, departmentModified: row.modified ?? '' } : {}) })
        }
      }
    }
    return out
  })

export interface CountryUsage {
  credits: number
  activeUsers: number
  sessions: number
}

export interface CountryUsageResult {
  byCountry: Record<CountryCode, CountryUsage>
}

export const getCountryUsage = (r: Range): Promise<CountryUsageResult> =>
  memo(`cu|${r.start}|${r.end}`, async () => {
    const usage = await getUserUsage(r)
    const byCountry = emptyByCountry<CountryUsage>(() => ({ credits: 0, activeUsers: 0, sessions: 0 }))
    for (const u of usage.values()) {
      const row = byCountry[u.country]
      row.credits += u.credits
      row.activeUsers += 1
    }
    return { byCountry }
  })

// ── 단가 (D06) ─────────────────────────────────────────────────────────────
export interface PriceInfo {
  listPrice: number
  source: 'list' | 'fallback'
}

/** UnitPrice(크레딧당 정가): 가장 최근 달부터, 법인 리스트 중 가장 최근에 바뀐 행의 값. 없으면 안내 단가 $0.01. */
export const getPriceInfo = (): Promise<PriceInfo> =>
  memo('price', async () => {
    for (const m of [...monthsBack(getClock().currentMonth, HISTORY_MONTHS)].reverse()) {
      const rows = (await Promise.all(COUNTRY_CODES.map((c) => getUsageRows(c, m)))).flat().filter((r) => (r.unitPrice ?? 0) > 0)
      const row = latestModified(rows)
      if (row?.unitPrice) return { listPrice: row.unitPrice, source: 'list' as const }
    }
    return { listPrice: FALLBACK_LIST_PRICE, source: 'fallback' as const }
  })

// ── 지출 정책 (D15 ~ D20) ──────────────────────────────────────────────────
export interface PolicyInfo {
  id: string
  name: string
  status: string
  /** 정책 이름의 법인 코드. 없으면 행이 한 법인에만 있을 때 그 법인 */
  country: CountryCode | undefined
  /** null = 무제한 */
  periodLimit: number | null
  /** 1인당 한도 (PolicyPerUserLimit). null = 없음 또는 아직 수집 안 됨 (이 열 이전 데이터) */
  perUserLimit: number | null
  /** 정책 대상 인원 (MemberCount) */
  users: number
  /** 그 달 이 정책 행의 크레딧 — 법인별 */
  creditsByCountry: Partial<Record<CountryCode, number>>
}

/**
 * 그 달의 정책: 정책 ID 는 RowKey 에만 있다. 이름 · 상태 · 한도 · 인원은 그 정책의 가장 최근에 바뀐 행에서 읽는다.
 * range 를 주면 (달력 From / To) 그 기간이 걸친 달들의 행을 읽고, 크레딧은 그 기간의 일별 값만 더한다.
 */
export const getPolicies = (month: string, range?: Range): Promise<PolicyInfo[]> =>
  memo(`policies|${month}${range ? `|${range.start}|${range.end}` : ''}`, async () => {
    const months = range ? monthsOf(range) : [month]
    const parts = await Promise.all(COUNTRY_CODES.flatMap((c) => months.map(async (m) => ({ c, m, rows: await getUsageRows(c, m) }))))
    const byPolicy = new Map<string, { rows: UsageRow[]; credits: Partial<Record<CountryCode, number>> }>()
    for (const { c, m, rows } of parts) {
      for (const row of rows) {
        const id = policyIdOf(row)
        if (!id) continue
        const entry = byPolicy.get(id) ?? { rows: [], credits: {} }
        entry.rows.push(row)
        const credits = range ? sumDaily(m, row.dailyCredits, range.start, range.end) : Object.values(row.dailyCredits).reduce((s, v) => s + v, 0)
        entry.credits[c] = (entry.credits[c] ?? 0) + credits
        byPolicy.set(id, entry)
      }
    }
    return [...byPolicy.entries()].map(([id, { rows, credits }]): PolicyInfo => {
      const pick = <K extends 'policyName' | 'policyStatus' | 'policyLimit' | 'policyPerUserLimit' | 'memberCount'>(k: K) => latestModified(rows.filter((r) => r[k] !== undefined))?.[k]
      const name = pick('policyName') ?? id
      const corps = Object.keys(credits) as CountryCode[]
      return {
        id,
        name,
        status: pick('policyStatus') ?? '—',
        country: countryFromPolicyName(name) ?? (corps.length === 1 ? corps[0] : undefined),
        periodLimit: pick('policyLimit') ?? null,
        perUserLimit: pick('policyPerUserLimit') ?? null,
        users: pick('memberCount') ?? new Set(rows.map((r) => r.userId).filter(Boolean)).size,
        creditsByCountry: credits,
      }
    })
  })

// ── P3 (D28 · D32 · D38) ───────────────────────────────────────────────────
export interface P3Purchase {
  country: CountryCode
  tier: number
  creditsPerMonth: number
  pricePerMonth: number
  expiryDate: string | undefined
  utilization: { month: string; pct: number }[]
}

export interface P3Result {
  /** 법인별 현재 P3 (그 법인 리스트의 가장 최근 달 P3Tier > 0, 만료 전) */
  byCountry: Partial<Record<CountryCode, P3Purchase>>
}

export const getP3Purchases = (): Promise<P3Result> =>
  memo('p3', async () => {
    const clock = getClock()
    const months = monthsBack(clock.currentMonth, HISTORY_MONTHS)
    const byCountry: P3Result['byCountry'] = {}
    await Promise.all(
      COUNTRY_CODES.map(async (country) => {
        const perMonth = await Promise.all(months.map(async (m) => ({ m, v: await getCorpMonth(country, m) })))
        const latest = [...perMonth].reverse().find((x) => x.v.p3Tier !== undefined)
        const tier = latest?.v.p3Tier ?? 0
        const expiry = latest?.v.p3Expiry
        if (tier <= 0 || (expiry && expiry < clock.today)) return
        const info = tierInfo(tier)
        byCountry[country] = {
          country,
          tier,
          creditsPerMonth: info?.creditsPerMonth ?? 0,
          pricePerMonth: info?.pricePerMonth ?? 0,
          expiryDate: expiry,
          utilization: perMonth.filter((x) => x.v.p3Utilization !== undefined).map((x) => ({ month: x.m, pct: x.v.p3Utilization ?? 0 })),
        }
      }),
    )
    return { byCountry }
  })

// ── 법인 월 비용 (D05 · D23 · D25 · D28 · D30) ────────────────────────────
export interface MonthCost {
  /** AmortizedCost: P3 로 충당된 사용분 */
  p3Covered: number
  /** AmortizedCost: 사고도 못 쓴 P3 */
  p3Unused: number
  /** AmortizedCost: PAYG */
  payg: number
}

/** 그 달의 비용 3종 (모든 행에 반복된 월 값 — 합산하지 않는다). 셋 다 없으면 undefined. */
export const getMonthCost = (country: CountryCode, month: string): Promise<MonthCost | undefined> =>
  memo(`cost|${country}|${month}`, async () => {
    const m = await getCorpMonth(country, month)
    if (m.p3CoveredCost === undefined && m.p3UnusedCost === undefined && m.paygCost === undefined) return undefined
    return { p3Covered: m.p3CoveredCost ?? 0, p3Unused: m.p3UnusedCost ?? 0, payg: m.paygCost ?? 0 }
  })

// ── 유럽 권역 (FinOps_AllOrg, 본사 전용) ─────────────────────────────────────
/** FinOps_AllOrg 의 그 달 행 (법인 행 + ALL 합계 행). 읽을 수 없으면 빈 배열 */
export const getRegionRows = (month: string): Promise<RegionRow[]> =>
  memo(`region|${month}`, async () => {
    try {
      return await (await getSource()).readRegion(month)
    } catch {
      return []
    }
  })

export interface AllOrgMonth {
  /** 기간 안의 유럽 크레딧 */
  credits: number
  /** 그 달 활성 사용자 (크레딧 > 0) */
  activeUsers: number
  /** 그 달 비용 3종. 값이 없으면 undefined */
  cost: MonthCost | undefined
  /** region-total = ALL 합계 행 · corp-sum = 합계 행이 없어 법인 행을 더함 · none = FinOps_AllOrg 에 그 달 행이 없음 */
  source: 'region-total' | 'corp-sum' | 'none'
  /** 법인 행만 (ALL 합계 행은 빠진다 — 이중 합산 없음) */
  byCountry: Partial<Record<CountryCode, { credits: number; activeUsers: number }>>
}

/** 조직 합계: ALL 합계 행을 쓰고, 없으면 법인 행을 더한다. 법인별 값에는 합계 행을 넣지 않는다. */
export function summarizeAllOrg(month: string, rows: readonly RegionRow[], r: Range): AllOrgMonth {
  const corpRows = rows.filter((x) => x.month === month && x.corp !== ORG_TOTAL)
  const total = latestModified(rows.filter((x) => x.month === month && x.corp === ORG_TOTAL))
  const byCountry: AllOrgMonth['byCountry'] = {}
  for (const x of corpRows) {
    const prev = byCountry[x.corp as CountryCode] ?? { credits: 0, activeUsers: 0 }
    byCountry[x.corp as CountryCode] = { credits: prev.credits + sumDaily(month, x.dailyCredits, r.start, r.end), activeUsers: prev.activeUsers + (x.activeUsers ?? 0) }
  }
  const costOf = (xs: readonly RegionRow[]): MonthCost | undefined => {
    const has = xs.some((x) => x.p3CoveredCost !== undefined || x.p3UnusedCost !== undefined || x.paygCost !== undefined)
    if (!has) return undefined
    return {
      p3Covered: xs.reduce((s, x) => s + (x.p3CoveredCost ?? 0), 0),
      p3Unused: xs.reduce((s, x) => s + (x.p3UnusedCost ?? 0), 0),
      payg: xs.reduce((s, x) => s + (x.paygCost ?? 0), 0),
    }
  }
  if (total) {
    return { credits: sumDaily(month, total.dailyCredits, r.start, r.end), activeUsers: total.activeUsers ?? 0, cost: costOf([total]), source: 'region-total', byCountry }
  }
  const values = Object.values(byCountry).filter((v) => v !== undefined)
  return {
    credits: values.reduce((s, v) => s + v.credits, 0),
    activeUsers: values.reduce((s, v) => s + v.activeUsers, 0),
    cost: costOf(corpRows),
    source: corpRows.length ? 'corp-sum' : 'none',
    byCountry,
  }
}

/** 본사 유럽 합계 (FinOps_AllOrg) — 기간은 그 달 안 */
export const getAllOrgMonth = (month: string, r: Range): Promise<AllOrgMonth> =>
  memo(`allorg|${month}|${r.start}|${r.end}`, async () => summarizeAllOrg(month, await getRegionRows(month), r))
