// Swagger 예시 응답 모양의 픽스처 — **테스트와 `--plan` 출력 전용**이다. 앱 런타임에는 쓰이지 않는다(앱은 SharePoint 리스트만 읽는다).
// ENT08 예시 테넌트: 5개 법인 × 사용자 2명(메일 도메인 대소문자 변형, 메일이 빈 사용자는 UPN) + 법인이 아닌 도메인(other.example.com) 1명
//   + 도메인이 확인되지 않은 법인(ENT15) 1명 + 두 법인(ENT01 · ENT02)이 함께 쓰는 도메인 1명 + 디렉터리에 없는 사용자 1명.
// 법인 표는 FIXTURE_TABLES 로 주입한다 (도메인은 example.com). 구독 ID 는 가짜 ID (FIXTURE_SUBSCRIPTION_IDS) — 테스트 법인 표 FIXTURE_ENTITIES 와 같다.
// 값은 단순한 산식이라 기대값을 손으로 계산할 수 있다.
// Azure 청구(2026-11 실측 모양): 비용 행 UsageDate = 사용일 + BILLING_LAG_DAYS, 수집(어제까지)보다 하루 늦은 그제 사용분까지 청구됐다 (fixtureBilledThrough).
//   비용 행 ResourceId = …/microsoft.powerplatform/accounts/<정책> — 법인 정책은 정책 GUID, 전체 사용자 정책은 소문자 표시 이름.
// 다른 법인 정책(①): ENT04 의 두 번째 사용자는 ENT04 그룹에 없어 전체 사용자 정책(Tenant wide baseline)을 받고, 그 정책은 ENT08 구독으로 청구된다 → 경고 1건.
import { P3_TIERS, tierInfo } from '../src/config/p3Tiers.ts'
import type { CorpDomainTable, CorpSubscriptionTable, CountryCode, EntityConfig } from '../src/config/countries.ts'
import { userRowKey, type UsageRow } from '../src/data/schema.ts'
import { BILLING_LAG_DAYS, addDays, addMonths, daysInMonth, eachDay, minDate, monthEnd, monthOf, monthStart } from '../src/domain/dates.ts'
import type { AzureSubscription, CollectorApi, CostQueryRequest, CostQueryResult, GraphGroup, GraphUser, Reservation, ReservationSummary, SpendingPolicy } from './types.ts'

export const FIXTURE_TODAY = '2026-11-11'
export const FIXTURE_DATA_START = '2026-06-01'
export const LIST_PRICE = 0.01

const guid = (kind: number, n: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`

/** 테스트 · 예시용 법인 18곳 (가짜 코드 · example.com 도메인). 테스트와 예시 데이터가 setEntities(FIXTURE_ENTITIES) 로 쓴다 — 실제 고객사 값이 아니다 */
export const FIXTURE_ENTITY_CODES = ['ENT01', 'ENT03', 'ENT09', 'ENT04', 'ENT05', 'ENT08', 'ENT06', 'ENT16', 'ENT07', 'ENT10', 'ENT12', 'ENT11', 'ENT13', 'ENT14', 'ENT15', 'ENT17', 'ENT18', 'ENT02'] as const
/** 앞 11곳의 가짜 구독 ID (…0001 ~ …0011) */
export const FIXTURE_SUBSCRIPTION_IDS: Readonly<Record<string, string>> = Object.fromEntries(
  ['ENT08', 'ENT05', 'ENT18', 'ENT07', 'ENT04', 'ENT10', 'ENT09', 'ENT06', 'ENT13', 'ENT11', 'ENT12'].map((code, i) => [code, `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]),
)
const FIXTURE_ENTITY_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  ENT01: ['ent01.example.com', 'shared.example.net'],
  ENT03: ['ent03.placeholder.invalid'],
  ENT08: ['ent08.example.com', 'hqadmin@contoso.onmicrosoft.com'],
  ENT05: ['ent05.example.com', 'siteowner@contoso.onmicrosoft.com'],
  ENT18: ['ent18.example.com', 'admin@contoso.onmicrosoft.com'],
}
export const FIXTURE_ENTITIES: readonly EntityConfig[] = FIXTURE_ENTITY_CODES.map((code) => ({
  code,
  domains: FIXTURE_ENTITY_DOMAINS[code] ?? [`${code.toLowerCase()}.example.com`],
  subscriptionIds: FIXTURE_SUBSCRIPTION_IDS[code] ? [FIXTURE_SUBSCRIPTION_IDS[code]] : [],
}))

export interface FixtureCountry {
  code: CountryCode
  /** 사용자 메일 도메인 (대소문자 변형 포함 — 표는 소문자) */
  domain: string
  subscription: string
  tier: number
  /** 하루 사용량 배수 */
  mult: number
}

export const FIXTURE_COUNTRIES: FixtureCountry[] = [
  { code: 'ENT08', domain: 'ent08.example.com', subscription: 'sub-ent08-cowork', tier: 3, mult: 1 },
  { code: 'ENT05', domain: 'ENT05.Example.com', subscription: 'sub-ent05-cowork', tier: 3, mult: 1.5 },
  { code: 'ENT18', domain: 'ent18.example.com', subscription: 'sub-ent18-cowork', tier: 2, mult: 3 },
  { code: 'ENT07', domain: 'ent07.example.com', subscription: 'sub-ent07-cowork', tier: 2, mult: 1.2 },
  { code: 'ENT04', domain: 'ent04.example.com', subscription: 'sub-ent04-cowork', tier: 2, mult: 1 },
]

/** 픽스처 도메인 표: 위 5개 법인 + 사용자 · 구독이 없는 확인 법인(ENT12) + 확인되지 않은 법인(ENT15 · ENT01/ENT02 공용 도메인) */
export const FIXTURE_DOMAINS: CorpDomainTable = {
  ENT08: { domains: ['ent08.example.com'], confirmed: true },
  ENT05: { domains: ['ent05.example.com'], confirmed: true },
  ENT18: { domains: ['ENT18.Example.COM'], confirmed: true },
  ENT07: { domains: ['ent07.example.com'], confirmed: true },
  ENT04: { domains: ['ent04.example.com'], confirmed: true },
  ENT12: { domains: ['ent12.example.com'], confirmed: true },
  ENT15: { domains: ['ent15.example.com'], confirmed: false },
  ENT01: { domains: ['ent01.example.com', 'shared.example.com'], confirmed: false },
  ENT02: { domains: ['ent02.example.com', 'shared.example.com'], confirmed: false },
}

const idx = (c: FixtureCountry) => FIXTURE_COUNTRIES.indexOf(c) + 1
export const userId = (c: FixtureCountry, which: 1 | 2) => guid(1, idx(c) * 10 + which)
/** 픽스처 법인의 구독 ID (가짜 ID) — 픽스처 실행이 같은 표로 비용 · P3 행을 만든다 */
export const subscriptionId = (c: FixtureCountry): string => {
  const id = FIXTURE_SUBSCRIPTION_IDS[c.code]
  if (!id) throw new Error(`No fixture subscription for entity ${c.code}`)
  return id
}
export const groupId = (c: FixtureCountry) => guid(3, idx(c))
export const policyId = (c: FixtureCountry) => guid(4, idx(c))
export const orderId = (c: FixtureCountry) => guid(5, idx(c))
export const reservationId = (c: FixtureCountry) => guid(6, idx(c))
/** 메일 도메인 other.example.com (법인 도메인이 아님) */
export const OUTSIDE_USER = guid(1, 901)
/** 사용량에만 있고 디렉터리에 없는 사용자 */
export const UNKNOWN_USER = guid(1, 902)
/** 도메인이 확인되지 않은 법인(ENT15)의 사용자 — 행 없이 미확정 법인으로만 센다 */
export const UNCONFIRMED_USER = guid(1, 905)
/** 두 법인(ENT01 · ENT02)이 함께 쓰는 확인 전 도메인의 사용자 */
export const SHARED_DOMAIN_USER = guid(1, 906)
/** 도메인이 확인되지 않은 법인(ENT15) 이름의 그룹 정책 (구성원 = UNCONFIRMED_USER) — 정책 행을 쓰지 않는다 */
export const INACTIVE_POLICY = guid(4, 92)
const INACTIVE_GROUP = guid(3, 92)
/** 전체 사용자 정책 (1인당 5,000 크레딧 · 정책 한도 무제한, 이름에 법인 코드 없음). 1인당 한도가 법인 그룹 정책(100,000)보다 낮아 그룹 구성원은 그룹 정책을 받는다 */
export const BASELINE_POLICY = guid(4, 90)
/** 사용자 없는 그룹 정책 (ENT07) */
export const PILOT_POLICY = guid(4, 91)
const PILOT_GROUP = guid(3, 91)
const SHARED_ORDER = guid(5, 91)
const VM_ORDER = guid(5, 92)
/** 구독 표에 없는 구독 */
const OTHER_SUBSCRIPTION = guid(2, 99)
/** 도메인이 확인되지 않은 법인(ENT15)의 구독 — 표에는 있지만 건너뛴다 */
const INACTIVE_SUBSCRIPTION = guid(2, 92)

/** 픽스처 구독 표: 5개 법인 (FIXTURE_SUBSCRIPTION_IDS) + 확인되지 않은 법인 ENT15 */
export const FIXTURE_SUBSCRIPTIONS: CorpSubscriptionTable = {
  ...Object.fromEntries(FIXTURE_COUNTRIES.map((c) => [c.code, { id: subscriptionId(c) }])),
  ENT15: { id: INACTIVE_SUBSCRIPTION },
}

/** collect 옵션에 넣는 픽스처 표 — 테스트가 고객사 확인 중인 실제 도메인 표에 기대지 않게 한다 */
export const FIXTURE_TABLES = { domainTable: FIXTURE_DOMAINS, subscriptionTable: FIXTURE_SUBSCRIPTIONS, testSubscriptions: {} }

const BASE1 = 2000
const BASE2 = 1000

/** 사용자 하루 크레딧: 시작일 이후 매일 일정 */
export const dailyCredits = (c: FixtureCountry, which: 1 | 2): number => (which === 1 ? BASE1 : BASE2) * c.mult
export const countryDaily = (c: FixtureCountry): number => dailyCredits(c, 1) + dailyCredits(c, 2)
export const OUTSIDE_DAILY = 400
export const UNKNOWN_DAILY = 10
export const UNCONFIRMED_DAILY = 50
export const SHARED_DOMAIN_DAILY = 60

const hasData = (day: string) => day >= FIXTURE_DATA_START
const yesterday = (today: string) => addDays(today, -1)

/** Azure 청구에 반영된 마지막 사용일: 수집(어제까지)보다 하루 늦다 → 그제. 그 뒤 사용분은 청구 대기 */
export const fixtureBilledThrough = (today = FIXTURE_TODAY): string => addDays(today, -1 - BILLING_LAG_DAYS)

const corpOf = (code: CountryCode) => FIXTURE_COUNTRIES.find((c) => c.code === code) as FixtureCountry
/** 다른 법인 구독으로 청구되는 사용자: ENT04 그룹에 없어 Tenant wide baseline 을 받는다 (ENT08 구독으로 청구) */
export const CROSS_BILLED_USER = userId(corpOf('ENT04'), 2)
/** Tenant wide baseline 의 Azure 청구 계정 (오래된 정책 → 소문자 표시 이름) */
export const BASELINE_ACCOUNT = 'tenant wide baseline'

/** 법인 구독이 하루에 청구하는 크레딧 (청구 계정별): 법인 정책(GUID) + ENT08 는 ENT04 사용자의 Tenant wide baseline 사용분 */
export function billedAccounts(c: FixtureCountry): { account: string; credits: number }[] {
  if (c.code === 'ENT04') return [{ account: policyId(c), credits: dailyCredits(c, 1) }]
  const own = { account: policyId(c), credits: countryDaily(c) }
  return c.code === 'ENT08' ? [own, { account: BASELINE_ACCOUNT, credits: dailyCredits(corpOf('ENT04'), 2) }] : [own]
}
export const billedDaily = (c: FixtureCountry): number => billedAccounts(c).reduce((s, a) => s + a.credits, 0)

/** 법인 구독의 하루 청구 분해 (그 달 P3 하루치 = 월 크레딧 ÷ 월 일수) */
function dayBilling(c: FixtureCountry, month: string) {
  const used = billedDaily(c)
  const info = tierInfo(c.tier)
  const p3Credits = info ? info.creditsPerMonth / daysInMonth(month) : 0
  const eff = info ? info.pricePerMonth / info.creditsPerMonth : 0
  const covered = Math.min(used, p3Credits)
  return { used, p3Credits, covered, unused: p3Credits - covered, payg: used - covered, eff }
}

/** 한 법인 구독의 월 청구 분해. 기간 = 월 초 ~ min(월 말, 청구된 마지막 사용일), P3 한도는 청구된 일수만큼 안분한다. */
export function monthBilling(c: FixtureCountry, month: string, today = FIXTURE_TODAY) {
  const first = monthStart(month) < FIXTURE_DATA_START ? FIXTURE_DATA_START : monthStart(month)
  const last = minDate(monthEnd(month), fixtureBilledThrough(today))
  const days = last >= first ? eachDay(first, last).length : 0
  const d = dayBilling(c, month)
  const [used, p3Credits, covered, unused, payg] = [d.used, d.p3Credits, d.covered, d.unused, d.payg].map((v) => v * days)
  return { days, used, p3Credits, covered, unused, payg, coveredCost: covered * d.eff, unusedCost: unused * d.eff, paygCost: payg * LIST_PRICE }
}

const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d

export function fixtureMonths(today = FIXTURE_TODAY): string[] {
  const out: string[] = []
  for (let m = monthOf(FIXTURE_DATA_START); m <= monthOf(today); m = addMonths(m, 1)) out.push(m)
  return out
}

/** 픽스처 테넌트 사용자 (법인마다 2명 — 2번은 메일 없이 UPN 만 · 법인 밖 · 미확정 법인 · 공용 도메인) */
export function fixtureUsers(): GraphUser[] {
  const out: GraphUser[] = []
  for (const c of FIXTURE_COUNTRIES) {
    out.push({ id: userId(c, 1), displayName: `User One ${c.code}`, mail: `user.one@${c.domain}`, userPrincipalName: `user.one@${c.domain}`, department: 'Sales' })
    out.push({ id: userId(c, 2), displayName: `User Two ${c.code}`, mail: null, userPrincipalName: `user.two@${c.domain}` })
  }
  out.push({ id: OUTSIDE_USER, displayName: 'Outside Entity', mail: 'someone@other.example.com', userPrincipalName: 'someone@other.example.com' })
  out.push({ id: UNCONFIRMED_USER, displayName: 'Unconfirmed Entity', mail: 'someone@ent15.example.com', userPrincipalName: 'someone@ent15.example.com' })
  out.push({ id: SHARED_DOMAIN_USER, displayName: 'Shared Domain', mail: 'someone@shared.example.com', userPrincipalName: 'someone@shared.example.com' })
  return out
}

/** 그룹 구성원 ID → 그룹 구성원 응답 (id · mail · UPN — 픽스처 테넌트에 없는 ID 는 id 만) */
export function membersById(ids: readonly string[], users: readonly GraphUser[] = fixtureUsers()): Promise<GraphUser[]> {
  const byId = new Map(users.map((u) => [u.id.toLowerCase(), u]))
  return Promise.resolve(
    ids.map((id) => {
      const u = byId.get(id.toLowerCase())
      return { id, mail: u?.mail ?? null, userPrincipalName: u?.userPrincipalName ?? null }
    }),
  )
}

export function createFixtureApi(today = FIXTURE_TODAY): CollectorApi {
  const countryOfSub = (id: string) => FIXTURE_COUNTRIES.find((c) => subscriptionId(c).toLowerCase() === id.toLowerCase())

  return {
    async users(): Promise<GraphUser[]> {
      return fixtureUsers()
    },

    async userUsage(day) {
      if (!hasData(day) || day > yesterday(today)) return []
      const out = [{ userId: OUTSIDE_USER, consumedQuantity: OUTSIDE_DAILY, unit: 'copilotCredit', sessionCount: 3 }]
      for (const c of FIXTURE_COUNTRIES) {
        out.push({ userId: userId(c, 1), consumedQuantity: dailyCredits(c, 1), unit: 'copilotCredit', sessionCount: 10 })
        out.push({ userId: userId(c, 2), consumedQuantity: dailyCredits(c, 2), unit: 'copilotCredit', sessionCount: 5 })
      }
      out.push({ userId: UNCONFIRMED_USER, consumedQuantity: UNCONFIRMED_DAILY, unit: 'copilotCredit', sessionCount: 2 })
      out.push({ userId: SHARED_DOMAIN_USER, consumedQuantity: SHARED_DOMAIN_DAILY, unit: 'copilotCredit', sessionCount: 2 })
      out.push({ userId: UNKNOWN_USER, consumedQuantity: UNKNOWN_DAILY, unit: 'copilotCredit', sessionCount: 1 })
      out.push({ userId: guid(1, 903), consumedQuantity: 0, unit: 'copilotCredit', sessionCount: 0 })
      return out
    },

    async policies(): Promise<SpendingPolicy[]> {
      const out: SpendingPolicy[] = FIXTURE_COUNTRIES.map((c) => ({
        '@odata.type': '#microsoft.graph.selectedGroupsSpendingPolicy',
        id: policyId(c),
        displayName: `${c.code}-ITS-POWER`,
        status: 'enabled',
        periodLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 500_000, unit: 'copilotCredit' },
        perUserLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 100_000, unit: 'copilotCredit' },
        lastModifiedDateTime: '2026-10-01T09:00:00Z',
      }))
      out.push({
        '@odata.type': '#microsoft.graph.allUsersSpendingPolicy',
        id: BASELINE_POLICY,
        displayName: 'Tenant wide baseline',
        status: 'enabled',
        periodLimit: { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' },
        perUserLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 5_000, unit: 'copilotCredit' },
      })
      out.push({ '@odata.type': '#microsoft.graph.selectedGroupsSpendingPolicy', id: PILOT_POLICY, displayName: 'ENT07-PILOT-CAP', status: 'enabled', periodLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 10_000, unit: 'copilotCredit' } })
      out.push({
        '@odata.type': '#microsoft.graph.selectedGroupsSpendingPolicy',
        id: INACTIVE_POLICY,
        displayName: 'ENT15-ITS-POWER',
        status: 'enabled',
        periodLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 500_000, unit: 'copilotCredit' },
        perUserLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 100_000, unit: 'copilotCredit' },
      })
      return out
    },

    async assignedGroups(id): Promise<GraphGroup[]> {
      const c = FIXTURE_COUNTRIES.find((x) => policyId(x) === id)
      if (c) return [{ id: groupId(c), displayName: `${c.code}-ITS-POWER` }]
      if (id === INACTIVE_POLICY) return [{ id: INACTIVE_GROUP, displayName: 'ENT15-ITS-POWER' }]
      return id === PILOT_POLICY ? [{ id: PILOT_GROUP, displayName: 'ENT07 pilot (empty)' }] : []
    },

    async groupMembers(id) {
      const c = FIXTURE_COUNTRIES.find((x) => groupId(x) === id)
      if (id === INACTIVE_GROUP) return membersById([UNCONFIRMED_USER])
      if (c?.code === 'ENT04') return membersById([userId(c, 1)]) // 두 번째 사용자(CROSS_BILLED_USER)는 그룹에 없다 → Tenant wide baseline
      return membersById(c ? [userId(c, 1), userId(c, 2)] : [])
    },

    async subscriptions(): Promise<AzureSubscription[]> {
      return [
        ...FIXTURE_COUNTRIES.map((c) => ({ id: `/subscriptions/${subscriptionId(c)}`, subscriptionId: subscriptionId(c), displayName: c.subscription, state: 'Enabled' })),
        { id: `/subscriptions/${OTHER_SUBSCRIPTION}`, subscriptionId: OTHER_SUBSCRIPTION, displayName: 'Other workload', state: 'Enabled' },
        { id: `/subscriptions/${INACTIVE_SUBSCRIPTION}`, subscriptionId: INACTIVE_SUBSCRIPTION, displayName: 'sub-ent15-cowork', state: 'Enabled' },
      ]
    },

    // 일별 응답 (실측 모양): UsageDate = 사용일 + BILLING_LAG_DAYS (숫자 YYYYMMDD). 청구된 사용일 = [from − lag, to − lag] ∩ [데이터 시작, 그제]
    async costQuery(subId: string, body: CostQueryRequest): Promise<CostQueryResult> {
      const c = countryOfSub(subId)
      if (!c) return { columns: [], rows: [] }
      const first = addDays(body.timePeriod.from.slice(0, 10), -BILLING_LAG_DAYS)
      const last = minDate(addDays(body.timePeriod.to.slice(0, 10), -BILLING_LAG_DAYS), fixtureBilledThrough(today))
      const days = last >= first ? eachDay(first < FIXTURE_DATA_START ? FIXTURE_DATA_START : first, last) : []
      const usageDate = (d: string) => Number(addDays(d, BILLING_LAG_DAYS).replaceAll('-', ''))
      const rows: CostQueryResult['rows'] = []
      if (body.dataset.grouping.some((g) => g.name === 'ResourceId')) {
        // 청구 계정(정책)별: 사용 금액(P3 충당 + PAYG)을 계정 크레딧 비율로 나눈다. 예약 미사용 행은 정책 계정이 아니다
        for (const d of days) {
          const b = dayBilling(c, monthOf(d))
          const cost = b.covered * b.eff + b.payg * LIST_PRICE
          for (const a of billedAccounts(c)) rows.push([round((cost * a.credits) / b.used), `/subscriptions/${subscriptionId(c)}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/${a.account}`, usageDate(d), 'USD'])
          if (b.unused > 0) rows.push([round(b.unused * b.eff), `/providers/microsoft.capacity/reservationorders/${orderId(c)}/reservations/${reservationId(c)}`, usageDate(d), 'USD'])
        }
        return { columns: [{ name: 'Cost', type: 'Number' }, { name: 'ResourceId', type: 'String' }, { name: 'UsageDate', type: 'Number' }, { name: 'Currency', type: 'String' }], rows }
      }
      for (const d of days) {
        const b = dayBilling(c, monthOf(d))
        if (b.covered > 0) rows.push([round(b.covered * b.eff), 'Reservation', 'Usage', usageDate(d), 'USD'])
        if (b.unused > 0) rows.push([round(b.unused * b.eff), 'Reservation', 'UnusedReservation', usageDate(d), 'USD'])
        if (b.payg > 0) rows.push([round(b.payg * LIST_PRICE), 'OnDemand', 'Usage', usageDate(d), 'USD'])
      }
      return { columns: [{ name: 'Cost', type: 'Number' }, { name: 'PricingModel', type: 'String' }, { name: 'ChargeType', type: 'String' }, { name: 'UsageDate', type: 'Number' }, { name: 'Currency', type: 'String' }], rows }
    },

    async retailPrices() {
      return [
        { currencyCode: 'USD', retailPrice: 0.012, unitPrice: 0.012, meterName: 'Pay As You Go Copilot Credit', effectiveStartDate: '2026-01-01T00:00:00Z', skuName: 'Pay As You Go' },
        { currencyCode: 'USD', retailPrice: LIST_PRICE, unitPrice: LIST_PRICE, meterName: 'Pay As You Go Copilot Credit', effectiveStartDate: '2026-10-01T00:00:00Z', skuName: 'Pay As You Go' },
        { currencyCode: 'USD', retailPrice: 0.009, unitPrice: 0.009, meterName: 'Pay As You Go Copilot Credit', effectiveStartDate: '2027-01-01T00:00:00Z', skuName: 'Pay As You Go' },
        { currencyCode: 'USD', retailPrice: 5, meterName: 'Some Other Meter', effectiveStartDate: '2026-01-01T00:00:00Z' },
      ]
    },

    async reservations(): Promise<Reservation[]> {
      const out: Reservation[] = FIXTURE_COUNTRIES.map((c) => ({
        name: `${orderId(c)}/${reservationId(c)}`,
        sku: { name: `CopilotCredit_P3_Tier${c.tier}` },
        properties: {
          displayName: `Copilot Credit P3 Tier ${c.tier} · ${c.subscription}`,
          appliedScopeType: 'Single',
          appliedScopes: [`/subscriptions/${subscriptionId(c)}`],
          provisioningState: 'Succeeded',
          purchaseDate: FIXTURE_DATA_START,
          expiryDate: '2027-05-31',
          quantity: tierInfo(c.tier)?.cccu,
          term: 'P1Y',
          reservedResourceType: 'CopilotCredit',
        },
      }))
      out.push({
        name: `${SHARED_ORDER}/${guid(6, 91)}`,
        sku: { name: 'CopilotCredit_P3_Tier1' },
        properties: { displayName: 'Copilot Credit P3 Tier 1 · shared', appliedScopeType: 'Shared', provisioningState: 'Succeeded', purchaseDate: '2026-09-01', expiryDate: '2027-08-31', quantity: P3_TIERS[0].cccu, term: 'P1Y', reservedResourceType: 'CopilotCredit' },
      })
      out.push({
        name: `${VM_ORDER}/${guid(6, 92)}`,
        sku: { name: 'Standard_D2s_v3' },
        properties: { displayName: 'VM_RI_07-21-2020', appliedScopeType: 'Shared', provisioningState: 'Succeeded', purchaseDate: '2020-07-21', expiryDate: '2027-07-21', quantity: 1, term: 'P3Y', reservedResourceType: 'VirtualMachines' },
      })
      return out
    },

    async reservationSummaries(order, id): Promise<ReservationSummary[]> {
      const c = FIXTURE_COUNTRIES.find((x) => orderId(x) === order && reservationId(x) === id)
      if (!c) return []
      return fixtureMonths(today).map((m) => {
        const b = monthBilling(c, m, today)
        return {
          name: `${order}_${id}_${m.replace('-', '')}01`,
          properties: {
            usageDate: `${m}-01T00:00:00Z`,
            reservationId: id,
            reservationOrderId: order,
            purchasedQuantity: round(b.p3Credits, 1),
            usedQuantity: round(b.covered, 1),
            remainingQuantity: round(b.unused, 1),
            utilizedPercentage: b.p3Credits > 0 ? round((b.covered / b.p3Credits) * 100, 1) : 0,
            avgUtilizationPercentage: 0,
          },
        }
      })
    },
  }
}

// ── 2026-11 정책 생성 사례 (날짜별 정책 · 재배정 테스트) ─────────────────────
// ENT05 Cowork Policy 는 2026-11-13T05:05Z 에 만들었다. User1(ENT05 1번 사용자)는 Power User · ENT05 Cowork 그룹에 함께 있다 (+ 전체 사용자 정책 Tenant wide baseline).
// 한도가 같아 최근에 만든 ENT05 Cowork 가 이기지만, 만들기 전 날에는 Power User 가 User1 의 정책이다. Power User 는 ENT08 구독, ENT05 Cowork 는 ENT05 구독으로 청구된다.
// 고치기 전 수집기는 11-13 수집 때 고른 정책(ENT05 Cowork)을 수집 창의 모든 날에 붙여, 11-12 사용분이 ENT05 Cowork 행에 들어갔다 (CASE_SEED_ROWS).
export const CASE_POWER_POLICY = guid(4, 93)
export const CASE_ENT05_COWORK_POLICY = guid(4, 94)
export const CASE_USER = userId(corpOf('ENT05'), 1)
const CASE_POWER_GROUP = guid(3, 93)
const CASE_COWORK_GROUP = guid(3, 94)
/** User1 의 하루 크레딧 (11-13 은 사용 없음) */
const CASE_USER_DAILY: Record<string, number> = { '2026-11-11': 9.3, '2026-11-12': 777.758, '2026-11-14': 17.9, '2026-11-15': 5 }

/** 고치기 전 수집기가 쓴 User1 의 2026-11 행: 11-12 사용분이 아직 없던 ENT05 Cowork 행에 들어 있다 */
export const CASE_SEED_ROWS: UsageRow[] = [
  { rowKey: userRowKey('2026-11', CASE_USER, CASE_POWER_POLICY), month: '2026-11', userId: CASE_USER, userName: 'User One ENT05', dailyCredits: { '11': 9.3 }, policyName: 'Power User Policy' },
  { rowKey: userRowKey('2026-11', CASE_USER, CASE_ENT05_COWORK_POLICY), month: '2026-11', userId: CASE_USER, userName: 'User One ENT05', dailyCredits: { '12': 777.758, '14': 17.9 }, policyName: 'ENT05 Cowork Policy' },
]

/** @param coworkMembers ENT05 Cowork 그룹 구성원 (기본: User1 + ENT05 2번 사용자 — 2번 사용자는 정책을 만든 11-13 에도 쓴다) */
export function createPolicyCaseApi(today: string, options: { coworkMembers?: string[] } = {}): CollectorApi {
  const base = createFixtureApi(today)
  const ent05 = corpOf('ENT05')
  const ent08 = corpOf('ENT08')
  const limited = (value: number) => ({ '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value, unit: 'copilotCredit' })
  const group = (id: string, displayName: string, createdDateTime: string): SpendingPolicy => ({
    '@odata.type': '#microsoft.graph.selectedGroupsSpendingPolicy',
    id,
    displayName,
    status: 'enabled',
    periodLimit: limited(500_000),
    perUserLimit: limited(100_000),
    createdDateTime,
  })
  const account = (c: FixtureCountry, a: string) => `/subscriptions/${subscriptionId(c)}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/${a}`
  const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  return {
    ...base,
    policies: async () => [...(await base.policies()), group(CASE_POWER_POLICY, 'Power User Policy', '2026-10-01T00:00:00Z'), group(CASE_ENT05_COWORK_POLICY, 'ENT05 Cowork Policy', '2026-11-13T05:05:00Z')],
    assignedGroups: async (id) =>
      id === CASE_POWER_POLICY ? [{ id: CASE_POWER_GROUP, displayName: 'Power users' }] : id === CASE_ENT05_COWORK_POLICY ? [{ id: CASE_COWORK_GROUP, displayName: 'ENT05 cowork' }] : base.assignedGroups(id),
    groupMembers: async (id) =>
      id === CASE_POWER_GROUP
        ? membersById([CASE_USER])
        : id === CASE_COWORK_GROUP
          ? membersById(options.coworkMembers ?? [CASE_USER, userId(ent05, 2)])
          : id === groupId(ent05)
            ? membersById([userId(ent05, 2)])
            : base.groupMembers(id),
    userUsage: async (day) => (await base.userUsage(day)).map((u) => (u.userId === CASE_USER ? { ...u, consumedQuantity: CASE_USER_DAILY[day] ?? 0 } : u)),
    // 정책별 청구(ResourceId): Power User 11-12 사용분은 ENT08 구독(이름), ENT05 Cowork 11-14 사용분은 ENT05 구독(GUID). UsageDate = 사용일 + 1
    costQuery: async (sub, body) => {
      const r = await base.costQuery(sub, body)
      if (!body.dataset.grouping.some((g) => g.name === 'ResourceId')) return r
      const extra = sameId(sub, subscriptionId(ent08)) ? [[7.77, account(ent08, 'power user policy'), 20261113, 'USD']] : sameId(sub, subscriptionId(ent05)) ? [[0.179, account(ent05, CASE_ENT05_COWORK_POLICY), 20261115, 'USD']] : []
      return { ...r, rows: [...r.rows, ...extra] }
    },
  }
}
