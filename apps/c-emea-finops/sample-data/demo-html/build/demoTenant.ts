// Sample tenant for the demo (v4): 8 generic entities (Entity 1..8), ~180 fictitious users, daily usage that varies by
// user, weekday and month (adoption ramp), group spending policies, P3 Tier 1 reservations for half of the entities
// (usage above the tier → pay-as-you-go overage) and PAYG-only entities. Everything here is invented; IDs are synthetic,
// mail domains are example.com, billing is in USD (no manual EUR rate).
import { tierInfo } from '@repo/src/config/p3Tiers.ts'
import type { CountryCode, EntityConfig } from '@repo/src/config/countries.ts'
import type { InputRow, RegionInputRow } from '@repo/src/data/schema.ts'
import { BILLING_LAG_DAYS, addDays, daysInMonth, eachDay, minDate, monthEnd, monthOf, monthStart } from '@repo/src/domain/dates.ts'
import type { AzureSubscription, CollectorApi, CostQueryRequest, CostQueryResult, GraphGroup, GraphUser, Reservation, ReservationSummary, SpendingPolicy, UserUsageRecord } from '@repo/collector/types.ts'

export const DEMO_TODAY = '2026-11-23'
export const DEMO_DATA_START = '2026-06-01'
const YESTERDAY = addDays(DEMO_TODAY, -1)
/** Azure bills one day late: cost is known through the day before yesterday */
const BILLED_THROUGH = addDays(YESTERDAY, -BILLING_LAG_DAYS)

interface CorpCfg {
  code: CountryCode
  users: number
  /** P3 tier bought (0 = none, everything is pay-as-you-go) */
  tier: number
  /** usage intensity multiplier */
  scale: number
  budget: number
  discount: number
  planTier: number
  power?: number
  first: string[]
  last: string[]
}
const DE_F = ['Anna', 'Lukas', 'Lea', 'Felix', 'Hannah', 'Jonas', 'Laura', 'Maximilian', 'Sophie', 'Paul', 'Katharina', 'Tobias', 'Julia', 'Niklas', 'Lena', 'Florian']
const DE_L = ['Becker', 'Hoffmann', 'Schulz', 'Wagner', 'Keller', 'Brandt', 'Richter', 'Krause', 'Vogel', 'Lehmann', 'Hartmann', 'Weber', 'Neumann', 'Schmitt', 'Braun', 'Krüger']
const EN_F = ['Oliver', 'Emily', 'George', 'Charlotte', 'Harry', 'Amelia', 'Jack', 'Isla', 'Thomas', 'Grace', 'James', 'Lucy']
const EN_L = ['Grant', 'Shaw', 'Turner', 'Hughes', 'Bennett', 'Collins', 'Harper', 'Fletcher', 'Walsh', 'Barker', 'Reid', 'Lawson']
const FR_F = ['Camille', 'Hugo', 'Léa', 'Louis', 'Chloé', 'Arthur', 'Manon', 'Jules', 'Inès', 'Théo']
const FR_L = ['Dubois', 'Lefèvre', 'Moreau', 'Laurent', 'Girard', 'Fontaine', 'Rousseau', 'Mercier', 'Garnier', 'Chevalier']
const CZ_F = ['Petr', 'Tereza', 'Jakub', 'Eliška', 'Tomáš', 'Kateřina', 'Martin', 'Lucie', 'Ondřej', 'Veronika']
const CZ_L = ['Novák', 'Dvořák', 'Černý', 'Procházka', 'Kučera', 'Veselý', 'Horák', 'Němec', 'Marek', 'Pokorný']
const IT_F = ['Giulia', 'Marco', 'Chiara', 'Luca', 'Francesca', 'Matteo', 'Sara', 'Andrea']
const IT_L = ['Rossi', 'Bianchi', 'Ferrari', 'Romano', 'Colombo', 'Ricci', 'Greco', 'Bruno']
const ES_F = ['Lucía', 'Pablo', 'Carmen', 'Javier', 'Elena', 'Diego', 'Marta', 'Álvaro']
const ES_L = ['García', 'Martínez', 'López', 'Sánchez', 'Romero', 'Navarro', 'Torres', 'Ruiz']
const PL_F = ['Anna', 'Piotr', 'Zofia', 'Kamil', 'Maja', 'Tomasz', 'Natalia']
const PL_L = ['Kowalski', 'Nowak', 'Wiśniewski', 'Zieliński', 'Lewandowski', 'Wójcik', 'Kamińska']
const NL_F = ['Daan', 'Sanne', 'Bram', 'Lotte', 'Sem', 'Fleur']
const NL_L = ['de Vries', 'Jansen', 'Bakker', 'Visser', 'Smit', 'Mulder']
const NO_F = ['Ingrid', 'Henrik', 'Nora', 'Magnus', 'Sigrid', 'Erik']
const NO_L = ['Hansen', 'Johansen', 'Olsen', 'Larsen', 'Berg', 'Haugen']

const CORPS: CorpCfg[] = [
  { code: 'ENT01', users: 34, tier: 1, planTier: 1, scale: 1.0, budget: 45_000, discount: 0.02, power: 3, first: [...DE_F, ...EN_F], last: [...EN_L, ...DE_L] },
  { code: 'ENT02', users: 30, tier: 1, planTier: 1, scale: 1.0, budget: 40_000, discount: 0.02, power: 2, first: FR_F, last: FR_L },
  { code: 'ENT03', users: 28, tier: 1, planTier: 1, scale: 1.05, budget: 38_000, discount: 0.02, power: 2, first: EN_F, last: EN_L },
  { code: 'ENT04', users: 18, tier: 0, planTier: 0, scale: 1.0, budget: 25_000, discount: 0.02, first: IT_F, last: IT_L },
  { code: 'ENT05', users: 14, tier: 0, planTier: 0, scale: 0.95, budget: 20_000, discount: 0.02, first: ES_F, last: ES_L },
  { code: 'ENT06', users: 26, tier: 1, planTier: 1, scale: 1.0, budget: 35_000, discount: 0.02, power: 1, first: [...CZ_F, ...PL_F], last: [...CZ_L, ...PL_L] },
  { code: 'ENT07', users: 9, tier: 0, planTier: 0, scale: 0.9, budget: 12_000, discount: 0.02, first: NL_F, last: NL_L },
  { code: 'ENT08', users: 7, tier: 0, planTier: 0, scale: 0.9, budget: 10_000, discount: 0.02, first: NO_F, last: NO_L },
]

const DEPARTMENTS = ['Sales', 'Finance', 'Engineering', 'Marketing', 'Human Resources', 'Operations', 'IT', 'Legal', 'Procurement', 'Customer Service']
const guid = (kind: number, n: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`
const domainOf = (c: CorpCfg) => `${c.code.toLowerCase()}.example.com`
const ci = (c: CorpCfg) => CORPS.indexOf(c) + 1
const subOf = (c: CorpCfg) => guid(2, ci(c))
const standardPolicy = (c: CorpCfg) => guid(4, ci(c) * 10 + 1)
const powerPolicy = (c: CorpCfg) => guid(4, ci(c) * 10 + 2)
const standardGroup = (c: CorpCfg) => guid(3, ci(c) * 10 + 1)
const powerGroup = (c: CorpCfg) => guid(3, ci(c) * 10 + 2)
const orderId = (c: CorpCfg) => guid(5, ci(c))
const reservationId = (c: CorpCfg) => guid(6, ci(c))
const BASELINE_POLICY = guid(4, 900)

/** Entity configuration (FinOps_Entities): codes only, so the app shows the default names Entity 1..N */
export const DEMO_ENTITIES: EntityConfig[] = CORPS.map((c) => ({ code: c.code, domains: [domainOf(c)], subscriptionIds: [subOf(c)] }))
export const DEMO_ENTITY_CODES: CountryCode[] = CORPS.map((c) => c.code)
// ── deterministic randomness ────────────────────────────────────────────────
function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}
function rng(seed: string) {
  let a = hash(seed)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())

// ── users ───────────────────────────────────────────────────────────────────
type Plan = 'power' | 'standard'
interface DemoUser {
  id: string
  corp: CorpCfg
  name: string
  mail: string
  department: string
  plan: Plan
  /** credits on a typical working day at full adoption */
  perDay: number
  start: string
}

const ascii = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').replace(/[^A-Za-z]+/g, '').toLowerCase()

function buildUsers(): DemoUser[] {
  const out: DemoUser[] = []
  let n = 0
  for (const c of CORPS) {
    const r = rng(`users|${c.code}`)
    const used = new Set<string>()
    for (let i = 0; i < c.users; i++) {
      let name = ''
      for (let k = 0; k < 50 && (!name || used.has(name)); k++) name = `${c.first[Math.floor(r() * c.first.length)]} ${c.last[Math.floor(r() * c.last.length)]}`
      used.add(name)
      const [f, ...l] = name.split(' ')
      const plan: Plan = i < (c.power ?? 0) ? 'power' : 'standard'
      const kind = r()
      const perDay = plan === 'power' ? 160 + r() * 90 : kind < 0.12 ? 110 + r() * 50 : kind < 0.7 ? 38 + r() * 50 : 8 + r() * 22
      // most users since June, the rest onboarded over the summer
      const start = i < Math.ceil(c.users * 0.7) ? DEMO_DATA_START : addDays('2026-07-01', Math.floor(r() * 90))
      const department = plan === 'power' ? 'Engineering' : DEPARTMENTS[Math.floor(r() * DEPARTMENTS.length)]
      out.push({ id: guid(1, ++n), corp: c, name, mail: `${ascii(f)}.${ascii(l.join(''))}@${domainOf(c)}`, department, plan, perDay: perDay * c.scale, start })
    }
  }
  // P3 entities: size usage so the annual P3 pool (bought on DEMO_DATA_START) runs out on the entity's depletion day
  for (const c of CORPS) {
    const end = POOL_DEPLETION[c.code]
    const info = tierInfo(c.tier)
    if (!end || !info) continue
    const own = out.filter((u) => u.corp === c)
    const cum = eachDay(DEMO_DATA_START, end).reduce((s, d) => s + own.reduce((t, u) => t + creditsOn(u, d), 0), 0)
    const k = (info.creditsPerMonth * 12) / cum
    FIT.set(c, k)
    for (const u of own) u.perDay *= k
  }
  return out
}

/** day the P3 pool of each P3 entity is used up (P3 first, pay as you go after) */
const POOL_DEPLETION: Partial<Record<string, string>> = { ENT01: '2026-09-26', ENT02: '2026-09-28', ENT03: '2026-09-24', ENT06: '2026-09-27' }
/** usage multiplier applied to fit the pool depletion day */
const FIT = new Map<CorpCfg, number>()

const MONTH_FACTOR: Record<string, number> = { '2026-06': 0.55, '2026-07': 0.66, '2026-08': 0.78, '2026-09': 0.9, '2026-10': 1.0, '2026-11': 1.08 }

const graphUser = (u: DemoUser): GraphUser => ({ id: u.id, displayName: u.name, mail: u.mail, userPrincipalName: u.mail, department: u.department })

function creditsOn(u: DemoUser, day: string): number {
  if (day < u.start || day > YESTERDAY) return 0
  const r = rng(`${u.id}|${day}`)
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
  const weekend = dow === 0 || dow === 6
  if (weekend ? r() < 0.75 : r() < 0.07) return 0
  // ramp-up during the first two weeks after onboarding
  const age = (Date.parse(day) - Date.parse(u.start)) / 86_400_000
  const ramp = Math.min(1, 0.35 + age / 20)
  const v = u.perDay * (MONTH_FACTOR[monthOf(day)] ?? 1) * ramp * (weekend ? 0.15 : 1) * Math.exp(0.38 * gauss(r))
  return Math.round(v * 10) / 10
}

const USERS = buildUsers()
/** monthly budget in credits, scaled with the usage of P3 entities */
const budgetOf = (c: CorpCfg) => Math.round((c.budget * (FIT.get(c) ?? 1)) / 5_000) * 5_000

// ── billing ─────────────────────────────────────────────────────────────────
const PAYG_PRICE = 0.01
const priceOn = (_day: string) => PAYG_PRICE
const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d

export function demoApi(): CollectorApi {
  const users = USERS
  const byCorp = new Map<CorpCfg, DemoUser[]>(CORPS.map((c) => [c, users.filter((u) => u.corp === c)]))
  const corpOfSub = (id: string) => CORPS.find((c) => subOf(c).toLowerCase() === id.toLowerCase())

  /** credits billed to a corporation subscription on one day, per Azure billing account (policy) */
  const accountsCache = new Map<string, { account: string; credits: number }[]>()
  function billedAccounts(c: CorpCfg, day: string) {
    const key = `${c.code}|${day}`
    const hit = accountsCache.get(key)
    if (hit) return hit
    const sum = (list: DemoUser[]) => list.reduce((s, u) => s + creditsOn(u, day), 0)
    const own = byCorp.get(c)!
    const out = [
      { account: standardPolicy(c), credits: sum(own.filter((u) => u.plan === 'standard')) },
      ...(c.power ? [{ account: powerPolicy(c), credits: sum(own.filter((u) => u.plan === 'power')) }] : []),
    ].filter((a) => a.credits > 0)
    accountsCache.set(key, out)
    return out
  }
  /** P3 pool: the tier's annual credits, bought on DEMO_DATA_START, used first; once used up everything is pay as you go */
  const poolCache = new Map<CorpCfg, Map<string, number>>()
  function poolLeftBefore(c: CorpCfg, day: string): number {
    let m = poolCache.get(c)
    if (!m) {
      m = new Map()
      let left = (tierInfo(c.tier)?.creditsPerMonth ?? 0) * 12
      for (const d of eachDay(DEMO_DATA_START, YESTERDAY)) {
        m.set(d, left)
        left = Math.max(0, left - billedAccounts(c, d).reduce((s, a) => s + a.credits, 0))
      }
      poolCache.set(c, m)
    }
    return m.get(day) ?? 0
  }
  function dayBilling(c: CorpCfg, day: string) {
    const used = billedAccounts(c, day).reduce((s, a) => s + a.credits, 0)
    const info = tierInfo(c.tier)
    const pool = info ? info.creditsPerMonth * 12 : 0
    const eff = info ? info.pricePerMonth / info.creditsPerMonth : 0
    const left = info ? poolLeftBefore(c, day) : 0
    const covered = Math.min(used, left)
    return { used, pool, left, covered, unused: 0, payg: used - covered, eff, price: priceOn(day) }
  }

  const policy = (id: string, displayName: string, perUser: number, period?: number): SpendingPolicy => ({
    '@odata.type': '#microsoft.graph.selectedGroupsSpendingPolicy',
    id,
    displayName,
    status: 'enabled',
    periodLimit: period ? { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: period, unit: 'copilotCredit' } : { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' },
    perUserLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: perUser, unit: 'copilotCredit' },
    createdDateTime: '2026-05-20T09:00:00Z',
    lastModifiedDateTime: '2026-10-01T09:00:00Z',
  })

  return {
    async users(): Promise<GraphUser[]> {
      return users.map(graphUser)
    },
    async userUsage(day): Promise<UserUsageRecord[]> {
      if (day < DEMO_DATA_START || day > YESTERDAY) return []
      return users
        .map((u) => ({ u, v: creditsOn(u, day) }))
        .filter((x) => x.v > 0)
        .map(({ u, v }) => ({ userId: u.id, consumedQuantity: v, unit: 'copilotCredit', sessionCount: Math.max(1, Math.round(v / 55)) }))
    },
    async policies(): Promise<SpendingPolicy[]> {
      const out: SpendingPolicy[] = []
      for (const c of CORPS) {
        out.push(policy(standardPolicy(c), `${c.code}-COWORK-STANDARD`, 40_000, Math.round((budgetOf(c) * 1.25) / 10_000) * 10_000))
        if (c.power) out.push(policy(powerPolicy(c), `${c.code}-COWORK-POWER`, 100_000, 300_000))
      }
      out.push({
        '@odata.type': '#microsoft.graph.allUsersSpendingPolicy',
        id: BASELINE_POLICY,
        displayName: 'Tenant wide baseline',
        status: 'enabled',
        periodLimit: { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' },
        perUserLimit: { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value: 5_000, unit: 'copilotCredit' },
        createdDateTime: '2026-05-01T09:00:00Z',
      })
      return out
    },
    async assignedGroups(id): Promise<GraphGroup[]> {
      for (const c of CORPS) {
        if (id === standardPolicy(c)) return [{ id: standardGroup(c), displayName: `${c.code} Cowork users` }]
        if (id === powerPolicy(c)) return [{ id: powerGroup(c), displayName: `${c.code} Cowork power users` }]
      }
      return []
    },
    async groupMembers(id) {
      for (const c of CORPS) {
        if (id === standardGroup(c)) return byCorp.get(c)!.filter((u) => u.plan === 'standard').map(graphUser)
        if (id === powerGroup(c)) return byCorp.get(c)!.filter((u) => u.plan === 'power').map(graphUser)
      }
      return []
    },
    async subscriptions(): Promise<AzureSubscription[]> {
      return CORPS.map((c) => ({ id: `/subscriptions/${subOf(c)}`, subscriptionId: subOf(c), displayName: `sub-${c.code.toLowerCase()}-cowork`, state: 'Enabled' }))
    },
    async costQuery(subId: string, body: CostQueryRequest): Promise<CostQueryResult> {
      const c = corpOfSub(subId)
      if (!c) return { columns: [], rows: [] }
      const first = addDays(body.timePeriod.from.slice(0, 10), -BILLING_LAG_DAYS)
      const last = minDate(addDays(body.timePeriod.to.slice(0, 10), -BILLING_LAG_DAYS), BILLED_THROUGH)
      const days = last >= first ? eachDay(first < DEMO_DATA_START ? DEMO_DATA_START : first, last) : []
      const usageDate = (d: string) => Number(addDays(d, BILLING_LAG_DAYS).replaceAll('-', ''))
      const rows: CostQueryResult['rows'] = []
      if (body.dataset.grouping.some((g) => g.name === 'ResourceId')) {
        for (const d of days) {
          const b = dayBilling(c, d)
          const cost = b.covered * b.eff + b.payg * b.price
          if (b.used > 0) for (const a of billedAccounts(c, d)) rows.push([round((cost * a.credits) / b.used), `/subscriptions/${subOf(c)}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/${a.account}`, usageDate(d), 'USD'])
          if (b.unused > 0) rows.push([round(b.unused * b.eff), `/providers/microsoft.capacity/reservationorders/${orderId(c)}/reservations/${reservationId(c)}`, usageDate(d), 'USD'])
        }
        return { columns: [{ name: 'Cost', type: 'Number' }, { name: 'ResourceId', type: 'String' }, { name: 'UsageDate', type: 'Number' }, { name: 'Currency', type: 'String' }], rows }
      }
      for (const d of days) {
        const b = dayBilling(c, d)
        if (b.covered > 0) rows.push([round(b.covered * b.eff), 'Reservation', 'Usage', usageDate(d), 'USD'])
        if (b.unused > 0) rows.push([round(b.unused * b.eff), 'Reservation', 'UnusedReservation', usageDate(d), 'USD'])
        if (b.payg > 0) rows.push([round(b.payg * b.price), 'OnDemand', 'Usage', usageDate(d), 'USD'])
      }
      return { columns: [{ name: 'Cost', type: 'Number' }, { name: 'PricingModel', type: 'String' }, { name: 'ChargeType', type: 'String' }, { name: 'UsageDate', type: 'Number' }, { name: 'Currency', type: 'String' }], rows }
    },
    async retailPrices() {
      return [{ currencyCode: 'USD', retailPrice: PAYG_PRICE, unitPrice: PAYG_PRICE, meterName: 'Pay As You Go Copilot Credit', effectiveStartDate: '2026-01-01T00:00:00Z', skuName: 'Pay As You Go' }]
    },
    async reservations(): Promise<Reservation[]> {
      return CORPS.filter((c) => c.tier > 0).map((c) => ({
        name: `${orderId(c)}/${reservationId(c)}`,
        sku: { name: `CopilotCredit_P3_Tier${c.tier}` },
        properties: {
          displayName: `Copilot Credit P3 Tier ${c.tier} · sub-${c.code.toLowerCase()}-cowork`,
          appliedScopeType: 'Single',
          appliedScopes: [`/subscriptions/${subOf(c)}`],
          provisioningState: 'Succeeded',
          purchaseDate: DEMO_DATA_START,
          expiryDate: '2027-05-31',
          quantity: tierInfo(c.tier)?.cccu,
          term: 'P1Y',
          reservedResourceType: 'CopilotCredit',
        },
      }))
    },
    async reservationSummaries(order, id): Promise<ReservationSummary[]> {
      const c = CORPS.find((x) => orderId(x) === order && reservationId(x) === id)
      if (!c) return []
      const out: ReservationSummary[] = []
      for (let m = monthOf(DEMO_DATA_START); m <= monthOf(DEMO_TODAY); m = monthOf(addDays(monthEnd(m), 1))) {
        const last = minDate(monthEnd(m), BILLED_THROUGH)
        const days = last >= monthStart(m) ? eachDay(monthStart(m), last) : []
        if (!days.length) continue
        let covered = 0
        for (const d of days) covered += dayBilling(c, d).covered
        const pool = (tierInfo(c.tier)?.creditsPerMonth ?? 0) * 12
        // utilisation of the annual pool so far (P3 is used first, so it reaches 100% when the pool runs out)
        const usedSoFar = pool - poolLeftBefore(c, last) + dayBilling(c, last).covered
        out.push({
          name: `${order}_${id}_${m.replace('-', '')}01`,
          properties: {
            usageDate: `${m}-01T00:00:00Z`,
            reservationId: id,
            reservationOrderId: order,
            purchasedQuantity: pool,
            usedQuantity: round(covered, 1),
            remainingQuantity: round(pool - usedSoFar, 1),
            utilizedPercentage: pool > 0 ? round(Math.min(100, (usedSoFar / pool) * 100), 1) : 0,
            avgUtilizationPercentage: 0,
          },
        })
      }
      return out
    },
  }
}

const START = monthOf(DEMO_DATA_START)
export const DEMO_INPUTS: Partial<Record<CountryCode, InputRow[]>> = Object.fromEntries(
  CORPS.map((c) => [c.code, [{ month: START, monthlyBudget: budgetOf(c), discountRate: c.discount, p3PlanTier: c.planTier, showUserNames: 1 }]]),
)

export const DEMO_REGION_INPUTS: RegionInputRow[] = [
  { month: START, monthlyBudget: Math.round(CORPS.reduce((s, c) => s + budgetOf(c), 0) / 10_000) * 10_000, p3PlanTier: 2 },
]
