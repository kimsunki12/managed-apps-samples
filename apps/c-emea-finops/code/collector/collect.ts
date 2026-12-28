// 수집 파이프라인 (ERD 2): API 호출 → 법인 · 월 · 정책별 행. 호출부(CollectorApi)는 주입하므로 실제 HTTP · 계획(plan) · 테스트용 가짜가 같은 코드를 탄다.
// 결과의 DailyCredits 에는 이번 실행에서 수집한 날만 들어 있다. 기존 행과 합치기(덮어쓰기)는 sink.ts 의 planWrites 가 한다.
import { addDays, addMonths, eachDay, minDate, monthEnd, monthOf } from '../src/domain/dates.ts'
import { CORP_DOMAINS, CORP_SUBSCRIPTIONS, activeCountries, addressTable, placeholderSubscriptions, subscriptionIdsOf, subscriptionIndex, withTestSubscriptions, type CorpDomainTable, type CorpSubscriptionTable, type CountryCode, type TestUserTable } from '../src/config/countries.ts'
import { policyBillingJson, type PolicyBillingEntry } from '../src/data/policyBilling.ts'
import { corpRowKey, policyRowKey, userRowKey, type DailyCredits, type UsageRow } from '../src/data/schema.ts'
import {
  AZURE_FIELDS,
  BILLING_LAG_DAYS,
  COST_FIELDS,
  NO_MAIL,
  NOT_IN_DIRECTORY,
  addBillingTotals,
  assignPolicies,
  billingRate,
  billingTotals,
  buildDirectory,
  configuredUsers,
  corpPopulation,
  corpSubscriptions,
  costPeriod,
  costSplit,
  dayKey,
  dayOfKey,
  directorySummary,
  formatCounts,
  lastBilledDay,
  num,
  p3ForMonth,
  p3Reservations,
  policyBillingEntries,
  policyCharges,
  policyFields,
  policyKind,
  policyOnDay,
  retailPrice,
  subscriptionNames,
  unconfirmedLabel,
  utilizationByMonth,
  utilizationValue,
  type BillingRate,
  type BillingTotals,
  type CorpSubscription,
  type CostSplit,
  type MonthlyField,
  type MonthlyValues,
  type P3Reservation,
  type PolicyAssignment,
  type PolicyInfo,
  type UserEntry,
} from './transform.ts'
import type { CollectorApi, CostQueryRequest, GraphUser, ReservationSummary } from './types.ts'

export interface CollectOptions {
  /** 기준일(UTC) YYYY-MM-DD — 기본은 오늘. 어제까지의 "완료된 UTC 하루"만 수집한다. */
  today: string
  /** 일 값(사용자 사용량)을 다시 수집할 최근 완료 일수 (기본 2: 늦게 도착한 데이터 보정) */
  days: number
  /** 월 값(단가 · 구독 · 비용 · P3)을 다시 수집할 월 수 — 이번 달 포함 (기본 2: 지난 달 마감 보정) */
  months: number
  /** 법인 → 메일 도메인 · 개별 주소 표 (기본 CORP_DOMAINS = FinOps_Entities.EmailDomains). 표의 법인만 수집 대상이다 */
  domainTable?: CorpDomainTable
  /** 법인 → Azure 구독 ID 표 (기본 CORP_SUBSCRIPTIONS = FinOps_Entities.SubscriptionIds) */
  subscriptionTable?: CorpSubscriptionTable
  /** 개별 메일 주소 → 법인 표 (기본: domainTable 의 `@` 가 있는 값) — 도메인보다 먼저 맞춘다 */
  testUsers?: TestUserTable
  /** 추가 Azure 구독 → 법인 표 — subscriptionTable 위에 덮어쓴다 (기본 없음) */
  testSubscriptions?: CorpSubscriptionTable
  /** P3 예약만 고르는 정규식 (SKU · 이름 · 리소스 유형에 적용). 기본: copilot */
  reservationPattern?: RegExp
  /** false 면 Azure 단계(구독 · 비용 · 예약)를 건너뛴다 — 그 월 값은 기존 행 값을 유지 */
  azure?: boolean
  /** 지금 시각 — 지금은 수집 값에 쓰지 않는다 (호출부 호환용으로 남겨 둠) */
  now?: () => Date
  log?: (message: string) => void
}

export interface StepReport {
  step: string
  /** 단계가 만든(받은) 항목 수 */
  rows: number
  error?: string
  notes: string[]
}

/** 법인 · 월의 월 값. unknown = 이번 실행에서 알아내지 못한 열(호출 실패 · 건너뜀) — 적재 시 기존 값을 유지한다 */
export interface CorpMonth {
  corp: CountryCode
  month: string
  values: MonthlyValues
  unknown: MonthlyField[]
  /** 법인 요약 행에만 쓰는 청구 상태. 없는 값 = 이번 실행에서 모름 → 기존 값 유지 */
  billing: {
    /** 이 월 비용(P3 · PAYG)에 반영된 마지막 사용일 YYYY-MM-DD (Azure 청구는 BILLING_LAG_DAYS 늦다) */
    billedThrough?: string
    /** 이 법인이 청구했거나 쓴 정책 (sink 가 기존 값과 합친다) */
    policyBilling?: PolicyBillingEntry[]
    /** 이번 달만: 지금 활성 사용자 정책 대상 인원 (ConfiguredUsers) */
    configuredUsers?: number
    /** 이 달 Azure 청구 통화 · EUR 환율 (Cost ÷ CostUSD, EUR 청구일 때만). 없으면 이번에 모름 → 기존 값 유지 */
    billingFx?: { currency: string; eurPerUsd?: number }
  }
}

export interface CollectResult {
  /** 법인 리스트 행. DailyCredits 는 이번 실행에서 수집한 날만 */
  usage: { corp: CountryCode; row: UsageRow }[]
  steps: StepReport[]
  window: { days: string[]; months: string[] }
  /** 응답을 받은 날 (실패 · 빈 응답 제외) — 적재는 이 날들의 값만 덮어쓴다 */
  collected: { userDays: string[] }
  /** 값이 확정된 사용자 ID(소문자): 법인 분류 · 정책 배정 성공. 이 사용자의 수집일 값이 없으면 0 으로 본다 */
  classifiedUsers: string[]
  /** 사용자 ID(소문자) → 후보 정책 (지금 속한 그룹 정책 + 전체 사용자 정책). 적재 때 기존 행의 날짜를 다시 배정하는 데 쓴다 (policyOnDay) */
  candidates: Map<string, PolicyInfo[]>
  /** 사용자 정책만 (리소스 기반 정책 등은 뺀다) */
  policies: PolicyInfo[]
  /** PolicyBilling 단계가 성공했으면 월 → 모든 법인의 항목. usedBy 는 수집한 날 기준이다 — planWrites 가 기존 행 · 옮긴 날을 넣어 다시 센다 */
  policyBilling?: Map<string, PolicyBillingEntry[]>
  monthly: CorpMonth[]
  /** 법인으로 분류되지 않아 건너뛴 사용자 수 (사용량이 있는 사용자, 메일 도메인별) */
  unclassified: Record<string, number>
  /** 도메인이 아직 확인되지 않은 법인의 사용자 수 (사용량이 있는 사용자, 후보 법인별) — 행은 쓰지 않는다 */
  unconfirmed: Record<string, number>
  /** 이번 실행에서 행을 만든 법인 (도메인이 확인된 법인) */
  activeCorps: CountryCode[]
  /** 실행 전체에 대한 경고 (한 번씩만) */
  warnings: string[]
}

export const RETAIL_METER = 'Pay As You Go Copilot Credit'

/**
 * 비용 쿼리 조건: Copilot 크레딧만. Cowork · Copilot Studio · Work IQ API 사용분은 모두 "Microsoft Copilot Studio" 로 청구된다
 * (https://learn.microsoft.com/en-us/copilot/implement/usage-based-billing-compare-dashboard-views). 같은 구독의 다른 Azure 비용(보안 · 저장소 등)은 뺀다.
 */
export const COPILOT_COST_FILTER = { dimensions: { name: 'MeterCategory', operator: 'In' as const, values: ['Microsoft Copilot Studio'] } }

export function collectionWindow(o: Pick<CollectOptions, 'today' | 'days' | 'months'>): { days: string[]; months: string[] } {
  const yesterday = addDays(o.today, -1)
  const current = monthOf(o.today)
  const n = Math.max(1, o.months)
  return { days: eachDay(addDays(yesterday, -(Math.max(1, o.days) - 1)), yesterday), months: Array.from({ length: n }, (_, i) => addMonths(current, i - (n - 1))) }
}

export async function pmap<T, R>(items: readonly T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const settle = async <T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
  try {
    return { ok: true, value: await p }
  } catch (e) {
    return { ok: false, error: message(e) }
  }
}
const failedList = (failures: string[]) => `${failures.length} failed: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? '; …' : ''}`
const cm = (corp: string, month: string) => `${corp}|${month}`

export async function collect(api: CollectorApi, options: CollectOptions): Promise<CollectResult> {
  const log = options.log ?? (() => {})
  const window = collectionWindow(options)
  const currentMonth = monthOf(options.today)
  const pattern = options.reservationPattern ?? /copilot/i
  const azure = options.azure !== false
  const domainTable = options.domainTable ?? CORP_DOMAINS
  const testSubscriptions = options.testSubscriptions ?? {}
  const subscriptionTable = withTestSubscriptions(options.subscriptionTable ?? CORP_SUBSCRIPTIONS, testSubscriptions)
  const active = activeCountries(domainTable)
  const steps: StepReport[] = []
  const warnings: string[] = []
  const warn = (w: string) => {
    warnings.push(w)
    log(`  ! ${w}`)
  }

  /** 단계 실행: run 이 던지면 단계 오류. 일부만 실패하면 run 이 rep.error 를 직접 채운다(성공한 부분은 쓴다). */
  async function step(name: string, run: (rep: StepReport) => Promise<number>): Promise<StepReport> {
    const rep: StepReport = { step: name, rows: 0, notes: [] }
    steps.push(rep)
    try {
      rep.rows = await run(rep)
    } catch (e) {
      rep.error = message(e)
    }
    const notes = rep.notes.length ? ` (${rep.notes.join('; ')})` : ''
    log(rep.error ? `  ✗ ${name}: ${rep.error}${notes}` : `  ✓ ${name}: ${rep.rows}${notes}`)
    return rep
  }

  log(`Window: days ${window.days[0]}…${window.days.at(-1)} (${window.days.length}), months ${window.months.join(', ')}`)

  // ── 사용자 · 정책 ──────────────────────────────────────────────────────────
  let dir: Map<string, UserEntry> | undefined
  let tenantUsers: number | undefined
  /** 법인별 테넌트 사용자 수 — 전체 사용자 정책의 ConfiguredUsers. undefined = 모른다 */
  let population: Partial<Record<CountryCode, number>> | undefined
  const testUserTable = options.testUsers ?? addressTable(domainTable)
  await step('Directory', async (rep) => {
    const users = await api.users()
    tenantUsers = api.userCount ? await api.userCount() : undefined
    if (api.corpUserCounts) {
      // 같은 실행 회차에 묻는다 (userCount 와 함께) — 실패해도 Directory 단계는 계속 (ConfiguredUsers 만 이번에 모름 → 기존 값 유지)
      try {
        population = await api.corpUserCounts(domainTable, testUserTable)
      } catch (e) {
        rep.notes.push(`entity user counts not read — ConfiguredUsers keeps its stored value (${message(e)})`)
      }
    }
    dir = buildDirectory(users, domainTable, testUserTable)
    if (!api.corpUserCounts) population = corpPopulation(dir, domainTable, testUserTable)
    if (tenantUsers !== undefined) rep.notes.push(`tenant ${tenantUsers} users — read only the ${dir.size} with usage or an existing row`)
    rep.notes.push(directorySummary(dir))
    const testUsers = [...dir.values()].filter((u) => u.testUser).length
    if (testUsers) rep.notes.push(`${testUsers} user(s) mapped by an individual email address (FinOps_Entities.EmailDomains)`)
    return dir.size
  })

  let assignment: PolicyAssignment | undefined
  /** 법인별 ConfiguredUsers (이번 달 법인 요약 행). undefined = 이번에 모름 → 기존 값 유지 */
  let configured: Partial<Record<CountryCode, number>> | undefined
  const policiesRep = await step('Policies', async (rep) => {
    if (!dir) throw new Error('skipped — the directory could not be read')
    const raw = await api.policies()
    // 같은 그룹이 여러 정책에 걸려 있으면 한 번만 읽는다
    const memberCache = new Map<string, Promise<GraphUser[]>>()
    const members = (groupId: string) => {
      let p = memberCache.get(groupId)
      if (!p) memberCache.set(groupId, (p = api.groupMembers(groupId)))
      return p
    }
    const membersOf = new Map<string, Set<string>>()
    const memberUsers = new Map<string, GraphUser>()
    await pmap(raw.filter((p) => policyKind(p) === 'selectedGroups'), 4, async (p) => {
      const groups = await api.assignedGroups(p.id)
      const ids = new Set<string>()
      for (const list of await pmap(groups, 4, (g) => members(g.id)))
        for (const u of list) {
          const id = u.id.toLowerCase()
          ids.add(id)
          memberUsers.set(id, u)
        }
      membersOf.set(p.id, ids)
    })
    assignment = assignPolicies(raw, membersOf, dir, tenantUsers)
    configured = configuredUsers(assignment.policies, membersOf, memberUsers, population, active, domainTable, testUserTable)
    if (!configured) rep.notes.push('ConfiguredUsers not counted — an all-users policy is active but the entity user counts are unknown (stored value kept)')
    else rep.notes.push(`configured users ${formatCounts(configured as Record<string, number>)}`)
    const groupCount = assignment.policies.filter((p) => p.kind === 'selectedGroups').length
    rep.notes.push(`${groupCount} selected-groups, ${assignment.policies.length - groupCount} all-users; ${memberCache.size} group(s) read; ${assignment.policyOf.size} user(s) under a policy`)
    if (assignment.excluded.length)
      rep.notes.push(
        `${assignment.excluded.length} policy(ies) excluded from user assignment (not a user policy — e.g. resource-based): ${assignment.excluded.map((p) => `${p.name} [${p.type || 'no type'}]`).join(', ')}`,
      )
    if (assignment.conflicts) rep.notes.push(`${assignment.conflicts} user(s) in more than one active policy — picked by Microsoft's order: per-user limit (highest) → policy limit (largest) → newest`)
    return assignment.policies.length
  })

  // 사용자 ID(소문자) → 월 → 일별 크레딧
  const perUser = new Map<string, Map<string, DailyCredits>>()
  const userDays: string[] = []
  const unclassifiedUsers = new Map<string, Set<string>>()
  const unconfirmedUsers = new Map<string, Set<string>>()
  await step('UserUsage', async (rep) => {
    if (!dir || !assignment) throw new Error('skipped — needs Directory and Policies (a user row needs the user’s entity and current policy)')
    const directory = dir
    const results = await pmap(window.days, 4, async (day) => ({ day, res: await settle(api.userUsage(day)) }))
    const failures: string[] = []
    const empty: string[] = []
    let records = 0
    for (const { day, res } of results) {
      if (!res.ok) {
        failures.push(`${day} ${res.error}`)
        continue
      }
      if (res.value.length === 0) {
        empty.push(day)
        continue
      }
      userDays.push(day)
      for (const r of res.value) {
        const credits = num(r.consumedQuantity) ?? 0
        if (credits <= 0) continue
        records++
        const id = r.userId.toLowerCase()
        const u = directory.get(id)
        if (!u?.corp) {
          const bucket = u?.unconfirmed ? unconfirmedUsers : unclassifiedUsers
          const key = !u ? NOT_IN_DIRECTORY : u.unconfirmed ? unconfirmedLabel(u.unconfirmed) : u.domain || NO_MAIL
          bucket.set(key, (bucket.get(key) ?? new Set()).add(id))
          continue
        }
        const months = perUser.get(id) ?? new Map<string, DailyCredits>()
        const daily = months.get(monthOf(day)) ?? {}
        daily[dayKey(day)] = (daily[dayKey(day)] ?? 0) + credits
        months.set(monthOf(day), daily)
        perUser.set(id, months)
      }
    }
    const unclassified = Object.fromEntries([...unclassifiedUsers].map(([k, v]) => [k, v.size]))
    if (unclassifiedUsers.size) rep.notes.push(`unclassified: ${formatCounts(unclassified)}`)
    const unconfirmed = Object.fromEntries([...unconfirmedUsers].map(([k, v]) => [k, v.size]))
    if (unconfirmedUsers.size) rep.notes.push(`unconfirmed entity (not written until its domain is confirmed): ${formatCounts(unconfirmed)}`)
    if (empty.length) rep.notes.push(`no data yet for ${empty.length} day(s) (${empty.slice(0, 3).join(', ')}) — existing values kept`)
    if (failures.length) rep.error = `day(s) ${failedList(failures)} — those days are not written`
    return records
  })

  // ── 월 값: 단가 · 구독 · 비용 · P3 ─────────────────────────────────────────
  const price = new Map<string, number>()
  await step('RetailPrice', async (rep) => {
    const items = await api.retailPrices()
    for (const m of window.months) {
      const p = retailPrice(items, RETAIL_METER, minDate(monthEnd(m), options.today))
      if (p !== undefined) price.set(m, p)
    }
    if (price.size === 0) rep.notes.push(`meter "${RETAIL_METER}" not found — UnitPrice not written`)
    return price.size
  })

  let subs: CorpSubscription[] | undefined
  const costs = new Map<string, CostSplit>()
  const costFailed = new Set<string>()
  let costsRan = false
  /** Azure 청구에 반영된 마지막 사용일 (성공한 비용 쿼리 전체의 최댓값 — 청구 파이프라인은 법인 공통) */
  let billedThrough: string | undefined
  /** 월 → 청구 통화별 Cost · CostUSD 합계 (모든 구독) → 청구 통화 · Azure EUR 환율 */
  const fxTotals = new Map<string, BillingTotals>()
  const billingFx = new Map<string, BillingRate>()
  /** 월 → 정책별 청구 법인 · 사용 법인 */
  const policyBilling = new Map<string, PolicyBillingEntry[]>()
  let policyBillingRan = false
  let reservations: P3Reservation[] | undefined
  const util = new Map<string, number>()
  const utilFailed = new Set<CountryCode>()
  let utilRan = false
  if (!azure) steps.push({ step: 'Azure', rows: 0, notes: ['skipped (--no-azure) — subscription, cost and P3 values keep their existing values'] })
  else {
    const placeholders = placeholderSubscriptions(subscriptionTable)
    if (placeholders.length) warn(`Subscription table has ${placeholders.length} placeholder IDs (${placeholders.join(', ')}) — cost and P3 values will be empty until real IDs are filled (FinOps_Entities.SubscriptionIds)`)
    await step('Subscriptions', async (rep) => {
      const res = corpSubscriptions(await api.subscriptions(), subscriptionTable, active)
      subs = res.subs
      const list = (items: string[], n = 10) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … ${items.length - n} more` : ''}`
      if (subscriptionIndex(subscriptionTable).size === 0) rep.notes.push('no subscription IDs are set (FinOps_Entities.SubscriptionIds) — every subscription is skipped')
      if (res.unknown.length) rep.notes.push(`${res.unknown.length} not in the subscription table skipped: ${list(res.unknown)}`)
      if (res.inactive.length) rep.notes.push(`${res.inactive.length} of an entity whose domain is not confirmed skipped: ${list(res.inactive)}`)
      if (res.missing.length) rep.notes.push(`${res.missing.length} in the table not returned (no access or wrong ID): ${list(res.missing)}`)
      const testIds = new Set(Object.values(testSubscriptions).flatMap((e) => subscriptionIdsOf(e)))
      const fromTest = subs.filter((s) => testIds.has(s.id)).length
      if (fromTest) rep.notes.push(`${fromTest} mapped by the workflow input table tables.testSubscriptions`)
      return subs.length
    })

    await step('Costs', async (rep) => {
      if (!subs) throw new Error('skipped — the subscriptions could not be read')
      const jobs = subs.flatMap((s) => window.months.map((m) => ({ s, m })))
      const failures: string[] = []
      // CostUSD(USD 금액)를 같이 합산한다: 저장 금액은 USD, 청구 통화가 EUR 이면 Cost ÷ CostUSD = Azure 청구 환율. 받아들이지 않는 청구 계정이면 Cost 만 (예전 방식)
      let withUsd = true
      const query = async (subscriptionId: string, period: { from: string; to: string }) => {
        const body = (usd: boolean): CostQueryRequest => ({
          type: 'AmortizedCost',
          timeframe: 'Custom',
          timePeriod: period,
          dataset: {
            granularity: 'Daily',
            aggregation: usd ? { totalCost: { name: 'Cost', function: 'Sum' }, totalCostUSD: { name: 'CostUSD', function: 'Sum' } } : { totalCost: { name: 'Cost', function: 'Sum' } },
            grouping: [{ type: 'Dimension', name: 'PricingModel' }, { type: 'Dimension', name: 'ChargeType' }],
            filter: COPILOT_COST_FILTER,
          },
        })
        if (withUsd) {
          const r = await settle(api.costQuery(subscriptionId, body(true)))
          if (r.ok || !/costusd|aggregation|bad ?request|invalid|\b400\b/i.test(r.error)) return r
          // CostUSD 를 빼고 되는지 본다 — 되면 이 청구 계정은 CostUSD 를 받지 않는다. 안 되면 원래 오류 (CostUSD 탓이 아님)
          const plain = await settle(api.costQuery(subscriptionId, body(false)))
          if (!plain.ok) return r
          if (withUsd) rep.notes.push('CostUSD is not available for this billing account — costs are read in the billing currency and no Azure exchange rate is stored')
          withUsd = false
          return plain
        }
        return settle(api.costQuery(subscriptionId, body(false)))
      }
      for (const { s, m, res } of await pmap(jobs, 4, async ({ s, m }) => {
        // Azure 는 사용 다음 날로 기록한다 → 그 달 사용분 = UsageDate 그 달 2일 ~ 다음 달 1일 (costPeriod, BILLING_LAG_DAYS)
        const period = costPeriod(m, options.today)
        // Amortized: P3 충당 / 미사용 / PAYG 를 PricingModel × ChargeType 으로 나눈다. 같은 구독의 다른 Azure 비용은 빼고 Copilot 크레딧만 센다
        return { s, m, res: period.to < period.from ? { ok: true as const, value: null } : await query(s.id, period) }
      })) {
        const key = cm(s.corp, m)
        if (!res.ok) {
          failures.push(`${s.name} ${m} ${res.error}`)
          costFailed.add(key)
          continue
        }
        if (!res.value) continue
        const split = costSplit(res.value, m)
        const acc = costs.get(key) ?? { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 }
        for (const f of ['p3CoveredCost', 'p3UnusedCost', 'paygCost'] as const) acc[f] = Math.round((acc[f] + split[f]) * 1e6) / 1e6
        costs.set(key, acc)
        fxTotals.set(m, addBillingTotals(fxTotals.get(m) ?? {}, billingTotals(res.value, m)))
        const last = lastBilledDay(res.value)
        if (last && (!billedThrough || last > billedThrough)) billedThrough = last
      }
      costsRan = true
      rep.notes.push(billedThrough ? `Azure has billed usage through ${billedThrough} (it records usage ${BILLING_LAG_DAYS} day later — later days are pending billing)` : 'no billed Copilot usage yet in the window')
      for (const m of window.months) {
        const fx = billingRate(fxTotals.get(m) ?? {})
        if (!fx.currency) continue
        billingFx.set(m, fx)
        if (fx.eurPerUsd) rep.notes.push(`${m}: billed in EUR — Azure billing rate 1 USD = ${fx.eurPerUsd} EUR (stored; the app uses it for EUR amounts)`)
        else if (fx.nonUsdWithoutUsd) rep.notes.push(`${m}: billed in ${fx.currency} but Azure returned no USD amount — the stored costs are in ${fx.currency}, not USD`)
        else rep.notes.push(`${m}: billed in ${fx.currency} — no Azure EUR rate (the app uses a rate set by hand in the app, if any)`)
      }
      if (failures.length) rep.error = `queries ${failedList(failures)} — those entity-months keep their existing cost values`
      return jobs.length - failures.length
    })

    // 정책별 청구 구독: 비용 행 ResourceId(…/accounts/<정책>) → 정책을 청구한 법인. 그 정책을 쓴 사용자의 법인이 다르면 경고만 한다 (금액은 옮기지 않는다)
    await step('PolicyBilling', async (rep) => {
      if (!subs) throw new Error('skipped — the subscriptions could not be read')
      if (!assignment || !dir) throw new Error('skipped — needs Directory and Policies')
      const { policies, candidatesOf, excluded } = assignment
      const directory = dir
      const subCorp = new Map(subs.map((x) => [x.id, x.corp]))
      const jobs = subs.flatMap((s) => window.months.map((m) => ({ s, m })))
      const failures: string[] = []
      const charges = new Map<string, { account: string; to: CountryCode }[]>()
      for (const { s, m, res } of await pmap(jobs, 4, async ({ s, m }) => {
        const period = costPeriod(m, options.today)
        const body: CostQueryRequest = {
          type: 'AmortizedCost',
          timeframe: 'Custom',
          timePeriod: period,
          dataset: {
            granularity: 'Daily',
            aggregation: { totalCost: { name: 'Cost', function: 'Sum' } },
            grouping: [{ type: 'Dimension', name: 'ResourceId' }],
            filter: COPILOT_COST_FILTER,
          },
        }
        return { s, m, res: period.to < period.from ? { ok: true as const, value: null } : await settle(api.costQuery(s.id, body)) }
      })) {
        if (!res.ok) {
          failures.push(`${s.name} ${m} ${res.error}`)
          continue
        }
        if (!res.value) continue
        for (const c of policyCharges(res.value, m)) charges.set(m, [...(charges.get(m) ?? []), { account: c.account, to: subCorp.get(c.subscription) ?? s.corp }])
      }
      if (failures.length) {
        rep.error = `queries ${failedList(failures)} — policy billing is not checked this run (existing values kept)`
        return 0
      }
      const unmatched = new Set<string>()
      const excludedAccounts = new Set<string>()
      let count = 0
      for (const m of window.months) {
        const used: { policyId: string; corp: CountryCode }[] = []
        for (const [id, months] of perUser) {
          const corp = directory.get(id)?.corp
          if (!corp) continue
          for (const [k, v] of Object.entries(months.get(m) ?? {})) {
            const policyId = policyOnDay(candidatesOf.get(id), dayOfKey(m, k))?.id
            if (policyId && v > 0) used.push({ policyId, corp })
          }
        }
        const res = policyBillingEntries(charges.get(m) ?? [], policies, used, excluded)
        res.unmatched.forEach((a) => unmatched.add(a))
        res.excluded.forEach((a) => excludedAccounts.add(a))
        policyBilling.set(m, res.entries)
        count += res.entries.length
      }
      if (unmatched.size) rep.notes.push(`${unmatched.size} billed account(s) not matched to a current policy (renamed or deleted?): ${[...unmatched].slice(0, 3).join(', ')}${unmatched.size > 3 ? ', …' : ''}`)
      if (excludedAccounts.size)
        rep.notes.push(`${excludedAccounts.size} billed account(s) belong to a policy excluded from user assignment (not a user policy): ${[...excludedAccounts].slice(0, 3).join(', ')}${excludedAccounts.size > 3 ? ', …' : ''}`)
      rep.notes.push(
        'user entities come from the collected days only (policy = the policy of each usage day; days moved off a policy that did not exist yet are added when writing); the list keeps every entity seen this month',
      )
      policyBillingRan = true
      return count
    })

    await step('Reservations', async (rep) => {
      if (!subs) throw new Error('skipped — the subscriptions could not be read')
      reservations = p3Reservations(await api.reservations(), new Map(subs.map((s) => [s.id, s.corp])), pattern)
      const unscoped = reservations.filter((r) => !r.corp).length
      if (unscoped) rep.notes.push(`${unscoped} P3 reservation(s) not scoped to one entity subscription — ignored`)
      return reservations.length
    })

    await step('ReservationSummaries', async (rep) => {
      if (!reservations) throw new Error('skipped — the reservations could not be read')
      const scoped = reservations.filter((r): r is P3Reservation & { corp: CountryCode } => r.corp !== undefined)
      const failures: string[] = []
      const byCorp = new Map<CountryCode, ReservationSummary[]>()
      for (const { r, res } of await pmap(scoped, 2, async (r) => ({ r, res: await settle(api.reservationSummaries(r.orderId, r.reservationId)) }))) {
        if (!res.ok) {
          failures.push(`${r.reservationId} ${res.error}`)
          utilFailed.add(r.corp)
        } else byCorp.set(r.corp, [...(byCorp.get(r.corp) ?? []), ...res.value])
      }
      for (const [corp, list] of byCorp) for (const [m, acc] of utilizationByMonth(list, window.months)) util.set(cm(corp, m), utilizationValue(acc))
      utilRan = true
      if (failures.length) rep.error = `${failedList(failures)} — P3Utilization keeps its existing value for those entities`
      return util.size
    })
  }

  // ── 법인 월 값 ────────────────────────────────────────────────────────────
  const multiP3 = new Set<string>()
  const monthly: CorpMonth[] = []
  for (const corp of active) {
    for (const month of window.months) {
      const values: MonthlyValues = {}
      const unknown = new Set<MonthlyField>()
      const p = price.get(month)
      if (p === undefined) unknown.add('unitPrice')
      else values.unitPrice = p
      if (!subs) AZURE_FIELDS.forEach((f) => unknown.add(f))
      else {
        const mine = subs.filter((s) => s.corp === corp)
        values.subscriptionName = subscriptionNames(mine)
        // 구독이 없는 법인은 비용 열을 비운다 (0 이 아니라 "해당 없음")
        if (mine.length) {
          const c = costs.get(cm(corp, month))
          if (!costsRan || costFailed.has(cm(corp, month))) COST_FIELDS.forEach((f) => unknown.add(f))
          else Object.assign(values, c ?? { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 0 })
        }
        if (!reservations) (['p3Tier', 'p3Expiry', 'p3Utilization'] as const).forEach((f) => unknown.add(f))
        else {
          const r = p3ForMonth(reservations, corp, month)
          if (r.count > 1) multiP3.add(`${corp} ${month}`)
          values.p3Tier = r.p3Tier
          values.p3Expiry = r.p3Expiry
          if (!utilRan || utilFailed.has(corp)) unknown.add('p3Utilization')
          else values.p3Utilization = util.get(cm(corp, month))
        }
      }
      for (const f of unknown) delete values[f]
      const billing: CorpMonth['billing'] = {}
      // 청구 상태: 이 법인 · 월 비용을 이번에 알아냈을 때만 (비용 값과 같은 시점)
      if (billedThrough && subs?.some((s) => s.corp === corp) && !COST_FIELDS.some((f) => unknown.has(f))) billing.billedThrough = billedThrough
      if (policyBillingRan) billing.policyBilling = (policyBilling.get(month) ?? []).filter((e) => e.to.includes(corp) || e.usedBy.includes(corp))
      // 정책 대상 인원은 지금 상태만 안다 → 이번 달에만
      if (month === currentMonth && configured?.[corp] !== undefined) billing.configuredUsers = configured[corp]
      // 청구 통화 · 환율은 청구 계정 공통 — 구독이 없는 법인 사용자도 자기 리스트에서 읽도록 모든 법인 요약 행에
      const fx = billingFx.get(month)
      if (fx?.currency) billing.billingFx = { currency: fx.currency, ...(fx.eurPerUsd ? { eurPerUsd: fx.eurPerUsd } : {}) }
      monthly.push({ corp, month, values, unknown: [...unknown], billing })
    }
  }
  if (multiP3.size) steps.find((s) => s.step === 'Reservations')?.notes.push(`several P3 reservations active in ${[...multiP3].slice(0, 3).join(', ')} — the one ending last is shown`)
  const monthlyOf = new Map(monthly.map((m) => [cm(m.corp, m.month), m.values]))

  // ── 행 ────────────────────────────────────────────────────────────────────
  // 사용자 × 월 × 그날의 정책마다 한 행 (사용량 API 에는 정책이 없다 — 날마다 그날 있던 정책 중에서 고른다)
  const usage: { corp: CountryCode; row: UsageRow }[] = []
  const policyById = new Map((assignment?.policies ?? []).map((p) => [p.id, p]))
  const usedPolicies = new Set<string>()
  if (dir && assignment) {
    for (const [id, months] of perUser) {
      const u = dir.get(id) as UserEntry & { corp: CountryCode }
      const candidates = assignment.candidatesOf.get(id)
      for (const [month, daily] of months) {
        const byPolicy = new Map<string, DailyCredits>()
        for (const [k, v] of Object.entries(daily)) {
          const pid = policyOnDay(candidates, dayOfKey(month, k))?.id ?? ''
          byPolicy.set(pid, { ...byPolicy.get(pid), [k]: v })
        }
        for (const [pid, credits] of byPolicy) {
          const policyId = pid || undefined
          if (month === currentMonth && policyId) usedPolicies.add(cm(u.corp, policyId))
          usage.push({ corp: u.corp, row: { rowKey: userRowKey(month, u.id, policyId), month, userId: u.id, userName: u.name, ...(u.department ? { department: u.department } : {}), dailyCredits: credits, ...policyFields(policyById.get(pid)), ...monthlyOf.get(cm(u.corp, month)) } })
        }
      }
    }
    // 이번 달 사용자가 없는 정책 → `YYYY-MM|policy:<id>` 행 (정책 이름의 법인 코드로 리스트를 정한다)
    const noCorp: string[] = []
    const inactive: string[] = []
    for (const p of assignment.policies) {
      if (!p.corp) {
        noCorp.push(p.name)
        continue
      }
      if (!active.includes(p.corp)) {
        inactive.push(p.name)
        continue
      }
      if (usedPolicies.has(cm(p.corp, p.id))) continue
      usage.push({ corp: p.corp, row: { rowKey: policyRowKey(currentMonth, p.id), month: currentMonth, dailyCredits: {}, ...policyFields(p), ...monthlyOf.get(cm(p.corp, currentMonth)) } })
    }
    if (noCorp.length) policiesRep.notes.push(`${noCorp.length} without an entity code in the name — no policy row (${noCorp.slice(0, 3).join(', ')}${noCorp.length > 3 ? ', …' : ''})`)
    if (inactive.length) policiesRep.notes.push(`${inactive.length} for an entity whose domain is not confirmed — no policy row (${inactive.slice(0, 3).join(', ')}${inactive.length > 3 ? ', …' : ''})`)
  }
  // 법인 월 요약 행: 사용자가 없어도 월 값을 싣는다. 청구 상태(BilledThrough · PolicyBilling)는 이 행에만
  for (const m of monthly) {
    const billing: Pick<UsageRow, 'billedThrough' | 'policyBilling' | 'configuredUsers' | 'billingCurrency' | 'billingEurPerUsd'> = {}
    if (m.billing.billedThrough) billing.billedThrough = m.billing.billedThrough
    if (m.billing.policyBilling) billing.policyBilling = policyBillingJson(m.billing.policyBilling)
    if (m.billing.configuredUsers !== undefined) billing.configuredUsers = m.billing.configuredUsers
    if (m.billing.billingFx && m.billing.billingFx.currency !== 'USD') {
      billing.billingCurrency = m.billing.billingFx.currency
      if (m.billing.billingFx.eurPerUsd) billing.billingEurPerUsd = m.billing.billingFx.eurPerUsd
    }
    usage.push({ corp: m.corp, row: { rowKey: corpRowKey(m.month), month: m.month, dailyCredits: {}, ...m.values, ...billing } })
  }
  usage.sort((a, b) => a.corp.localeCompare(b.corp) || a.row.rowKey.localeCompare(b.row.rowKey))

  return {
    usage,
    steps,
    window,
    collected: { userDays: userDays.sort() },
    classifiedUsers: dir && assignment ? [...dir.entries()].filter(([, u]) => u.corp).map(([id]) => id) : [],
    candidates: assignment?.candidatesOf ?? new Map(),
    policies: assignment?.policies ?? [],
    policyBilling: policyBillingRan ? policyBilling : undefined,
    monthly,
    unclassified: Object.fromEntries([...unclassifiedUsers].map(([k, v]) => [k, v.size])),
    unconfirmed: Object.fromEntries([...unconfirmedUsers].map(([k, v]) => [k, v.size])),
    activeCorps: active,
    warnings,
  }
}
