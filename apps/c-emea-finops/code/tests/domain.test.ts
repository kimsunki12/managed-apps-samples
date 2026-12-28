// 실행: npm test — 스키마 · SharePoint 어댑터 · 도메인 계산.
// 도메인 계산은 "수집기가 적재했을 모양의 리스트 행"(UsageRow · InputRow)을 메모리 소스로 읽는다.
// API 응답 → 수집기 → 리스트 행 경로는 tests/collector.test.ts 가 검증한다. 앱 런타임에는 가짜 데이터가 없다.
process.env.VITE_FINOPS_TODAY = '2026-11-11'

import './support/entities.ts'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { FIXTURE_ENTITIES } from '../collector/fixtures.ts'
import {
  ACTIVE_COUNTRY_CODES,
  CORP_DOMAINS,
  CORP_SUBSCRIPTIONS,
  COUNTRY_BY_CODE,
  COUNTRY_CODES,
  RESERVED_ENTITY_CODES,
  classifyMail,
  countryFromMail,
  countryFromPolicyName,
  countryFromSubscriptionId,
  domainIndex,
  defaultEntityName,
  entityCodeProblem,
  entityList,
  entityName,
  entityNamesKey,
  entityNumber,
  isActiveCountry,
  isDefaultEntityLabel,
  normalizeEntityName,
  placeholderSubscriptions,
  setEntities,
  setEntityNames,
  subscriptionIndex,
  validateEntities,
  type CorpDomainTable,
  type CorpSubscriptionTable,
  type CountryCode,
} from '../src/config/countries.ts'
import { resolveViewer } from '../src/config/viewers.ts'
import { API_MAP, blockNumbers, visibleBlocks, type MapTab } from '../src/config/apiMap.ts'
import { setSourceForTests } from '../src/data/index.ts'
import {
  deriveInputs,
  deriveRegionInputs,
  getInputsState,
  loadInputs,
  loadRegionInputs,
  saveBudget,
  saveDiscount,
  saveRegionYearlyBudget,
  saveRegionPlanTier,
  saveEntityName,
  saveEurPerUsd,
  deriveEurPerUsd,
  deriveManualFx,
  deriveBillingFx,
  resolveFxRate,
  fxSourceLabel,
  saveYearlyBudget,
  yearlyBudgetOf,
  type InputsByCorp,
} from '../src/data/inputsStore.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  ENTITY_COLUMNS,
  ORG_INPUTS_LIST_TITLE,
  ORG_LIST_TITLE,
  ORG_TOTAL,
  INPUT_COLUMNS,
  REGION_COLUMNS,
  REGION_INPUT_COLUMNS,
  USAGE_COLUMNS,
  corpRowKey,
  dataListTitle,
  inputToFields,
  inputsListTitle,
  itemToInput,
  itemToRegion,
  itemToUsage,
  listCountFor,
  parseDaily,
  parseRowKey,
  policyIdOf,
  policyRowKey,
  stringifyDaily,
  sumDaily,
  usageToFields,
  userRowKey,
  type InputRow,
  type RegionInputRow,
  type RegionRow,
  type UsageRow,
} from '../src/data/schema.ts'
import { createSharePointSource, currentUserMail, entitiesFromListTitles, organizationName, type SharePointApi } from '../src/data/sharepoint/sharepointSource.ts'
import type { DataSource, ListStatus } from '../src/data/source.ts'
import { policyBillingJson, type PolicyBillingEntry } from '../src/data/policyBilling.ts'
import { getMonthCharges, sumCharges } from '../src/domain/billing.ts'
import { buildPlans, loadBudgetData, summarizePlans } from '../src/domain/budgets.ts'
import { annualCost, bestTier, blendedUnit, corpUnit, discountFromUnitPrice, paceState, unitPrice } from '../src/domain/calc.ts'
import { detectTier, tierInfo } from '../src/config/p3Tiers.ts'
import { buildChargeback, chargebackCsv } from '../src/domain/chargeback.ts'
import { buildConsumption, departmentCount, departmentTotals, perUserLimitOf, topUsers, userCoverageText, type CountryRow, type PolicyRow, type UserRow } from '../src/domain/consumption.ts'
import { calendarTitle, calendarWeeks, isIsoDate, todayPick } from '../src/domain/calendar.ts'
import { ALL, NO_FILTERS, departmentsByPolicy, filterCountries, filterPolicies, filterUsers, hasFilters, validFilter, type UsageFilters } from '../src/domain/usageFilters.ts'
import { checkEntityName } from '../src/domain/entityNames.ts'
import { fmtCredits, fmtDelta, fmtFxRate, fmtLimit, fmtPct, fmtRate, fmtUnitExact, fmtUsd, resolveCurrency, setDisplayCurrency } from '../src/domain/format.ts'
import { corpList, findMissingInputs } from '../src/domain/missingInputs.ts'
import { buildPeriods, monthShareOf, rangePeriods } from '../src/domain/periods.ts'
import { budgetBasisNote, budgetMatches, comparisonBanner, recommendationBasisNote, recommendedCard, simulate, switchPoint, yearlyText } from '../src/domain/simulator.ts'
import { formatUpdatedAt, latestDataUpdate } from '../src/domain/lastUpdated.ts'
import { getAllOrgMonth, getMonthCost, getP3Purchases, getPolicies, getPriceInfo, getSubscriptions, resetCache, summarizeAllOrg } from '../src/domain/services.ts'

const OCT = '2026-10'
const NOV = '2026-11'
const EARLY = '2026-11-02T01:00:00Z'
const LATE = '2026-11-09T01:00:00Z'
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps

// ── 리스트 행 (수집기가 적재했을 모양) ─────────────────────────────────────
// ENT05: P3 Tier 2 (월 125,000 크레딧 · $1,175). 구독 · P3 · 정가 · 비용은 그 달 모든 행에 반복되는 월 값이다.
const de1Monthly = { subscriptionName: 'sub-ent05-cowork', p3Tier: 2, p3Expiry: '2027-06-30', unitPrice: 0.01 }

const ENT05_OCT: UsageRow[] = [
  { rowKey: userRowKey(OCT, 'u1', 'p1'), month: OCT, userId: 'u1', userName: 'Anna', dailyCredits: { 1: 40_000, 15: 65_000 }, policyName: 'ENT05-RND-POWER', policyStatus: 'Active', memberCount: 1, ...de1Monthly, p3CoveredCost: 1_175, p3UnusedCost: 0, paygCost: 100, p3Utilization: 100, modified: '2026-11-01T02:00:00Z' },
  // 이전 수집 때의 월 값(PaygCost 80) — 더 최근에 바뀐 행(100)이 이긴다
  { rowKey: userRowKey(OCT, 'u2', undefined), month: OCT, userId: 'u2', userName: 'Ben', dailyCredits: { 3: 30_000 }, ...de1Monthly, p3CoveredCost: 1_175, p3UnusedCost: 0, paygCost: 80, p3Utilization: 100, modified: '2026-10-31T02:00:00Z' },
]

const ENT05_NOV: UsageRow[] = [
  { rowKey: userRowKey(NOV, 'u1', 'p1'), month: NOV, userId: 'u1', userName: 'Anna', dailyCredits: { 1: 100, 2: 200 }, policyName: 'ENT05-RND-POWER', policyStatus: 'Active', policyLimit: 1_000, memberCount: 2, ...de1Monthly, modified: EARLY },
  // 같은 정책의 다른 사용자 — 정책 상태 · 한도는 가장 최근에 바뀐 행에서 읽는다
  { rowKey: userRowKey(NOV, 'u4', 'p1'), month: NOV, userId: 'u4', userName: 'Dana', dailyCredits: { 4: 10 }, policyName: 'ENT05-RND-POWER', policyStatus: 'Suspended', policyLimit: 2_000, memberCount: 2, ...de1Monthly, modified: LATE },
  // 달 중간에 정책이 바뀌면 새 행 (이전 행은 남는다)
  { rowKey: userRowKey(NOV, 'u1', 'p2'), month: NOV, userId: 'u1', userName: 'Anna', dailyCredits: { 5: 50 }, policyName: 'ENT05-SALES', policyStatus: 'Active', memberCount: 1, ...de1Monthly, modified: LATE },
  // 11일 = 오늘 → 집계 구간(어제까지) 밖
  { rowKey: userRowKey(NOV, 'u2', undefined), month: NOV, userId: 'u2', userName: 'Ben', dailyCredits: { 3: 300, 11: 999 }, ...de1Monthly, modified: EARLY },
  // 사용자 없는 정책
  { rowKey: policyRowKey(NOV, 'p3'), month: NOV, dailyCredits: {}, policyName: 'ENT05-IDLE', policyStatus: 'Disabled', policyLimit: 500, memberCount: 0, ...de1Monthly, modified: EARLY },
]

// ENT18: 비용 값 없음 · P3 만료(2026-10-31)
const ENT18_NOV: UsageRow[] = [
  { rowKey: userRowKey(NOV, 'u3', undefined), month: NOV, userId: 'u3', userName: 'Cara', dailyCredits: { 2: 400 }, subscriptionName: 'sub-ent18-cowork', p3Tier: 1, p3Expiry: '2026-10-31', unitPrice: 0.01, modified: EARLY },
]

// 고객 입력(FinOps_Inputs_<법인>) — 사람이 정하는 값. 1행 = 적용 시작 월, 비어 있는 필드는 이전 행 값을 이어 쓴다.
const INPUTS: InputsByCorp = {
  ENT05: [
    { month: '2026-01', monthlyBudget: 1_000, discountRate: 0.1, p3PlanTier: 2, showUserNames: 1 },
    { month: NOV, monthlyBudget: 2_000 },
  ],
  ENT18: [{ month: '2026-01', monthlyBudget: 500, p3PlanTier: 1 }],
}

interface MemoryData {
  usage?: Partial<Record<CountryCode, UsageRow[]>>
  inputs?: InputsByCorp
  /** FinOps_AllOrg 행 */
  region?: RegionRow[]
  /** FinOps_Inputs_AllOrg 행 */
  regionInputs?: RegionInputRow[]
  /** FinOps_AllOrg · FinOps_Inputs_AllOrg 가 403 */
  regionDenied?: boolean
}

type MemorySource = DataSource & { saved: { corp: CountryCode; row: InputRow }[]; savedRegion: RegionInputRow[] }

function memorySource(data: MemoryData = {}): MemorySource {
  const inputs: InputsByCorp = structuredClone(data.inputs ?? {})
  let regionInputs: RegionInputRow[] = structuredClone(data.regionInputs ?? [])
  const saved: { corp: CountryCode; row: InputRow }[] = []
  const savedRegion: RegionInputRow[] = []
  const denied = () => Promise.reject(new Error('403 Forbidden'))
  return {
    info: { kind: 'sharepoint', label: 'SharePoint', detail: 'memory' },
    saved,
    savedRegion,
    async readStatus() {
      return ALL_LIST_TITLES.map((title): ListStatus =>
        data.regionDenied && (title === ORG_LIST_TITLE || title === ORG_INPUTS_LIST_TITLE)
          ? { title, items: null, state: 'denied', error: '403' }
          : { title, items: 0, state: 'ok', canEdit: true },
      )
    },
    async readRegion(month) {
      if (data.regionDenied) return denied()
      return (data.region ?? []).filter((r) => r.month === month).map((r) => ({ ...r }))
    },
    async readRegionInputs() {
      if (data.regionDenied) return denied()
      return regionInputs.map((r) => ({ ...r }))
    },
    async saveRegionInput(row) {
      if (data.regionDenied) return denied()
      const out = { ...row, id: row.id ?? 500 + savedRegion.length }
      regionInputs = [...regionInputs.filter((r) => r.month !== row.month), out]
      savedRegion.push(out)
      return out
    },
    async readUsage(corp, month) {
      return (data.usage?.[corp] ?? []).filter((r) => r.month === month).map((r) => ({ ...r }))
    },
    async readInputs(corp) {
      return (inputs[corp] ?? []).map((r) => ({ ...r }))
    },
    async saveInput(corp, row) {
      const out = { ...row, id: row.id ?? 100 + saved.length }
      inputs[corp] = [...(inputs[corp] ?? []).filter((r) => r.month !== row.month), out]
      saved.push({ corp, row: out })
      return out
    },
    async getIdentity() {
      return { mail: '', name: 'Test User', objectId: 'obj-test' }
    },
    async readOrganization() {
      return undefined
    },
    diagnostics: () => [],
  }
}

const world = () => memorySource({ usage: { ENT05: [...ENT05_OCT, ...ENT05_NOV], ENT18: ENT18_NOV }, inputs: INPUTS })

function use(source: DataSource) {
  setSourceForTests(source)
  resetCache()
}

const inputs = deriveInputs(INPUTS, NOV)

// ── 법인 · 스키마 ───────────────────────────────────────────────────────────
test('entities: the configured table (18 fixture codes) sets the codes, mail domains and subscriptions — every configured entity is active (collected)', () => {
  assert.equal(COUNTRY_CODES.length, 18)
  assert.deepEqual(Object.keys(CORP_DOMAINS), COUNTRY_CODES)
  assert.deepEqual(COUNTRY_CODES, ['ENT01', 'ENT03', 'ENT09', 'ENT04', 'ENT05', 'ENT08', 'ENT06', 'ENT16', 'ENT07', 'ENT10', 'ENT12', 'ENT11', 'ENT13', 'ENT14', 'ENT15', 'ENT17', 'ENT18', 'ENT02']) // 설정 순서 그대로
  assert.equal(ACTIVE_COUNTRY_CODES, COUNTRY_CODES)
  for (const c of COUNTRY_CODES) assert.ok(isActiveCountry(c), c)
  assert.equal(isActiveCountry('XX'), false)
  assert.doesNotThrow(() => domainIndex(CORP_DOMAINS)) // 설정된 도메인끼리 겹치지 않는다

  assert.equal(countryFromMail('a.b@ent04.example.com'), 'ENT04')
  assert.equal(countryFromMail('a.b@ent10.example.com'), 'ENT10')
  assert.equal(countryFromMail('x@ent15.example.com'), 'ENT15')
  assert.equal(countryFromMail('x@shared.example.net'), 'ENT01') // 법인 하나에 도메인 여러 개
  assert.equal(countryFromMail('x@ent03.placeholder.invalid'), 'ENT03')
  assert.equal(countryFromMail('', 'x@ent08.example.com'), 'ENT08') // 메일이 비면 UPN
  for (const m of ['x@group.example.com', 'x@mail.ent05.example.com']) assert.equal(countryFromMail(m), undefined, m) // 표에 없는 도메인 · 하위 도메인
  assert.deepEqual(classifyMail('x@group.example.com'), { domain: 'group.example.com', unconfirmed: undefined })

  // 공용 도메인 사용자는 개별 주소로 법인을 정한다
  assert.equal(countryFromMail('HqAdmin@contoso.onmicrosoft.com'), 'ENT08')
  assert.equal(countryFromMail(null, 'siteowner@contoso.onmicrosoft.com'), 'ENT05')
  assert.equal(countryFromMail('alexw@contoso.onmicrosoft.com'), undefined)

  // 구독 표: 설정된 법인 표의 ID 는 자리표시가 아니다
  assert.deepEqual(placeholderSubscriptions(), [])
  assert.deepEqual(Object.keys(CORP_SUBSCRIPTIONS), ['ENT09', 'ENT04', 'ENT05', 'ENT08', 'ENT06', 'ENT07', 'ENT10', 'ENT12', 'ENT11', 'ENT13', 'ENT18']) // 구독 ID 를 적은 법인만 (설정 순서)
  assert.equal(countryFromSubscriptionId('00000000-0000-4000-8000-000000000005'), 'ENT04')
  assert.equal(countryFromPolicyName('EU-ENT05-RND-POWER'), 'ENT05')
})

test('entity tables: a domain is an error only when two entities used for matching share it; subscription IDs are unique and case-insensitive', () => {
  assert.throws(() => domainIndex({ ENT05: { domains: ['shared.example'], confirmed: true }, ENT18: { domains: ['SHARED.example'], confirmed: true } }), /"shared\.example" is set for both ENT05 and ENT18/)
  const shared = domainIndex({ ENT01: { domains: ['shared2.example'], confirmed: false }, ENT02: { domains: ['shared2.example'], confirmed: false } }) // 임시 항목끼리는 허용
  assert.deepEqual(shared.provisional.get('shared2.example'), ['ENT01', 'ENT02'])
  const mixed: CorpDomainTable = { ENT05: { domains: ['mixed.example'], confirmed: true }, ENT15: { domains: ['mixed.example'], confirmed: false } }
  assert.deepEqual(classifyMail('a@Mixed.Example', undefined, mixed), { domain: 'mixed.example', corp: 'ENT05' }) // 확인된 쪽만 남는다

  assert.throws(() => subscriptionIndex({ ENT05: { id: 'AAAAAAAA-0000-4000-8000-000000000001' }, ENT18: { id: 'aaaaaaaa-0000-4000-8000-000000000001' } }), /set for both ENT05 and ENT18/)
  const subs: CorpSubscriptionTable = { ENT05: { id: 'AbCdEf00-0000-4000-8000-000000000001' } }
  assert.equal(countryFromSubscriptionId('abcdef00-0000-4000-8000-000000000001', subs), 'ENT05')
  assert.equal(countryFromSubscriptionId(' ABCDEF00-0000-4000-8000-000000000001 ', subs), 'ENT05')
  assert.equal(countryFromSubscriptionId('ffffffff-0000-4000-8000-000000000001', subs), undefined)
})

test('schema: entities × 2 + 3 lists (18 → 39: data + inputs per entity, FinOps_AllOrg, FinOps_Inputs_AllOrg, FinOps_Entities) with keyed, indexed columns', () => {
  assert.equal(ALL_LIST_TITLES.length, listCountFor(18))
  assert.equal(listCountFor(18), 39)
  assert.equal(new Set(ALL_LIST_TITLES).size, 39)
  assert.deepEqual(ALL_LIST_TITLES.slice(0, 18), COUNTRY_CODES.map(dataListTitle))
  assert.deepEqual(ALL_LIST_TITLES.slice(18, 36), COUNTRY_CODES.map(inputsListTitle))
  assert.deepEqual(ALL_LIST_TITLES.slice(36), ['FinOps_AllOrg', 'FinOps_Inputs_AllOrg', 'FinOps_Entities'])
  assert.deepEqual([ORG_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ENTITIES_LIST_TITLE], ['FinOps_AllOrg', 'FinOps_Inputs_AllOrg', 'FinOps_Entities'])
  assert.deepEqual(ENTITY_COLUMNS.map((c) => c.name), ['EntityName', 'EmailDomains', 'SubscriptionIds'])
  for (const [cols, key] of [[USAGE_COLUMNS, 'RowKey'], [INPUT_COLUMNS, 'Month'], [REGION_COLUMNS, 'RowKey'], [REGION_INPUT_COLUMNS, 'Month']] as const) {
    assert.equal(new Set(cols.map((c) => c.name)).size, cols.length)
    assert.equal(new Set(cols.map((c) => c.prop)).size, cols.length)
    assert.ok(cols.filter((c) => c.indexed).length <= 2)
    const k = cols.find((c) => c.name === key)
    assert.ok(k?.unique && k.indexed && k.required, `${key} is the unique indexed key`)
  }
  assert.equal(USAGE_COLUMNS.find((c) => c.name === 'Month')?.indexed, true)
  assert.deepEqual(USAGE_COLUMNS.filter((c) => c.extension).map((c) => c.name), ['P3Utilization', 'BilledThrough', 'PolicyBilling', 'Department', 'PolicyPerUserLimit', 'ConfiguredUsers', 'BillingCurrency', 'BillingEurPerUsd'])
  assert.deepEqual(INPUT_COLUMNS.filter((c) => c.extension).map((c) => c.name), ['EntityName', 'EurPerUsd', 'EurPerUsdSetBy']) // 법인 이름 · EUR 환율 · 환율을 바꾼 사람 열만 확장 열 (Setup 재실행으로 추가)
  assert.equal(INPUT_COLUMNS.find((c) => c.name === 'EntityName')?.maxLength, 40)
  // 전사 리스트: 법인 리스트의 월 값 8개 + Corp · ActiveUsers. 할인율은 법인별이라 전사 입력에 없다
  const regionNames = REGION_COLUMNS.map((c) => c.name)
  for (const n of ['Month', 'Corp', 'DailyCredits', 'ActiveUsers', 'SubscriptionName', 'P3Tier', 'P3Expiry', 'P3Utilization', 'UnitPrice', 'P3CoveredCost', 'P3UnusedCost', 'PaygCost']) assert.ok(regionNames.includes(n), n)
  assert.deepEqual(REGION_INPUT_COLUMNS.map((c) => c.name), ['Month', 'MonthlyBudget', 'P3PlanTier'])
})

const SCHEMA_DOC = new URL('../docs/sharepoint-list-schema.md', import.meta.url)
// 고객 전달용 앱 zip 에는 docs/ 가 없다 — 그때는 건너뛴다
test('schema doc names every list and column', { skip: !existsSync(SCHEMA_DOC) && 'docs/ not included' }, () => {
  const doc = readFileSync(SCHEMA_DOC, 'utf8')
  for (const title of ALL_LIST_TITLES) assert.ok(doc.includes(`\`${title}\``), title)
  for (const col of [...USAGE_COLUMNS, ...INPUT_COLUMNS, ...REGION_COLUMNS, ...REGION_INPUT_COLUMNS, ...ENTITY_COLUMNS]) assert.ok(doc.includes(`\`${col.name}\``), col.name)
  for (const generic of ['`FinOps_<code>`', '`FinOps_Inputs_<code>`', '`YYYY-MM|ALL`']) assert.ok(doc.includes(generic), generic)
  assert.doesNotMatch(doc, /Europe|\.sharepoint\.com\/sites\/(?!<site>)/i) // 고객사 · 지역 이름 · 실제 사이트 주소가 없다
})

test('entity table checks: bad or reserved code, a domain or subscription on two entities, a malformed subscription ID', () => {
  assert.deepEqual(validateEntities(FIXTURE_ENTITIES), [])
  assert.equal(entityCodeProblem('ENT1'), undefined)
  for (const bad of ['de', 'D', '1DE', 'DE-1', 'ABCDEFGHIJK']) assert.match(entityCodeProblem(bad) ?? '', /is not a valid code/, bad)
  for (const reserved of RESERVED_ENTITY_CODES) assert.match(entityCodeProblem(reserved) ?? '', /is reserved/, reserved)
  assert.deepEqual(validateEntities([{ code: 'A-1' }, { code: 'ALL' }]), [
    '"A-1" is not a valid code — use 2–10 capital letters or digits, starting with a letter (e.g. ENT1)',
    '"ALL" is reserved — choose another code',
  ])
  assert.deepEqual(validateEntities([{ code: 'ENT05' }, { code: 'ent05' }]), ['"ENT05" appears twice — each entity needs its own code'])
  assert.deepEqual(validateEntities([{ code: 'ENT05', domains: ['contoso.com'] }, { code: 'ENT18', domains: ['Contoso.COM'] }]), ['"contoso.com" is set for both ENT05 and ENT18 — one domain or address belongs to one entity'])
  assert.deepEqual(validateEntities([{ code: 'ENT05', domains: ['contoso', 'user@contoso'] }]), ['ENT05: "contoso" is not an email domain or address', 'ENT05: "user@contoso" is not an email domain or address'])
  const guid = '00000000-0000-4000-8000-000000000001'
  assert.deepEqual(validateEntities([{ code: 'ENT05', subscriptionIds: ['12345'] }]), ['ENT05: "12345" is not an Azure subscription ID (GUID)'])
  assert.deepEqual(validateEntities([{ code: 'ENT05', subscriptionIds: [guid] }, { code: 'ENT18', subscriptionIds: [guid.toUpperCase()] }]), [`Azure subscription ${guid} is set for both ENT05 and ENT18`])
})

test('setEntities: a 2-entity table gives 2 × 2 + 3 = 7 lists, Entity 1 / 2 names and only its codes; restoring the fixture table restores 39', () => {
  try {
    const { invalid } = setEntities([{ code: 'aa1', name: 'Alpha', domains: ['alpha.example'] }, { code: 'BB2', subscriptionIds: ['00000000-0000-4000-8000-0000000000aa'] }, { code: 'ALL' }, { code: 'AA1' }])
    assert.equal(invalid.length, 2) // 예약 코드 · 두 번 나온 코드는 건너뛴다
    assert.deepEqual(COUNTRY_CODES, ['AA1', 'BB2'])
    assert.equal(ALL_LIST_TITLES.length, listCountFor(2))
    assert.deepEqual(ALL_LIST_TITLES, ['FinOps_AA1', 'FinOps_BB2', 'FinOps_Inputs_AA1', 'FinOps_Inputs_BB2', 'FinOps_AllOrg', 'FinOps_Inputs_AllOrg', 'FinOps_Entities'])
    assert.deepEqual([entityName('AA1'), entityName('BB2')], ['Alpha', 'Entity 2']) // EntityName, 없으면 설정 순서의 기본 이름
    assert.equal(countryFromMail('x@alpha.example'), 'AA1')
    assert.equal(countryFromSubscriptionId('00000000-0000-4000-8000-0000000000AA'), 'BB2')
    assert.equal(countryFromMail('x@ent05.example.com'), undefined) // 이전 표의 도메인은 남지 않는다
    assert.deepEqual(placeholderSubscriptions(), [])
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
  assert.equal(ALL_LIST_TITLES.length, 39)
  assert.equal(entityName('ENT05'), 'Entity 5')
})

test('RowKey patterns and DailyCredits JSON', () => {
  assert.equal(userRowKey(NOV, 'u1', undefined), '2026-11|u1|none')
  assert.deepEqual(parseRowKey('2026-11|u1|p1'), { month: NOV, kind: 'user', userId: 'u1', policyId: 'p1' })
  assert.deepEqual(parseRowKey(policyRowKey(NOV, 'p3')), { month: NOV, kind: 'policy', policyId: 'p3' })
  assert.deepEqual(parseRowKey(corpRowKey(NOV)), { month: NOV, kind: 'corp' })
  for (const bad of ['11-2026|u1|p1', '2026-11|policy:', '2026-11', '2026-11|u1|']) assert.equal(parseRowKey(bad), null, bad)
  assert.equal(policyIdOf({ rowKey: '2026-11|u1|p1' }), 'p1')
  assert.equal(policyIdOf({ rowKey: '2026-11|u1|none' }), undefined)
  assert.equal(policyIdOf({ rowKey: corpRowKey(NOV) }), undefined)

  assert.deepEqual(parseDaily('{"1":300,"2":"500","32":1,"x":2,"3":-1,"4":0}'), { 1: 300, 2: 500 })
  for (const bad of ['not json', '', null, [1, 2]]) assert.deepEqual(parseDaily(bad), {})
  assert.equal(stringifyDaily({ 10: 1, 2: 5, 3: 0 }), '{"2":5,"10":1}')
  assert.equal(sumDaily(NOV, { 1: 100, 10: 5, 11: 999 }, '2026-11-01', '2026-11-10'), 105)
})

test('rows ⇄ SharePoint fields round-trip; Title = key; malformed items are skipped', () => {
  for (const row of [...ENT05_OCT, ...ENT05_NOV, ...ENT18_NOV]) {
    const fields = usageToFields(row)
    assert.equal(fields.Title, row.rowKey)
    assert.equal(typeof fields.DailyCredits, 'string')
    assert.deepEqual(itemToUsage({ ...fields, ID: 7, Modified: row.modified }), { ...row, id: 7 })
  }
  assert.equal(itemToUsage({ RowKey: '2026-10|u1|none', Month: NOV }), null) // 키의 달 ≠ Month
  assert.equal(itemToUsage({ RowKey: 'garbage', Month: NOV }), null)
  assert.equal(itemToUsage({ Month: NOV }), null)

  const input: InputRow = { month: NOV, monthlyBudget: 2_000, discountRate: 0.15, p3PlanTier: 3, showUserNames: 0 }
  assert.equal(inputToFields(input).Title, NOV)
  assert.deepEqual(itemToInput({ ...inputToFields(input), ID: 3 }), { ...input, id: 3 })
  assert.equal(itemToInput({ Month: 'Nov' }), null)
})

// ── 보기 범위 · 입력 ────────────────────────────────────────────────────────
function statusFor(readable: readonly string[], editable: readonly string[] = [], denied: readonly string[] = []): ListStatus[] {
  return ALL_LIST_TITLES.map((title): ListStatus => {
    if (denied.includes(title)) return { title, items: null, state: 'denied', error: '403' }
    if (readable.includes(title)) return { title, items: 0, state: 'ok', canEdit: editable.includes(title) }
    return { title, items: null, state: 'missing', error: '404' }
  })
}

test('viewer scope = readable data lists of the configured entities; edit = write permission on that entity\'s Inputs list', () => {
  const me = { mail: 'me@example.test', name: 'Me' }
  const hq = resolveViewer({ mail: 'me@ent08.example.com', name: 'Me' }, statusFor(ALL_LIST_TITLES, ALL_LIST_TITLES))
  assert.equal(hq.isAll, true)
  assert.equal(hq.role, 'All entities')
  assert.equal(ACTIVE_COUNTRY_CODES.length, 18)
  assert.deepEqual(hq.countries, COUNTRY_CODES) // 설정된 법인은 모두 보인다
  assert.equal(hq.editable.length, 18)
  assert.deepEqual(resolveViewer(me, statusFor(ALL_LIST_TITLES, ALL_LIST_TITLES), ['ENT05', 'ENT18']).countries, ['ENT05', 'ENT18']) // 넘긴 법인 목록 안에서만
  assert.equal(hq.regionReadable, true)
  assert.equal(hq.regionEditable, true)

  // 본사 = FinOps_AllOrg 를 읽을 수 있는 사용자 (메일과 무관). 그 리스트가 없으면 모든 법인 리스트를 읽어도 본사가 아니다
  const owner = resolveViewer(me, statusFor(ALL_LIST_TITLES.filter((t) => t !== ORG_LIST_TITLE), ALL_LIST_TITLES))
  assert.equal(owner.isAll, false)
  assert.equal(owner.countries.length, 18)
  assert.deepEqual(resolveViewer(me, statusFor(['FinOps_XX9', 'FinOps_Inputs_XX9'], ['FinOps_Inputs_XX9'])).countries, []) // 설정되지 않은 법인의 리스트는 보이지 않는다
  assert.equal(owner.role, 'Entity manager')
  assert.equal(owner.regionReadable, false)
  assert.equal(owner.regionEditable, false)

  const manager = resolveViewer(me, statusFor(['FinOps_ENT05', 'FinOps_Inputs_ENT05'], ['FinOps_Inputs_ENT05']))
  assert.deepEqual(manager.countries, ['ENT05'])
  assert.deepEqual(manager.editable, ['ENT05'])
  assert.equal(manager.role, 'Entity manager')

  const viewer = resolveViewer(me, statusFor(['FinOps_ENT18', 'FinOps_Inputs_ENT18']))
  assert.deepEqual(viewer.countries, ['ENT18'])
  assert.deepEqual(viewer.editable, [])
  assert.equal(viewer.role, 'Entity viewer')

  // 수집 리스트 쓰기 권한은 입력 권한이 아니다 · 권한 없음(403)은 보기 범위 밖
  const odd = resolveViewer(me, statusFor(['FinOps_ENT05'], ['FinOps_ENT05'], ['FinOps_ENT18']))
  assert.deepEqual(odd.countries, ['ENT05'])
  assert.deepEqual(odd.editable, [])

  const none = resolveViewer({ mail: 'x@example.test', name: '' }, statusFor([]))
  assert.deepEqual(none.countries, [])
  assert.equal(none.role, 'No access')
  assert.equal(none.name, 'x@example.test')
})

test('central team = can read FinOps_AllOrg (list permission, not mail); entities = readable data lists; editing = edit right on the Inputs list', async () => {
  const all = statusFor(ALL_LIST_TITLES, ALL_LIST_TITLES)
  const hqUser = resolveViewer({ mail: 'hqadmin@contoso.onmicrosoft.com', name: 'Central admin' }, all)
  assert.equal(hqUser.isAll, true)
  assert.equal(hqUser.role, 'All entities')
  assert.equal(hqUser.regionEditable, true)
  const manager = resolveViewer({ mail: 'siteowner@contoso.onmicrosoft.com', name: 'User1' }, statusFor(['FinOps_ENT05', 'FinOps_Inputs_ENT05'], ['FinOps_Inputs_ENT05']))
  assert.equal(manager.isAll, false)
  assert.deepEqual(manager.countries, ['ENT05'])
  assert.equal(manager.role, 'Entity manager')
  assert.equal(manager.regionReadable, false)
  assert.equal(manager.regionEditable, false)

  // FinOps_AllOrg · FinOps_Inputs_AllOrg 가 403 이면 본사 화면이 아니다 (메일로 본사를 정하지 않는다) — 앱은 멈추지 않는다
  const hq = { mail: 'someone@ent08.example.com', name: 'Central' }
  const blocked = resolveViewer(hq, statusFor(ALL_LIST_TITLES.filter((t) => t !== ORG_LIST_TITLE && t !== ORG_INPUTS_LIST_TITLE), ALL_LIST_TITLES, [ORG_LIST_TITLE, ORG_INPUTS_LIST_TITLE]))
  assert.equal(blocked.isAll, false)
  assert.equal(blocked.countries.length, COUNTRY_CODES.length)
  assert.equal(blocked.regionReadable, false)
  assert.equal(blocked.regionEditable, false)
  const readOnly = resolveViewer(hq, statusFor(ALL_LIST_TITLES, [ORG_LIST_TITLE]))
  assert.equal(readOnly.regionReadable, true)
  assert.equal(readOnly.regionEditable, false) // Inputs_AllOrg 편집 = 본사 && 그 리스트의 canEdit

  use(memorySource({ usage: { ENT05: ENT05_NOV }, regionDenied: true }))
  const allOrg = await getAllOrgMonth(NOV, { start: '2026-11-01', end: '2026-11-10' })
  assert.equal(allOrg.source, 'none')
  assert.equal(allOrg.credits, 0)
  assert.deepEqual(await loadRegionInputs(), [])
  assert.match(getInputsState().regionError ?? '', /403/)
  setSourceForTests(undefined)
  resetCache()
})

test('currentUserMail: SharePoint currentuser Email → UPN → claims login', () => {
  assert.equal(currentUserMail({ Email: 'HqAdmin@contoso.onmicrosoft.com', UserPrincipalName: 'x@y.test' }), 'HqAdmin@contoso.onmicrosoft.com')
  assert.equal(currentUserMail(JSON.stringify({ d: { Email: '', UserPrincipalName: 'siteowner@contoso.onmicrosoft.com' } })), 'siteowner@contoso.onmicrosoft.com')
  assert.equal(currentUserMail({ LoginName: 'i:0#.f|membership|someone@ent08.example.com' }), 'someone@ent08.example.com')
  assert.equal(currentUserMail({ LoginName: 'c:0(.s|true' }), '')
  assert.equal(currentUserMail(undefined), '')
})

test('All Org inputs (FinOps_Inputs_AllOrg): per column, latest filled row with Month ≤ month; the app writes only this month\'s row', async () => {
  const rows: RegionInputRow[] = [
    { month: '2026-01', monthlyBudget: 500_000, p3PlanTier: 4 },
    { month: OCT, monthlyBudget: 600_000 },
    { month: NOV, p3PlanTier: 5, modified: EARLY },
    { month: NOV, p3PlanTier: 6, modified: LATE },
    { month: '2026-12', monthlyBudget: 9 },
  ]
  assert.deepEqual(deriveRegionInputs(rows, NOV), { monthlyBudget: 600_000, p3PlanTier: 6 })
  assert.deepEqual(deriveRegionInputs(rows, OCT), { monthlyBudget: 600_000, p3PlanTier: 4 })
  assert.deepEqual(deriveRegionInputs(rows, '2025-12'), { monthlyBudget: 0, p3PlanTier: 0 })
  assert.deepEqual(deriveRegionInputs([], NOV), { monthlyBudget: 0, p3PlanTier: 0 })

  const source = memorySource({ regionInputs: [{ id: 1, month: OCT, monthlyBudget: 600_000, p3PlanTier: 4 }] })
  use(source)
  await loadRegionInputs()
  await saveRegionYearlyBudget(8_400_000.4) // 연 예산 ÷ 12 → 월 700,000 (반올림 없이 연 ÷ 12)
  await saveRegionPlanTier(5)
  assert.deepEqual(source.savedRegion.map((r) => [r.month, r.monthlyBudget, r.p3PlanTier]), [[NOV, 700_000, undefined], [NOV, 700_000, 5]])
  assert.deepEqual(deriveRegionInputs(getInputsState().regionRows, NOV), { monthlyBudget: 700_000, p3PlanTier: 5 })
  assert.deepEqual(deriveRegionInputs(getInputsState().regionRows, OCT), { monthlyBudget: 600_000, p3PlanTier: 4 }) // 지난 달 행은 그대로
  assert.equal(getInputsState().saveError, undefined)
  // 연 예산을 다시 읽어 × 12 하면 입력한 값 그대로 (월 값은 반올림하지 않는다: 1,000,000 ÷ 12 = 83,333.33…)
  await saveRegionYearlyBudget(1_000_000)
  assert.ok(near(source.savedRegion[source.savedRegion.length - 1].monthlyBudget ?? 0, 1_000_000 / 12))
  assert.equal(yearlyBudgetOf(deriveRegionInputs(getInputsState().regionRows, NOV).monthlyBudget), 1_000_000)
  setSourceForTests(undefined)
})

test('inputs: per entity, effective from Month, empty fields inherit earlier rows', () => {
  assert.equal(inputs.monthlyBudgetCredits.ENT05, 2_000)
  assert.equal(inputs.discountRate.ENT05, 0.1) // 11월 행에 할인율이 없으므로 1월 값
  assert.equal(inputs.p3PlanTier.ENT05, 2)
  assert.equal(inputs.showUserNames.ENT05, true)
  assert.equal(inputs.monthlyBudgetCredits.ENT18, 500)
  assert.equal(inputs.discountRate.ENT18, 0)
  assert.equal(inputs.showUserNames.ENT18, false)
  assert.equal(inputs.monthlyBudgetCredits.ENT01, 0)
  assert.equal(deriveInputs(INPUTS, OCT).monthlyBudgetCredits.ENT05, 1_000)
  assert.equal(deriveInputs({ ENT05: [{ month: '2026-12', monthlyBudget: 9 }] }, NOV).monthlyBudgetCredits.ENT05, 0) // 미래 행은 아직 아님
  assert.equal(deriveInputs({ ENT05: [{ month: '2026-01', discountRate: 1.7 }] }, NOV).discountRate.ENT05, 1)
  const twice: InputsByCorp = { ENT05: [{ month: NOV, monthlyBudget: 1, modified: LATE }, { month: NOV, monthlyBudget: 2, modified: EARLY }] }
  assert.equal(deriveInputs(twice, NOV).monthlyBudgetCredits.ENT05, 1)
  // 할인율 칸이 비어 있으면 "모름"(정가로 계산), 0 을 넣었으면 "할인 없음" — 둘 다 rate 0 이지만 discountSet 으로 구분한다
  assert.equal(inputs.discountSet.ENT05, true)
  assert.equal(inputs.discountSet.ENT18, false)
  assert.equal(deriveInputs({ ENT05: [{ month: '2026-01', discountRate: 0 }] }, NOV).discountSet.ENT05, true)
})

test('missing inputs: lists empty budgets / discounts per entity, who can enter them, and the central team All Org budget', () => {
  const hq = { countries: ['ENT05', 'ENT18', 'ENT01'] as CountryCode[], editable: ['ENT05', 'ENT18'] as CountryCode[], isAll: true, regionEditable: false }
  const m = findMissingInputs(hq, inputs, { monthlyBudget: 0 })
  assert.deepEqual(m.corps, [
    { corp: 'ENT18', budget: false, discount: true, editable: true },
    { corp: 'ENT01', budget: true, discount: true, editable: false },
  ])
  assert.equal(m.regionBudget, true)
  assert.equal(m.regionEditable, false)
  assert.equal(m.total, 4)
  assert.equal(m.editableCount, 1)
  // FinOps_Inputs_AllOrg 를 읽지 못했으면 전사 예산은 묻지 않는다
  assert.equal(findMissingInputs(hq, inputs, null).regionBudget, false)
  // 법인 담당자(본사 아님): 자기 법인만, 전사 예산은 해당 없음
  const manager = { countries: ['ENT05'] as CountryCode[], editable: ['ENT05'] as CountryCode[], isAll: false, regionEditable: false }
  const empty = deriveInputs({}, NOV)
  assert.deepEqual(findMissingInputs(manager, empty, { monthlyBudget: 0 }), {
    corps: [{ corp: 'ENT05', budget: true, discount: true, editable: true }],
    regionBudget: false,
    regionEditable: false,
    total: 2,
    editableCount: 2,
  })
  assert.equal(findMissingInputs(manager, inputs, null).total, 0)
  assert.equal(corpList(['ENT05', 'ENT18', 'ENT01', 'ENT07']), 'Entity 5, Entity 17, Entity 1 +1')
})

test('inputs: saving writes this month\'s row to that entity\'s list only', async () => {
  const source = world()
  use(source)
  await loadInputs(['ENT05', 'ENT18'])
  await saveDiscount('ENT18', 1.5)
  await saveBudget('ENT05', 2_500.4)
  assert.deepEqual(source.saved.map((s) => [s.corp, s.row.month]), [['ENT18', NOV], ['ENT05', NOV]])
  assert.equal(source.saved[0].row.discountRate, 1)
  assert.deepEqual({ ...source.saved[1].row, id: undefined }, { month: NOV, monthlyBudget: 2_500, id: undefined }) // 같은 달 행의 다른 필드는 그대로
  const now = deriveInputs(getInputsState().rows, NOV)
  assert.equal(now.discountRate.ENT18, 1)
  assert.equal(now.discountSet.ENT18, true)
  assert.equal(now.discountRate.ENT05, 0.1)
  assert.equal(now.monthlyBudgetCredits.ENT05, 2_500)
  assert.equal(getInputsState().saveError, undefined)
  setSourceForTests(undefined)
})

// ── 계산 ────────────────────────────────────────────────────────────────────
test('inputs: a save reports success; a failed save rolls the value back and leaves an error for the screen', async () => {
  const source = world()
  use({ ...source, saveInput: () => Promise.reject(new Error('403 Forbidden')) })
  await loadInputs(['ENT05'])
  const before = deriveInputs(getInputsState().rows, NOV).discountRate.ENT05
  assert.equal(await saveDiscount('ENT05', 0.3), false)
  assert.equal(getInputsState().saveError, '403 Forbidden')
  assert.equal(deriveInputs(getInputsState().rows, NOV).discountRate.ENT05, before)
  use(source)
  await loadInputs(['ENT05'])
  assert.equal(await saveDiscount('ENT05', 0.3), true)
  assert.equal(getInputsState().saveError, undefined)
  assert.equal(deriveInputs(getInputsState().rows, NOV).discountRate.ENT05, 0.3)
  setSourceForTests(undefined)
})

// ── 계산 ────────────────────────────────────────────────────────────────────
test('unit price per entity and blended across entities', () => {
  assert.ok(near(corpUnit(0.01, { ENT05: 0.1 }, 'ENT05'), 0.009))
  assert.equal(corpUnit(0.01, { ENT05: 0.1 }, 'ENT18'), 0.01)
  assert.ok(near(blendedUnit(0.01, { ENT05: 0.1 }, [['ENT05', 3], ['ENT18', 1]]), 0.00925))
  assert.ok(near(blendedUnit(0.01, { ENT05: 0.1 }, [['ENT05', 0], ['ENT18', 0]]), 0.0095)) // 가중치가 모두 0 → 단순 평균
  assert.equal(blendedUnit(0.01, { ENT05: 0.1 }, []), 0.01)
})

test('PAYGO unit price input is stored as the existing discount rate (1 − unit ÷ list) and reads back unchanged', () => {
  assert.ok(near(discountFromUnitPrice(0.01, 0.0095), 0.05))
  assert.ok(near(unitPrice(0.01, discountFromUnitPrice(0.01, 0.0095)), 0.0095))
  assert.equal(discountFromUnitPrice(0.01, 0.01), 0) // 정가 = 할인 없음
  assert.equal(discountFromUnitPrice(0.01, 0.02), 0) // 정가보다 비싼 단가는 할인 0
  assert.equal(discountFromUnitPrice(0.01, 0), 1)
  assert.equal(discountFromUnitPrice(0, 0.01), 0)
})

test('screens show entities as Entity 1, 2, … (in the configured order); codes and list names stay', () => {
  assert.deepEqual(COUNTRY_CODES.map(entityName), COUNTRY_CODES.map((_, i) => `Entity ${i + 1}`))
  assert.equal(entityName('ENT01'), 'Entity 1')
  assert.equal(entityName('ENT09'), 'Entity 3')
  assert.equal(entityName('ENT18'), 'Entity 17')
  assert.equal(new Set(COUNTRY_CODES.map(entityNumber)).size, COUNTRY_CODES.length)
  assert.equal(COUNTRY_BY_CODE.ENT05.name, 'Entity 5')
  assert.equal(entityList(['ENT05', 'ENT09', 'ENT08'], 2), 'Entity 5, Entity 3 +1')
})

test('tier maths matches the reference screens', () => {
  assert.equal(Math.round(annualCost(4, 1_300_000, 0.01)), 144_000)
  assert.equal(Math.round(annualCost(3, 950_000, 0.01)), 111_900)
  assert.equal(bestTier(0, 0.01).tier, 0)
  assert.equal(bestTier(250_000, 0.01).tier, 3)
  assert.equal(bestTier(18_750_000, 0.01).tier, 8)
  assert.equal(bestTier(25_000_000, 0.01).tier, 9)
  assert.equal(detectTier('CopilotCredit_P3_Tier9', undefined), 9)
  assert.equal(detectTier(undefined, 15_000), 2) // 수량 = CCCU
  assert.equal(detectTier(undefined, 2_250_000), 8)
  assert.equal(detectTier(undefined, 125_000), 0) // 월 크레딧 수는 수량이 아니다
  assert.equal(paceState(1.2, 0.5), 'over')
  assert.equal(paceState(0.7, 0.4), 'ahead')
  assert.equal(paceState(0.4, 0.4), 'on')
})

test('periods: month-to-date, prior period and weekly window', () => {
  const c = { today: '2026-11-11', dataThrough: '2026-11-10', currentMonth: '2026-11' }
  const m = buildPeriods('2026-11', 'monthly', c)
  assert.deepEqual(m.mtd, { start: '2026-11-01', end: '2026-11-10' })
  assert.deepEqual(m.prior, { start: '2026-10-01', end: '2026-10-10' })
  assert.ok(Math.abs(m.elapsedPct - 10 / 30) < 1e-9)
  const w = buildPeriods('2026-11', 'weekly', c)
  assert.deepEqual(w.window, { start: '2026-11-04', end: '2026-11-10' })
  assert.deepEqual(w.prior, { start: '2026-10-28', end: '2026-11-03' })
  const closed = buildPeriods('2026-10', 'monthly', c)
  assert.equal(closed.closed, true)
  assert.deepEqual(closed.prior, { start: '2026-09-01', end: '2026-09-30' })
})

// ── SharePoint 어댑터 ───────────────────────────────────────────────────────
test('SharePoint adapter: status + permissions, Month filter, unreadable lists, skipped rows and upsert', async () => {
  const lists: Record<string, Record<string, unknown>[]> = {
    FinOps_ENT05: [...ENT05_OCT, ...ENT05_NOV].map((r, i) => ({ ID: i + 1, ...usageToFields(r), Modified: r.modified })),
    FinOps_Inputs_ENT05: (INPUTS.ENT05 ?? []).map((r, i) => ({ ID: i + 1, ...inputToFields(r) })),
    FinOps_ENT08: [...ENT05_NOV].map((r, i) => ({ ID: i + 1, ...usageToFields(r), Modified: r.modified })),
  }
  lists.FinOps_ENT05.push({ ID: 99, Title: 'bad', RowKey: '2026-09|u9|none', Month: OCT, DailyCredits: '{"1":5}' })
  // EffectiveBasePermissions.Low (문자열): 7 = 보기 + 행 추가 + 수정, 1 = 보기만,
  // 134287360 = 제한된 액세스 (항목 보기 없음 — 다른 리스트에 리스트별 권한을 받은 사용자, 실측)
  const low: Record<string, string> = { FinOps_ENT05: '1', FinOps_Inputs_ENT05: '7', FinOps_ENT08: '134287360' }
  const flaky = 'FinOps_Inputs_ENT05'
  const calls: { table: string; filter?: string }[] = []
  const statusCalls: Record<string, number> = {}
  const eq = (f: string | undefined, name: string) => f?.match(new RegExp(`${name} eq '([^']*)'`))?.[1]

  const api: SharePointApi = {
    async GetItems(_d, table, filter, _o, top) {
      calls.push({ table, filter })
      const month = eq(filter, 'Month')
      return { success: true, data: { value: (lists[table] ?? []).filter((i) => !month || i.Month === month).slice(0, top) } }
    },
    async PostItem(_d, table, item) {
      const created = { ID: 1000 + (lists[table]?.length ?? 0), ...item }
      lists[table] = [...(lists[table] ?? []), created]
      return { success: true, data: created }
    },
    async PatchItem(_d, table, id, item) {
      lists[table] = lists[table].map((i) => (i.ID === id ? { ...i, ...item } : i))
      return { success: true, data: { ID: id, ...item } }
    },
    async HttpRequest(_d, parameters) {
      const title = parameters.uri.match(/getbytitle\('([^']+)'\)/)?.[1] ?? ''
      assert.match(parameters.uri, /\$select=ItemCount,EffectiveBasePermissions/)
      statusCalls[title] = (statusCalls[title] ?? 0) + 1
      if (title === 'FinOps_ENT07') return { success: false, data: undefined, error: new Error('403 Forbidden') }
      // 커넥터는 멀쩡한 리스트에도 가끔 404 를 준다 — 첫 호출만 404
      if (title === flaky && statusCalls[title] === 1) return { success: false, data: undefined, error: new Error('404 FILE NOT FOUND') }
      if (!(title in lists)) return { success: false, data: undefined, error: new Error('404: List does not exist') }
      const body = { ItemCount: lists[title].length, EffectiveBasePermissions: { High: '0', Low: low[title] } }
      return { success: true, data: title === flaky ? { d: body } : JSON.stringify(body) }
    },
  }
  const waits: number[] = []
  const source = await createSharePointSource('https://example.sharepoint.com/sites/finops', api, async (ms) => {
    waits.push(ms)
  })

  const status = await source.readStatus()
  const by = (t: string) => status.find((s) => s.title === t)
  assert.equal(status.length, ALL_LIST_TITLES.length)
  assert.equal(by(ORG_LIST_TITLE)?.state, 'missing')
  assert.deepEqual(
    { ...by('FinOps_ENT05') },
    { title: 'FinOps_ENT05', items: lists.FinOps_ENT05.length, state: 'ok', canEdit: false },
  )
  assert.equal(by(flaky)?.canEdit, true)
  assert.equal(by(flaky)?.state, 'ok') // 한 번의 404 는 다시 물어서 넘긴다
  assert.equal(by(flaky)?.items, 2)
  assert.equal(statusCalls[flaky], 2)
  assert.equal(by('FinOps_ENT07')?.state, 'denied')
  assert.equal(statusCalls.FinOps_ENT07, 1) // 403 은 다시 묻지 않는다
  assert.equal(by('FinOps_ENT04')?.state, 'missing') // 정말 없는 리스트는 세 번 물어도 404
  assert.equal(statusCalls.FinOps_ENT04, 3)
  assert.ok(waits.length > 0)
  assert.equal(by('FinOps_ENT08')?.state, 'denied') // 리스트 정보는 열려도 항목 보기 권한이 없으면 읽을 수 없는 리스트
  assert.deepEqual(resolveViewer({ mail: '', name: 'Me' }, status).countries, ['ENT05'])
  assert.deepEqual(resolveViewer({ mail: '', name: 'Me' }, status).editable, ['ENT05'])

  const oct = await source.readUsage('ENT05', OCT)
  assert.deepEqual(calls.at(-1), { table: 'FinOps_ENT05', filter: "Month eq '2026-10'" })
  assert.equal(oct.length, 2)
  assert.deepEqual(oct.find((r) => r.userId === 'u1')?.dailyCredits, { 1: 40_000, 15: 65_000 })
  assert.ok(source.diagnostics().some((d) => d.includes('FinOps_ENT05') && d.includes('skipped')))

  const before = calls.length
  assert.deepEqual(await source.readUsage('ENT04', OCT), []) // 읽지 못한 리스트는 다시 부르지 않는다
  assert.deepEqual(await source.readInputs('ENT07'), [])
  assert.deepEqual(await source.readRegion(NOV), []) // FinOps_AllOrg 없음 → 부르지 않는다
  assert.deepEqual(await source.readRegionInputs(), [])
  assert.equal(calls.length, before)

  const patched = await source.saveInput('ENT05', { month: NOV, monthlyBudget: 3_000 }) // id 없음 → Month 로 찾아서 PATCH
  assert.equal(patched.id, 2)
  assert.equal(lists.FinOps_Inputs_ENT05[1].MonthlyBudget, 3_000)
  const created = await source.saveInput('ENT05', { month: '2026-12', monthlyBudget: 1 }) // 새 달 → POST
  assert.ok((created.id ?? 0) >= 1000)
  assert.equal(lists.FinOps_Inputs_ENT05.length, 3)
})

test('SharePoint adapter: two quick saves to the same new month make one row, not a Month duplicate; a row another user created first is updated', async () => {
  const rows: Record<string, unknown>[] = []
  let posts = 0
  const tick = () => new Promise((r) => setTimeout(r, 5))
  const api = {
    async GetItems(_d: string, _t: string, filter?: string) {
      await tick()
      const month = filter?.match(/Month eq '([^']*)'/)?.[1]
      return { success: true, data: { value: rows.filter((i) => i.Month === month) } }
    },
    async PostItem(_d: string, _t: string, item: Record<string, unknown>) {
      posts++
      await tick()
      if (rows.some((i) => i.Month === item.Month)) return { success: false, data: undefined, error: new Error('400: The list item could not be added or updated because duplicate values were found in the following field(s) in the list: [Month].') }
      const created = { ID: rows.length + 1, ...item }
      rows.push(created)
      return { success: true, data: created }
    },
    async PatchItem(_d: string, _t: string, id: number, item: Record<string, unknown>) {
      await tick()
      const i = rows.findIndex((r) => r.ID === id)
      rows[i] = { ...rows[i], ...item }
      return { success: true, data: rows[i] }
    },
  } as unknown as SharePointApi
  const source = await createSharePointSource('https://example.sharepoint.com/sites/finops', api, async () => {})
  const [a, b] = await Promise.all([
    source.saveInput('ENT05', { month: '2026-12', monthlyBudget: 100 }),
    source.saveInput('ENT05', { month: '2026-12', monthlyBudget: 100, discountRate: 0.1 }),
  ])
  assert.equal(rows.length, 1)
  assert.equal(a.id, b.id)
  assert.equal(rows[0].DiscountRate, 0.1)
  // 다른 사용자가 찾은 뒤 · 만들기 전에 먼저 만든 행 → 중복 오류 대신 그 행을 고친다
  const late = { ...api, async GetItems(...args: Parameters<SharePointApi['GetItems']>) {
    const res = await api.GetItems(...args)
    if (posts === 1) rows.push({ ID: 50, Title: '2027-01', Month: '2027-01' })
    return res
  } } as SharePointApi
  const other = await createSharePointSource('https://example.sharepoint.com/sites/finops', late, async () => {})
  const saved = await other.saveInput('ENT05', { month: '2027-01', monthlyBudget: 7 })
  assert.equal(saved.id, 50)
  assert.equal(rows.find((r) => r.ID === 50)?.MonthlyBudget, 7)
})

test('SharePoint adapter: organization name comes from the tenant directory; a failed or empty answer gives no name (never a made-up one)', async () => {
  const sourceFor = (answer: () => Promise<unknown>) =>
    createSharePointSource('https://example.sharepoint.com/sites/finops', {
      async HttpRequest(_d: string, parameters: { uri: string }) {
        assert.equal(parameters.uri, '_api/SP.Directory.DirectorySession/Tenant')
        return answer()
      },
    } as unknown as SharePointApi)
  const ok = (data: unknown) => async () => ({ success: true, data })
  assert.equal(await (await sourceFor(ok({ displayName: ' Contoso ', id: 'x' }))).readOrganization(), 'Contoso')
  assert.equal(await (await sourceFor(ok(JSON.stringify({ displayName: 'Contoso' })))).readOrganization(), 'Contoso')
  assert.equal(organizationName({ d: { displayName: 'Fabrikam' } }), 'Fabrikam')
  assert.equal(await (await sourceFor(ok({ displayName: '  ' }))).readOrganization(), undefined)
  assert.equal(await (await sourceFor(ok(null))).readOrganization(), undefined)
  assert.equal(await (await sourceFor(async () => ({ success: false, data: undefined, error: new Error('403 Forbidden') }))).readOrganization(), undefined)
  assert.equal(await (await sourceFor(() => Promise.reject(new Error('connector down')))).readOrganization(), undefined)
})

test('SharePoint adapter: list status carries the last-change time (user-modified first, else any modification, never a bad date)', async () => {
  const bodies: Record<string, Record<string, unknown>> = {
    FinOps_ENT05: { ItemCount: 3, LastItemUserModifiedDate: '2026-11-18T09:02:11Z', LastItemModifiedDate: '2026-11-18T09:05:00Z' },
    FinOps_ENT18: { ItemCount: 2, LastItemModifiedDate: '2026-11-17T01:00:00Z' },
    FinOps_ENT04: { ItemCount: 1, LastItemUserModifiedDate: 'not a date' },
  }
  const api = {
    async HttpRequest(_d: string, parameters: { uri: string }) {
      assert.match(parameters.uri, /\$select=ItemCount,EffectiveBasePermissions,LastItemUserModifiedDate,LastItemModifiedDate/)
      const body = bodies[parameters.uri.match(/getbytitle\('([^']+)'\)/)?.[1] ?? '']
      return body ? { success: true, data: body } : { success: false, data: undefined, error: new Error('404: List does not exist') }
    },
  } as unknown as SharePointApi
  const source = await createSharePointSource('https://example.sharepoint.com/sites/finops', api, async () => {})
  const status = await source.readStatus()
  const by = (t: string) => status.find((s) => s.title === t)
  assert.equal(by('FinOps_ENT05')?.lastModified, '2026-11-18T09:02:11.000Z')
  assert.equal(by('FinOps_ENT18')?.lastModified, '2026-11-17T01:00:00.000Z')
  assert.equal(by('FinOps_ENT04')?.lastModified, undefined)
})

test('readEntities keeps domains and subscriptions when the entity table lacks a column (SharePoint rejects $select of a missing field)', async () => {
  const rows = [{ Id: 1, Title: 'ENT05', EmailDomains: 'contoso.com', SubscriptionIds: '11111111-1111-4111-8111-111111111111' }]
  const api = {
    async HttpRequest(_d: string, parameters: { uri: string }) {
      if (/\$select=[^&]*EntityName/.test(parameters.uri)) return { success: false, data: undefined, error: new Error("400: The field or property 'EntityName' does not exist") }
      if (parameters.uri.includes(`getbytitle('${ENTITIES_LIST_TITLE}')/items`)) return { success: true, data: { value: rows } }
      return { success: false, data: undefined, error: new Error('404') }
    },
  } as unknown as SharePointApi
  try {
    const source = await createSharePointSource('https://example.sharepoint.com/sites/finops', api, async () => {})
    const { entities, source: from } = await source.readEntities!()
    assert.equal(from, 'table')
    assert.deepEqual(entities.map((e) => [e.code, e.domains, e.subscriptionIds]), [['ENT05', ['contoso.com'], ['11111111-1111-4111-8111-111111111111']]])
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

// ── 도메인 계산: 리스트 행만 읽는다 ─────────────────────────────────────────
test('screen block numbers run 1, 2, 3 … with no gaps or repeats on every tab, for the central team and for everyone else', () => {
  for (const tab of Object.keys(API_MAP) as MapTab[]) {
    for (const isHq of [true, false]) {
      const keys = visibleBlocks(tab, isHq).map((b) => b.key)
      assert.equal(new Set(keys).size, keys.length, `${tab}: block keys are unique`)
      const numbers = blockNumbers(tab, isHq)
      const numbered = visibleBlocks(tab, isHq).filter((b) => !b.unnumbered)
      assert.deepEqual(
        numbered.map((b) => numbers[b.key]),
        numbered.map((_, i) => i + 1),
        `${tab} (${isHq ? 'central team' : 'not central team'})`,
      )
    }
  }
  // 화면에 보이는 순서 그대로 (카드 4장 → 패널 2개). 예산 소진(burn) 패널은 숨겨서 번호를 차지하지 않는다
  assert.deepEqual(blockNumbers('consumption', false), { credits: 1, cost: 2, p3: 3, users: 4, chart: 5, departments: 6, topUsers: 7, details: 8 })
  assert.deepEqual(blockNumbers('chargeback', false), { total: 1, p3: 2, payg: 3, unused: 4, entities: 5, history: 6 })
  // Budgets: 전사 패널은 본사에게만 보이고, 그때만 번호를 차지한다. 법인 합계(옛 3번)는 없앴고 시뮬레이터가 그 다음 번호
  assert.deepEqual(blockNumbers('budgets', true), { viewing: 1, allOrg: 2, plans: 3 })
  assert.deepEqual(blockNumbers('budgets', false), { viewing: 1, plans: 2 })
})

test('simulator: PAYG vs P3 Tier + overflow, switch point and Low / Expected / Peak match the sample (100k credits / mo at $0.01)', () => {
  const s = simulate({ expected: 100_000, tier: 1, unit: 0.01 })
  assert.equal(s.p3Tier, 1)
  assert.ok(near(s.payg, 12_000) && near(s.p3, 11_850) && near(s.saving, 150))
  assert.ok(near(s.prepaidYr, 300_000) && near(s.overflowYr, 900_000))
  assert.equal(s.switchAt?.tier, 2)
  assert.ok(near(s.switchAt?.credits ?? 0, 118_750))
  const [low, exp, peak] = s.scenarios
  assert.ok(near(low.credits, 70_000) && near(low.payg, 8_400) && near(low.tierAnnual, 8_250) && low.best.tier === 1)
  assert.ok(near(exp.tierAnnual, 11_850) && exp.best.tier === 1)
  assert.ok(near(peak.payg, 18_000) && near(peak.tierAnnual, 17_850) && peak.best.tier === 2 && near(peak.best.annual, 17_100))
  // No P3: P3 카드는 가장 싼 Tier, 전환점은 Tier 1 (월 $237.50 ÷ $0.01)
  const none = simulate({ expected: 100_000, tier: 0, unit: 0.01 })
  assert.equal(none.p3Tier, 1)
  assert.ok(near(none.switchAt?.credits ?? 0, 23_750))
  // 다음 Tier 가 어느 사용량에서도 싸지지 않으면(단가가 매우 낮음) · Tier 9 이면 전환점 없음
  assert.equal(switchPoint(1, 0.001), null)
  assert.equal(switchPoint(9, 0.01), null)
  assert.equal(budgetMatches(1_200_000, 100_000), true)
  assert.equal(budgetMatches(1_300_000, 100_000), false)
  assert.equal(budgetMatches(0, 100_000), false)
})

test('simulator basis notes: the 3-month-average half and the budget half each say what they used, per year with the month as a small aid', () => {
  // 위쪽 반: 3개월 평균 (사용자가 본 경우: 월 2,395 → 연 28,745)
  assert.equal(recommendationBasisNote({ avg: 2_395.4, months: 3 }), 'Recommendation is based on the 3-month average usage (28,745 credits / yr · ≈ 2,395 / mo).')
  assert.equal(recommendationBasisNote({ avg: 100_000, months: 2 }), 'Recommendation is based on the 3-month average usage (1,200,000 credits / yr · ≈ 100,000 / mo).')
  // 완료된 달이 없으면 이번 달 속도 (months = 0)
  assert.equal(recommendationBasisNote({ avg: 1_437, months: 0 }), 'Recommendation is based on this month’s pace (17,244 credits / yr · ≈ 1,437 / mo).')
  // 사용 기록이 없으면 위쪽 반에는 기준이 없다 (예산 기준 반쪽만 남는다)
  assert.equal(recommendationBasisNote({ avg: 0, months: 0 }), null)
  // 아래쪽 반: 입력한 연 예산 (월 사용량 = 예산 ÷ 12)
  assert.equal(budgetBasisNote(3_600_000), 'Recommendation is based on the yearly budget (3,600,000 credits / yr · ≈ 300,000 / mo).')
  assert.equal(budgetBasisNote(0), null)
  assert.equal(yearlyText(3_006), '36,072 credits / yr · ≈ 3,006 / mo')
  // 연 비용은 월 3개월 평균 × 12 에서 한 번만 계산한다 (라이브 HM33: 월 3,006 → 연 36,072 credits → PAYG $360.72 / yr, × 12 를 두 번 하지 않는다)
  const hm33 = simulate({ expected: 3_006, tier: 0, unit: 0.01 })
  assert.equal(Math.round(hm33.payg * 100) / 100, 360.72)
  assert.deepEqual(hm33.scenarios.map((s) => Math.round(s.payg * 100) / 100), [252.5, 360.72, 541.08])
})

test('simulator by budget: the same simulate() with the yearly budget ÷ 12 as expected usage can recommend differently from the 3-month average', () => {
  // 사용자가 본 경우: 3개월 평균 월 2,395 → PAYG, 예산 3,600,000 credits / yr (월 300,000) → P3
  const byAvg = simulate({ expected: 2_395, tier: 0, unit: 0.01 })
  const byBudget = simulate({ expected: 3_600_000 / 12, tier: 0, unit: 0.01 })
  assert.equal(byAvg.recommended.tier, 0)
  assert.equal(recommendedCard(byAvg), 'payg')
  assert.ok(byBudget.recommended.tier > 0)
  assert.equal(recommendedCard(byBudget), 'p3')
  assert.ok(near(byBudget.payg, 36_000)) // 12 × 300,000 × $0.01 — USD 로 입력한 예산($36,000)과 같다
  // 예산을 USD 로 입력하면 ÷ 단가 = 크레딧 (화면 기본 단위는 USD): $100,000 / yr ÷ $0.01 = 10,000,000 credits / yr
  assert.equal(Math.round(100_000 / 0.01), 10_000_000)
  // 시나리오 한 줄(Expected)의 월 크레딧 × 12 = 연 예산
  assert.ok(near(byBudget.scenarios[1].credits * 12, 3_600_000))
})

test('simulator banner: same format whichever side wins (✓ + yearly saving), P3 or pay as you go; under $1 = same cost', () => {
  assert.equal(comparisonBanner(simulate({ expected: 100_000, tier: 1, unit: 0.01 })), 'Save $150 / yr with P3 Tier 1') // P3 가 이김
  // PAYG 가 이김 (사용자가 본 경우: 3개월 평균 월 3,006 → PAYG $361 vs P3 Tier 1 $2,850)
  assert.equal(comparisonBanner(simulate({ expected: 3_006, tier: 1, unit: 0.01 })), 'Pay as you go saves $2,489 / yr vs P3 Tier 1')
  assert.equal(comparisonBanner({ saving: 0.4, p3Tier: 2 }), 'Pay as you go and P3 Tier 2 cost the same')
  assert.equal(comparisonBanner({ saving: -0.4, p3Tier: 2 }), 'Pay as you go and P3 Tier 2 cost the same')
})

test('simulator RECOMMENDED: one choice only — the card badge follows the tier-table badge (overall cheapest at expected usage)', () => {
  // 고른 Tier 가 최저가 아니면(Tier 4 vs 최저 Tier 1) 어느 카드에도 없다
  const t4 = simulate({ expected: 50_000, tier: 4, unit: 0.01 })
  assert.equal(t4.recommended.tier, 1)
  assert.equal(recommendedCard(t4), null)
  // 고른 Tier = 최저 → P3 카드 (샘플: 100k / mo, Tier 1)
  assert.equal(recommendedCard(simulate({ expected: 50_000, tier: 1, unit: 0.01 })), 'p3')
  assert.equal(recommendedCard(simulate({ expected: 100_000, tier: 1, unit: 0.01 })), 'p3')
  // No P3 를 고르면 P3 카드가 최저 Tier 를 보여 주므로 그 카드
  assert.equal(recommendedCard(simulate({ expected: 50_000, tier: 0, unit: 0.01 })), 'p3')
  // PAYG 가 최저 → PAYG 카드 · Tier 표는 "No P3" 줄 (recommended.tier 0)
  const payg = simulate({ expected: 10_000, tier: 2, unit: 0.01 })
  assert.equal(payg.recommended.tier, 0)
  assert.equal(recommendedCard(payg), 'payg')
})

test('date range: periods cover the From / To days, prior = same number of days before, months are prorated by days', () => {
  const p = rangePeriods({ start: '2026-10-15', end: '2026-11-03' })
  assert.equal(p.custom, true)
  assert.equal(p.month, NOV)
  assert.deepEqual(p.mtd, { start: '2026-10-15', end: '2026-11-03' })
  assert.deepEqual(p.prior, { start: '2026-09-25', end: '2026-10-14' })
  assert.equal(p.days, 20)
  assert.ok(near(monthShareOf(p.mtd, OCT), 17 / 31) && near(monthShareOf(p.mtd, NOV), 3 / 30) && monthShareOf(p.mtd, '2026-09') === 0)
})

test('consumption with a From / To range: credits, prior, prorated budget and no actual Azure cost for part months', async () => {
  use(world())
  const c = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits, range: { start: '2026-10-15', end: '2026-11-03' } })
  assert.equal(c.credits, 65_600) // 10/15 65,000 + 11/1–3 600
  assert.equal(c.priorCredits, 70_000) // 9/25 – 10/14: 10/1 40,000 + 10/3 30,000
  assert.ok(near(c.budget, 2_000 * (17 / 31 + 3 / 30)))
  assert.equal(c.actualCost, null)
  assert.ok(near(c.userRows.reduce((s, u) => s + u.credits, 0), 65_600))
  // 꼭 한 달(마감)이면 실제 Azure 금액을 그대로 보여 준다
  const oct = await buildConsumption({ month: OCT, grain: 'monthly', countries: ['ENT05'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits, range: { start: '2026-10-01', end: '2026-10-31' } })
  assert.equal(oct.credits, 135_000)
  assert.ok(near(oct.actualCost ?? 0, 1_275))
})

test('calendar popover: English month title, Sunday-first weeks, typed dates must be real days, Today picks the latest selectable day (yesterday)', () => {
  assert.equal(calendarTitle('2026-11'), 'November 2026')
  const nov = calendarWeeks('2026-11') // 2026-11-01 is a Sunday
  assert.deepEqual(nov[0].slice(0, 2), ['2026-11-01', '2026-11-02'])
  assert.deepEqual(nov[nov.length - 1].filter(Boolean), ['2026-11-29', '2026-11-30'])
  assert.ok(nov.every((w) => w.length === 7))
  assert.equal(nov.flat().filter(Boolean).length, 30)
  const feb = calendarWeeks('2026-02') // starts on a Sunday and has 28 days → exactly 4 weeks
  assert.equal(feb.length, 4)
  assert.deepEqual(calendarWeeks('2026-10')[0], [null, null, null, null, '2026-10-01', '2026-10-02', '2026-10-03']) // 2026-10-01 is a Thursday
  assert.equal(isIsoDate('2026-11-12'), true)
  for (const bad of ['2026-02-30', '2026-13-01', '2026-1-1', '11/12/2026', '', '2026-11-12x']) assert.equal(isIsoDate(bad), false, bad)
  // 오늘(11-23)은 고를 수 있는 마지막 날(어제 11-22)보다 뒤라서 Today = 11-22. 범위 안이면 오늘 그대로, 범위 앞이면 첫날
  assert.equal(todayPick('2026-11-23', '2026-06-01', '2026-11-22'), '2026-11-22')
  assert.equal(todayPick('2026-11-23', '2026-06-01', '2026-11-30'), '2026-11-23')
  assert.equal(todayPick('2026-05-01', '2026-06-01', '2026-11-22'), '2026-06-01')
  assert.equal(todayPick('2026-12-01', '2026-06-01', '2026-11-30'), '2026-11-30') // 달 첫날이면 어제는 지난 달 → 그 달로 이동
})

test('top departments: grouped by department (no department = its own bar), only the top N by credits, share stays against all departments', () => {
  const rows = [
    { department: 'Sales', credits: 50, name: 'B' },
    { department: 'Sales', credits: 30, name: 'A' },
    { department: null, credits: 20, name: 'C' },
    { department: 'R&D', credits: 0, name: 'D' },
    { department: 'Finance', credits: 10, name: 'E' },
    { department: 'Legal', credits: 10, name: 'F' },
  ]
  assert.deepEqual(
    departmentTotals(rows).map((r) => [r.department, r.credits, r.users]),
    [['Sales', 80, 2], [null, 20, 1], ['Finance', 10, 1], ['Legal', 10, 1]], // 10개 미만이면 있는 만큼
  )
  assert.equal(departmentCount(rows), 4)
  // 상위 N 개만 — 나머지를 "Other" 로 합치지 않는다. 비율은 합친 전체(120) 대비
  const top2 = departmentTotals(rows, 2)
  assert.deepEqual(top2.map((r) => [r.department, r.credits]), [['Sales', 80], [null, 20]])
  assert.ok(near(top2[0].share, 80 / 120) && near(top2[1].share, 20 / 120))
  // 12개 부서 → 크레딧 큰 순 10개
  const many = Array.from({ length: 12 }, (_, i) => ({ department: `D${i + 1}`, credits: (i + 1) * 10, name: `U${i}` }))
  const top10 = departmentTotals(many)
  assert.deepEqual(top10.map((r) => r.department), ['D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3'])
  assert.equal(departmentCount(many), 12)
  assert.deepEqual(topUsers(rows, 3).map((r) => r.name), ['B', 'A', 'C'])
  assert.deepEqual(topUsers(rows).map((r) => r.name), ['B', 'A', 'C', 'E', 'F']) // 0 크레딧은 빠지고, 같으면 이름 순
})

test('last data update: newest change among the readable data lists only (not inputs, not unreadable or empty lists)', () => {
  const list = (title: string, items: number | null, lastModified?: string, state: ListStatus['state'] = 'ok'): ListStatus => ({ title, items, state, ...(lastModified ? { lastModified } : {}) })
  const status = [
    list('FinOps_ENT05', 10, '2026-11-17T22:00:00.000Z'),
    list('FinOps_ENT18', 5, '2026-11-18T09:02:00.000Z'),
    list('FinOps_ENT04', 0, '2026-11-18T11:00:00.000Z'), // 비어 있음 — 만든 시각일 뿐
    list('FinOps_ENT07', null, undefined, 'denied'),
    list('FinOps_Inputs_ENT05', 2, '2026-11-18T10:00:00.000Z'), // 사용자가 고친 예산 — 수집 시각이 아니다
    list('FinOps_AllOrg', 3, '2026-11-18T08:00:00.000Z'),
  ]
  assert.deepEqual(latestDataUpdate(status, ['ENT05', 'ENT18', 'ENT04', 'ENT07'], false), { at: '2026-11-18T09:02:00.000Z', title: 'FinOps_ENT18' })
  assert.deepEqual(latestDataUpdate(status, ['ENT05'], false), { at: '2026-11-17T22:00:00.000Z', title: 'FinOps_ENT05' })
  assert.deepEqual(latestDataUpdate(status, ['ENT05'], true), { at: '2026-11-18T08:00:00.000Z', title: 'FinOps_AllOrg' }) // 본사: FinOps_AllOrg 포함
  assert.equal(latestDataUpdate(status, ['ENT04', 'ENT07'], false), undefined) // 읽을 수 있는 데이터가 없으면 값 없음 (가짜 시각을 만들지 않는다)
  assert.equal(latestDataUpdate([list('FinOps_ENT05', 4)], ['ENT05'], false), undefined) // 시각을 못 읽은 리스트
})

test('last data update is shown in the viewer’s own time zone, with the zone named', () => {
  const now = new Date('2026-11-18T12:00:00Z')
  assert.equal(formatUpdatedAt('2026-11-18T09:02:00Z', { timeZone: 'Asia/Tokyo', now }), 'Nov 18, 18:02 GMT+9')
  assert.equal(formatUpdatedAt('2026-11-18T09:02:00Z', { timeZone: 'UTC', now }), 'Nov 18, 09:02 UTC')
  assert.equal(formatUpdatedAt('2025-12-31T23:30:00Z', { timeZone: 'Asia/Tokyo', now }), 'Jan 1, 08:30 GMT+9') // 연도는 사용자 시간대 기준 (도쿄에서는 이미 2026년)
  assert.equal(formatUpdatedAt('2025-06-01T00:00:00Z', { timeZone: 'UTC', now }), 'Jun 1, 2025, 00:00 UTC') // 올해가 아니면 연도를 붙인다
  assert.equal(formatUpdatedAt('not a date'), '')
})
test('monthly values repeat on every row: never summed, read from the latest-Modified row', async () => {
  use(world())
  assert.deepEqual(await getMonthCost('ENT05', OCT), { p3Covered: 1_175, p3Unused: 0, payg: 100 })
  assert.equal(await getMonthCost('ENT18', NOV), undefined)
  assert.deepEqual(await getSubscriptions(), { ENT05: { subscriptionName: 'sub-ent05-cowork' }, ENT18: { subscriptionName: 'sub-ent18-cowork' } })
  assert.deepEqual(await getPriceInfo(), { listPrice: 0.01, source: 'list' })

  const p3 = await getP3Purchases()
  assert.equal(p3.byCountry.ENT05?.tier, 2)
  assert.equal(p3.byCountry.ENT05?.creditsPerMonth, 125_000)
  assert.deepEqual(p3.byCountry.ENT05?.utilization, [{ month: OCT, pct: 100 }])
  assert.equal(p3.byCountry.ENT18, undefined) // 만료된 P3

  const policies = await getPolicies(NOV)
  assert.equal(policies.length, 3)
  const p1 = policies.find((p) => p.id === 'p1')
  assert.equal(p1?.status, 'Suspended')
  assert.equal(p1?.periodLimit, 2_000)
  assert.equal(p1?.country, 'ENT05')
  assert.deepEqual(p1?.creditsByCountry, { ENT05: 310 })
  assert.equal(policies.find((p) => p.id === 'p3')?.name, 'ENT05-IDLE')
})

test('consumption: totals reconcile with DailyCredits, per-entity discount, scope filter', async () => {
  use(world())
  const c = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.equal(c.credits, 1_060) // ENT05 660 (11일 값 제외) + ENT18 400
  assert.equal(c.activeUsers, 4)
  assert.ok(near(c.estCost, 660 * 0.009 + 400 * 0.01))
  assert.ok(near(c.unit, c.estCost / c.credits))
  assert.equal(c.unitMixed, true) // 법인마다 단가가 달라 카드 수식은 평균 단가로 표시된다
  assert.equal(c.priorCredits, 70_000)
  assert.equal(c.budget, 2_500)
  assert.equal(c.budgetUsed, 1_060)
  assert.equal(c.actualCost, null)
  assert.equal(c.split, null) // 11월 비용 값 없음
  assert.ok(c.notices.some((n) => n.text.includes('No Azure cost data yet') && n.text.includes('Entity 17')))
  assert.equal(c.chart.length, 6)

  const anna = c.userRows.find((u) => u.id === 'u1')
  assert.equal(anna?.credits, 350) // 정책별 두 행을 합친다
  assert.equal(anna?.mail, '')
  assert.ok(near(anna?.estCost ?? 0, 350 * 0.009))
  assert.deepEqual(c.userRows.map((u) => u.id), ['u3', 'u1', 'u2', 'u4'])

  assert.deepEqual(c.policies.map((p) => [p.id, p.credits]), [['p1', 310], ['p2', 50], ['p3', 0]])
  assert.ok(near(c.policies[0].limitUsedPct ?? 0, 310 / 2_000))
  assert.equal(c.countryRows.find((r) => r.country === 'ENT05')?.subscription, 'sub-ent05-cowork')

  // 예산이 없는 법인은 예산 사용률 · 속도 계산에서 빠진다 (0 크레딧 예산 대비 ∞% 가 아니라 "—")
  const partial = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate, budgets: { ...inputs.monthlyBudgetCredits, ENT18: 0 } })
  assert.equal(partial.budget, 2_000)
  assert.equal(partial.budgetUsed, 660)
  assert.ok(near(partial.budgetPct ?? 0, 660 / 2_000))
  assert.deepEqual(partial.unbudgeted, ['ENT18'])
  assert.equal(partial.burn.find((b) => b.country === 'ENT18')?.pct, null)
  const none = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate, budgets: { ...inputs.monthlyBudgetCredits, ENT05: 0, ENT18: 0 } })
  assert.equal(none.budgetPct, null)
  assert.equal(none.pace, null)

  const uk = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT18'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.deepEqual(uk.userRows.map((u) => u.id), ['u3'])
  assert.deepEqual(uk.policies, [])
  assert.equal(uk.credits, 400)
  assert.equal(uk.budget, 500)

  const weekly = await buildConsumption({ month: NOV, grain: 'weekly', countries: ['ENT05'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.equal(weekly.chart.length, 8)

  const closed = await buildConsumption({ month: OCT, grain: 'monthly', countries: ['ENT05'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.equal(closed.credits, 135_000)
  assert.ok(near(closed.actualCost ?? 0, 1_275))
  assert.ok(near(closed.split?.p3Pct ?? 0, 125_000 / 135_000))
})

test('Consumption cards follow the selected month whatever the chart shows; P3 card = P3 credits used of the monthly P3 credits; monthly chart splits P3 / PAYG without inventing a split', async () => {
  use(world())
  const build = (month: string, grain: 'monthly' | 'weekly', countries: CountryCode[]) =>
    buildConsumption({ month, grain, countries, discountRate: {}, budgets: inputs.monthlyBudgetCredits })

  // 마감 월(ENT05 10월: P3 Tier 2 = 월 125,000 크레딧, P3 충당 125,000 + PAYG 10,000)
  const oct = await build(OCT, 'monthly', ['ENT05'])
  assert.equal(oct.p3.kind, 'ok')
  assert.ok(near(oct.p3.usedCredits, 125_000, 1e-3) && near(oct.p3.totalCredits, 125_000, 1e-3) && near(oct.p3.pct ?? -1, 1, 1e-6))
  const octBar = oct.chart.find((b) => b.key === OCT)
  assert.ok(octBar?.split && near(octBar.split.p3, 125_000, 1e-3) && near(octBar.split.payg, 10_000, 1e-3) && near(octBar.split.unsplit, 0, 1e-3))
  assert.ok(near(octBar.split.p3 + octBar.split.payg + octBar.split.other + octBar.split.unsplit, octBar.total, 1e-3)) // 막대 높이 = 그 달 사용량

  // 비용 값이 없는 달: P3 는 있지만 충당 크레딧을 모른다 → "—", 막대는 가짜로 나누지 않고 전부 "아직 못 나눔"
  const nov = await build(NOV, 'monthly', ['ENT05'])
  assert.deepEqual({ kind: nov.p3.kind, excluded: nov.p3.excluded }, { kind: 'no-cost', excluded: ['ENT05'] })
  const novBar = nov.chart.find((b) => b.key === NOV)
  assert.deepEqual(novBar?.split, { p3: 0, payg: 0, other: 0, unsplit: novBar?.total })
  // 만료된 P3 · P3 없는 법인은 "P3 없음"
  assert.equal((await build(NOV, 'monthly', ['ENT18'])).p3.kind, 'none')

  // 카드는 월 기준 그대로, 주별은 그래프만 바꾼다. 주별 막대도 같은 P3 / PAYG 범례로 나누지만 비용이 월 값뿐이라 "추정"(월 비율로 안분)이다
  const weekly = await build(NOV, 'weekly', ['ENT05'])
  assert.equal(weekly.credits, nov.credits)
  assert.equal(weekly.activeUsers, nov.activeUsers)
  assert.equal(weekly.chart.length, 8)
  assert.ok(weekly.chart.every((b) => b.split !== undefined && b.estimated === true))
  assert.ok(nov.chart.every((b) => b.split !== undefined && b.estimated === undefined))
  const sumOf = (s: { p3: number; payg: number; other: number; unsplit: number }) => s.p3 + s.payg + s.other + s.unsplit
  assert.ok(weekly.chart.every((b) => b.split && near(sumOf(b.split), b.total, 1e-6))) // 막대 높이 = 그 주 사용량
  // 10월(마감: P3 125,000 + PAYG 10,000 = 135,000): 10월 안의 주는 월 비율대로, 두 달에 걸친 주는 달별로 — 주를 다 합치면 월별 분해와 같다
  const sumBy = (k: 'p3' | 'payg') => weekly.chart.reduce((s, b) => s + (b.split?.[k] ?? 0), 0)
  assert.ok(near(sumBy('p3'), 125_000, 1e-3) && near(sumBy('payg'), 10_000, 1e-3), `${sumBy('p3')} ${sumBy('payg')}`)
  const inOct = weekly.chart.find((b) => b.key === '2026-10-14')
  assert.ok(inOct?.split && inOct.total > 0 && near(inOct.split.p3 / inOct.total, 125_000 / 135_000, 1e-9) && near(inOct.split.payg / inOct.total, 10_000 / 135_000, 1e-9))
  // 비용 값이 없는 달(11월)의 주는 가짜로 나누지 않고 전부 "아직 못 나눔"
  const novWeek = weekly.chart[weekly.chart.length - 1]
  assert.ok(novWeek.split && novWeek.split.p3 === 0 && novWeek.split.payg === 0 && near(novWeek.split.unsplit, novWeek.total, 1e-6))
  assert.ok(nov.chart.every((b) => b.split !== undefined))
})

test('usage details filters: each filter narrows the rows of every view; a choice that is gone falls back to "all"', () => {
  const policies = [
    { id: 'p1', name: 'P1', corps: ['ENT05'] },
    { id: 'p2', name: 'P2', corps: ['ENT05', 'ENT18'] },
    { id: 'p3', name: 'P3', corps: ['ENT18'] },
  ] as unknown as PolicyRow[]
  const users = [
    { id: 'u1', country: 'ENT05', policyIds: ['p1', 'p2'] },
    { id: 'u2', country: 'ENT18', policyIds: ['p2'] },
    { id: 'u3', country: 'ENT18', policyIds: ['p3'] },
  ] as unknown as UserRow[]
  const countries = [
    { country: 'ENT05', subscription: 'sub-ent05' },
    { country: 'ENT18', subscription: 'sub-uk' },
  ] as unknown as CountryRow[]
  const data = { policies, users, subscriptionOf: (c: CountryCode) => (c === 'ENT05' ? 'sub-ent05' : c === 'ENT18' ? 'sub-uk' : '—') }
  const f = (o: Partial<UsageFilters>): UsageFilters => ({ ...NO_FILTERS, ...o })
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id)
  const corps = (rows: CountryRow[]) => rows.map((r) => r.country)

  assert.deepEqual(ids(filterPolicies(policies, NO_FILTERS, data)), ['p1', 'p2', 'p3'])
  assert.deepEqual(ids(filterPolicies(policies, f({ country: 'ENT18' }), data)), ['p2', 'p3'])
  assert.deepEqual(ids(filterPolicies(policies, f({ subscription: 'sub-ent05' }), data)), ['p1', 'p2'])
  assert.deepEqual(ids(filterPolicies(policies, f({ user: 'u2' }), data)), ['p2']) // 그 사용자가 쓴 정책
  assert.deepEqual(ids(filterPolicies(policies, f({ user: 'u1', country: 'ENT18' }), data)), ['p2'])

  assert.deepEqual(ids(filterUsers(users, f({ policy: 'p2' }), data)), ['u1', 'u2'])
  assert.deepEqual(ids(filterUsers(users, f({ policy: 'p2', country: 'ENT18' }), data)), ['u2'])
  assert.deepEqual(ids(filterUsers(users, f({ subscription: 'sub-uk' }), data)), ['u2', 'u3'])
  assert.deepEqual(ids(filterUsers(users, f({ user: 'u3' }), data)), ['u3'])

  assert.deepEqual(corps(filterCountries(countries, f({ policy: 'p2' }), data)), ['ENT05', 'ENT18'])
  assert.deepEqual(corps(filterCountries(countries, f({ policy: 'p1' }), data)), ['ENT05'])
  assert.deepEqual(corps(filterCountries(countries, f({ user: 'u3' }), data)), ['ENT18'])
  assert.deepEqual(corps(filterCountries(countries, f({ subscription: 'sub-ent05' }), data)), ['ENT05'])

  assert.equal(validFilter('HMX', ['ENT05', 'ENT18']), ALL)
  assert.equal(validFilter('ENT05', ['ENT05', 'ENT18']), 'ENT05')
  assert.equal(hasFilters(NO_FILTERS), false)
  assert.equal(hasFilters(f({ user: 'u1' })), true)
})

test('usage details: the policy table’s Department column lists the distinct departments of the users who used the policy — the same users the Department filter uses', () => {
  const policies = [
    { id: 'p1', name: 'P1', corps: ['ENT05'] },
    { id: 'p2', name: 'P2', corps: ['ENT05', 'ENT18'] },
    { id: 'p3', name: 'P3', corps: ['ENT18'] },
  ] as unknown as PolicyRow[]
  const users = [
    { id: 'u1', country: 'ENT05', department: 'Sales', policyIds: ['p1', 'p2'] },
    { id: 'u2', country: 'ENT18', department: 'R&D', policyIds: ['p2'] },
    { id: 'u4', country: 'ENT18', department: 'Sales', policyIds: ['p2'] }, // 같은 부서는 한 번만
    { id: 'u3', country: 'ENT18', department: null, policyIds: ['p3'] }, // 부서를 모르는 사용자는 빠진다
  ] as unknown as UserRow[]
  const byPolicy = departmentsByPolicy(users)
  assert.deepEqual(byPolicy.get('p1'), ['Sales'])
  assert.deepEqual(byPolicy.get('p2'), ['R&D', 'Sales'])
  assert.equal(byPolicy.has('p3'), false) // 부서를 아는 사용자가 없으면 "—"
  const data = { policies, users, subscriptionOf: () => '—' }
  const shown = (department: string) => filterPolicies(policies, { ...NO_FILTERS, department }, data).map((p) => p.id)
  // 부서 필터로 남는 정책 = 그 부서가 열에 보이는 정책
  for (const dept of ['Sales', 'R&D']) assert.deepEqual(shown(dept), policies.filter((p) => byPolicy.get(p.id)?.includes(dept)).map((p) => p.id), dept)
})

test('billing: closed month P3 covered + PAYG from the cost values', async () => {
  use(world())
  const charges = await getMonthCharges(OCT)
  const ent05 = charges.ENT05
  assert.equal(ent05.hasCostData, true)
  assert.equal(ent05.tier, 2)
  assert.equal(ent05.creditsUsed, 135_000)
  assert.ok(near(ent05.coveredCredits, 125_000, 1e-3))
  assert.ok(near(ent05.paygCredits, 10_000, 1e-3))
  assert.ok(near(ent05.total, 1_275))
  assert.equal(charges.ENT18.hasCostData, false)
  assert.equal(charges.ENT18.total, 0)
  const t = sumCharges([charges.ENT05, charges.ENT18])
  assert.ok(near(t.total, t.p3Cost + t.paygCost))
  assert.ok(near(t.coveragePct, 125_000 / 135_000))
})

test('budgets: plans use each entity\'s unit; totals and annual cost are consistent', async () => {
  use(world())
  const data = await loadBudgetData()
  assert.deepEqual(data.volumes.ENT05, { avg: 135_000, months: 1 })
  assert.deepEqual(data.volumes.ENT18, { avg: 1_200, months: 0 }) // 완료된 달 없음 → 이번 달 속도로 환산
  const plans = buildPlans(data, { budgets: inputs.monthlyBudgetCredits, plannedTier: inputs.p3PlanTier, discountRate: inputs.discountRate }, 'usage')
  assert.equal(plans.ENT05.status, 'on-plan')
  assert.ok(near(plans.ENT05.unit, 0.009))
  assert.equal(plans.ENT05.recommendedTier, 0)
  assert.ok(near(plans.ENT05.savings, 15_180 - 14_580)) // Tier 2: 12 × (1,175 + 10,000 × 0.009) · PAYG: 12 × 135,000 × 0.009
  assert.equal(plans.ENT18.status, 'planned-only')
  assert.equal(plans.ENT18.unit, 0.01)
  assert.equal(plans.ENT01.status, 'none')

  const list = COUNTRY_CODES.map((c) => plans[c])
  const totals = summarizePlans(list)
  assert.equal(totals.budgetCredits, 2_500)
  assert.ok(near(totals.budgetUsd, totals.p3Usd + totals.paygUsd))
  assert.ok(near(totals.p3Usd, 1_175 + 237.5))
  assert.equal(totals.purchases, 2)

  // Annual cost 칸 = 선택한 기준(기본: 3개월 평균)에서 지금 구매 · 계획한 Tier 의 연 비용
  assert.ok(near(list.reduce((s, p) => s + p.currentAnnualOnBasis, 0), 15_180 + 2_850))
  // Tier 1 의 연 비용 $5,850 = P3 연간가 $2,850 (가격표 그대로, × 12 아님) + 넘는 25,000 크레딧 × 12 × $0.01
  assert.ok(near(annualCost(1, 50_000, 0.01), 2_850 + 3_000))
  assert.ok(near(12 * (tierInfo(1)?.pricePerMonth ?? 0), 2_850))
})

test('chargeback: selection rows, missing-cost notice and whole-number CSV (no shared-P3 comparison)', async () => {
  use(world())
  const cb = await buildChargeback({ month: OCT, countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate })
  assert.deepEqual(cb.rows.map((r) => r.country), ['ENT05', 'ENT18'])
  assert.ok(near(cb.totals.total, 1_275))
  assert.ok(near(cb.unit, (135_000 * 0.009 + 1_200 * 0.01) / 136_200))
  assert.ok(cb.history.some((h) => h.month === OCT && near(h.total, 1_275)))
  assert.deepEqual(cb.costExcluded, []) // ENT18 10월 사용 0 · P3 없음 → 비용 0 이 확정된 값
  assert.ok(!('shared' in cb) && !('sharedBlocked' in cb) && cb.history.every((h) => !('sharedTotal' in h)))
  const csv = chargebackCsv(cb)
  assert.ok(csv.includes('sub-ent05-cowork'))
  assert.ok(csv.includes('Tier 2'))
  assert.ok(!/shared/i.test(csv))
  // CSV 도 정수 규칙: 크레딧 · 금액은 반올림한 정수, 크레딧당 단가만 소수 4자리
  assert.match(csv, /,ENT05,sub-ent05-cowork,Tier 2,135000,125000,0,10000,1175,0,100,1275,0\.0094,/)
  // 화면 통화가 EUR 면 CSV 도 EUR — 금액 열만 환산하고 크레딧은 그대로
  const eur = chargebackCsv(cb, { code: 'EUR', rate: 0.9 })
  assert.ok(eur.includes('P3 cost (EUR)') && eur.includes('Effective EUR/credit') && !eur.includes('(USD)'))
  assert.match(eur, /,ENT05,sub-ent05-cowork,Tier 2,135000,125000,0,10000,1058,0,90,1148,0\.0085,/)

  // 11월: 사용은 있는데 Azure 비용 값이 없다 → $0 청구가 아니라 "—"
  const nov = await buildChargeback({ month: NOV, countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate })
  assert.equal(nov.hasCost, false)
  assert.deepEqual(nov.costExcluded, ['ENT05', 'ENT18'])
  assert.ok(nov.notices.some((n) => n.text.includes('Entity 17')))
  assert.ok(!nov.history.some((h) => h.month === NOV))
})

test('pending billing (④) and cross-entity policy (①·②): usage after BilledThrough is pending, not $0; usage billed to another entity is warned', async () => {
  const corpRow: UsageRow = {
    rowKey: corpRowKey(NOV), month: NOV, dailyCredits: {}, ...de1Monthly, paygCost: 3, billedThrough: '2026-11-03',
    policyBilling: policyBillingJson([{ account: 'ent05-rnd-power', id: 'p1', name: 'ENT05-RND-POWER', to: ['ENT08'], usedBy: ['ENT05'] }]), modified: LATE,
  }
  use(memorySource({ usage: { ENT05: [...ENT05_NOV, corpRow] }, inputs: INPUTS }))
  const ent05 = (await getMonthCharges(NOV)).ENT05
  assert.equal(ent05.creditsUsed, 660)
  assert.equal(ent05.billedThrough, '2026-11-03')
  assert.equal(ent05.pendingCredits, 60) // 11-04 이후 사용 (Dana 10 + Anna ENT05-SALES 50)
  assert.deepEqual(ent05.billedElsewhere, [{ policy: 'ENT05-RND-POWER', corps: ['ENT08'], credits: 300 }])
  assert.equal(ent05.paygCredits, 300) // 이 구독이 청구한 부분 = 660 − 청구 대기 60 − ENT08 구독 300
  assert.equal(ent05.unbilledCredits, 0)

  const cb = await buildChargeback({ month: NOV, countries: ['ENT05'], discountRate: inputs.discountRate })
  assert.equal(cb.billedThrough, '2026-11-03')
  assert.equal(cb.lastUpdated, LATE)
  assert.deepEqual(cb.policyWarnings, [{ policy: 'ENT05-RND-POWER', to: ['ENT08'], usedBy: ['ENT05'], credits: 300 }])
  assert.ok(cb.notices.some((n) => n.text.startsWith('Policy “ENT05-RND-POWER” is billed to Entity 6’s Azure subscription') && n.text.includes('amounts are not moved')))
  assert.match(chargebackCsv(cb), /,2026-11-03,60,300,0\r\n/)

  // 정책을 못 맞췄는데 자기 구독 청구가 0 → $0 이 아니라 "이 구독 청구서에 없음"
  use(memorySource({ usage: { ENT05: [...ENT05_NOV, { ...corpRow, paygCost: 0, policyBilling: undefined }] }, inputs: INPUTS }))
  const unbilled = (await getMonthCharges(NOV)).ENT05
  assert.equal(unbilled.paygCredits, 0)
  assert.equal(unbilled.unbilledCredits, 600)
  const cbUnbilled = await buildChargeback({ month: NOV, countries: ['ENT05'], discountRate: inputs.discountRate })
  assert.ok(cbUnbilled.notices.some((n) => n.text.includes('Entity 5: 600 credits consumed but no P3 or pay-as-you-go charge')))

  // 달 첫날: Azure 가 이번 달 사용분을 아직 하나도 청구하지 않았다 → 전부 청구 대기
  use(memorySource({ usage: { ENT05: [...ENT05_NOV, { ...corpRow, paygCost: 0, policyBilling: undefined, billedThrough: '2026-10-31' }] }, inputs: INPUTS }))
  const pending = (await getMonthCharges(NOV)).ENT05
  assert.equal(pending.pendingCredits, 660)
  assert.equal(pending.unbilledCredits, 0)
  const cbPending = await buildChargeback({ month: NOV, countries: ['ENT05'], discountRate: inputs.discountRate })
  assert.equal(cbPending.totals.pendingCredits, 660)
  setSourceForTests(undefined)
  resetCache()
})

test('cross-entity unit rate (ENT05 User1 on Power User billed to ENT08): each subscription’s rate uses the credits it billed — ENT05 $0.01 not $0.0002, ENT08 $0.01 not $0.018; the organization total nets the flow once', async () => {
  // 테스트 테넌트의 2026-11 숫자를 마감 월(10월)에 둔다 (오늘 = 11-11): ENT05 구독은 ENT05 Cowork 17.9 만, ENT08 구독은 ENT08 사용 981.257 + ENT05 Power User 787.058 을 청구
  const POWER = { account: 'power user policy', id: 'p-power', name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] } as const
  const monthly = (sub: string) => ({ subscriptionName: sub, unitPrice: 0.01, p3CoveredCost: 0, p3UnusedCost: 0, billedThrough: '2026-10-14', modified: LATE })
  const user = (corp: string, id: string, pid: string, policyName: string, daily: Record<number, number>): UsageRow => ({
    rowKey: userRowKey(OCT, id, pid), month: OCT, userId: id, userName: id, dailyCredits: daily, policyName, subscriptionName: `sub-${corp}`, unitPrice: 0.01, modified: LATE,
  })
  const de1Rows: UsageRow[] = [
    user('ent05', 'user1', 'p-power', 'Power User Policy', { 11: 9.3, 12: 777.758 }),
    user('ent05', 'user1', 'p-ent05-cowork', 'ENT05 Cowork Policy', { 14: 17.9 }),
    { rowKey: corpRowKey(OCT), month: OCT, dailyCredits: {}, ...monthly('sub-ent05'), paygCost: 0.179, policyBilling: policyBillingJson([{ ...POWER, to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] }, { account: 'ent05 cowork policy', id: 'p-ent05-cowork', to: ['ENT05'], usedBy: ['ENT05'] }]) },
  ]
  const gr1Corp = (credits?: Partial<Record<CountryCode, number>>): UsageRow => ({
    rowKey: corpRowKey(OCT), month: OCT, dailyCredits: {}, ...monthly('sub-ent08'), paygCost: 17.68315,
    policyBilling: policyBillingJson([{ ...POWER, to: ['ENT08'], usedBy: ['ENT05', 'ENT08'], credits }, { account: 'ent08 cowork policy', id: 'p-ent08-cowork', to: ['ENT08'], usedBy: ['ENT08'] }]),
  })
  const gr1Rows: UsageRow[] = [user('ent08', 'user2', 'p-power', 'Power User Policy', { 11: 4.2, 12: 675.157 }), user('ent08', 'user2', 'p-ent08-cowork', 'ENT08 Cowork Policy', { 13: 301.9 })]
  const cb = (countries: CountryCode[]) => buildChargeback({ month: OCT, countries, discountRate: {} })

  // ENT08 행에 수집기 값(credits)이 없어도 ENT05 리스트에서 센다
  use(memorySource({ usage: { ENT05: de1Rows, ENT08: [...gr1Rows, gr1Corp()] } }))
  const { ENT05: ent05, ENT08: ent08 } = await getMonthCharges(OCT)
  assert.ok(near(ent05.creditsUsed, 804.958) && near(ent05.billedElsewhereCredits, 787.058) && near(ent05.billedCredits, 17.9) && near(ent05.paygCredits, 17.9))
  assert.ok(near(ent05.effRate, 0.01) && near(ent05.paygRate, 0.01), `ENT05 ${ent05.effRate}`)
  assert.ok(near(ent08.creditsUsed, 981.257) && near(ent08.billedForOthersCredits, 787.058) && near(ent08.billedCredits, 1768.315) && near(ent08.paygCredits, 1768.315))
  assert.ok(near(ent08.effRate, 0.01) && near(ent08.paygRate, 0.01), `ENT08 ${ent08.effRate}`)
  assert.deepEqual(ent08.billedForOthers.map((e) => [e.policy, e.corps, e.byCorp && Object.keys(e.byCorp)]), [['Power User Policy', ['ENT05'], ['ENT05']]])

  const onlyDe1 = await cb(['ENT05'])
  assert.ok(near(onlyDe1.totals.effRate, 0.01) && near(onlyDe1.totals.billedOutsideCredits, 787.058) && onlyDe1.totals.usedByOutsideCredits === 0)
  assert.deepEqual(onlyDe1.totals.billedOutsideCorps, ['ENT08'])
  assert.match(chargebackCsv(onlyDe1), /,ENT05,sub-ent05,None,805,0,0,18,0,0,0,0,0\.0100,2026-10-14,0,787,0\r\n/)

  const onlyHq1 = await cb(['ENT08'])
  assert.ok(near(onlyHq1.totals.effRate, 0.01) && near(onlyHq1.totals.usedByOutsideCredits, 787.058) && onlyHq1.totals.billedOutsideCredits === 0)
  assert.deepEqual(onlyHq1.totals.usedByOutsideCorps, ['ENT05'])
  assert.ok(near(onlyHq1.policyWarnings[0]?.credits ?? 0, 787.058))
  assert.match(chargebackCsv(onlyHq1), /,ENT08,sub-ent08,None,981,.*,0\.0100,2026-10-14,0,0,787\r\n/)

  // 본사(둘 다): 법인 사이 흐름은 서로 지워진다 — 이중으로 빼지 않고, 경고 크레딧도 한 번만
  const both = await cb(['ENT05', 'ENT08'])
  assert.ok(near(both.totals.billedCredits, 1786.215) && near(both.totals.effRate, 0.01), `${both.totals.billedCredits}`)
  assert.equal(both.totals.billedOutsideCredits + both.totals.usedByOutsideCredits, 0)
  assert.ok(near(both.policyWarnings[0]?.credits ?? 0, 787.058))

  // Consumption 마감 월 실제 단가도 같은 분모 (전: ENT05 0.179 / 804.958 = $0.0002).
  // P3 vs PAYG 카드는 쓴 법인 기준 세 칸: P3 · 자기 법인 구독 PAYG · 다른 법인 구독 (ENT05 User1 787.058 → ENT08 구독). 세 칸 합 = 사용량
  const consumption = (countries: CountryCode[]) => buildConsumption({ month: OCT, grain: 'monthly', countries, discountRate: {}, budgets: inputs.monthlyBudgetCredits })
  for (const [sel, payg, other] of [
    [['ENT05'], 17.9, [[['ENT08'], 787.058]]],
    [['ENT08'], 981.257, []],
    [['ENT05', 'ENT08'], 999.157, [[['ENT08'], 787.058]]],
  ] as [CountryCode[], number, [CountryCode[], number][]][]) {
    const m = await consumption(sel)
    const s = m.split
    assert.ok(near(m.effRate, 0.01) && s?.p3Credits === 0 && near(s.paygCredits, payg), `${sel.join('+')} ${m.effRate} ${s?.p3Credits} ${s?.paygCredits}`)
    assert.deepEqual(s.other.map((g) => [g.corps, g.unknown]), other.map(([corps]) => [corps, false]))
    assert.ok(other.every(([, v], i) => near(s.other[i].credits, v)) && near(s.paygCredits + s.otherCredits, m.credits), `${sel.join('+')} ${s.otherCredits} ${m.credits}`)
  }

  // ENT08 만 읽을 수 있는 사용자: ENT05 리스트가 없으면 수집기가 ENT08 행에 적은 값, 그것도 없으면 단가를 보이지 않는다 ("—")
  use(memorySource({ usage: { ENT08: [...gr1Rows, gr1Corp({ ENT05: 787.058 })] } }))
  const scoped = (await getMonthCharges(OCT)).ENT08
  assert.ok(scoped.crossCreditsKnown && near(scoped.billedForOthersCredits, 787.058) && near(scoped.effRate, 0.01))
  use(memorySource({ usage: { ENT08: [...gr1Rows, gr1Corp()] } }))
  const unknown = (await getMonthCharges(OCT)).ENT08
  assert.equal(unknown.crossCreditsKnown, false)
  assert.equal(unknown.effRate, 0)
  assert.equal((await cb(['ENT08'])).totals.effRate, 0)
  assert.equal((await consumption(['ENT08'])).effRate, 0)
  setSourceForTests(undefined)
  resetCache()
})

test('Consumption P3 vs PAYG card: credits an entity’s users used on another entity’s subscription show as their own “other entity’s subscription” part per paying entity (not PAYG); the payer drops them from its PAYG first, then P3; the parts add up to usage and the organization total counts each credit once', async () => {
  const row = (id: string, pid: string, daily: Record<number, number>): UsageRow => ({ rowKey: userRowKey(OCT, id, pid), month: OCT, userId: id, userName: id, dailyCredits: daily, unitPrice: 0.01, modified: LATE })
  const corp = (paygCost: number, policies: PolicyBillingEntry[], extra: Partial<UsageRow> = {}): UsageRow => ({
    rowKey: corpRowKey(OCT), month: OCT, dailyCredits: {}, unitPrice: 0.01, p3CoveredCost: 0, p3UnusedCost: 0, paygCost, billedThrough: '2026-10-14', policyBilling: policyBillingJson(policies), modified: LATE, ...extra,
  })
  const consumption = (countries: CountryCode[]) => buildConsumption({ month: OCT, grain: 'monthly', countries, discountRate: {}, budgets: inputs.monthlyBudgetCredits })
  const r3 = (n: number) => Math.round(n * 1000) / 1000
  const parts = (s: Awaited<ReturnType<typeof consumption>>['split']) => s && [r3(s.p3Credits), r3(s.paygCredits), s.other.map((g) => [g.corps.join('·'), r3(g.credits), g.unknown])]

  // ENT08 구독 P3 Tier 2: P3 1,500 크레딧($14.10) + PAYG 268.315($2.68315) = ENT08 981.257 + ENT05 User1 787.058 (Power User → ENT08)
  // + ENT05 User1 614.052 (All Users → ENT08) 는 10-15 사용 = 청구 대기: 세 칸 어디에도 넣지 않는다 (세 칸 합 = 사용 − 청구 대기)
  const POWER: PolicyBillingEntry = { account: 'power user policy', id: 'p-power', name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] }
  const ALL: PolicyBillingEntry = { account: 'all users policy', id: 'p-all', name: 'All Users Policy', to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] }
  use(memorySource({
    usage: {
      ENT05: [row('user1', 'p-power', { 11: 9.3, 12: 777.758 }), row('user1', 'p-ent05', { 14: 17.9 }), row('user1', 'p-all', { 15: 614.052 }), corp(0.179, [POWER, ALL])],
      ENT08: [row('user2', 'p-power', { 11: 4.2, 12: 675.157 }), row('user2', 'p-ent08', { 13: 301.9 }), corp(2.68315, [POWER, { ...ALL, credits: { ENT05: 0 } }], { p3Tier: 2, p3CoveredCost: 14.1 })],
    },
  }))
  const ent05 = await consumption(['ENT05'])
  assert.deepEqual(parts(ent05.split), [0, 17.9, [['ENT08', 787.058, false]]])
  assert.ok(ent05.split?.p3Pct === 0 && near(ent05.credits - ent05.split.paygCredits - ent05.split.otherCredits, 614.052, 1e-6))
  const ent08 = await consumption(['ENT08'])
  assert.ok(near(ent08.split?.p3Credits ?? -1, 981.257, 1e-6) && near(ent08.split?.paygCredits ?? -1, 0, 1e-6), `${ent08.split?.p3Credits} ${ent08.split?.paygCredits}`)
  assert.deepEqual(ent08.split?.other, [])
  const hq = await consumption(['ENT05', 'ENT08'])
  const s = hq.split
  assert.ok(s && near(s.p3Credits, 981.257, 1e-6) && near(s.paygCredits, 17.9, 1e-6) && near(s.otherCredits, 787.058, 1e-6), JSON.stringify(s))
  assert.ok(near(s.p3Credits + s.paygCredits + s.otherCredits, hq.credits - 614.052, 1e-6) && near(s.p3Pct, 981.257 / 1786.215, 1e-6))

  // 여러 법인 구독: 청구한 법인별로 나눈다. 정책 하나의 청구 법인이 둘 이상이면 합계와 법인 이름만. 크레딧을 모르는 정책(id 없음)은 "모름"으로 남긴다
  use(memorySource({
    usage: {
      ENT05: [
        row('user1', 'p-power', { 11: 100 }),
        row('user1', 'p-shared', { 11: 50 }),
        row('user1', 'p-ent05', { 11: 20 }),
        corp(0.2, [POWER, { account: 'shared policy', id: 'p-shared', to: ['ENT18', 'ENT08'], usedBy: ['ENT05', 'ENT08', 'ENT18'] }, { account: 'legacy policy', to: ['ENT18'], usedBy: ['ENT05'] }]),
      ],
    },
  }))
  const many = await consumption(['ENT05'])
  assert.deepEqual(parts(many.split), [0, 20, [['ENT08', 100, false], ['ENT08·ENT18', 50, false], ['ENT18', 0, true]]])
  setSourceForTests(undefined)
  resetCache()
})

test('Total chargeback box amount = credits users used × list price × (1 − discount), over the same entities as its credits (ENT05 804.96 → $8.05 not the $0.18 bill, ENT08 981.26 → $9.81, both 1,786.22 → $17.86)', async () => {
  const row = (id: string, pid: string, daily: Record<number, number>): UsageRow => ({ rowKey: userRowKey(OCT, id, pid), month: OCT, userId: id, userName: id, dailyCredits: daily, unitPrice: 0.01, modified: LATE })
  const corp = (paygCost: number): UsageRow => ({
    rowKey: corpRowKey(OCT), month: OCT, dailyCredits: {}, unitPrice: 0.01, p3CoveredCost: 0, p3UnusedCost: 0, paygCost, billedThrough: '2026-10-14',
    policyBilling: policyBillingJson([{ account: 'power user policy', id: 'p-power', name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] }]), modified: LATE,
  })
  const ENT05 = [row('user1', 'p-power', { 11: 9.3, 12: 777.758 }), row('user1', 'p-ent05', { 14: 17.9 })]
  const ENT08 = [row('user2', 'p-power', { 11: 4.2, 12: 675.157 }), row('user2', 'p-ent08', { 13: 301.9 })]
  const cb = (countries: CountryCode[], discountRate: Partial<Record<CountryCode, number>> = {}) => buildChargeback({ month: OCT, countries, discountRate })

  use(memorySource({ usage: { ENT05: [...ENT05, corp(0.179)], ENT08: [...ENT08, corp(17.68315)] } }))
  const ent05 = await cb(['ENT05'])
  assert.ok(near(ent05.usedCost, 8.04958) && near(ent05.totals.total, 0.179), `${ent05.usedCost}`) // 청구서 금액(totals)은 그대로
  assert.ok(near((await cb(['ENT08'])).usedCost, 9.81257))
  assert.ok(near((await cb(['ENT05', 'ENT08'])).usedCost, 17.86215))
  assert.ok(near((await cb(['ENT05'], { ENT05: 0.1 })).usedCost, 804.958 * 0.009))

  // Azure 비용 값이 하나도 없어도(noneKnown) 같은 값
  use(memorySource({ usage: { ENT05 } }))
  const none = await cb(['ENT05'])
  assert.ok(!none.hasCost && near(none.usedCost, 8.04958), `${none.usedCost}`)
  setSourceForTests(undefined)
  resetCache()
})

test('All Org totals (central team) read the ALL total row of FinOps_AllOrg; per-entity values exclude it (no double counting)', async () => {
  const corpRow = (corp: CountryCode, daily: Record<number, number>, users: number, payg: number): RegionRow => ({
    rowKey: `${NOV}|${corp}`, month: NOV, corp, dailyCredits: daily, activeUsers: users, unitPrice: 0.01, p3CoveredCost: 0, p3UnusedCost: 0, paygCost: payg, modified: EARLY,
  })
  const ent05 = corpRow('ENT05', { 1: 100, 2: 200, 11: 999 }, 3, 3)
  const ent18 = corpRow('ENT18', { 2: 400 }, 1, 4)
  const total: RegionRow = { rowKey: `${NOV}|ALL`, month: NOV, corp: ORG_TOTAL, dailyCredits: { 1: 100, 2: 600, 11: 999 }, activeUsers: 4, unitPrice: 0.01, p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 7, modified: LATE }
  const mtd = { start: '2026-11-01', end: '2026-11-10' }
  // 이전 버전의 합계 행(…|EMEA)은 Setup 이 …|ALL 로 고친다 — 읽을 때는 모르는 키라 건너뛴다
  assert.equal(itemToRegion({ RowKey: `${NOV}|EMEA`, Month: NOV, Corp: 'EMEA', DailyCredits: '{"1":100}', ActiveUsers: 4 }), null)

  const withTotal = summarizeAllOrg(NOV, [ent05, ent18, total], mtd)
  assert.equal(withTotal.source, 'region-total')
  assert.equal(withTotal.credits, 700) // 합계 행만 (법인 행 + 합계 행 = 1,400 이 아니다), 11일 = 오늘 제외
  assert.equal(withTotal.activeUsers, 4)
  assert.deepEqual(withTotal.cost, { p3Covered: 0, p3Unused: 0, payg: 7 })
  assert.deepEqual(Object.keys(withTotal.byCountry).sort(), ['ENT05', 'ENT18']) // 법인별 값에 ALL 행 없음
  assert.deepEqual(withTotal.byCountry.ENT05, { credits: 300, activeUsers: 3 })
  const perCorpSum = Object.values(withTotal.byCountry).reduce((s, v) => s + (v?.credits ?? 0), 0)
  assert.equal(perCorpSum, withTotal.credits)

  const fallback = summarizeAllOrg(NOV, [ent05, ent18], mtd) // 합계 행이 아직 없으면 법인 행 합
  assert.equal(fallback.source, 'corp-sum')
  assert.equal(fallback.credits, 700)
  assert.equal(fallback.activeUsers, 4)
  assert.deepEqual(fallback.cost, { p3Covered: 0, p3Unused: 0, payg: 7 })
  assert.equal(summarizeAllOrg(NOV, [], mtd).source, 'none')
  assert.equal(summarizeAllOrg(OCT, [ent05, ent18, total], mtd).source, 'none') // 다른 달 행은 쓰지 않는다

  use(memorySource({ region: [ent05, ent18, total] }))
  const allOrg = await getAllOrgMonth(NOV, mtd)
  assert.equal(allOrg.source, 'region-total')
  assert.equal(allOrg.credits, 700)
  setSourceForTests(undefined)
  resetCache()
})

test('Department · per-user limit · Configured users reach the Consumption model: latest non-empty department, PolicyPerUserLimit on the policy row, ConfiguredUsers summed — blank when an entity with active users has none', async () => {
  const extra: UsageRow[] = [
    { ...ENT05_NOV[0], department: 'R&D', policyPerUserLimit: 400 },
    { ...ENT05_NOV[1], department: 'Sales' },
    { ...ENT05_NOV[2], department: 'Sales' }, // Anna 의 더 최근 행
    ...ENT05_NOV.slice(3),
    { rowKey: corpRowKey(NOV), month: NOV, dailyCredits: {}, ...de1Monthly, configuredUsers: 5, modified: LATE },
  ]
  use(memorySource({ usage: { ENT05: extra, ENT18: ENT18_NOV }, inputs: INPUTS }))
  const ent05 = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.equal(ent05.configuredUsers, 5)
  assert.equal(ent05.userRows.find((u) => u.name === 'Anna')?.department, 'Sales')
  assert.equal(ent05.userRows.find((u) => u.name === 'Ben')?.department, null)
  assert.equal(ent05.policies.find((r) => r.name === 'ENT05-RND-POWER')?.perUserLimit, 400)
  const both = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.equal(both.configuredUsers, null) // ENT18 에 사용자가 있는데 값이 없다 → 일부 합으로 % 를 만들지 않는다
  setSourceForTests(undefined)
  resetCache()
})

test('no data: an empty source yields zeros and the fallback price, never invented numbers', async () => {
  use(memorySource())
  const c = await buildConsumption({ month: NOV, grain: 'monthly', countries: [...COUNTRY_CODES], discountRate: {}, budgets: inputs.monthlyBudgetCredits })
  assert.equal(c.credits, 0)
  assert.equal(c.activeUsers, 0)
  assert.equal(c.priceSource, 'fallback')
  assert.deepEqual(c.userRows, [])
  assert.deepEqual((await getP3Purchases()).byCountry, {})
  setSourceForTests(undefined)
  resetCache()
})

test('whole-number display: dollars, percents, deltas and credits are rounded once at display time; only per-credit unit prices keep decimals', () => {
  assert.equal(fmtUsd(287.5), '$288')
  assert.equal(fmtUsd(3450), '$3,450')
  assert.equal(fmtUsd(2545.71), '$2,546')
  assert.equal(fmtUsd(14.37), '$14')
  assert.equal(fmtUsd(-3.6), '−$4')
  assert.equal(fmtUsd(0), '$0')
  assert.equal(fmtUsd(0.4), '<$1') // 0.5 달러 미만의 0 아닌 금액은 $0 으로 사라지지 않게
  assert.equal(fmtUsd(0.5), '$1')
  assert.equal(fmtUsd(0.4 + 0.4), '$1') // 합계는 원래 값을 더한 뒤 한 번만 반올림
  assert.equal(fmtUsd(0.0091, 4), '$0.0091') // 크레딧당 단가는 예외
  assert.equal(fmtRate(0.00944), '$0.01') // 단가는 소수점 2자리로 올림
  assert.equal(fmtRate(0.0101), '$0.02')
  assert.equal(fmtRate(0.01), '$0.01')
  assert.equal(fmtRate(0.07), '$0.07') // 0.07 × 100 = 7.000000000000001 이어도 올림하지 않는다
  assert.equal(fmtPct(0.8333), '83%')
  assert.equal(fmtPct(1), '100%')
  assert.equal(fmtDelta(0.032), '+3%')
  assert.equal(fmtDelta(-0.126), '−13%')
  assert.equal(fmtDelta(0.003), '0%')
  assert.equal(fmtDelta(null), '—')
})

test('fmtUnitExact: the Estimated cost formula shows the unit price as entered (2–4 decimals), never rounded up', () => {
  assert.equal(fmtUnitExact(0.01), '$0.01')
  assert.equal(fmtUnitExact(0.0094), '$0.0094')
  assert.equal(fmtUnitExact(0.009), '$0.009')
  assert.equal(fmtUnitExact(0.1604), '$0.1604')
  assert.equal(fmtUnitExact(0), '—')
  assert.equal(fmtUnitExact(Number.NaN), '—')
})

test('Active users gauge hover: "N of M configured users active in <entity>" — one line for one entity, a total plus one line per entity otherwise; no made-up denominator', async () => {
  assert.equal(userCoverageText([{ country: 'ENT05', active: 1, configured: 1 }], 1, 1), '1 of 1 configured users active in Entity 5')
  assert.equal(userCoverageText([{ country: 'ENT05', active: 2, configured: null }], null, 2), '2 active (configured users not collected) in Entity 5')
  assert.equal(
    userCoverageText([{ country: 'ENT05', active: 2, configured: 10 }, { country: 'ENT18', active: 3, configured: 5 }, { country: 'ENT01', active: 0, configured: null }], 15, 5),
    '5 of 15 configured users active\nEntity 5: 2 of 10 configured users active\nEntity 17: 3 of 5 configured users active',
  )
  assert.equal(userCoverageText([{ country: 'ENT05', active: 2, configured: 10 }, { country: 'ENT18', active: 3, configured: null }], null, 5), '5 active users\nEntity 5: 2 of 10 configured users active\nEntity 17: 3 active (configured users not collected)')
  use(world())
  const c = await buildConsumption({ month: NOV, grain: 'monthly', countries: ['ENT05', 'ENT18'], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
  assert.deepEqual(c.userCoverage.map((r) => [r.country, r.active]), [['ENT05', 3], ['ENT18', 1]]) // 활성 = 이 달 크레딧을 쓴 사용자
  assert.equal(c.userCoverage.reduce((s, r) => s + r.active, 0), c.activeUsers)
  assert.ok(c.userCoverage.every((r) => r.configured === null)) // 테스트 데이터에는 ConfiguredUsers 가 없다 → 분모를 지어내지 않는다
  setSourceForTests(undefined)
})

test('per-user limit in the user view: the limit(s) of the policies the user consumed under, shown with K / M; “Unlimited” when the policy has none; unknown when no policy', () => {
  const policies = [
    { id: 'p1', name: 'Power', perUserLimit: 10_000 },
    { id: 'p2', name: 'All users', perUserLimit: 2_000 },
    { id: 'p3', name: 'Open', perUserLimit: null },
  ]
  assert.equal(perUserLimitOf(['p1'], policies)?.text, '10K credits/user')
  assert.equal(perUserLimitOf(['p3'], policies)?.text, 'Unlimited')
  assert.equal(perUserLimitOf(['p1', 'p2'], policies)?.text, '2K – 10K credits/user') // 여러 정책: 최소 – 최대
  assert.equal(perUserLimitOf(['p2', 'p3'], policies)?.text, '2K – Unlimited')
  assert.equal(perUserLimitOf(['p1', 'p1'], policies)?.text, '10K credits/user')
  assert.ok(perUserLimitOf(['p1', 'p2'], policies)?.title.includes('Power 10,000 credits/user · All users 2,000 credits/user')) // 정확한 값은 hover 에
  assert.equal(perUserLimitOf([], policies), null) // 정책 없이 쓴 사용자는 한도를 알 수 없다
  assert.equal(perUserLimitOf(['px'], policies), null)
})

test('fmtLimit: limits show as K / M (10,000 → 10K, 2,500 → 2.5K, 1,500,000 → 1.5M), at most 2 decimals, no trailing zeros; below 1,000 unchanged', () => {
  assert.deepEqual([10_000, 2_000, 20_000, 2_500, 1_000, 1_500_000, 3_000_000].map(fmtLimit), ['10K', '2K', '20K', '2.5K', '1K', '1.5M', '3M'])
  assert.deepEqual([1_234, 1_234_567, 999_999, 999, 500].map(fmtLimit), ['1.23K', '1.23M', '1M', '999', '500']) // 999,999 → 1M (1,000K 로 읽히지 않게)
  assert.equal(fmtCredits(10_000), '10,000') // 한도가 아닌 크레딧은 그대로
})

test('yearly budget: the admin enters the yearly budget, ÷ 12 goes into MonthlyBudget unrounded, and reading it back × 12 gives the same yearly budget', async () => {
  const source = world()
  use(source)
  await loadInputs(['ENT05'])
  for (const yearly of [100_000, 360_000, 1_234_567, 7, 100_001]) {
    assert.equal(await saveYearlyBudget('ENT05', yearly), true)
    const saved = source.saved[source.saved.length - 1].row
    assert.equal(saved.monthlyBudget, yearly / 12) // 반올림하지 않는다
    assert.equal(yearlyBudgetOf(deriveInputs(getInputsState().rows, NOV).monthlyBudgetCredits.ENT05), yearly)
    // 다시 읽어도 (저장된 값 그대로 읽은 것) 같은 연 예산
    assert.equal(yearlyBudgetOf(deriveInputs({ ENT05: [saved] }, NOV).monthlyBudgetCredits.ENT05), yearly)
  }
  // 연 예산을 소수로 넣어도 크레딧 정수로 맞춘다
  await saveYearlyBudget('ENT05', 100_000.4)
  assert.equal(source.saved[source.saved.length - 1].row.monthlyBudget, 100_000 / 12)
  setSourceForTests(undefined)
})

test('entity names: default "Entity N"; the admin’s name is read from the newest row, a cleared name (default label) wins over older rows; unreadable entities stay default', async () => {
  const reset = () => setEntityNames({})
  assert.equal(entityName('ENT05'), 'Entity 5')
  assert.equal(defaultEntityName('ENT05'), 'Entity 5')
  assert.equal(normalizeEntityName('  Contoso   Motor\tDeutschland \n'), 'Contoso Motor Deutschland')
  assert.equal(normalizeEntityName('x'.repeat(60)).length, 40)
  assert.equal(normalizeEntityName(undefined), '')
  assert.ok(isDefaultEntityLabel('Entity 12') && isDefaultEntityLabel(' entity 5 ') && !isDefaultEntityLabel('Entity Berlin'))
  setEntityNames({ ENT05: 'ENT05 Sales' })
  assert.equal(entityName('ENT05'), 'ENT05 Sales')
  assert.equal(entityName('ENT18'), 'Entity 17') // 이름을 정하지 않은 법인은 기본 이름
  assert.equal(COUNTRY_BY_CODE.ENT05.name, 'ENT05 Sales') // 법인 목록 · 표 · 차트가 쓰는 이름도 같이 바뀐다
  assert.equal(entityList(['ENT05', 'ENT18']), 'ENT05 Sales, Entity 17')
  assert.equal(entityNumber('ENT05'), 5) // 정렬 · 번호는 그대로
  const before = entityNamesKey()
  setEntityNames({ ENT05: 'ENT05 Sales', ENT18: '' }) // 빈 값은 이름 없음
  assert.equal(entityNamesKey(), before)
  reset()
  assert.equal(entityName('ENT05'), 'Entity 5')

  // 입력 행 → 이름: 필드마다 가장 최근 값, "Entity N" 꼴 = 이름 없음 (이름을 지우면 기본 이름을 저장해 이전 달 이름을 덮는다)
  const rows: InputsByCorp = {
    ENT05: [{ month: '2026-01', entityName: 'ENT05 Sales' }, { month: OCT, monthlyBudget: 5 }, { month: '2026-12', entityName: 'Future name' }],
    ENT18: [{ month: '2026-01', entityName: 'Fabrikam Sales' }, { month: NOV, entityName: 'Entity 17' }],
    ENT07: [{ month: NOV, entityName: '   ' }],
  }
  const names = deriveInputs(rows, NOV).entityName
  assert.equal(names.ENT05, 'ENT05 Sales') // 미래 달(12월) 행은 아직 아님, 이름이 없는 10월 행은 이어받음
  assert.equal(names.ENT18, '') // 11월에 기본 이름을 저장 → 1월의 Fabrikam Sales 를 덮는다
  assert.equal(names.ENT07, '')
  assert.equal(deriveInputs(rows, '2026-12').entityName.ENT05, 'Future name')

  // 본사: 읽을 수 있는 법인의 입력 리스트를 읽으면 그 법인들의 이름이 모두 바뀐다. 읽지 못하는 법인은 기본 이름
  const hq = memorySource({ inputs: { ENT05: [{ month: NOV, entityName: 'ENT05 Sales' }], ENT18: [{ month: NOV, entityName: 'Fabrikam Sales' }], ENT07: [{ month: NOV, entityName: 'Contoso Retail' }] } })
  use(hq)
  await loadInputs(['ENT05', 'ENT18']) // ENT07 는 읽을 수 없는 법인
  assert.deepEqual([entityName('ENT05'), entityName('ENT18'), entityName('ENT07')], ['ENT05 Sales', 'Fabrikam Sales', 'Entity 9'])
  // 다시 읽기(Refresh)로 바뀐 이름이 반영된다
  hq.saved.length = 0
  await loadInputs(['ENT05'])
  assert.deepEqual([entityName('ENT05'), entityName('ENT18')], ['ENT05 Sales', 'Entity 17'])
  reset()
  setSourceForTests(undefined)
})

test('entity name rules: trim, 40 characters, reserved “Entity N” and “All Org”, duplicates warn but save, clearing = default label', () => {
  const others = [{ code: 'ENT18' as CountryCode, name: 'Fabrikam Sales' }, { code: 'ENT07' as CountryCode, name: 'Entity 9' }]
  assert.deepEqual(checkEntityName('ENT05', '  ENT05   Sales ', others), { ok: true, stored: 'ENT05 Sales', custom: true })
  assert.deepEqual(checkEntityName('ENT05', '', others), { ok: true, stored: 'Entity 5', custom: false }) // 지우면 기본 이름
  assert.deepEqual(checkEntityName('ENT05', 'entity 5', others), { ok: true, stored: 'Entity 5', custom: false }) // 자기 기본 이름 = 되돌리기
  assert.equal(checkEntityName('ENT05', 'Entity 9', others).ok, false) // 다른 법인 기본 이름 꼴은 예약
  assert.equal(checkEntityName('ENT05', 'all org', others).ok, false)
  assert.deepEqual(checkEntityName('ENT05', 'x'.repeat(41), others), { ok: false, error: 'Up to 40 characters' })
  assert.equal(checkEntityName('ENT05', 'x'.repeat(40), others).ok, true)
  const dup = checkEntityName('ENT05', 'fabrikam sales', others)
  assert.ok(dup.ok && dup.custom && dup.warning === 'Another entity is already called “Fabrikam Sales”') // 경고만, 저장은 허용
  assert.ok(checkEntityName('ENT18', 'Fabrikam Sales', others).ok && !('warning' in checkEntityName('ENT18', 'Fabrikam Sales', others))) // 자기 자신과는 비교하지 않는다
  // HTML 처럼 보이는 글자는 그대로 글자로만 쓴다 (React 가 이스케이프해서 그린다)
  assert.deepEqual(checkEntityName('ENT05', '<b>Bold</b> & co', others), { ok: true, stored: '<b>Bold</b> & co', custom: true })
})

test('entity name save: written to this month’s row of that entity’s inputs list only (other fields kept); clearing stores the default label; a missing EntityName column gives a Setup hint and rolls back', async () => {
  const source = memorySource({ inputs: { ENT05: [{ month: '2026-01', monthlyBudget: 1_000, discountRate: 0.1, entityName: 'Old name' }, { month: NOV, monthlyBudget: 2_000 }] } })
  use(source)
  await loadInputs(['ENT05', 'ENT18'])
  assert.equal(entityName('ENT05'), 'Old name') // 이전 달 행의 이름을 이어받는다
  assert.equal(await saveEntityName('ENT05', 'ENT05 Sales'), true)
  assert.equal(source.saved.length, 1)
  assert.deepEqual({ corp: source.saved[0].corp, month: source.saved[0].row.month, name: source.saved[0].row.entityName, budget: source.saved[0].row.monthlyBudget }, { corp: 'ENT05', month: NOV, name: 'ENT05 Sales', budget: 2_000 })
  assert.equal(entityName('ENT05'), 'ENT05 Sales')
  assert.equal(getInputsState().saveError, undefined)
  // 이름을 지우면 기본 이름을 저장한다 → 1월 행의 "Old name" 이 아니라 기본 이름으로 읽힌다
  assert.equal(await saveEntityName('ENT05', defaultEntityName('ENT05')), true)
  assert.equal(source.saved[1].row.entityName, 'Entity 5')
  assert.equal(entityName('ENT05'), 'Entity 5')
  assert.equal(deriveInputs({ ENT05: [{ month: '2026-01', entityName: 'Old name' }, source.saved[1].row] }, NOV).entityName.ENT05, '')

  // EntityName 열이 아직 없는 리스트: 이름을 보낼 때만 실패한다 (예산 · 단가 같은 다른 저장은 이름을 보내지 않으므로 그대로 된다)
  const fresh = memorySource({ inputs: { ENT05: [{ month: NOV, monthlyBudget: 2_000 }] } })
  const noColumn: DataSource = {
    ...fresh,
    saveInput: (corp, row) =>
      row.entityName !== undefined ? Promise.reject(new Error("The field or property 'EntityName' does not exist in 'FinOps_Inputs_ENT05'")) : fresh.saveInput(corp, row),
  }
  use(noColumn)
  await loadInputs(['ENT05'])
  assert.equal(await saveEntityName('ENT05', 'ENT05 Sales'), false)
  assert.match(getInputsState().saveError ?? '', /EntityName column may be missing in FinOps_Inputs_ENT05 — run Setup again/)
  assert.equal(entityName('ENT05'), 'Entity 5') // 저장 전 값으로 되돌린다
  assert.equal(await saveYearlyBudget('ENT05', 120_000), true)
  assert.equal(getInputsState().saveError, undefined)
  // 어떤 오류든 저장이 실패하면 Setup 안내를 덧붙인다 (열 문제인지 구분이 안 될 때)
  use({ ...source, saveInput: () => Promise.reject(new Error('503 busy')) })
  await loadInputs(['ENT05'])
  assert.equal(await saveEntityName('ENT05', 'X'), false)
  assert.match(getInputsState().saveError ?? '', /503 busy — The EntityName column may be missing/)
  setEntityNames({})
  setSourceForTests(undefined)
})

test('currency: EUR multiplies every amount and unit price by the central team rate (unit prices rounded up after converting); no rate → USD, never a made-up rate', () => {
  assert.deepEqual(resolveCurrency('EUR', undefined), { code: 'USD', rate: 1 })
  assert.deepEqual(resolveCurrency('EUR', 0), { code: 'USD', rate: 1 })
  assert.deepEqual(resolveCurrency('USD', 0.92), { code: 'USD', rate: 1 })
  setDisplayCurrency(resolveCurrency('EUR', 0.92))
  try {
    assert.equal(fmtUsd(1000), '€920')
    assert.equal(fmtUsd(-3.6), '−€3')
    assert.equal(fmtUsd(0.4), '<€1')
    assert.equal(fmtRate(0.01), '€0.01') // 0.0092 → 올림 0.01
    assert.equal(fmtRate(0.0115), '€0.02') // 0.01058 → 올림 0.02
    assert.equal(fmtUnitExact(0.01), '€0.0092')
    assert.equal(fmtFxRate(0.92), '1 USD = 0.92 EUR')
  } finally {
    setDisplayCurrency({ code: 'USD', rate: 1 })
  }
  assert.equal(fmtUsd(1000), '$1,000')
})

test('currency rate storage: newest rate across all readable entity input lists (not future months); central team save writes this month’s row of every editable entity, rolls back only the failed ones with a Setup hint', async () => {
  assert.equal(deriveEurPerUsd({ ENT05: [{ month: '2026-09', eurPerUsd: 0.9 }], ENT18: [{ month: OCT, eurPerUsd: 0.93 }, { month: '2026-12', eurPerUsd: 2 }] }, NOV), 0.93)
  assert.equal(deriveEurPerUsd({ ENT05: [{ month: OCT, monthlyBudget: 1 }] }, NOV), undefined)

  const source = memorySource({ inputs: { ENT05: [{ month: NOV, monthlyBudget: 2_000 }] } })
  use({ ...source, saveInput: (corp, row) => (corp === 'ENT18' ? Promise.reject(new Error("The field or property 'EurPerUsd' does not exist")) : source.saveInput(corp, row)) })
  await loadInputs(['ENT05', 'ENT18'])
  assert.deepEqual(await saveEurPerUsd(['ENT05', 'ENT18'], 0.92), ['ENT18'])
  assert.deepEqual(source.saved.map((s) => ({ corp: s.corp, month: s.row.month, rate: s.row.eurPerUsd, budget: s.row.monthlyBudget })), [{ corp: 'ENT05', month: NOV, rate: 0.92, budget: 2_000 }])
  assert.equal(getInputsState().rows.ENT18?.some((r) => r.eurPerUsd !== undefined) ?? false, false) // 실패한 법인은 되돌린다
  assert.match(getInputsState().saveError ?? '', /EurPerUsd \/ EurPerUsdSetBy columns may be missing in FinOps_Inputs_ENT18 — run Setup again/)
  assert.equal(deriveEurPerUsd(getInputsState().rows, NOV), 0.92)
  setSourceForTests(undefined)
})
test('exchange rate source: Azure billing rate by default, a rate set by hand overrides it with who/when, and 0 goes back to Azure', async () => {
  const corpRow = (month: string, currency: string, rate?: number): UsageRow =>
    ({ rowKey: `${month}|corp`, month, billingCurrency: currency, ...(rate !== undefined ? { billingEurPerUsd: rate } : {}) }) as UsageRow
  const billing = deriveBillingFx([corpRow(OCT, 'EUR', 0.91), corpRow(NOV, 'EUR', 0.925), { ...corpRow('2026-12', 'EUR', 0.5) }], NOV)
  assert.deepEqual(billing, { month: NOV, currency: 'EUR', eurPerUsd: 0.925 }) // 미래 달은 보지 않는다
  assert.deepEqual(deriveBillingFx([corpRow(NOV, 'USD')], NOV), { month: NOV, currency: 'USD' }) // USD 청구 = 환율 없음
  assert.equal(deriveBillingFx([{ ...corpRow(NOV, 'EUR', 0.9), rowKey: `${NOV}|u1@contoso.com|p1` } as UsageRow], NOV), undefined) // 법인 요약 행만

  assert.deepEqual(resolveFxRate(billing, undefined), { rate: 0.925, source: 'azure', month: NOV, azureRate: 0.925, azureMonth: NOV, billingCurrency: 'EUR' })
  const manual = deriveManualFx({ ENT05: [{ month: NOV, eurPerUsd: 0.95, eurPerUsdSetBy: 'Alex Kim|2026-11-12T08:00:00.000Z' }] }, NOV)
  assert.deepEqual(manual, { rate: 0.95, month: NOV, by: 'Alex Kim', at: '2026-11-12T08:00:00.000Z' })
  assert.deepEqual(resolveFxRate(billing, manual), { rate: 0.95, source: 'manual', setBy: 'Alex Kim', setAt: '2026-11-12T08:00:00.000Z', azureRate: 0.925, azureMonth: NOV, billingCurrency: 'EUR' }) // 손 환율이 Azure 값을 덮어쓴다
  assert.equal(fxSourceLabel(resolveFxRate(billing, manual)), 'Set manually by Alex Kim · Nov 12, 2026')
  assert.equal(fxSourceLabel(resolveFxRate(billing, undefined)), 'Azure billing rate · Nov 2026')
  assert.deepEqual(resolveFxRate({ month: NOV, currency: 'USD' }, undefined), { source: 'none', billingCurrency: 'USD' })
  // 0 = Azure 로 돌아감: 지난달 손 환율보다 이번 달 0 행이 새로우면 손 환율 없음
  assert.equal(deriveManualFx({ ENT05: [{ month: OCT, eurPerUsd: 0.9 }, { month: NOV, eurPerUsd: 0 }] }, NOV), undefined)
  assert.equal(deriveManualFx({ ENT05: [{ month: NOV, eurPerUsd: 0, modified: '2026-11-02' }], ENT18: [{ month: NOV, eurPerUsd: 0.97, modified: '2026-11-03' }] }, NOV)?.rate, 0.97) // 같은 달이면 나중에 바뀐 행
  // 환율을 바꾼 시각(SetBy)이 Modified 보다 우선 — 예산 저장으로 Modified 만 늦어진 옛 손 환율이 되돌림을 이기지 않는다
  assert.equal(
    deriveManualFx({ ENT05: [{ month: NOV, eurPerUsd: 0, eurPerUsdSetBy: 'B|2026-11-05T00:00:00Z', modified: '2026-11-05T00:00:00Z' }], ENT18: [{ month: NOV, eurPerUsd: 0.95, eurPerUsdSetBy: 'A|2026-11-01T00:00:00Z', modified: '2026-11-09T00:00:00Z' }] }, NOV),
    undefined,
  )

  const source = memorySource({ inputs: { ENT05: [{ month: NOV, monthlyBudget: 2_000 }] } })
  use(source)
  await loadInputs(['ENT05', 'ENT18'])
  assert.deepEqual(await saveEurPerUsd(['ENT05', 'ENT18'], 0.95, 'Alex | Kim'), [])
  assert.ok(source.saved.every((s) => s.row.eurPerUsd === 0.95 && /^Alex \/ Kim\|\d{4}-\d{2}-\d{2}T/.test(s.row.eurPerUsdSetBy ?? ''))) // 이름의 | 는 구분자라 바꾼다
  assert.equal(source.saved.find((s) => s.corp === 'ENT05')?.row.monthlyBudget, 2_000) // 이번 달 다른 값은 그대로
  assert.equal(deriveManualFx(getInputsState().rows, NOV)?.by, 'Alex / Kim')
  assert.deepEqual(await saveEurPerUsd(['ENT05', 'ENT18'], 0, 'Alex Kim'), []) // Use Azure billing rate
  assert.equal(deriveManualFx(getInputsState().rows, NOV), undefined)
  assert.deepEqual(await saveEurPerUsd(['ENT05'], -1), ['ENT05']) // 음수는 저장하지 않는다
  setSourceForTests(undefined)
})
test('entity name column: read from and written to the SharePoint item; empty and missing columns read as no name', () => {
  const input: InputRow = { month: NOV, monthlyBudget: 2_000, entityName: 'ENT05 Sales' }
  assert.equal(inputToFields(input).EntityName, 'ENT05 Sales')
  assert.deepEqual(itemToInput({ ...inputToFields(input), ID: 3 }), { ...input, id: 3 })
  assert.ok(!('EntityName' in inputToFields({ month: NOV, monthlyBudget: 1 }))) // 이름이 없으면 열을 보내지 않는다 (열이 없는 리스트에서도 다른 저장이 된다)
  assert.equal(itemToInput({ Month: NOV, EntityName: '' })?.entityName, undefined)
  assert.equal(itemToInput({ Month: NOV, MonthlyBudget: 5 })?.entityName, undefined) // 열이 없는 리스트
})

test('consumption: a single entity is never "mixed"; the formula unit price equals the amount ÷ credits', async () => {
  use(world())
  for (const corp of ['ENT05', 'ENT18'] as const) {
    const c = await buildConsumption({ month: NOV, grain: 'monthly', countries: [corp], discountRate: inputs.discountRate, budgets: inputs.monthlyBudgetCredits })
    assert.equal(c.unitMixed, false, corp)
    assert.ok(near(c.unit * c.credits, c.estCost), corp)
  }
})

test('fmtCredits: credits show as rounded integers, tiny usage never reads as 0', () => {
  assert.equal(fmtCredits(9.3), '9')
  assert.equal(fmtCredits(1466.42), '1,466')
  assert.equal(fmtCredits(1234.6), '1,235')
  assert.equal(fmtCredits(0.5), '1')
  assert.equal(fmtCredits(0.49), '<1')
  assert.equal(fmtCredits(0.001), '<1')
  assert.equal(fmtCredits(0), '0')
  assert.equal(fmtCredits(25_000), '25,000')
  assert.equal(fmtCredits(0.4 + 0.4), '1') // 합계는 원래 값을 더한 뒤 한 번만 반올림
})
/** src/ 아래 문자열 리터럴·JSX 텍스트 중 pattern 에 걸리는 것 (import/export · import() 경로 제외) */
function textsMatching(pattern: RegExp, skip: (file: string) => boolean = () => false): string[] {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
  const found: string[] = []
  for (const file of walk('src').filter((f) => /\.tsx?$/.test(f) && !skip(f))) {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return // import('…') 경로도 화면 글자가 아니다
      const text = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node) ? node.text : ''
      if (pattern.test(text)) found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${text.trim().slice(0, 80)}`)
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return found
}

test('app text is English: no Korean in strings or JSX text under src/ (comments may stay Korean)', () => {
  assert.deepEqual(textsMatching(/[\uAC00-\uD7A3]/), [])
})

test('app text does not show repository file paths or internal constant names to customers', () => {
  // countries.ts 의 설정 검증 오류는 잘못된 설정을 고치는 개발자에게만 보이므로 제외
  const devTerms = /\b(?:src|docs|collector|tests)\/[\w./-]+\.(?:tsx?|md|mjs)\b|\b(?:DEFAULT_SITE_URL|CORP_DOMAINS|CORP_SUBSCRIPTIONS|Managed Runtime)\b|Play \/ preview/
  assert.deepEqual(textsMatching(devTerms, (f) => f.endsWith(join('config', 'countries.ts'))), [])
})

test('entitiesFromListTitles: an older site\'s organization lists (FinOps_EMEA) are not taken as an entity', () => {
  const titles = ['FinOps_EMEA', 'FinOps_Inputs_EMEA', 'FinOps_ENT2', 'FinOps_Inputs_ENT2', 'FinOps_ENT1', 'FinOps_Inputs_ENT1', 'FinOps_AllOrg', 'FinOps_Inputs_AllOrg', 'FinOps_Solo']
  assert.deepEqual(entitiesFromListTitles(titles).map((e) => e.code), ['ENT1', 'ENT2'])
})
