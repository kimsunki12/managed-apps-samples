// API 응답 → ERD 2 행 재료. 순수 함수 — 법인 판정(메일 도메인 · 정책 이름 · 구독 ID), 사용자 → 정책 배정, 법인 월 값.
import {
  CORP_DOMAINS,
  CORP_SUBSCRIPTIONS,
  COUNTRY_CODES,
  addressTable,
  classifyMail,
  countryFromPolicyName,
  isActiveCountry,
  countryFromSubscriptionId,
  subscriptionIndex,
  type CorpDomainTable,
  type CorpSubscriptionTable,
  type CountryCode,
  type TestUserTable,
} from '../src/config/countries.ts'
import { detectTier } from '../src/config/p3Tiers.ts'
import { BILLING_LAG_DAYS, addDays, minDate, monthEnd, monthOf, monthStart } from '../src/domain/dates.ts'
import { crossBilledCorps, type PolicyBillingEntry } from '../src/data/policyBilling.ts'
import type { UsageRow } from '../src/data/schema.ts'
import type {
  AzureSubscription,
  CostQueryResult,
  GraphUser,
  Reservation,
  ReservationSummary,
  RetailPriceItem,
  SpendingPolicy,
} from './types.ts'

export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d

/** 날짜 YYYY-MM-DD → DailyCredits 키 (UTC 일, "1"…"31") */
export const dayKey = (day: string): string => String(Number(day.slice(8, 10)))
/** 월 YYYY-MM + DailyCredits 키 → 날짜 YYYY-MM-DD */
export const dayOfKey = (month: string, key: string): string => `${month}-${key.padStart(2, '0')}`

// ── 사용자 디렉터리 ─────────────────────────────────────────────────────────
export const NO_MAIL = '(no mail)'
export const NOT_IN_DIRECTORY = '(not in directory)'

export interface UserEntry {
  id: string
  name: string
  /** 메일(없으면 UPN) 도메인, 소문자. 없으면 빈 문자열 */
  domain: string
  /** 확인된 도메인의 법인 */
  corp?: CountryCode
  /** 임시(미확정) 법인 도메인이면 그 후보 법인 — 분류하지 않고 따로 센다 */
  unconfirmed?: readonly CountryCode[]
  /** 개별 메일 주소(FinOps_Entities.EmailDomains 의 `@` 가 있는 값)로 정했다 */
  testUser?: boolean
  /** 부서 (Entra ID department). 없으면 undefined */
  department?: string
}

/** 미확정 법인 건수의 이름: 후보 법인 ("ENT15", 도메인을 함께 쓰면 "ENT01/ENT02") */
export const unconfirmedLabel = (codes: readonly CountryCode[]): string => codes.join('/')

/** 사용자 ID(소문자) → 항목. 법인 = 메일(없으면 UPN) 도메인이 확인된 법인 도메인과 같을 때 (classifyMail). companyName 은 쓰지 않는다. */
export function buildDirectory(users: GraphUser[], table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): Map<string, UserEntry> {
  const dir = new Map<string, UserEntry>()
  for (const u of users) {
    const c = classifyMail(u.mail, u.userPrincipalName, table, testUsers)
    const name = u.displayName || u.mail || u.userPrincipalName || u.id
    const department = typeof u.department === 'string' && u.department.trim() ? u.department.trim() : undefined
    dir.set(u.id.toLowerCase(), { id: u.id, name, domain: c.domain ?? '', corp: c.corp, unconfirmed: c.unconfirmed, testUser: c.testUser, department })
  }
  return dir
}

/**
 * 법인별 테넌트 사용자 수 — 디렉터리가 테넌트 전체일 때 (directory = all) 전체 사용자 정책의 ConfiguredUsers 로 쓴다.
 * 도메인으로 정한 사용자 + 개별 주소 표의 주소 (표의 주소는 테넌트에 있는 계정이다 — directory = needed 의 법인 사용자 수와 같은 규칙)
 */
export function corpPopulation(dir: Map<string, UserEntry>, table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): Partial<Record<CountryCode, number>> {
  const out: Partial<Record<CountryCode, number>> = {}
  for (const u of dir.values()) if (u.corp && !u.testUser) out[u.corp] = (out[u.corp] ?? 0) + 1
  for (const corp of Object.values(testUsers)) if (isActiveCountry(corp, table)) out[corp] = (out[corp] ?? 0) + 1
  return out
}

/** 디렉터리 요약(건수만): 법인별 인원 · 미확정 법인 · 법인이 아닌 메일 도메인 상위 값 */
export function directorySummary(dir: Map<string, UserEntry>): string {
  const perCorp = new Map<string, number>()
  const unconfirmed: Record<string, number> = {}
  const other: Record<string, number> = {}
  for (const u of dir.values()) {
    if (u.corp) perCorp.set(u.corp, (perCorp.get(u.corp) ?? 0) + 1)
    else if (u.unconfirmed) unconfirmed[unconfirmedLabel(u.unconfirmed)] = (unconfirmed[unconfirmedLabel(u.unconfirmed)] ?? 0) + 1
    else other[u.domain || NO_MAIL] = (other[u.domain || NO_MAIL] ?? 0) + 1
  }
  const corps = COUNTRY_CODES.filter((c) => perCorp.has(c)).map((c) => `${c} ${perCorp.get(c)}`).join(', ')
  const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0)
  const pending = total(unconfirmed)
  const rest = total(other)
  return `directory ${dir.size} users — by mail domain: ${corps || 'no confirmed entity'}${pending ? `; unconfirmed entity: ${pending} (${formatCounts(unconfirmed, 5)})` : ''}${rest ? `; not an entity: ${rest} (${formatCounts(other, 5)})` : ''}`
}

/** { "partner.example.com": 12, "other.example.com": 3 } → "partner.example.com 12, other.example.com 3" (많은 순) */
export function formatCounts(counts: Record<string, number>, limit = 20): string {
  const all = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const shown = all.slice(0, limit).map(([k, n]) => `${k} ${n}`).join(', ')
  return all.length > limit ? `${shown}, … ${all.length - limit} more` : shown
}

// ── 지출 정책 → 사용자 배정 ─────────────────────────────────────────────────
export interface PolicyInfo {
  id: string
  name: string
  status: string
  kind: 'selectedGroups' | 'allUsers'
  /** 월 한도(크레딧, periodLimit). 없으면 무제한 */
  limit?: number
  /** 1인당 한도(크레딧, perUserLimit). 없으면 무제한 — 정책 배정 순서 · PolicyPerUserLimit 열 */
  perUserLimit?: number
  /** 정책 생성 시각(createdDateTime) — 정책 배정 순서에만 쓴다 */
  created?: string
  /** 그룹 정책: 전이 사용자 구성원 수 · 전체 사용자 정책: 이 정책으로 정해진 디렉터리 사용자 수 */
  memberCount?: number
  /** 정책 이름의 법인 코드 (사용자 없는 정책 행을 둘 리스트) */
  corp?: CountryCode
}

/** 사용자 정책이 아니어서(리소스 기반 정책 등) 사용자 배정 · 정책 행에서 뺀 정책 */
export interface ExcludedPolicy {
  id: string
  name: string
  /** @odata.type (microsoft.graph. 접두사 없이). 없으면 빈 문자열 */
  type: string
}

export interface PolicyAssignment {
  /** 사용자 정책(그룹 · 전체 사용자)만 */
  policies: PolicyInfo[]
  /** 사용자 ID(소문자) → 현재 정책 ID */
  policyOf: Map<string, string>
  /** 사용자 ID(소문자) → 후보 정책(지금 속한 그룹 정책 + 전체 사용자 정책), comparePolicies 순 — 날짜별 배정(policyOnDay)에 쓴다 */
  candidatesOf: Map<string, PolicyInfo[]>
  /** 활성 정책 2개 이상에 걸려 우선순위로 하나를 고른 사용자 수 */
  conflicts: number
  excluded: ExcludedPolicy[]
}

const policyType = (p: SpendingPolicy) => (p['@odata.type'] ?? '').replace(/^#?microsoft\.graph\./, '')

/** selectedGroupsSpendingPolicy = 그룹 정책, allUsersSpendingPolicy = 전체 사용자 정책. 그 밖(리소스 기반 정책 등)은 사용자 정책이 아니다 → undefined */
export function policyKind(p: SpendingPolicy): PolicyInfo['kind'] | undefined {
  const t = policyType(p)
  return t === 'selectedGroupsSpendingPolicy' ? 'selectedGroups' : t === 'allUsersSpendingPolicy' ? 'allUsers' : undefined
}

const isActive = (status: string) => /^(enabled|active)$/i.test(status)

/** 배정 비교용 1인당 한도: perUserLimit, 없으면 정책 한도(periodLimit), 둘 다 무제한이면 Infinity */
const effectivePerUserLimit = (p: PolicyInfo): number => p.perUserLimit ?? p.limit ?? Infinity
const createdTime = (p: PolicyInfo) => {
  const t = Date.parse(p.created ?? '')
  return Number.isNaN(t) ? -Infinity : t
}
const desc = (x: number, y: number) => (x === y ? 0 : x > y ? -1 : 1)

/**
 * 여러 정책에 걸리면 Microsoft 규칙으로 하나만 고른다 (그룹 정책 · 모든 사용자 정책을 같은 기준으로 비교):
 * 활성 → 1인당 한도 높은 것 → 정책 한도 큰 것(무제한이 가장 큼) → 최근 생성(생성일 없으면 뒤) → ID.
 * https://learn.microsoft.com/en-us/copilot/implement/usage-based-billing-manage-copilot-credits ("Users in multiple policies")
 */
export function comparePolicies(a: PolicyInfo, b: PolicyInfo): number {
  return (
    Number(!isActive(a.status)) - Number(!isActive(b.status)) ||
    desc(effectivePerUserLimit(a), effectivePerUserLimit(b)) ||
    desc(a.limit ?? Infinity, b.limit ?? Infinity) ||
    desc(createdTime(a), createdTime(b)) ||
    a.id.localeCompare(b.id)
  )
}

/**
 * 사용자 → 현재 정책. 그룹 정책 = 할당 그룹의 전이 사용자 구성원, 전체 사용자 정책 = 디렉터리 전원. 후보가 여럿이면 comparePolicies 순서로 하나를 고른다.
 * @param membersOf 그룹 정책 ID → 구성원 ID(소문자)
 * @param tenantUsers 테넌트 전체 사용자 수 — dir 가 테넌트 일부일 때 (CollectorApi.userCount). 전체 사용자 정책의 memberCount 를 dir 가 테넌트 전체일 때와 같게 센다
 */
export function assignPolicies(raw: SpendingPolicy[], membersOf: Map<string, Set<string>>, dir: Map<string, UserEntry>, tenantUsers?: number): PolicyAssignment {
  const policies: PolicyInfo[] = []
  const excluded: ExcludedPolicy[] = []
  for (const p of raw) {
    const kind = policyKind(p)
    if (!kind) {
      excluded.push({ id: p.id, name: p.displayName, type: policyType(p) })
      continue
    }
    policies.push({
      id: p.id,
      name: p.displayName,
      status: p.status,
      kind,
      limit: num(p.periodLimit?.value),
      perUserLimit: num(p.perUserLimit?.value),
      created: p.createdDateTime,
      memberCount: kind === 'selectedGroups' ? (membersOf.get(p.id)?.size ?? 0) : undefined,
      corp: countryFromPolicyName(p.displayName),
    })
  }
  const allUsers = policies.filter((p) => p.kind === 'allUsers')
  const groupOf = new Map<string, PolicyInfo[]>()
  for (const p of policies) {
    if (p.kind !== 'selectedGroups') continue
    for (const id of membersOf.get(p.id) ?? []) groupOf.set(id, [...(groupOf.get(id) ?? []), p])
  }
  const policyOf = new Map<string, string>()
  const candidatesOf = new Map<string, PolicyInfo[]>()
  const resolved = new Map<string, number>()
  let conflicts = 0
  for (const id of new Set([...dir.keys(), ...groupOf.keys()])) {
    const candidates = [...(groupOf.get(id) ?? []), ...allUsers].sort(comparePolicies)
    const best = candidates[0]
    if (!best) continue
    if (candidates.filter((c) => isActive(c.status)).length > 1) conflicts++
    policyOf.set(id, best.id)
    candidatesOf.set(id, candidates)
    if (dir.has(id)) resolved.set(best.id, (resolved.get(best.id) ?? 0) + 1)
  }
  for (const p of allUsers) p.memberCount = resolved.get(p.id) ?? 0
  const first = [...allUsers].sort(comparePolicies)[0]
  if (tenantUsers !== undefined && first) {
    // 그룹 정책 밖의 사용자는 모두 첫 전체 사용자 정책이다 → 테넌트 전체 − 그 정책이 아닌 그룹 구성원 (나머지 전체 사용자 정책은 0)
    let other = 0
    for (const id of groupOf.keys()) if (policyOf.get(id) !== first.id) other++
    for (const p of allUsers) p.memberCount = p === first ? Math.max(0, tenantUsers - other) : 0
  }
  return { policies, policyOf, candidatesOf, conflicts, excluded }
}

/** 그 사용일(UTC 하루)이 끝나기 전에 만든 정책인가. 생성일이 없으면 늘 있던 것으로 본다 */
export function existedOn(p: Pick<PolicyInfo, 'created'>, day: string): boolean {
  const t = Date.parse(p.created ?? '')
  return Number.isNaN(t) || t < Date.parse(`${addDays(day, 1)}T00:00:00Z`)
}

/** 그 사용일(UTC)에 만든 정책인가 — 사용량은 하루 단위라 만든 날의 사용분은 생성 전후로 나눌 수 없다 */
export function createdOn(p: Pick<PolicyInfo, 'created'>, day: string): boolean {
  const t = Date.parse(p.created ?? '')
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day
}

/**
 * 그 사용일의 정책: 그날이 끝날 때까지 아직 없던 정책(나중에 만든 정책)을 후보에서 빼고 comparePolicies 순서로 고른다.
 * Microsoft 가 사용 순간의 정책으로 청구하는 규칙과 같다. 후보가 없으면 undefined (정책 없음).
 * 그룹 소속 변경 이력은 Graph 에 없으므로 후보는 지금 속한 그룹 정책 + 전체 사용자 정책이다.
 */
export function policyOnDay(candidates: readonly PolicyInfo[] | undefined, day: string): PolicyInfo | undefined {
  return (candidates ?? []).filter((p) => existedOn(p, day)).sort(comparePolicies)[0]
}

/** 행에 쓰는 정책 열 (현재 값) */
export function policyFields(p: PolicyInfo | undefined): Pick<UsageRow, 'policyName' | 'policyStatus' | 'policyLimit' | 'policyPerUserLimit' | 'memberCount'> {
  return p ? { policyName: p.name, policyStatus: p.status, policyLimit: p.limit, policyPerUserLimit: p.perUserLimit, memberCount: p.memberCount } : {}
}

/**
 * 법인별 ConfiguredUsers = 지금 활성 사용자 정책의 대상인 사람 수 (중복 없이 · 확인된 법인만).
 * 활성 전체 사용자 정책이 있으면 법인 전원(population). 없으면 활성 그룹 정책의 전이 구성원 합집합을 메일(없으면 UPN) 도메인으로 법인에 나눈다 (classifyMail — 사용자 행과 같은 규칙).
 * @param members 그룹 구성원 ID(소문자) → 사용자 (메일 · UPN)
 * @param population 법인별 테넌트 사용자 수 — 활성 전체 사용자 정책이 있을 때만 쓴다
 * @returns corps 의 모든 법인 값 (대상이 없으면 0). undefined = 셀 수 없다 (전체 사용자 정책인데 population 을 모른다)
 */
export function configuredUsers(
  policies: readonly PolicyInfo[],
  membersOf: Map<string, Set<string>>,
  members: Map<string, GraphUser>,
  population: Partial<Record<CountryCode, number>> | undefined,
  corps: readonly CountryCode[],
  table: CorpDomainTable = CORP_DOMAINS,
  testUsers: TestUserTable = addressTable(table),
): Partial<Record<CountryCode, number>> | undefined {
  const active = policies.filter((p) => isActive(p.status))
  const out: Partial<Record<CountryCode, number>> = {}
  if (active.some((p) => p.kind === 'allUsers')) {
    if (!population) return undefined
    for (const c of corps) out[c] = population[c] ?? 0
    return out
  }
  const ids = new Set<string>()
  for (const p of active) if (p.kind === 'selectedGroups') for (const id of membersOf.get(p.id) ?? []) ids.add(id)
  for (const c of corps) out[c] = 0
  for (const id of ids) {
    const u = members.get(id)
    const corp = u ? classifyMail(u.mail, u.userPrincipalName, table, testUsers).corp : undefined
    if (corp && out[corp] !== undefined) out[corp] = (out[corp] as number) + 1
  }
  return out
}

// ── 법인 월 값 (모든 행에 반복) ──────────────────────────────────────────────
export const MONTHLY_FIELDS = ['subscriptionName', 'p3Tier', 'p3Expiry', 'unitPrice', 'p3CoveredCost', 'p3UnusedCost', 'paygCost', 'p3Utilization'] as const
export type MonthlyField = (typeof MONTHLY_FIELDS)[number]
export type MonthlyValues = Partial<Pick<UsageRow, MonthlyField>>
export const COST_FIELDS: readonly MonthlyField[] = ['p3CoveredCost', 'p3UnusedCost', 'paygCost']
export const AZURE_FIELDS: readonly MonthlyField[] = ['subscriptionName', 'p3Tier', 'p3Expiry', ...COST_FIELDS, 'p3Utilization']

export interface CorpSubscription {
  /** 구독 GUID (소문자) */
  id: string
  name: string
  corp: CountryCode
}

export interface CorpSubscriptions {
  subs: CorpSubscription[]
  /** 구독 ID 표에 없는 구독 ("이름 (ID)") — 건너뛴다 */
  unknown: string[]
  /** 표에는 있지만 대상(도메인이 확인된) 법인이 아닌 구독 ("이름 (ID) → 법인") — 건너뛴다 */
  inactive: string[]
  /** 대상 법인의 실제(가짜 ID 가 아닌) 표 값인데 응답에 없는 구독 ("법인 ID") — 로그인한 사용자가 볼 수 없거나 ID 가 틀렸다 */
  missing: string[]
}

/** 구독 ID 표(CORP_SUBSCRIPTIONS, 법인 하나 = 구독 하나)로 법인을 정한다. 구독 이름은 쓰지 않는다. */
export function corpSubscriptions(subs: AzureSubscription[], table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS, active: readonly CountryCode[] = COUNTRY_CODES): CorpSubscriptions {
  const out: CorpSubscriptions = { subs: [], unknown: [], inactive: [], missing: [] }
  for (const s of subs) {
    const corp = countryFromSubscriptionId(s.subscriptionId, table)
    const label = `${s.displayName} (${s.subscriptionId})`
    if (!corp) out.unknown.push(label)
    else if (!active.includes(corp)) out.inactive.push(`${label} → ${corp}`)
    else out.subs.push({ id: s.subscriptionId.toLowerCase(), name: s.displayName, corp })
  }
  const seen = new Set(subs.map((s) => s.subscriptionId.toLowerCase()))
  for (const [id, corp] of subscriptionIndex(table)) if (active.includes(corp) && !table[corp]?.placeholder && !seen.has(id)) out.missing.push(`${corp} ${id}`)
  return out
}

/** 법인의 구독 이름들 → SubscriptionName (100자) */
export const subscriptionNames = (subs: CorpSubscription[]): string | undefined => (subs.length ? [...new Set(subs.map((s) => s.name))].sort().join(', ').slice(0, 100) : undefined)

const colIndex = (cols: { name: string }[], ...names: string[]) => cols.findIndex((c) => names.some((n) => c.name.toLowerCase() === n.toLowerCase()))
/** 이름 순서대로 먼저 있는 열 (colIndex 는 열 순서대로 찾는다) */
const firstCol = (cols: { name: string }[], ...names: string[]) => {
  for (const n of names) {
    const i = colIndex(cols, n)
    if (i >= 0) return i
  }
  return -1
}

/** 비용 금액 열: USD 금액(CostUSD)이 있으면 그 열, 없으면 청구 통화 금액(Cost) — 저장 금액은 USD 다 */
const amountCol = (cols: { name: string }[]) => firstCol(cols, 'CostUSD', 'PreTaxCostUSD', 'totalCostUSD', 'Cost', 'PreTaxCost', 'totalCost')

/** `20261101` · `2026-11-01T00:00:00` · `202611` → `2026-11` */
export function monthFromAny(v: unknown): string | undefined {
  const s = String(v ?? '').trim()
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}`
  if (/^\d{6}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}`
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7)
  return undefined
}

/** `20261112` · `2026-11-12T00:00:00` → `2026-11-12` (Cost Management 일별 응답의 UsageDate) */
export function dateFromAny(v: unknown): string | undefined {
  const s = String(v ?? '').trim()
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  return undefined
}

// ── Azure 청구 지연 (③·④) ───────────────────────────────────────────────────
// Azure 는 Copilot 크레딧 사용분을 사용 다음 날(UsageDate = 사용일 + BILLING_LAG_DAYS)로 기록한다 (2026-11 실측).
// 그래서 한 달 사용분 = UsageDate "그 달 2일 ~ 다음 달 1일". 첫 월말(12-01)에 실제로 확인해야 한다 — docs/collector.md "Azure 청구 지연".
export { BILLING_LAG_DAYS }

/** 그 달 사용분의 비용 쿼리 기간 (UsageDate): 그 달 1일 + lag ~ 다음 달 lag 일, 오늘로 상한. to < from 이면 아직 청구된 날이 없다 */
export function costPeriod(month: string, today: string, lag = BILLING_LAG_DAYS): { from: string; to: string } {
  return { from: addDays(monthStart(month), lag), to: minDate(addDays(monthEnd(month), lag), today) }
}

/** 비용 행의 사용 월: BillingMonth(월별 응답) 열이면 그 월, UsageDate(일별 응답)면 UsageDate − lag 의 월. 날짜 열이 없으면 undefined */
function usageMonth(r: readonly unknown[], iMonth: number, iDay: number, lag: number): string | undefined {
  if (iMonth >= 0) return monthFromAny(r[iMonth])
  if (iDay < 0) return undefined
  const d = dateFromAny(r[iDay])
  return d ? monthOf(addDays(d, -lag)) : monthFromAny(r[iDay])
}

/** 일별 비용 응답에서 Azure 청구에 반영된 마지막 사용일 (= 가장 늦은 Usage 행의 UsageDate − lag). 사용 행이 없으면 undefined */
export function lastBilledDay(result: CostQueryResult, lag = BILLING_LAG_DAYS): string | undefined {
  const iDay = colIndex(result.columns, 'UsageDate', 'Date')
  const iCharge = colIndex(result.columns, 'ChargeType')
  if (iDay < 0) return undefined
  let last: string | undefined
  for (const r of result.rows) {
    if (iCharge >= 0 && String(r[iCharge] ?? '').toLowerCase() !== 'usage') continue
    const d = dateFromAny(r[iDay])
    if (!d) continue
    const used = addDays(d, -lag)
    if (!last || used > last) last = used
  }
  return last
}

export interface CostSplit {
  p3CoveredCost: number
  p3UnusedCost: number
  paygCost: number
}

/** Amortized 비용 쿼리(PricingModel × ChargeType) → 그 달 사용분의 P3 충당 / P3 미사용 / PAYG. 일별 응답은 UsageDate − lag 로 달을 정한다 */
export function costSplit(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): CostSplit {
  const cols = result.columns
  const iCost = amountCol(cols)
  const iMonth = colIndex(cols, 'BillingMonth')
  const iDay = colIndex(cols, 'UsageDate', 'Date')
  const iModel = colIndex(cols, 'PricingModel')
  const iCharge = colIndex(cols, 'ChargeType')
  const out: CostSplit = { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 }
  if (iCost < 0) return out
  for (const r of result.rows) {
    const amount = num(r[iCost])
    if (amount === undefined) continue
    if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month) continue
    const model = iModel >= 0 ? String(r[iModel] ?? '').toLowerCase() : ''
    const charge = iCharge >= 0 ? String(r[iCharge] ?? '').toLowerCase() : ''
    if (charge === 'unusedreservation') out.p3UnusedCost += amount
    else if (charge === 'usage' && model === 'reservation') out.p3CoveredCost += amount
    else if (charge === 'usage' && model === 'ondemand') out.paygCost += amount
  }
  return { p3CoveredCost: round(out.p3CoveredCost), p3UnusedCost: round(out.p3UnusedCost), paygCost: round(out.paygCost) }
}

// ── Azure 청구 환율 ─────────────────────────────────────────────────────────
// 비용 쿼리에 Cost(청구 통화) 와 CostUSD(USD) 를 같이 합산하면, 청구 통화가 EUR 일 때 Cost ÷ CostUSD = Microsoft 가 청구에 쓴 환율(1 USD = ? EUR).
// 청구 통화는 응답의 Currency 열. USD 청구면 Cost = CostUSD 라 EUR 환율은 없다 (앱은 손으로 정한 환율이 있으면 그것을 쓴다).
/** Cost ÷ CostUSD 로 받아들이는 EUR 환율 범위 — 밖이면 잘못된 응답으로 보고 버린다 */
export const BILLING_RATE_RANGE = { min: 0.5, max: 2 } as const

export interface BillingTotals {
  /** 청구 통화별 그 달 사용분 합계: cost = 청구 통화 금액, costUsd = USD 금액 (CostUSD 열이 없으면 undefined) */
  [currency: string]: { cost: number; costUsd?: number }
}

/** 비용 응답 → 그 달 사용분의 청구 통화별 Cost · CostUSD 합계 (Currency 열이 없으면 빈 값) */
export function billingTotals(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): BillingTotals {
  const cols = result.columns
  const iCost = firstCol(cols, 'Cost', 'PreTaxCost', 'totalCost')
  const iUsd = firstCol(cols, 'CostUSD', 'PreTaxCostUSD', 'totalCostUSD')
  const iCur = colIndex(cols, 'Currency', 'BillingCurrency')
  const iMonth = colIndex(cols, 'BillingMonth')
  const iDay = colIndex(cols, 'UsageDate', 'Date')
  const out: BillingTotals = {}
  if (iCost < 0 || iCur < 0) return out
  for (const r of result.rows) {
    const cost = num(r[iCost])
    const cur = String(r[iCur] ?? '').trim().toUpperCase()
    if (cost === undefined || !cur) continue
    if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month) continue
    const t = out[cur] ?? (out[cur] = { cost: 0, ...(iUsd >= 0 ? { costUsd: 0 } : {}) })
    t.cost += cost
    if (iUsd >= 0) t.costUsd = (t.costUsd ?? 0) + (num(r[iUsd]) ?? 0)
  }
  return out
}

/** 합계 두 개를 더한다 (구독 여러 개 → 청구 계정 하나의 그 달 합계) */
export function addBillingTotals(a: BillingTotals, b: BillingTotals): BillingTotals {
  const out: BillingTotals = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, { ...v }]))
  for (const [cur, v] of Object.entries(b)) {
    const t = out[cur]
    if (!t) out[cur] = { ...v }
    else {
      t.cost += v.cost
      t.costUsd = t.costUsd === undefined || v.costUsd === undefined ? undefined : t.costUsd + v.costUsd
    }
  }
  return out
}

export interface BillingRate {
  /** 청구 통화 (한 통화일 때만. 여러 통화면 'MIXED') */
  currency?: string
  /** 1 USD = ? EUR (Azure 청구 환율). 청구 통화가 EUR 이고 CostUSD 가 있을 때만 */
  eurPerUsd?: number
  /** 청구 통화가 USD 가 아닌데 CostUSD 열이 없다 → 저장 금액이 USD 가 아니다 (경고용) */
  nonUsdWithoutUsd?: boolean
}

/** 그 달 합계 → 청구 통화 · EUR 환율 (Cost ÷ CostUSD, 소수 6자리) */
export function billingRate(t: BillingTotals): BillingRate {
  const curs = Object.keys(t).filter((c) => t[c].cost !== 0 || (t[c].costUsd ?? 0) !== 0)
  if (!curs.length) return {}
  if (curs.length > 1) return { currency: 'MIXED' }
  const currency = curs[0]
  const { cost, costUsd } = t[currency]
  if (currency !== 'USD' && costUsd === undefined) return { currency, nonUsdWithoutUsd: true }
  if (currency !== 'EUR' || !costUsd || costUsd <= 0 || cost <= 0) return { currency }
  const rate = Math.round((cost / costUsd) * 1e6) / 1e6
  return rate >= BILLING_RATE_RANGE.min && rate <= BILLING_RATE_RANGE.max ? { currency, eurPerUsd: rate } : { currency }
}

// ── 정책별 청구 구독 (①·② 경고) ─────────────────────────────────────────────
// Azure 비용 행의 ResourceId 에 청구한 지출 정책이 찍힌다 (2026-11 실측):
//   /subscriptions/{구독}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/{정책}
// {정책} = 오래된 정책은 소문자 표시 이름(`power user policy`), 새 정책은 정책 GUID. Graph 정책 객체에는 청구 구독이 없어서 이것으로만 정책 → 법인(구독)을 안다.
// 청구는 사용 순간의 정책 기준이다. 경고만 하고 금액은 옮기지 않는다.
const POLICY_RESOURCE = /\/subscriptions\/([0-9a-f-]{36})\/resourcegroups\/[^/]+\/providers\/microsoft\.powerplatform\/accounts\/([^/]+)\/?$/i
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 비용 행 ResourceId → 청구 구독 · 청구 계정(정책), 둘 다 소문자. Copilot 정책 계정이 아니면(예약 미사용 행 등) undefined */
export function parsePolicyResource(id: unknown): { subscription: string; account: string } | undefined {
  const m = String(id ?? '').match(POLICY_RESOURCE)
  if (!m) return undefined
  let account = m[2]
  try {
    account = decodeURIComponent(account)
  } catch {
    // 잘못된 % 인코딩이면 원문 그대로 쓴다
  }
  account = account.trim().toLowerCase()
  return account ? { subscription: m[1].toLowerCase(), account } : undefined
}

/** 청구 계정 → 지출 정책: GUID 면 정책 ID, 아니면 표시 이름(대소문자 무시)이 정확히 하나 같을 때만 */
export function matchPolicy<P extends Pick<PolicyInfo, 'id' | 'name'>>(account: string, policies: readonly P[]): P | undefined {
  const a = account.trim().toLowerCase()
  if (GUID.test(a)) return policies.find((p) => p.id.toLowerCase() === a)
  const byName = policies.filter((p) => p.name.trim().toLowerCase() === a)
  return byName.length === 1 ? byName[0] : undefined
}

export interface PolicyCharge {
  subscription: string
  account: string
  cost: number
}

/** 일별 비용 쿼리(ResourceId) → 그 달 사용분의 청구 계정별 금액 (구독 · 계정 순) */
export function policyCharges(result: CostQueryResult, month: string, lag = BILLING_LAG_DAYS): PolicyCharge[] {
  const cols = result.columns
  const iCost = amountCol(cols)
  const iRes = colIndex(cols, 'ResourceId')
  const iMonth = colIndex(cols, 'BillingMonth')
  const iDay = colIndex(cols, 'UsageDate', 'Date')
  if (iCost < 0 || iRes < 0) return []
  const sum = new Map<string, PolicyCharge>()
  for (const r of result.rows) {
    const amount = num(r[iCost])
    const res = parsePolicyResource(r[iRes])
    if (amount === undefined || !res) continue
    if ((usageMonth(r, iMonth, iDay, lag) ?? month) !== month) continue
    const k = `${res.subscription}|${res.account}`
    const c = sum.get(k) ?? { ...res, cost: 0 }
    c.cost += amount
    sum.set(k, c)
  }
  return [...sum.values()].map((c) => ({ ...c, cost: round(c.cost) })).sort((a, b) => a.subscription.localeCompare(b.subscription) || a.account.localeCompare(b.account))
}

/**
 * 청구 계정(법인) + 정책 사용 기록 → PolicyBilling 항목.
 * @param charges 청구 계정 → 청구 구독의 법인
 * @param used 사용 기록: 정책 ID · 사용자 법인 (그날 정책으로 크레딧 > 0)
 * @param excluded 사용자 정책이 아니어서 뺀 정책 — 그 계정은 못 맞춘 계정처럼 정책 없이 두고 따로 알린다
 * @returns entries · 정책을 못 맞춘 청구 계정(unmatched) · 뺀 정책의 청구 계정(excluded)
 */
export function policyBillingEntries(
  charges: readonly { account: string; to: CountryCode }[],
  policies: readonly Pick<PolicyInfo, 'id' | 'name'>[],
  used: readonly { policyId: string; corp: CountryCode }[],
  excludedPolicies: readonly Pick<PolicyInfo, 'id' | 'name'>[] = [],
): { entries: PolicyBillingEntry[]; unmatched: string[]; excluded: string[] } {
  const byAccount = new Map<string, Set<CountryCode>>()
  for (const c of charges) byAccount.set(c.account, (byAccount.get(c.account) ?? new Set()).add(c.to))
  const entries: PolicyBillingEntry[] = []
  const unmatched: string[] = []
  const excluded: string[] = []
  for (const [account, to] of [...byAccount].sort((a, b) => a[0].localeCompare(b[0]))) {
    const p = matchPolicy(account, policies)
    if (!p) (matchPolicy(account, excludedPolicies) ? excluded : unmatched).push(account)
    entries.push({ account, id: p?.id, name: p?.name, to: [...to].sort(), usedBy: [] })
  }
  return { entries: withUsedBy(entries, used), unmatched, excluded }
}

/** PolicyBilling 항목의 사용 법인(usedBy)을 사용 기록으로 다시 센다 (정책 ID 대소문자 무시). 정책을 못 맞춘 항목은 빈 값 */
export function withUsedBy(entries: readonly PolicyBillingEntry[], used: readonly { policyId: string; corp: CountryCode }[]): PolicyBillingEntry[] {
  return entries.map((e) => {
    const id = e.id?.toLowerCase()
    const usedBy = id ? [...new Set(used.filter((u) => u.policyId.toLowerCase() === id).map((u) => u.corp))].sort() : []
    return { ...e, usedBy }
  })
}

/** 다른 법인 구독으로 청구된 사용 → 경고 문구. ① 다른 법인 사용자만 쓴 정책 · ② 청구 법인과 다른 법인이 함께 쓰는 정책 */
export function policyWarnings(month: string, entries: readonly PolicyBillingEntry[]): string[] {
  const out: string[] = []
  for (const e of entries) {
    const others = crossBilledCorps(e)
    if (!others.length) continue
    const to = e.to.join('/')
    const shared = e.usedBy.some((c) => e.to.includes(c))
    out.push(
      `${month}: policy '${e.name ?? e.account}' is billed to ${to}'s subscription but ${shared ? 'is also' : 'was'} used by ${others.join(', ')} users — ${to} pays for that usage (warning only; amounts are not moved)`,
    )
  }
  return out
}

/** 크레딧 정가: 그 날짜(asOf)에 유효한 가장 최근 가격. 해당 미터가 없으면 undefined. */
export function retailPrice(items: RetailPriceItem[], meterName: string, asOf: string): number | undefined {
  const all = items.filter((i) => i.meterName === meterName && Number.isFinite(i.retailPrice))
  const usd = all.filter((i) => (i.currencyCode ?? 'USD').toUpperCase() === 'USD')
  const candidates = usd.length ? usd : all
  if (candidates.length === 0) return undefined
  const current = candidates.filter((i) => !i.effectiveStartDate || i.effectiveStartDate.slice(0, 10) <= asOf).sort((a, b) => (b.effectiveStartDate ?? '').localeCompare(a.effectiveStartDate ?? ''))
  return (current[0] ?? candidates[0]).retailPrice
}

// ── P3 (예약) ───────────────────────────────────────────────────────────────
export interface P3Reservation {
  orderId: string
  reservationId: string
  /** `Single` 범위이고 법인 구독에 걸린 예약만 법인이 있다 */
  corp?: CountryCode
  tier: number
  purchase?: string
  expiry?: string
  status: string
}

const subscriptionGuid = (scope: string | undefined) => scope?.match(/subscriptions\/([0-9a-f-]{36})/i)?.[1]?.toLowerCase()

/** P3 예약(패턴에 맞는 것). Tier = SKU 이름의 TierN 또는 예약 수량 CCCU (p3Tiers.detectTier). */
export function p3Reservations(reservations: Reservation[], subCorp: Map<string, CountryCode>, pattern?: RegExp): P3Reservation[] {
  const out: P3Reservation[] = []
  for (const r of reservations) {
    const [orderId, reservationId] = r.name.split('/')
    if (!orderId || !reservationId) continue
    const p = r.properties
    if (pattern && !pattern.test(`${r.sku?.name ?? ''} ${p.displayName ?? ''} ${p.reservedResourceType ?? ''}`)) continue
    const sub = subscriptionGuid(p.appliedScopes?.[0])
    out.push({
      orderId,
      reservationId,
      corp: p.appliedScopeType === 'Single' && sub ? subCorp.get(sub) : undefined,
      tier: detectTier(r.sku?.name, num(p.quantity)),
      purchase: p.purchaseDate?.slice(0, 10),
      expiry: p.expiryDate?.slice(0, 10),
      status: p.provisioningState ?? p.displayProvisioningState ?? '',
    })
  }
  return out
}

/** 그 달에 유효한 법인 P3 예약 (여러 개면 늦게 끝나는 것 → 높은 Tier). 없으면 Tier 0. */
export function p3ForMonth(list: P3Reservation[], corp: CountryCode, month: string): { p3Tier: number; p3Expiry?: string; count: number } {
  const active = list
    .filter((r) => r.corp === corp && !/cancel|fail/i.test(r.status) && (!r.purchase || r.purchase <= monthEnd(month)) && (!r.expiry || r.expiry >= monthStart(month)))
    .sort((a, b) => (b.expiry ?? '9999').localeCompare(a.expiry ?? '9999') || b.tier - a.tier)
  return active[0] ? { p3Tier: active[0].tier, p3Expiry: active[0].expiry, count: active.length } : { p3Tier: 0, count: 0 }
}

/** 예약 사용률 요약 → 월별 (구매 수량 가중 평균, %) */
export function utilizationByMonth(summaries: ReservationSummary[], months: readonly string[]): Map<string, { weighted: number; weight: number; plain: number; n: number }> {
  const out = new Map<string, { weighted: number; weight: number; plain: number; n: number }>()
  for (const s of summaries) {
    const p = s.properties
    const month = monthFromAny(p.usageDate)
    const pct = num(p.utilizedPercentage) ?? num(p.avgUtilizationPercentage)
    if (!month || !months.includes(month) || pct === undefined) continue
    const acc = out.get(month) ?? { weighted: 0, weight: 0, plain: 0, n: 0 }
    const w = num(p.purchasedQuantity) ?? 0
    acc.weighted += pct * w
    acc.weight += w
    acc.plain += pct
    acc.n++
    out.set(month, acc)
  }
  return out
}

export const utilizationValue = (acc: { weighted: number; weight: number; plain: number; n: number }): number => round(acc.weight > 0 ? acc.weighted / acc.weight : acc.plain / acc.n, 1)
