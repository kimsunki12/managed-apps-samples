// 수집기 테스트: Swagger 예시 모양의 픽스처 → 법인 분류 · RowKey · 일별 크레딧 · 월 값 · 적재 합치기 · HTTP · 인증 · CLI. 네트워크 없음.
import './support/entities.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { HttpError, createHttpApi } from '../collector/api.ts'
import { ARM_SCOPE, GRAPH_READ_SCOPES, GRAPH_WRITE_SCOPES, acquireTokens, assertSingleResource } from '../collector/auth.ts'
import { clearLogin, cachePath, dpapiProtector, loadLogin, plainProtector, saveLogin } from '../collector/tokenCache.ts'
import { collect, collectionWindow, type CollectOptions, type CollectResult, type StepReport } from '../collector/collect.ts'
import {
  BASELINE_ACCOUNT,
  BASELINE_POLICY,
  CASE_ENT05_COWORK_POLICY,
  CASE_USER,
  CASE_POWER_POLICY,
  CASE_SEED_ROWS,
  FIXTURE_COUNTRIES,
  FIXTURE_DOMAINS,
  FIXTURE_ENTITIES,
  FIXTURE_ENTITY_CODES,
  FIXTURE_TABLES,
  FIXTURE_TODAY,
  SHARED_DOMAIN_USER,
  LIST_PRICE,
  OUTSIDE_USER,
  PILOT_POLICY,
  UNCONFIRMED_USER,
  UNKNOWN_USER,
  countryDaily,
  createPolicyCaseApi,
  createFixtureApi,
  dailyCredits,
  fixtureBilledThrough,
  groupId,
  membersById,
  monthBilling,
  policyId,
  subscriptionId,
  userId,
  type FixtureCountry,
} from '../collector/fixtures.ts'
import { main } from '../collector/run.ts'
import { createRestSetupApi, errorMessage } from '../collector/spRest.ts'
import { totalRegionRow } from '../collector/region.ts'
import { GraphListSink, MemorySink, writeResult, type ListWriteReport, type Sink } from '../collector/sink.ts'
import { addBillingTotals, assignPolicies, billingRate, billingTotals, buildDirectory, corpSubscriptions, costPeriod, costSplit, directorySummary, lastBilledDay, matchPolicy, monthFromAny, parsePolicyResource, policyBillingEntries, policyCharges, policyWarnings } from '../collector/transform.ts'
import type { AzureSubscription, CollectorApi, CostQueryRequest, SpendingPolicy } from '../collector/types.ts'
import { CORP_DOMAINS, COUNTRY_CODES, setEntities, type CorpDomainTable, type CorpSubscriptionTable, type CountryCode } from '../src/config/countries.ts'
import type { SpApi } from '../src/data/sharepoint/setup.ts'
import { mergePolicyBilling, parsePolicyBilling, policyBillingJson } from '../src/data/policyBilling.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  ORG_LIST_TITLE,
  ORG_TOTAL,
  MONTHLY_VALUE_FIELDS,
  corpRowKey,
  dataListTitle,
  listCountFor,
  monthlyValueOf,
  parseRowKey,
  usageToFields,
  userRowKey,
  type RegionRow,
  type UsageRow,
} from '../src/data/schema.ts'
import { fixtureCollection, fixtureSource } from './support/fixtureSource.ts'

const at = (when = new Date(`${FIXTURE_TODAY}T03:00:00Z`)) => () => when
const corp = (code: CountryCode) => FIXTURE_COUNTRIES.find((c) => c.code === code) as FixtureCountry
const ENT05 = corp('ENT05')
const ENT18 = corp('ENT18')
/** 픽스처 표(FIXTURE_TABLES)로 수집한다 — 고객사 확인 중인 실제 도메인 · 구독 표에 기대지 않는다 */
const run = (api: CollectorApi = createFixtureApi(), today = FIXTURE_TODAY, extra: Partial<CollectOptions> = {}) =>
  collect(api, { today, days: 2, months: 2, now: () => new Date(`${today}T03:00:00Z`), ...FIXTURE_TABLES, ...extra })
const step = (r: CollectResult, name: string) => r.steps.find((s) => s.step === name) as StepReport
const rowOf = (r: CollectResult, c: CountryCode, key: string) => r.usage.find((u) => u.corp === c && u.row.rowKey === key)?.row
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-4, `${a} ≈ ${b}`)
/** 테스트 산출물은 저장소 안(node_modules/.tmp)에 만든다 */
const SCRATCH = fileURLToPath(new URL('../node_modules/.tmp/collector-tests', import.meta.url))
const scratch = (prefix: string) => {
  mkdirSync(SCRATCH, { recursive: true })
  return mkdtempSync(join(SCRATCH, prefix))
}
const ENT05_USER1_NOV = userRowKey('2026-11', userId(ENT05, 1), policyId(ENT05))

test('window: completed days only, current + previous month; no backfill option', () => {
  const w = collectionWindow({ today: '2026-11-11', days: 2, months: 2 })
  assert.deepEqual(w.days, ['2026-11-09', '2026-11-10'])
  assert.deepEqual(w.months, ['2026-10', '2026-11'])
  assert.deepEqual(collectionWindow({ today: '2026-11-01', days: 2, months: 2 }).days, ['2026-10-30', '2026-10-31']) // 1일에는 어제(전달 말일)까지
})

test('first run on empty lists: only the normal window is written (no backfill); --backfill-months is rejected', async () => {
  const sink = new MemorySink()
  await writeResult(sink, await run())
  const rows = sink.usage('ENT05')
  assert.deepEqual([...new Set(rows.map((r) => r.month))].sort(), ['2026-10', '2026-11']) // 6/1 부터 데이터가 있어도 이번 달 + 지난 달만
  assert.deepEqual([...new Set(rows.flatMap((r) => Object.keys(r.dailyCredits)))].sort(), ['10', '9']) // 일 값은 최근 2일만

  const lines: string[] = []
  assert.equal(await main(['--execute', '--backfill-months', '5'], { print: (m) => void lines.push(m), env: {}, now: at() }), 1)
  assert.match(lines.join('\n'), /--backfill-months was removed/)
})

test('classification: the mail domain (UPN when mail is empty) decides the entity — exact and case-insensitive; only confirmed domains; the rest is counted and skipped', async () => {
  const table: CorpDomainTable = {
    ENT05: { domains: ['ENT05.example.com'], confirmed: true },
    ENT18: { domains: ['ent18.example.com'], confirmed: true },
    ENT15: { domains: ['ent15.example.com'], confirmed: false },
  }
  const dir = buildDirectory(
    [
      { id: 'A', displayName: 'A', mail: 'a@Ent05.Example.COM', userPrincipalName: 'a.upn@ent18.example.com' }, // 대소문자 무시, 메일이 UPN 보다 먼저
      { id: 'B', displayName: 'B', mail: null, userPrincipalName: 'b@ent18.example.com' }, // 메일이 없으면 UPN
      { id: 'C', displayName: 'C', mail: 'c@sub.ent05.example.com' }, // 하위 도메인은 다른 도메인
      { id: 'D', displayName: 'D', mail: 'd@ent15.example.com' }, // 확인되지 않은 법인 → 분류하지 않고 따로 센다
      { id: 'E', displayName: 'E' }, // 메일 · UPN 없음
    ],
    table,
    {},
  )
  assert.deepEqual([...dir.values()].map((u) => u.corp), ['ENT05', 'ENT18', undefined, undefined, undefined])
  assert.deepEqual(dir.get('d')?.unconfirmed, ['ENT15'])
  assert.equal(directorySummary(dir), 'directory 5 users — by mail domain: ENT05 1, ENT18 1; unconfirmed entity: 1 (ENT15 1); not an entity: 2 ((no mail) 1, sub.ent05.example.com 1)')

  const r = await run()
  assert.ok(rowOf(r, 'ENT05', ENT05_USER1_NOV)) // 메일 도메인 "ENT05.Example.com"
  assert.ok(r.usage.some((u) => u.corp === 'ENT18' && u.row.userId === userId(ENT18, 2))) // 메일 없음 → UPN, 표 쪽 대소문자 "ENT18.Example.COM"
  const written = new Set(r.usage.map((u) => u.row.userId))
  for (const id of [OUTSIDE_USER, UNCONFIRMED_USER, SHARED_DOMAIN_USER, UNKNOWN_USER]) assert.ok(!written.has(id), id)
  assert.deepEqual(r.unclassified, { 'other.example.com': 1, '(not in directory)': 1 })
  assert.deepEqual(r.unconfirmed, { ENT15: 1, 'ENT01/ENT02': 1 }) // 임시 도메인 사용자 — 공용 도메인은 후보 법인 둘
  const notes = step(r, 'UserUsage').notes.join(' ')
  assert.match(notes, /unclassified: .*other\.example\.com 1/)
  assert.match(notes, /unconfirmed entity \(not written until its domain is confirmed\): .*ENT01\/ENT02 1/)
  assert.deepEqual(r.activeCorps, ['ENT04', 'ENT05', 'ENT08', 'ENT07', 'ENT12', 'ENT18'])
  assert.ok(r.usage.every((u) => r.activeCorps.includes(u.corp)))
  assert.ok(r.classifiedUsers.includes(userId(ENT05, 1).toLowerCase()))
  for (const id of [OUTSIDE_USER, UNCONFIRMED_USER]) assert.ok(!r.classifiedUsers.includes(id.toLowerCase()), id)
})

test('individual addresses in the entity table (EmailDomains with @) map users of a shared domain; other users of that domain are skipped and counted', async () => {
  const sharedUser = (id: string, address: string, mail = true) => ({ id, displayName: id, mail: mail ? address : null, userPrincipalName: address })
  const base = createFixtureApi()
  const shared: CollectorApi = {
    ...base,
    users: async () => [
      sharedUser('hq-admin', 'HqAdmin@contoso.onmicrosoft.com'), // 대소문자 무시
      sharedUser('site-owner', 'siteowner@contoso.onmicrosoft.com', false), // 메일 없음 → UPN
      sharedUser('alex', 'alexw@contoso.onmicrosoft.com'), // 표에 없는 주소
    ],
    userUsage: async () => ['hq-admin', 'site-owner', 'alex'].map((u) => ({ userId: u, consumedQuantity: 100, unit: 'copilotCredit' })),
  }
  const r = await run(shared, FIXTURE_TODAY, { domainTable: CORP_DOMAINS }) // 테스트 법인 표 (FIXTURE_ENTITIES — 개별 주소 포함)
  assert.deepEqual(r.usage.filter((u) => u.row.userId).map((u) => [u.corp, u.row.userId]), [['ENT05', 'site-owner'], ['ENT08', 'hq-admin']])
  assert.deepEqual(r.unclassified, { 'contoso.onmicrosoft.com': 1 })
  assert.match(step(r, 'Directory').notes.join(' '), /2 user\(s\) mapped by an individual email address/)

  // 개별 주소라도 법인이 판정에 쓰이지 않으면(confirmed: false) 미확정으로 센다
  const dir = buildDirectory([sharedUser('s', 'sk@contoso.onmicrosoft.com')], FIXTURE_DOMAINS, { 'sk@contoso.onmicrosoft.com': 'ENT15' })
  assert.deepEqual([dir.get('s')?.corp, dir.get('s')?.unconfirmed], [undefined, ['ENT15']])
})

test('rows: user|policy RowKey, a policy: row for a policy without users, a corp row per entity and month; DailyCredits keyed by UTC day', async () => {
  const r = await run()
  assert.equal(ENT05_USER1_NOV, `2026-11|${userId(ENT05, 1)}|${policyId(ENT05)}`)
  const row = rowOf(r, 'ENT05', ENT05_USER1_NOV) as UsageRow
  assert.deepEqual(row.dailyCredits, { '9': dailyCredits(ENT05, 1), '10': dailyCredits(ENT05, 1) })
  assert.deepEqual([row.userName, row.policyName, row.policyStatus, row.policyLimit, row.memberCount], ['User One ENT05', 'ENT05-ITS-POWER', 'enabled', 500_000, 2])

  const pilot = rowOf(r, 'ENT07', `2026-11|policy:${PILOT_POLICY}`) as UsageRow
  assert.deepEqual([pilot.dailyCredits, pilot.userId, pilot.policyName, pilot.policyLimit, pilot.memberCount], [{}, undefined, 'ENT07-PILOT-CAP', 10_000, 0])
  assert.equal(r.usage.filter((u) => parseRowKey(u.row.rowKey)?.kind === 'policy').length, 1) // 이번 달만, 사용자가 있는 정책은 없음
  const policyNotes = step(r, 'Policies').notes.join(' ')
  assert.match(policyNotes, /without an entity code .*Tenant wide baseline/)
  assert.match(policyNotes, /1 for an entity whose domain is not confirmed — no policy row \(ENT15-ITS-POWER\)/) // 비활성 법인의 정책 행은 쓰지 않는다
  assert.ok(!r.usage.some((u) => u.row.policyName === 'ENT15-ITS-POWER'))

  for (const c of r.activeCorps) for (const m of r.window.months) assert.deepEqual(rowOf(r, c, corpRowKey(m))?.dailyCredits, {}, `${c} ${m}`)
  assert.equal(r.usage.filter((u) => parseRowKey(u.row.rowKey)?.kind === 'corp').length, r.activeCorps.length * 2)
  for (const c of ['ENT15', 'ENT01', 'ENT02', 'ENT10'] as const) assert.ok(!r.usage.some((u) => u.corp === c), c) // 도메인이 확인되지 않은(픽스처 표에 없는) 법인에는 법인 행도 없다
  assert.ok(r.usage.every((u) => Object.values(u.row.dailyCredits).every((v) => v > 0)))
})

test('policies: Microsoft order — highest per-user limit (policy limit when unset) → largest policy limit → newest; inactive last; group and all-users policies compete alike; MemberCount', () => {
  const qty = (value?: number) => (value === undefined ? { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' } : { '@odata.type': '#microsoft.graph.limitedCostManagementQuantity', value, unit: 'copilotCredit' })
  const pol = (id: string, o: { allUsers?: boolean; status?: string; perUser?: number; period?: number; created?: string } = {}): SpendingPolicy => ({
    '@odata.type': `#microsoft.graph.${o.allUsers ? 'allUsersSpendingPolicy' : 'selectedGroupsSpendingPolicy'}`,
    id,
    displayName: id.toUpperCase(),
    status: o.status ?? 'enabled',
    periodLimit: qty(o.period),
    perUserLimit: qty(o.perUser),
    createdDateTime: o.created,
  })
  /** 모든 그룹 정책의 구성원인 사용자 한 명이 받는 정책 (각 경우 ID 순으로는 진 쪽이 먼저다) */
  const pick = (...raw: SpendingPolicy[]) => {
    const one = buildDirectory([{ id: 'U', displayName: 'U' }])
    return assignPolicies(raw, new Map(raw.map((p): [string, Set<string>] => [p.id, new Set(['u'])])), one).policyOf.get('u')
  }
  assert.equal(pick(pol('average', { perUser: 200, period: 9000 }), pol('high', { perUser: 300, period: 1000 })), 'high') // 1인당 한도 높은 것 (정책 한도보다 먼저)
  assert.equal(pick(pol('capped', { perUser: 300, period: 9000 }), pol('pool', { period: 400 })), 'pool') // 1인당 한도가 없으면 정책 한도(400)로 비교
  assert.equal(pick(pol('pool', { period: 250 }), pol('user-cap', { perUser: 300 })), 'user-cap') // 〃 무제한으로 보지 않는다
  assert.equal(pick(pol('capped', { perUser: 100_000 }), pol('open')), 'open') // 둘 다 무제한이면 가장 높다
  assert.equal(pick(pol('narrow', { perUser: 300, period: 1000 }), pol('wide', { perUser: 300, period: 2000 })), 'wide') // 동률 → 정책 한도 큰 것
  assert.equal(pick(pol('limited', { perUser: 300, period: 2000 }), pol('unlimited', { perUser: 300 })), 'unlimited') // 〃 무제한이 가장 크다
  assert.equal(pick(pol('earlier', { perUser: 300, created: '2026-01-01T00:00:00Z' }), pol('later', { perUser: 300, created: '2026-06-01T00:00:00Z' })), 'later') // 그래도 동률 → 최근 생성
  assert.equal(pick(pol('blank', { perUser: 300 }), pol('dated', { perUser: 300, created: '2026-01-01T00:00:00Z' })), 'dated') // 〃 생성일 없으면 뒤
  assert.equal(pick(pol('off', { status: 'disabled', perUser: 9000 }), pol('on', { perUser: 1 })), 'on') // 비활성은 뒤

  const dir = buildDirectory(['A', 'B', 'C'].map((id) => ({ id, displayName: id })))
  const raw = [pol('all', { allUsers: true, perUser: 500 }), pol('power', { perUser: 1000, period: 5000 }), pol('small', { perUser: 100 }), pol('off', { status: 'disabled', perUser: 9000 })]
  const members = new Map([['power', new Set(['a'])], ['small', new Set(['b'])], ['off', new Set(['c'])]])
  const out = assignPolicies(raw, members, dir)
  assert.equal(out.policyOf.get('a'), 'power') // 그룹 정책의 1인당 한도가 더 높다
  assert.equal(out.policyOf.get('b'), 'all') // 모든 사용자 정책이 그룹 정책을 이길 수 있다
  assert.equal(out.policyOf.get('c'), 'all') // 비활성 그룹 정책은 적용되지 않는다
  assert.equal(out.conflicts, 2) // 활성 정책 2개 이상: a · b
  assert.deepEqual(out.policies.map((p) => [p.id, p.memberCount, p.limit]), [['all', 2, undefined], ['power', 1, 5000], ['small', 1, undefined], ['off', 1, undefined]]) // PolicyLimit = periodLimit
})

test('monthly values: subscription, P3, unit price and costs are repeated on every row of the entity-month and on its corp row', async () => {
  const r = await run()
  const nov = r.usage.filter((u) => u.corp === 'ENT05' && u.row.month === '2026-11').map((u) => u.row)
  assert.equal(nov.length, 3) // 사용자 2 + 법인 행
  const b = monthBilling(ENT05, '2026-11')
  for (const row of nov) {
    assert.deepEqual([row.subscriptionName, row.p3Tier, row.p3Expiry, row.unitPrice], ['sub-ent05-cowork', ENT05.tier, '2027-05-31', LIST_PRICE])
    near(row.p3CoveredCost, b.coveredCost)
    near(row.p3UnusedCost, b.unusedCost)
    near(row.paygCost, b.paygCost)
    assert.equal(row.p3Utilization, Math.round((b.covered / b.p3Credits) * 1000) / 10)
  }
  const oct = rowOf(r, 'ENT05', '2026-10|corp') as UsageRow
  near(oct.p3CoveredCost, monthBilling(ENT05, '2026-10').coveredCost)
  const ent12 = rowOf(r, 'ENT12', '2026-11|corp') as UsageRow // 구독 · 예약 없는 (도메인이 확인된) 법인
  assert.deepEqual([ent12.unitPrice, ent12.p3Tier, ent12.subscriptionName, ent12.paygCost], [LIST_PRICE, 0, undefined, undefined])
  const subNotes = step(r, 'Subscriptions').notes.join(' ')
  assert.match(subNotes, /1 not in the subscription table skipped: Other workload \(/)
  assert.match(subNotes, /1 of an entity whose domain is not confirmed skipped: sub-ent15-cowork \(.*\) → ENT15/)
})

test('subscriptions: the subscription ID table decides the entity (GUID case-insensitive, never the name); unknown and not-confirmed ones are skipped and listed', () => {
  const table: CorpSubscriptionTable = {
    ENT05: { id: 'AAAAAAAA-0000-4000-8000-00000000000A' },
    ENT18: { id: 'bbbbbbbb-0000-4000-8000-00000000000b' },
    ENT07: { id: 'dddddddd-0000-4000-8000-00000000000d' },
    ENT15: { id: 'cccccccc-0000-4000-8000-00000000000c' },
  }
  const sub = (subscriptionId: string, displayName: string): AzureSubscription => ({ id: `/subscriptions/${subscriptionId}`, subscriptionId, displayName, state: 'Enabled' })
  const res = corpSubscriptions(
    [sub('aaaaaaaa-0000-4000-8000-00000000000a', 'sub-a'), sub('BBBBBBBB-0000-4000-8000-00000000000B', 'sub-b'), sub('cccccccc-0000-4000-8000-00000000000c', 'sub-c'), sub('eeeeeeee-0000-4000-8000-00000000000e', 'sub-ent05-cowork')],
    table,
    ['ENT05', 'ENT18', 'ENT07'],
  )
  assert.deepEqual(res.subs.map((s) => [s.corp, s.name, s.id]), [['ENT05', 'sub-a', 'aaaaaaaa-0000-4000-8000-00000000000a'], ['ENT18', 'sub-b', 'bbbbbbbb-0000-4000-8000-00000000000b']])
  assert.deepEqual(res.unknown, ['sub-ent05-cowork (eeeeeeee-0000-4000-8000-00000000000e)']) // 이름의 법인 코드는 쓰지 않는다
  assert.deepEqual(res.inactive, ['sub-c (cccccccc-0000-4000-8000-00000000000c) → ENT15'])
  assert.deepEqual(res.missing, ['ENT07 dddddddd-0000-4000-8000-00000000000d'])
  assert.deepEqual(corpSubscriptions([], { ENT07: { id: 'dddddddd-0000-4000-8000-00000000000d', placeholder: true } }, ['ENT07']).missing, []) // 가짜 ID 는 "응답에 없음"으로 세지 않는다
})

test('placeholder subscription IDs: exactly one warning per run while the table has them; none with real IDs', async () => {
  const logs: string[] = []
  const placeholder: CorpSubscriptionTable = { ENT05: { id: subscriptionId(ENT05), placeholder: true }, ENT18: { id: subscriptionId(ENT18), placeholder: true }, ENT08: { id: subscriptionId(corp('ENT08')) } }
  const r = await run(undefined, FIXTURE_TODAY, { subscriptionTable: placeholder, log: (m) => void logs.push(m) })
  assert.deepEqual(r.warnings.filter((w) => !w.includes("policy '")), ['Subscription table has 2 placeholder IDs (ENT05, ENT18) — cost and P3 values will be empty until real IDs are filled (FinOps_Entities.SubscriptionIds)']) // 다른 법인 정책 경고는 따로
  assert.equal(logs.filter((l) => l.includes('placeholder IDs')).length, 1)
  assert.deepEqual((await run(undefined, FIXTURE_TODAY, { subscriptionTable: { ENT05: { id: subscriptionId(ENT05) } } })).warnings, [])
})

test('costs: every cost query counts Copilot credits only (MeterCategory "Microsoft Copilot Studio"), so other Azure costs in the same subscription are left out', async () => {
  const base = createFixtureApi()
  const bodies: CostQueryRequest[] = []
  await run({ ...base, costQuery: async (sub, body) => (bodies.push(body), base.costQuery(sub, body)) })
  assert.ok(bodies.length > 0)
  for (const b of bodies) assert.deepEqual(b.dataset.filter, { dimensions: { name: 'MeterCategory', operator: 'In', values: ['Microsoft Copilot Studio'] } })
})

test('workflow test subscriptions: the test table overrides the entity table (GUID case-insensitive), is no longer counted as a placeholder, and is flagged in the step notes', async () => {
  const subscriptionTable: CorpSubscriptionTable = { ...FIXTURE_TABLES.subscriptionTable, ENT05: { id: subscriptionId(ENT05), placeholder: true } }
  const plain = await run(undefined, FIXTURE_TODAY, { subscriptionTable })
  const r = await run(undefined, FIXTURE_TODAY, { subscriptionTable, testSubscriptions: { ENT05: { id: subscriptionId(ENT05).toUpperCase() } } })
  assert.match(plain.warnings.join(' '), /\bENT05\b/)
  assert.doesNotMatch(r.warnings.join(' '), /\bENT05\b/)
  assert.equal(rowOf(r, 'ENT05', '2026-11|corp')?.subscriptionName, 'sub-ent05-cowork')
  assert.match(step(r, 'Subscriptions').notes.join(' '), /1 mapped by the workflow input table tables\.testSubscriptions/)
  assert.doesNotMatch(step(plain, 'Subscriptions').notes.join(' '), /testSubscriptions/)
})

test('transforms: Amortized cost split, month parsing', () => {
  const split = costSplit(
    {
      columns: [{ name: 'Cost', type: 'Number' }, { name: 'PricingModel', type: 'String' }, { name: 'ChargeType', type: 'String' }, { name: 'BillingMonth', type: 'Datetime' }],
      rows: [[10, 'Reservation', 'Usage', '2026-11-01T00:00:00'], [4, 'Reservation', 'UnusedReservation', '2026-11-01T00:00:00'], [3, 'OnDemand', 'Usage', '2026-11-01T00:00:00'], [99, 'OnDemand', 'Usage', '2026-10-01T00:00:00'], [50, 'Reservation', 'Purchase', '2026-11-01T00:00:00']],
    },
    '2026-11',
  )
  assert.deepEqual(split, { p3CoveredCost: 10, p3UnusedCost: 4, paygCost: 3 })
  assert.equal(monthFromAny(20261101), '2026-11')
  assert.equal(monthFromAny('2026-11-01T00:00:00'), '2026-11')
})

test('Azure billing rate: Cost ÷ CostUSD for EUR billing only (6 decimals, sane range); USD, mixed and missing CostUSD give no rate', () => {
  const cols = (usd: boolean) => [{ name: 'Cost', type: 'Number' }, ...(usd ? [{ name: 'CostUSD', type: 'Number' }] : []), { name: 'PricingModel', type: 'String' }, { name: 'ChargeType', type: 'String' }, { name: 'UsageDate', type: 'Number' }, { name: 'Currency', type: 'String' }]
  const eur = { columns: cols(true), rows: [[9, 10, 'OnDemand', 'Usage', 20261105, 'EUR'], [4.5, 5, 'Reservation', 'Usage', 20261106, 'EUR'], [99, 100, 'OnDemand', 'Usage', 20261101, 'EUR']] } // 11-01 = 10월 사용분
  const totals = billingTotals(eur, '2026-11')
  assert.deepEqual(totals, { EUR: { cost: 13.5, costUsd: 15 } })
  assert.deepEqual(billingRate(totals), { currency: 'EUR', eurPerUsd: 0.9 })
  assert.deepEqual(costSplit(eur, '2026-11'), { p3CoveredCost: 5, p3UnusedCost: 0, paygCost: 10 }) // 저장 금액은 USD
  assert.deepEqual(billingRate(addBillingTotals(totals, { EUR: { cost: 1, costUsd: 1 } })), { currency: 'EUR', eurPerUsd: 0.90625 }) // 구독 합계
  assert.deepEqual(billingRate({ USD: { cost: 5, costUsd: 5 } }), { currency: 'USD' })
  assert.deepEqual(billingRate({ USD: { cost: 5, costUsd: 5 }, EUR: { cost: 4, costUsd: 5 } }), { currency: 'MIXED' })
  assert.deepEqual(billingRate({ EUR: { cost: 30, costUsd: 10 } }), { currency: 'EUR' }) // 3.0 은 범위 밖
  assert.deepEqual(billingRate(billingTotals({ columns: cols(false), rows: [[9.2, 'OnDemand', 'Usage', 20261105, 'EUR']] }, '2026-11')), { currency: 'EUR', nonUsdWithoutUsd: true })
  assert.deepEqual(billingRate({}), {})
})

test('Azure billing rate in a run: CostUSD is asked for; EUR billing stores the rate and currency on every corp row and keeps USD amounts; a billing account without CostUSD falls back to Cost only', async () => {
  const base = createFixtureApi()
  const plain = await run(base)
  const eurApi: CollectorApi = {
    ...base,
    costQuery: async (sub, body) => {
      const res = await base.costQuery(sub, body)
      if (!('totalCostUSD' in body.dataset.aggregation)) return res
      const iCur = res.columns.findIndex((c) => c.name === 'Currency')
      return { columns: [res.columns[0], { name: 'CostUSD', type: 'Number' }, ...res.columns.slice(1)], rows: res.rows.map((r) => [Math.round(Number(r[0]) * 0.91 * 1e6) / 1e6, r[0], ...r.slice(1, iCur), 'EUR', ...r.slice(iCur + 1)]) }
    },
  }
  const r = await run(eurApi)
  const corpRow = rowOf(r, 'ENT05', '2026-11|corp') as UsageRow
  assert.equal(corpRow.billingCurrency, 'EUR')
  near(corpRow.billingEurPerUsd ?? NaN, 0.91)
  assert.equal(rowOf(r, 'ENT18', '2026-11|corp')?.billingEurPerUsd, corpRow.billingEurPerUsd) // 청구 계정 전체 값: 모든 법인 요약 행에 같은 값
  near(corpRow.paygCost, (rowOf(plain, 'ENT05', '2026-11|corp') as UsageRow).paygCost ?? NaN) // 금액은 USD 그대로
  assert.match(step(r, 'Costs').notes.join(' '), /2026-11: billed in EUR — Azure billing rate 1 USD = 0\.91/)
  assert.equal((rowOf(plain, 'ENT05', '2026-11|corp') as UsageRow).billingCurrency, undefined) // USD 청구면 열을 쓰지 않는다 (Setup 재실행 전 리스트에서도 쓰기 성공)
  assert.equal((rowOf(plain, 'ENT05', '2026-11|corp') as UsageRow).billingEurPerUsd, undefined)

  const asked: boolean[] = []
  const noUsd: CollectorApi = {
    ...base,
    costQuery: async (sub, body) => {
      const usd = 'totalCostUSD' in body.dataset.aggregation
      asked.push(usd)
      if (usd) throw new Error('400 Bad Request — Invalid aggregation column CostUSD')
      return base.costQuery(sub, body)
    },
  }
  const fb = await run(noUsd)
  assert.equal(step(fb, 'Costs').error, undefined)
  const usdAsked = asked.filter((x) => x).length
  assert.ok(usdAsked >= 1 && usdAsked <= 4 && asked.length > usdAsked * 2) // 거절된 뒤의 쿼리는 Cost 만 (동시에 나간 4개까지만 CostUSD)
  assert.match(step(fb, 'Costs').notes.join(' '), /CostUSD is not available for this billing account/)
  near((rowOf(fb, 'ENT05', '2026-11|corp') as UsageRow).paygCost ?? NaN, (rowOf(plain, 'ENT05', '2026-11|corp') as UsageRow).paygCost ?? NaN)

  const down: CollectorApi = { ...base, costQuery: async () => Promise.reject(new Error('400 Bad Request — subscription disabled')) }
  const failed = await run(down)
  assert.match(step(failed, 'Costs').error ?? '', /subscription disabled/) // Cost 만으로도 안 되면 원래 오류
  assert.doesNotMatch(step(failed, 'Costs').notes.join(' '), /CostUSD is not available/)
})

test('billing lag (③): Azure records usage one day later, so a month is UsageDate 2nd → 1st of next month (capped at today); the last billed day is the latest usage row − 1 day', () => {
  assert.deepEqual(costPeriod('2026-11', '2026-11-15'), { from: '2026-11-02', to: '2026-11-15' })
  assert.deepEqual(costPeriod('2026-10', '2026-11-15'), { from: '2026-10-02', to: '2026-11-01' })
  // 2026-11 실측: 사용 11-11 → UsageDate 11-12 $0.135 · 11-12 → 11-13 $14.529 · 11-13 → 11-14 $3.019 · 11-14 → 11-15 $0.179. UsageDate 11-01 은 10-31 사용분
  const daily = {
    columns: [{ name: 'Cost', type: 'Number' }, { name: 'PricingModel', type: 'String' }, { name: 'ChargeType', type: 'String' }, { name: 'UsageDate', type: 'Number' }],
    rows: [[2.5, 'OnDemand', 'Usage', 20261101], [0.135, 'OnDemand', 'Usage', 20261112], [14.529, 'OnDemand', 'Usage', 20261113], [3.019, 'OnDemand', 'Usage', 20261114], [0.179, 'OnDemand', 'Usage', 20261115]],
  }
  assert.deepEqual(costSplit(daily, '2026-11'), { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 17.862 })
  assert.deepEqual(costSplit(daily, '2026-10'), { p3CoveredCost: 0, p3UnusedCost: 0, paygCost: 2.5 })
  assert.equal(lastBilledDay(daily), '2026-11-14')
})

test('policy billing (①·②): the cost row ResourceId names the billed policy (lower-case name or GUID); a policy billed to one entity and used by another is warned, never moved', () => {
  const hmdSub = subscriptionId(ENT05)
  const hmeSub = subscriptionId(corp('ENT08'))
  const res = (sub: string, account: string) => `/subscriptions/${sub}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/${account}`
  const ENT05_COWORK = '00000000-0000-4000-8000-0000000000e5'
  const ENT08_COWORK = 'c0c0c0c0-0000-4000-8000-0000000000c1'
  assert.deepEqual(parsePolicyResource(res(hmeSub.toUpperCase(), 'power user policy')), { subscription: hmeSub, account: 'power user policy' })
  assert.deepEqual(parsePolicyResource(res(hmdSub, ENT05_COWORK.toUpperCase())), { subscription: hmdSub, account: ENT05_COWORK })
  assert.equal(parsePolicyResource(`/subscriptions/${hmdSub}/providers/microsoft.capacity/reservationorders/1`), undefined)

  const policies = [
    { id: ENT05_COWORK, name: 'ENT05 Cowork Policy' },
    { id: ENT08_COWORK, name: 'ENT08 Cowork Policy' },
    { id: 'p-power', name: 'Power User Policy' },
    { id: 'p-all-1', name: 'All Users Policy' },
    { id: 'p-all-2', name: 'all users policy' },
  ]
  assert.equal(matchPolicy(ENT05_COWORK, policies)?.name, 'ENT05 Cowork Policy')
  assert.equal(matchPolicy('power user policy', policies)?.id, 'p-power')
  assert.equal(matchPolicy('all users policy', policies), undefined) // 같은 이름이 둘이면 맞추지 않는다

  // 사례 11-13 사용분: ENT08 Cowork Policy 생성 전후로 power user policy · c0c0c0c0… 로 나뉘어 청구 (사용 순간의 정책 기준)
  const daily = {
    columns: [{ name: 'Cost', type: 'Number' }, { name: 'ResourceId', type: 'String' }, { name: 'UsageDate', type: 'Number' }],
    rows: [[1.698, res(hmeSub, 'power user policy'), 20261114], [1.321, res(hmeSub, ENT08_COWORK), 20261114], [0.179, res(hmdSub, ENT05_COWORK), 20261115], [9, res(hmdSub, ENT05_COWORK), 20261101]],
  }
  assert.deepEqual(
    policyCharges(daily, '2026-11').map((c) => `${c.subscription === hmdSub ? 'ENT05' : 'ENT08'} ${c.account} ${c.cost}`).sort(),
    [`ENT05 ${ENT05_COWORK} 0.179`, `ENT08 ${ENT08_COWORK} 1.321`, 'ENT08 power user policy 1.698'].sort(),
  )

  const { entries, unmatched } = policyBillingEntries(
    [{ account: ENT05_COWORK, to: 'ENT05' }, { account: ENT08_COWORK, to: 'ENT08' }, { account: 'power user policy', to: 'ENT08' }, { account: 'deleted policy', to: 'ENT08' }],
    policies,
    [{ policyId: ENT05_COWORK.toUpperCase(), corp: 'ENT05' }, { policyId: ENT08_COWORK, corp: 'ENT05' }, { policyId: 'p-power', corp: 'ENT08' }, { policyId: 'p-power', corp: 'ENT05' }],
  )
  assert.deepEqual(unmatched, ['deleted policy'])
  assert.deepEqual(policyWarnings('2026-11', entries), [
    "2026-11: policy 'ENT08 Cowork Policy' is billed to ENT08's subscription but was used by ENT05 users — ENT08 pays for that usage (warning only; amounts are not moved)",
    "2026-11: policy 'Power User Policy' is billed to ENT08's subscription but is also used by ENT05 users — ENT08 pays for that usage (warning only; amounts are not moved)",
  ])

  // 수집기는 최근 며칠만 보므로 사용 법인은 기존 값과 합친다 (청구 법인 · 이름은 이번 값)
  const prev = policyBillingJson([{ account: 'power user policy', id: 'p-power', name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05'] }, { account: ENT05_COWORK, to: ['ENT05'], usedBy: ['ENT05'] }])
  assert.deepEqual(parsePolicyBilling(mergePolicyBilling(prev, [{ account: 'power user policy', to: ['ENT08'], usedBy: ['ENT08'] }])), [
    { account: ENT05_COWORK, to: ['ENT05'], usedBy: ['ENT05'] },
    { account: 'power user policy', id: 'p-power', name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05', 'ENT08'] },
  ])
  assert.equal(parsePolicyBilling('not json'), undefined)
})

test('policy billing in a run: an ENT04 user on the all-users policy billed to ENT08 → one warning and a PolicyBilling entry on both corp rows; BilledThrough = the day before yesterday', async () => {
  const r = await run()
  const sink = new MemorySink()
  await writeResult(sink, r) // 경고는 쓰기 뒤의 행(옮긴 날 포함)으로 낸다
  assert.deepEqual(
    r.warnings.filter((w) => w.includes("policy '")),
    ["2026-11: policy 'Tenant wide baseline' is billed to ENT08's subscription but was used by ENT04 users — ENT08 pays for that usage (warning only; amounts are not moved)"],
  )
  const corpRow = (c: CountryCode) => sink.usage(c).find((x) => x.rowKey === '2026-11|corp')
  assert.equal(corpRow('ENT04')?.billedThrough, fixtureBilledThrough())
  assert.equal(fixtureBilledThrough(), '2026-11-09')
  const expected = { account: BASELINE_ACCOUNT, id: BASELINE_POLICY, name: 'Tenant wide baseline', to: ['ENT08'], usedBy: ['ENT04'] }
  // 다른 법인 사용분 크레딧(BilledThrough 까지)은 청구 법인(ENT08) 행에만
  assert.deepEqual(parsePolicyBilling(corpRow('ENT04')?.policyBilling)?.find((e) => e.account === BASELINE_ACCOUNT), expected)
  assert.deepEqual(parsePolicyBilling(corpRow('ENT08')?.policyBilling)?.find((e) => e.account === BASELINE_ACCOUNT), { ...expected, credits: { ENT04: 1000 } })
  assert.equal(parsePolicyBilling(corpRow('ENT05')?.policyBilling)?.some((e) => e.account === BASELINE_ACCOUNT), false)
  assert.match(step(r, 'Costs').notes.join(' '), /Azure has billed usage through 2026-11-09 \(it records usage 1 day later/)
})

test('per-day policy (case 2026-11): usage goes to the policy of its day — 11-12, filed under ENT05 Cowork (created 11-13 05:05Z), moves to Power User in one normal run; 11-14 stays; ENT08 is warned that ENT05 used Power User', async () => {
  const sink = new MemorySink()
  await sink.write(dataListTitle('ENT05'), CASE_SEED_ROWS.map((row) => ({ key: row.rowKey, fields: usageToFields(row) })))
  const user1Days = () => Object.fromEntries(sink.usage('ENT05').filter((x) => x.userId === CASE_USER && x.month === '2026-11').map((x) => [x.policyName, x.dailyCredits]))
  assert.deepEqual(user1Days(), { 'Power User Policy': { '11': 9.3 }, 'ENT05 Cowork Policy': { '12': 777.758, '14': 17.9 } })

  const r = await run(createPolicyCaseApi('2026-11-15'), '2026-11-15') // 13 · 14일 — 11-12 는 수집 창 밖이다
  assert.deepEqual(rowOf(r, 'ENT05', userRowKey('2026-11', CASE_USER, CASE_ENT05_COWORK_POLICY))?.dailyCredits, { '14': 17.9 })
  assert.deepEqual(rowOf(r, 'ENT05', userRowKey('2026-11', userId(ENT05, 2), CASE_ENT05_COWORK_POLICY))?.dailyCredits, { '13': dailyCredits(ENT05, 2), '14': dailyCredits(ENT05, 2) }) // 만든 날(11-13)은 새 정책
  await writeResult(sink, r)
  assert.deepEqual(user1Days(), { 'Power User Policy': { '11': 9.3, '12': 777.758 }, 'ENT05 Cowork Policy': { '14': 17.9 } })

  const powerUser = { account: 'power user policy', id: CASE_POWER_POLICY, name: 'Power User Policy', to: ['ENT08'], usedBy: ['ENT05'] }
  const powerUserOf = (c: CountryCode) => parsePolicyBilling(sink.usage(c).find((x) => x.rowKey === '2026-11|corp')?.policyBilling)?.find((e) => e.account === 'power user policy')
  assert.deepEqual(powerUserOf('ENT05'), powerUser)
  assert.deepEqual(powerUserOf('ENT08'), { ...powerUser, credits: { ENT05: 787.058 } }) // ENT08 비용에 든 ENT05 사용분 (11-11 9.3 + 11-12 777.758)
  assert.ok(r.warnings.includes("2026-11: policy 'Power User Policy' is billed to ENT08's subscription but was used by ENT05 users — ENT08 pays for that usage (warning only; amounts are not moved)"), r.warnings.join('\n'))
  assert.deepEqual(r.warnings.filter((w) => w.includes('was created')), [
    "2026-11-13: 1 user(s) (ENT05) used credits on the day policy 'ENT05 Cowork Policy' was created (2026-11-13T05:05:00Z) — usage is daily and cannot be split at that time, so the whole day is shown under 'ENT05 Cowork Policy'; part of it may have been billed to the previous policy (check the bill)",
  ])

  // 한 번 기록한 날은 정책이 바뀌어도 그 행에 남는다: User1 가 ENT05 Cowork 그룹에서 빠진 뒤 다시 수집한 11-14 는 ENT05 Cowork 행, 새 날 11-15 는 Power User 행
  await writeResult(sink, await run(createPolicyCaseApi('2026-11-16', { coworkMembers: [userId(ENT05, 2)] }), '2026-11-16'))
  assert.deepEqual(user1Days(), { 'Power User Policy': { '11': 9.3, '12': 777.758, '15': 5 }, 'ENT05 Cowork Policy': { '14': 17.9 } })
})

test('resource-based spending policy (e.g. Copilot Studio workflows on the Default environment) is not a user policy: no user gets it, no policy row, a note; its billed account only gets a note', async () => {
  const base = createFixtureApi()
  const RESOURCE = 'f00dcafe-0000-4000-8000-000000000001'
  const api: CollectorApi = {
    ...base,
    policies: async () => [
      ...(await base.policies()),
      { '@odata.type': '#microsoft.graph.resourceSpendingPolicy', id: RESOURCE, displayName: 'Default env workflows', status: 'enabled', periodLimit: { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' } },
    ],
    costQuery: async (sub, body) => {
      const r = await base.costQuery(sub, body)
      if (sub !== subscriptionId(ENT05) || !body.dataset.grouping.some((g) => g.name === 'ResourceId')) return r
      return { ...r, rows: [...r.rows, [1.5, `/subscriptions/${sub}/resourcegroups/copilot-credits-rg/providers/microsoft.powerplatform/accounts/${RESOURCE}`, 20261110, 'USD']] }
    },
  }
  const r = await run(api)
  assert.ok(rowOf(r, 'ENT05', ENT05_USER1_NOV)) // 무제한 한도지만 사용자 후보가 아니다 → 그룹 정책 그대로
  assert.ok(!r.usage.some((u) => u.row.rowKey.includes(RESOURCE)) && !r.policies.some((p) => p.id === RESOURCE))
  assert.match(step(r, 'Policies').notes.join(' '), /1 policy\(ies\) excluded from user assignment \(not a user policy — e\.g\. resource-based\): Default env workflows \[resourceSpendingPolicy\]/)
  const notes = step(r, 'PolicyBilling').notes.join(' ')
  assert.match(notes, new RegExp(`1 billed account\\(s\\) belong to a policy excluded from user assignment \\(not a user policy\\): ${RESOURCE}`))
  assert.doesNotMatch(notes, /not matched to a current policy/)
  const untyped = { id: 'x', displayName: 'X', status: 'enabled', periodLimit: { '@odata.type': '#microsoft.graph.unlimitedCostManagementQuantity', unit: 'copilotCredit' } } as SpendingPolicy
  assert.deepEqual(assignPolicies([untyped], new Map(), buildDirectory([{ id: 'U', displayName: 'U' }])).excluded, [{ id: 'x', name: 'X', type: '' }]) // 형식이 없으면 전체 사용자 정책으로 보지 않는다
})

// ── 적재 (합치기) ────────────────────────────────────────────────────────────
test('sink: re-collecting overwrites only the collected days and keeps the others; an identical run writes nothing', async () => {
  const sink = new MemorySink()
  const first = await writeResult(sink, await run())
  assert.equal(first.find((x) => x.list === 'FinOps_ENT05')?.created, 4) // 10월 법인 행 + 11월 사용자 2 · 법인 행

  const base = createFixtureApi('2026-11-12')
  const late: CollectorApi = { ...base, userUsage: async (day) => (await base.userUsage(day)).map((u) => (day === '2026-11-10' && u.userId === userId(ENT05, 1) ? { ...u, consumedQuantity: 7777 } : u)) }
  await writeResult(sink, await run(late, '2026-11-12')) // 10 · 11일
  const rows = sink.usage('ENT05').filter((x) => x.rowKey === ENT05_USER1_NOV)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].dailyCredits, { '9': dailyCredits(ENT05, 1), '10': 7777, '11': dailyCredits(ENT05, 1) })

  const again = await writeResult(sink, await run(late, '2026-11-12'))
  assert.ok(again.every((x) => x.created === 0 && x.updated === 0 && x.failed === 0), JSON.stringify(again))
})

test('Department · PolicyPerUserLimit · ConfiguredUsers: user rows carry the Entra department and the policy per-user limit; the current-month corp row (and FinOps_AllOrg, summed) carries the people the active policies cover; a changed department is written', async () => {
  const r = await run()
  const one = rowOf(r, 'ENT05', ENT05_USER1_NOV) as UsageRow
  const two = rowOf(r, 'ENT05', userRowKey('2026-11', userId(ENT05, 2), policyId(ENT05))) as UsageRow
  assert.deepEqual([one.department, two.department], ['Sales', undefined])
  assert.deepEqual([one.policyLimit, one.policyPerUserLimit], [500_000, 100_000])
  assert.equal(r.usage.find((u) => u.corp === 'ENT04' && u.row.policyName === 'Tenant wide baseline')?.row.policyPerUserLimit, 5_000)
  assert.equal(rowOf(r, 'ENT07', `2026-11|policy:${PILOT_POLICY}`)?.policyPerUserLimit, undefined) // 1인당 한도 없음 = 비움

  // 활성 전체 사용자 정책(Tenant wide baseline)이 있으면 법인 전원 (사용자 2명 + 그 법인의 테스트 사용자 표 항목)
  assert.equal(rowOf(r, 'ENT05', '2026-11|corp')?.configuredUsers, 2)
  assert.equal(rowOf(r, 'ENT05', '2026-10|corp')?.configuredUsers, undefined) // 이번 달만
  // 그룹 정책뿐이면 그룹 전이 구성원만 (ENT04 그룹에는 1번 사용자만 있다)
  const base = createFixtureApi()
  const groupsOnly = await run({ ...base, policies: async () => (await base.policies()).filter((p) => p.id !== BASELINE_POLICY) })
  assert.deepEqual([rowOf(groupsOnly, 'ENT05', '2026-11|corp')?.configuredUsers, rowOf(groupsOnly, 'ENT04', '2026-11|corp')?.configuredUsers], [2, 1])

  const sink = new MemorySink()
  await writeResult(sink, r)
  const corps = sink.region().filter((x) => x.month === '2026-11' && x.corp !== ORG_TOTAL)
  assert.ok(corps.length > 0 && corps.every((x) => typeof x.configuredUsers === 'number'))
  assert.equal(regionOf(sink, '2026-11', ORG_TOTAL)?.configuredUsers, corps.reduce((s, x) => s + (x.configuredUsers ?? 0), 0))
  const moved: CollectorApi = { ...base, users: async () => (await base.users()).map((u) => (u.id === userId(ENT05, 1) ? { ...u, department: 'Marketing' } : u)) }
  const again = await writeResult(sink, await run(moved))
  assert.equal(sink.usage('ENT05').find((x) => x.rowKey === ENT05_USER1_NOV)?.department, 'Marketing')
  assert.equal(again.find((x) => x.list === 'FinOps_ENT05')?.updated, 1)
})

test('policy change mid-month: new days go to a new row (new RowKey, "none" without a policy); the old row keeps its days and is not rewritten', async () => {
  const sink = new MemorySink()
  await writeResult(sink, await run()) // 9 · 10일: ENT05-ITS-POWER
  const old = sink.usage('ENT05').find((x) => x.rowKey === ENT05_USER1_NOV) as UsageRow

  const base = createFixtureApi('2026-11-13')
  const moved: CollectorApi = {
    ...base,
    policies: async () => (await base.policies()).filter((p) => p.id !== BASELINE_POLICY),
    groupMembers: async (g) => (g === groupId(ENT05) ? membersById([userId(ENT05, 2)]) : base.groupMembers(g)),
  }
  const r = await run(moved, '2026-11-13') // 11 · 12일: 정책 없음
  const noneKey = `2026-11|${userId(ENT05, 1)}|none`
  assert.equal(userRowKey('2026-11', userId(ENT05, 1), undefined), noneKey)
  assert.ok(rowOf(r, 'ENT05', noneKey))
  await writeResult(sink, r)

  const mine = sink.usage('ENT05').filter((x) => x.userId === userId(ENT05, 1))
  assert.deepEqual(mine.map((x) => x.rowKey).sort(), [ENT05_USER1_NOV, noneKey].sort())
  const kept = mine.find((x) => x.rowKey === ENT05_USER1_NOV) as UsageRow
  assert.deepEqual([kept.dailyCredits, kept.modified, kept.policyName], [old.dailyCredits, old.modified, 'ENT05-ITS-POWER'])
  const fresh = mine.find((x) => x.rowKey === noneKey) as UsageRow
  assert.deepEqual([fresh.dailyCredits, fresh.policyName, fresh.memberCount], [{ '11': dailyCredits(ENT05, 1), '12': dailyCredits(ENT05, 1) }, undefined, undefined])
  assert.equal(sink.usage('ENT05').find((x) => x.userId === userId(ENT05, 2))?.memberCount, 1) // 정책 값은 현재 값
})

test('failures never become 0: a failed day or cost query is left out, and the stored values stay', async () => {
  const sink = new MemorySink()
  await writeResult(sink, await run())
  const before = sink.usage('ENT05')

  const base = createFixtureApi()
  const broken: CollectorApi = {
    ...base,
    userUsage: async (day) => (day === '2026-11-10' ? Promise.reject(new Error('503 unavailable')) : base.userUsage(day)),
    costQuery: async (sub, body) => (sub === subscriptionId(ENT05) ? Promise.reject(new Error('403 forbidden')) : base.costQuery(sub, body)),
  }
  const r = await run(broken)
  assert.match(step(r, 'UserUsage').error ?? '', /2026-11-10 503 unavailable/)
  assert.match(step(r, 'Costs').error ?? '', /403 forbidden/)
  assert.deepEqual(r.collected.userDays, ['2026-11-09'])
  assert.deepEqual(rowOf(r, 'ENT05', ENT05_USER1_NOV)?.dailyCredits, { '9': dailyCredits(ENT05, 1) })
  const corpRow = rowOf(r, 'ENT05', '2026-11|corp') as UsageRow
  assert.deepEqual([corpRow.subscriptionName, corpRow.p3CoveredCost, corpRow.p3UnusedCost, corpRow.paygCost], ['sub-ent05-cowork', undefined, undefined, undefined])

  const reports = await writeResult(sink, r)
  assert.ok(reports.every((x) => x.failed === 0))
  assert.deepEqual(sink.usage('ENT05'), before) // 10일 값 · 비용 그대로, 다시 쓰지도 않는다
})

test('sink: a list that does not exist is reported with "run Setup first"; the other lists are still written', async () => {
  const sink = new MemorySink({ lists: ALL_LIST_TITLES.filter((t) => t !== 'FinOps_ENT18') })
  const reports = await writeResult(sink, await run())
  const uk = reports.find((x) => x.list === 'FinOps_ENT18')
  assert.equal(uk?.failed, 4)
  assert.match(uk?.errors[0] ?? '', /FinOps_ENT18 does not exist .*run Setup first/)
  assert.equal(reports.find((x) => x.list === 'FinOps_ENT05')?.created, 4)
  const org = reports.find((x) => x.list === ORG_LIST_TITLE)
  assert.equal(org?.failed, 0) // 건너뛴 법인은 경고
  assert.match(org?.notes?.join(' ') ?? '', /ENT18: FinOps_ENT18 could not be read/)
  assert.ok(!sink.region().some((r) => r.corp === 'ENT18'))
})

// ── 조직 총괄 FinOps_AllOrg ────────────────────────────────────────────────
const regionOf = (sink: MemorySink, month: string, c: string) => sink.region().find((r) => r.rowKey === `${month}|${c}`)
const orgReport = (reports: ListWriteReport[]) => reports.find((x) => x.list === ORG_LIST_TITLE)
const counts = (r: ListWriteReport | undefined) => r && { created: r.created, updated: r.updated, failed: r.failed }
/** 픽스처 도메인 표에서 확인된 법인 수 (ENT08 · ENT05 · ENT18 · ENT07 · ENT04 · ENT12) */
const CONFIRMED = Object.values(FIXTURE_TABLES.domainTable).filter((d) => d?.confirmed).length
/** 리스트 안에서 언제나: 합계 행 = 그 달 법인 행의 합 */
function assertTotalIsSum(sink: MemorySink, month: string) {
  const rows = sink.region().filter((r) => r.month === month)
  const corps = rows.filter((r) => r.corp !== ORG_TOTAL)
  const totals = rows.filter((r) => r.corp === ORG_TOTAL)
  assert.equal(totals.length, 1, month)
  const total = totals[0]
  const days = [...new Set(corps.flatMap((r) => Object.keys(r.dailyCredits)))].sort()
  assert.deepEqual(Object.keys(total.dailyCredits).sort(), days)
  for (const d of days) near(total.dailyCredits[d], corps.reduce((s, r) => s + (r.dailyCredits[d] ?? 0), 0))
  assert.equal(total.activeUsers, corps.reduce((s, r) => s + (r.activeUsers ?? 0), 0))
  for (const f of ['p3CoveredCost', 'p3UnusedCost', 'paygCost'] as const) {
    const values = corps.map((r) => r[f]).filter((v) => v !== undefined)
    if (values.length) near(total[f], values.reduce((s, v) => s + v, 0))
    else assert.equal(total[f], undefined)
  }
  assert.deepEqual([total.subscriptionName, total.p3Tier, total.p3Expiry, total.p3Utilization], [undefined, undefined, undefined, undefined])
  return { total, corps }
}

test('FinOps_AllOrg: month × entity rows from the entity list\'s final state (also days outside the 2-day window) + an ALL total row = sum of the corp rows; a re-run writes nothing', async () => {
  const sink = new MemorySink()
  const first = await writeResult(sink, await run()) // 9 · 10일
  assert.deepEqual(counts(orgReport(first)), { created: CONFIRMED * 2 + 2, updated: 0, failed: 0 }) // 확인된 법인 6 × 2달 + 합계 2
  assert.ok(!sink.region().some((r) => r.corp === 'ENT15')) // 임시 도메인 법인은 유럽 리스트에도 없다

  const base = createFixtureApi('2026-11-12')
  const late: CollectorApi = { ...base, userUsage: async (day) => (await base.userUsage(day)).map((u) => (day === '2026-11-10' && u.userId === userId(ENT05, 1) ? { ...u, consumedQuantity: 7777 } : u)) }
  const second = await writeResult(sink, await run(late, '2026-11-12')) // 10 · 11일만 다시 읽는다
  assert.equal(orgReport(second)?.created, 0)
  assert.equal(orgReport(second)?.failed, 0)

  const ent05 = regionOf(sink, '2026-11', 'ENT05') as RegionRow
  const d1 = dailyCredits(ENT05, 1)
  const d2 = dailyCredits(ENT05, 2)
  assert.deepEqual(Object.keys(ent05.dailyCredits).sort(), ['10', '11', '9'])
  near(ent05.dailyCredits['9'], d1 + d2) // 이번 수집 범위 밖 → 법인 리스트의 기존 행에서
  near(ent05.dailyCredits['10'], 7777 + d2)
  near(ent05.dailyCredits['11'], d1 + d2)
  assert.equal(ent05.activeUsers, 2)
  const list = sink.usage('ENT05').filter((r) => r.month === '2026-11')
  for (const f of MONTHLY_VALUE_FIELDS) assert.equal(ent05[f], monthlyValueOf(list, f) ?? undefined, f) // 앱과 같은 규칙 (가장 최근에 바뀐 값, 합치지 않는다)
  assert.deepEqual([ent05.subscriptionName, ent05.p3Tier, ent05.unitPrice], ['sub-ent05-cowork', ENT05.tier, LIST_PRICE])
  const oct = regionOf(sink, '2026-10', 'ENT05') as RegionRow
  assert.deepEqual([oct.dailyCredits, oct.activeUsers], [{}, 0]) // 10월은 법인 행뿐
  near(oct.p3CoveredCost, monthBilling(ENT05, '2026-10').coveredCost)

  for (const month of ['2026-10', '2026-11']) {
    const { total, corps } = assertTotalIsSum(sink, month)
    assert.equal(corps.length, CONFIRMED)
    assert.equal(total.unitPrice, LIST_PRICE)
  }
  assert.ok((regionOf(sink, '2026-11', ORG_TOTAL)?.activeUsers ?? 0) >= 2)

  const again = await writeResult(sink, await run(late, '2026-11-12'))
  assert.deepEqual(counts(orgReport(again)), { created: 0, updated: 0, failed: 0 })
  assert.equal(orgReport(again)?.unchanged, CONFIRMED * 2 + 2)
})

test('FinOps_AllOrg: ActiveUsers counts a user once even when a policy change split them into two rows', async () => {
  const sink = new MemorySink()
  await writeResult(sink, await run())
  const base = createFixtureApi('2026-11-13')
  const moved: CollectorApi = {
    ...base,
    policies: async () => (await base.policies()).filter((p) => p.id !== BASELINE_POLICY),
    groupMembers: async (g) => (g === groupId(ENT05) ? membersById([userId(ENT05, 2)]) : base.groupMembers(g)),
  }
  await writeResult(sink, await run(moved, '2026-11-13'))
  assert.equal(sink.usage('ENT05').filter((r) => r.month === '2026-11' && r.userId === userId(ENT05, 1)).length, 2)
  const ent05 = regionOf(sink, '2026-11', 'ENT05') as RegionRow
  assert.equal(ent05.activeUsers, 2)
  assert.deepEqual(Object.keys(ent05.dailyCredits).sort(), ['10', '11', '12', '9'])
  assertTotalIsSum(sink, '2026-11')
})

test('FinOps_AllOrg: an entity list that cannot be read keeps its previous regional row (warning, not a failure); the total still equals the corp rows', async () => {
  const sink = new MemorySink()
  await writeResult(sink, await run())
  const before = regionOf(sink, '2026-11', 'ENT18') as RegionRow
  const blocked: Sink = {
    describe: () => 'memory (FinOps_ENT18 403)',
    readUsage: (c, m) => (c === 'ENT18' ? Promise.reject(new Error('403 Forbidden')) : sink.readUsage(c, m)),
    readRegion: (m) => sink.readRegion(m),
    write: (list, ops) => sink.write(list, ops),
  }
  const reports = await writeResult(blocked, await run(createFixtureApi('2026-11-12'), '2026-11-12'))
  const org = orgReport(reports)
  assert.equal(org?.failed, 0)
  assert.match(org?.notes?.join(' ') ?? '', /ENT18: FinOps_ENT18 could not be read — kept the previous FinOps_AllOrg row\(s\) of ENT18/)
  assert.deepEqual(regionOf(sink, '2026-11', 'ENT18'), before) // 11일 없음, 다시 쓰지 않았다
  assert.ok('11' in (regionOf(sink, '2026-11', 'ENT05')?.dailyCredits ?? {}))
  const { total } = assertTotalIsSum(sink, '2026-11') // 남긴 ENT18 행까지 더한 합계
  near(total.dailyCredits['9'], countryDaily(ENT05) + COUNTRY_CODES.filter((c) => c !== 'ENT05').reduce((s, c) => s + (regionOf(sink, '2026-11', c)?.dailyCredits['9'] ?? 0), 0))

  await writeResult(sink, await run(createFixtureApi('2026-11-12'), '2026-11-12')) // 다시 읽히면 따라잡는다
  assert.deepEqual(Object.keys(regionOf(sink, '2026-11', 'ENT18')?.dailyCredits ?? {}).sort(), ['10', '11', '9'])
  assertTotalIsSum(sink, '2026-11')
})

test('FinOps_AllOrg total: UnitPrice only when every entity has the same one, otherwise blank with a warning', () => {
  const row = (corp: CountryCode, unitPrice?: number): RegionRow => ({ rowKey: `2026-11|${corp}`, month: '2026-11', corp, dailyCredits: { '1': 1.5 }, activeUsers: 1, unitPrice, paygCost: 2 })
  const same = totalRegionRow('2026-11', [row('ENT05', 0.01), row('ENT18', 0.01), row('ENT01')])
  assert.deepEqual(same.notes, [])
  assert.deepEqual(
    [same.row.rowKey, same.row.corp, same.row.dailyCredits, same.row.activeUsers, same.row.unitPrice, same.row.paygCost, same.row.p3CoveredCost],
    [`2026-11|${ORG_TOTAL}`, ORG_TOTAL, { '1': 4.5 }, 3, 0.01, 6, undefined],
  )
  const mixed = totalRegionRow('2026-11', [row('ENT05', 0.01), row('ENT18', 0.012)])
  assert.equal(mixed.row.unitPrice, undefined)
  assert.match(mixed.notes.join(' '), /UnitPrice differs between entities \(ENT05 0.01, ENT18 0.012\)/)
})

// ── HTTP ────────────────────────────────────────────────────────────────────
function fakeFetch(handler: (url: URL, init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: { url: string; method: string; auth?: string }[] = []
  const impl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const headers = init.headers as Record<string, string> | undefined
    calls.push({ url: url.toString(), method: init.method ?? 'GET', auth: headers?.Authorization })
    const r = handler(url, init)
    const text = r.body === undefined ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body)
    return new Response(text, { status: r.status ?? 200, headers: r.headers })
  }) as typeof fetch
  return { impl, calls }
}

test('sink (Graph): reads one month by the Month filter, writes PATCH/POST in $batch of 20 with retries, and a missing list says "run Setup first"', async () => {
  const existing: UsageRow = { rowKey: ENT05_USER1_NOV, month: '2026-11', userId: userId(ENT05, 1), dailyCredits: { '9': 1 } }
  const filters: (string | null)[] = []
  const writes: { method: string; url: string }[] = []
  let throttledOnce = false
  const f = fakeFetch((url, init) => {
    const p = url.pathname
    if (p.includes('/sites/example.sharepoint.com:')) return { body: { id: 'site-1' } }
    if (p.endsWith('/sites/site-1/lists')) return { body: { value: [{ id: 'list-ent05', displayName: 'FinOps_ENT05' }] } }
    if (p.endsWith('/lists/list-ent05/items') && (init.method ?? 'GET') === 'GET') {
      filters.push(url.searchParams.get('$filter'))
      return { body: { value: [{ id: '7', lastModifiedDateTime: '2026-11-10T00:00:00Z', fields: usageToFields(existing) }] } }
    }
    if (p.endsWith('/$batch')) {
      const reqs = (JSON.parse(String(init.body)) as { requests: { id: string; method: string; url: string }[] }).requests
      return {
        body: {
          responses: reqs.map((r) => {
            if (r.method === 'POST' && !throttledOnce) {
              throttledOnce = true
              return { id: r.id, status: 429, body: {} }
            }
            writes.push({ method: r.method, url: r.url })
            return { id: r.id, status: r.method === 'POST' ? 201 : 200, body: {} }
          }),
        },
      }
    }
    return { status: 500 }
  })
  const sink = new GraphListSink({ token: 'T', siteUrl: 'https://example.sharepoint.com/sites/finops', fetchImpl: f.impl, sleep: async () => {} })
  const rows = await sink.readUsage('ENT05', '2026-11')
  assert.deepEqual([rows[0].id, rows[0].modified, rows[0].dailyCredits], [7, '2026-11-10T00:00:00Z', { '9': 1 }])
  assert.deepEqual(filters, ["fields/Month eq '2026-11'"])

  const ops = [{ id: 7, key: ENT05_USER1_NOV, fields: { DailyCredits: '{"9":2}' } }, ...Array.from({ length: 25 }, (_, i) => ({ key: `k${i}`, fields: { Title: `k${i}` } }))]
  const out = await sink.write('FinOps_ENT05', ops)
  assert.deepEqual([out.created, out.updated, out.failed], [25, 1, 0])
  assert.ok(writes.some((w) => w.method === 'PATCH' && w.url.endsWith('/items/7/fields')))
  assert.equal(f.calls.filter((c) => c.url.endsWith('/$batch')).length, 3) // 20 + 6, 429 한 건 재시도
  await assert.rejects(sink.readUsage('ENT01', '2026-11'), /List FinOps_ENT01 does not exist on https:\/\/example\.sharepoint\.com\/sites\/finops — run Setup first/)
})

test('http: tokens per host, nextLink paging, Retry-After, basic profile selected (no companyName), missing tokens', async () => {
  const sleeps: number[] = []
  let throttled = false
  const f = fakeFetch((url) => {
    if (url.pathname.endsWith('/users')) return url.searchParams.get('$skiptoken') ? { body: { value: [{ id: 'b' }] } } : { body: { value: [{ id: 'a', mail: 'a@ent05.example.com' }], '@odata.nextLink': `${url.origin}${url.pathname}?$skiptoken=1` } }
    if (url.pathname.endsWith('/subscriptions')) {
      if (!throttled) {
        throttled = true
        return { status: 429, headers: { 'Retry-After': '7' } }
      }
      return { body: { value: [{ subscriptionId: 's1', displayName: 'sub-ent05-cowork', state: 'Enabled' }], nextLink: null } }
    }
    if (url.host === 'prices.azure.com') return { body: { Items: [{ currencyCode: 'USD', retailPrice: 0.01, meterName: 'm' }], NextPageLink: null } }
    return { status: 404, body: { error: 'nope' } }
  })
  const api = createHttpApi({ tokens: { graph: 'G', arm: 'A' }, fetchImpl: f.impl, sleep: async (ms) => void sleeps.push(ms) })
  const users = await api.users()
  assert.deepEqual(users.map((u) => [u.id, u.mail]), [['a', 'a@ent05.example.com'], ['b', undefined]])
  assert.match(decodeURIComponent(f.calls[0].url), /\$select=id,displayName,mail,userPrincipalName,department(&|$)/)
  assert.equal(f.calls[0].auth, 'Bearer G')
  assert.equal((await api.subscriptions()).length, 1)
  assert.deepEqual(sleeps, [7000])
  assert.equal(f.calls.find((c) => c.url.includes('management.azure.com'))?.auth, 'Bearer A')
  assert.equal((await api.retailPrices()).length, 1)
  assert.equal(f.calls.find((c) => c.url.includes('prices.azure.com'))?.auth, undefined) // 소매가는 공개 API

  const noToken = createHttpApi({ tokens: {}, fetchImpl: f.impl })
  await assert.rejects(noToken.users(), /No Microsoft Graph token/)
  await assert.rejects(noToken.subscriptions(), /No Azure Resource Manager token/)
})

test('http: usage reports use endDate = startDate + 1 and fall back to the same day if the API rejects it', async () => {
  const f = fakeFetch((url) => {
    const { searchParams: q } = url
    if (q.get('startDate') !== q.get('endDate')) return { status: 400, body: 'endDate must equal startDate' }
    return { body: { value: [{ userId: 'u', consumedQuantity: 1 }] } }
  })
  const api = createHttpApi({ tokens: { graph: 'G' }, fetchImpl: f.impl })
  assert.equal((await api.userUsage('2026-11-09')).length, 1)
  assert.match(f.calls[0].url, /startDate=2026-11-09&endDate=2026-11-10/)
  assert.match(f.calls[1].url, /startDate=2026-11-09&endDate=2026-11-09/)
  await api.userUsage('2026-11-08') // 성공한 형식을 기억한다
  assert.equal(f.calls.length, 3)
  await assert.rejects(createHttpApi({ tokens: { graph: 'G' }, fetchImpl: fakeFetch(() => ({ status: 403, body: 'denied' })).impl }).userUsage('2026-11-09'), (e: unknown) => e instanceof HttpError && e.status === 403)
})

test('http: cost query follows nextLink with the same body and merges pages', async () => {
  const bodies: unknown[] = []
  const f = fakeFetch((url, init) => {
    bodies.push(init.body)
    const page2 = url.searchParams.get('page') === '2'
    return { body: { properties: { columns: [{ name: 'Cost', type: 'Number' }], rows: [[page2 ? 2 : 1]], nextLink: page2 ? null : `${url.origin}${url.pathname}?page=2` } } }
  })
  const api = createHttpApi({ tokens: { arm: 'A' }, fetchImpl: f.impl })
  const res = await api.costQuery('sub', { type: 'AmortizedCost', timeframe: 'Custom', timePeriod: { from: '2026-11-01', to: '2026-11-10' }, dataset: { granularity: 'Monthly', aggregation: {}, grouping: [] } })
  assert.deepEqual(res.rows, [[1], [2]])
  assert.equal(bodies[0], bodies[1])
  assert.ok(f.calls.every((c) => c.method === 'POST'))
})

test('http: a 401 refreshes the token and carries on; group members are transitive users with paging', async () => {
  const f = fakeFetch((url, init) => {
    const headers = init.headers as Record<string, string>
    if (headers.Authorization !== 'Bearer new') return { status: 401, body: 'expired' }
    if (url.pathname.endsWith('/groups/g1/transitiveMembers/microsoft.graph.user')) return url.searchParams.get('$skiptoken') ? { body: { value: [{ id: 'u3' }] } } : { body: { value: [{ id: 'u1' }, { id: 'u2' }], '@odata.nextLink': `${url.origin}${url.pathname}?$skiptoken=2` } }
    return { body: { value: [{ id: 'u' }] } }
  })
  const tokens = { graph: 'old' }
  let refreshes = 0
  const api = createHttpApi({ tokens, fetchImpl: f.impl, refresh: async () => { refreshes++; return { graph: 'new' } } })
  assert.equal((await api.users()).length, 1)
  assert.equal(refreshes, 1)
  assert.equal(tokens.graph, 'new')
  assert.deepEqual((await api.groupMembers('g1')).map((u) => u.id), ['u1', 'u2', 'u3'])
  assert.match(decodeURIComponent(f.calls.find((c) => c.url.includes('transitiveMembers'))?.url ?? ''), /\$select=id,mail,userPrincipalName&/)
})

// ── 인증 ────────────────────────────────────────────────────────────────────
test('auth: env tokens win; otherwise ONE device-code login (Graph scopes only), then refresh for Azure; the sign-in is saved for later runs', async () => {
  const env = { GRAPH_ACCESS_TOKEN: 'g', ARM_ACCESS_TOKEN: 'a' }
  assert.deepEqual(await acquireTokens({ env, need: { graph: true, arm: true, sharepoint: true } }), { graph: 'g', arm: 'a', sharepoint: 'g', via: 'env' })
  await assert.rejects(acquireTokens({ env: {}, need: { graph: true, arm: false, sharepoint: false } }), /Missing GRAPH_ACCESS_TOKEN/)

  const form: Record<string, string>[] = []
  let polls = 0
  const f = fakeFetch((url, init) => {
    const body = Object.fromEntries(new URLSearchParams(String(init.body)))
    form.push(body)
    if (url.pathname.endsWith('/devicecode')) return { body: { device_code: 'dc', user_code: 'ABCD', message: 'Go to /device and enter ABCD', interval: 1, expires_in: 600 } }
    if (body.grant_type?.includes('device_code')) return ++polls < 2 ? { status: 400, body: { error: 'authorization_pending' } } : { body: { access_token: 'ignored', refresh_token: 'r1' } }
    if (body.grant_type === 'refresh_token') {
      const arm = body.scope.includes('management.azure.com')
      return { body: { access_token: arm ? 'arm-token' : 'graph-token', refresh_token: `r-${form.length}` } }
    }
    return { status: 400, body: { error: 'bad' } }
  })
  const lines: string[] = []
  const dir = scratch('auth-')
  const cache = { path: join(dir, 'login'), protector: plainProtector }
  try {
    const t = await acquireTokens({ env: {}, tenant: 'tenant', clientId: 'own-app', cache, need: { graph: true, arm: true, sharepoint: true }, fetchImpl: f.impl, sleep: async () => {}, print: (m) => lines.push(m) })
    assert.deepEqual({ graph: t.graph, arm: t.arm, sharepoint: t.sharepoint, via: t.via }, { graph: 'graph-token', arm: 'arm-token', sharepoint: 'graph-token', via: 'device-code' })
    assert.match(lines[0], /ABCD/)
    const login = form[0]
    assert.equal(login.client_id, 'own-app')
    assert.match(login.scope, /CopilotCostManagement-UserData\.Read\.All/)
    assert.match(login.scope, /User\.Read\.All/) // department 는 기본 프로필(User.ReadBasic.All) 밖이다
    assert.doesNotMatch(login.scope, /User\.ReadBasic\.All/)
    assert.match(login.scope, /Sites\.ReadWrite\.All/)
    assert.doesNotMatch(login.scope, /management\.azure\.com/) // 디바이스 코드 요청에는 리소스가 하나만 (AADSTS28000 방지)
    assert.match(form.at(-1)?.scope ?? '', /user_impersonation/)
    assert.ok(loadLogin(cache.path, plainProtector)?.refreshToken.startsWith('r-'))

    // 다음 실행: 저장된 로그인으로 갱신 — 디바이스 코드 요청이 없다
    const before = form.length
    const again = await acquireTokens({ env: {}, tenant: 'tenant', clientId: 'own-app', cache, need: { graph: true, arm: true, sharepoint: true }, fetchImpl: f.impl, sleep: async () => {}, print: (m) => lines.push(m) })
    assert.equal(again.via, 'saved-login')
    assert.ok(form.slice(before).every((b) => b.grant_type === 'refresh_token'))
    assert.ok(lines.some((l) => /saved sign-in/.test(l)))
    const renewed = await again.refresh?.()
    assert.equal(renewed?.graph, 'graph-token')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auth: a token request may name one resource only; an expired saved login falls back to a new device code', async () => {
  assert.doesNotThrow(() => assertSingleResource([...GRAPH_READ_SCOPES, ...GRAPH_WRITE_SCOPES, 'offline_access']))
  assert.doesNotThrow(() => assertSingleResource([ARM_SCOPE, 'offline_access']))
  assert.throws(() => assertSingleResource([...GRAPH_READ_SCOPES, ARM_SCOPE]), /one resource only/)

  const dir = scratch('auth-')
  try {
    const cache = { path: join(dir, 'login'), protector: plainProtector }
    saveLogin(cache.path, { refreshToken: 'stale', tenant: 't', clientId: 'c', savedAt: '2026-01-01T00:00:00Z' }, plainProtector)
    const f = fakeFetch((url, init) => {
      const body = Object.fromEntries(new URLSearchParams(String(init.body)))
      if (body.grant_type === 'refresh_token' && body.refresh_token === 'stale') return { status: 400, body: { error: 'invalid_grant', error_description: 'AADSTS70043: The refresh token has expired' } }
      if (url.pathname.endsWith('/devicecode')) return { body: { device_code: 'dc', user_code: 'ZZZZ', message: 'enter ZZZZ', interval: 1 } }
      if (body.grant_type?.includes('device_code')) return { body: { refresh_token: 'fresh' } }
      return { body: { access_token: 'tok', refresh_token: 'fresh2' } }
    })
    const lines: string[] = []
    const t = await acquireTokens({ env: {}, tenant: 't', clientId: 'c', cache, need: { graph: true, arm: false, sharepoint: false }, fetchImpl: f.impl, sleep: async () => {}, print: (m) => lines.push(m) })
    assert.equal(t.via, 'device-code')
    assert.ok(lines.some((l) => /could not be refreshed/.test(l)))
    assert.equal(loadLogin(cache.path, plainProtector)?.refreshToken, 'fresh2')

    // Azure 동의가 없으면 Graph 는 계속, Azure 는 사유와 함께 빠진다
    const noArm = fakeFetch((_url, init) => {
      const body = Object.fromEntries(new URLSearchParams(String(init.body)))
      if (body.scope?.includes('management.azure.com')) return { status: 400, body: { error: 'invalid_grant', error_description: 'AADSTS65001: not consented\r\nTrace ID: x' } }
      return { body: { access_token: 'graph', refresh_token: 'r' } }
    })
    saveLogin(cache.path, { refreshToken: 'ok', tenant: 't', clientId: 'c', savedAt: '2026-01-01T00:00:00Z' }, plainProtector)
    const partial = await acquireTokens({ env: {}, tenant: 't', clientId: 'c', cache, need: { graph: true, arm: true, sharepoint: false }, fetchImpl: noArm.impl, sleep: async () => {}, print: () => {} })
    assert.equal(partial.graph, 'graph')
    assert.equal(partial.arm, undefined)
    assert.match(partial.armError ?? '', /AADSTS65001/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('token cache: save / load / forget; DPAPI round trip on Windows', () => {
  const dir = scratch('cache-')
  try {
    const path = cachePath('client-1', dir)
    assert.equal(loadLogin(path, plainProtector), undefined)
    saveLogin(path, { refreshToken: 'secret-refresh', tenant: 't', clientId: 'client-1', savedAt: 'now' }, plainProtector)
    assert.equal(loadLogin(path, plainProtector)?.refreshToken, 'secret-refresh')
    assert.equal(clearLogin(path), true)
    assert.equal(loadLogin(path, plainProtector), undefined)
    if (process.platform === 'win32') {
      saveLogin(path, { refreshToken: 'secret-refresh', tenant: 't', clientId: 'client-1', savedAt: 'now' }, dpapiProtector)
      assert.ok(!readFileSync(path, 'utf8').includes('secret-refresh'), 'the token must not be stored in plain text')
      assert.equal(loadLogin(path, dpapiProtector)?.refreshToken, 'secret-refresh')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auth: --setup asks for the SharePoint resource alone (one resource per token request) and says so when consent is missing', async () => {
  const requests: string[] = []
  const impl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    const params = new URLSearchParams(String(init.body ?? ''))
    requests.push(`${url.split('/').pop()} ${params.get('scope') ?? ''}`)
    if (url.endsWith('/devicecode')) return Response.json({ device_code: 'dc', user_code: 'ABC', verification_uri: 'https://x', interval: 0, expires_in: 60 })
    if (params.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') return Response.json({ access_token: 'a', refresh_token: 'r1' })
    if (params.get('scope')?.includes('AllSites.Manage')) return Response.json({ error: 'invalid_grant', error_description: 'AADSTS65001: no consent\nTrace ID' }, { status: 400 })
    return Response.json({ access_token: 'g', refresh_token: 'r2' })
  }) as typeof fetch
  const tokens = await acquireTokens({ env: {}, tenant: 't', clientId: 'c', cache: null, need: { graph: false, arm: false, sharepoint: true, spRest: true }, spOrigin: 'https://t.sharepoint.com', fetchImpl: impl, sleep: async () => undefined, print: () => undefined })
  assert.equal(tokens.spRest, undefined)
  assert.match(tokens.spRestError ?? '', /AllSites\.Manage needs admin consent.*AADSTS65001: no consent/)
  assert.ok(requests.some((r) => r.includes('https://t.sharepoint.com/AllSites.Manage offline_access')))
  for (const r of requests) assert.doesNotThrow(() => assertSingleResource(r.split(' ').slice(1)))
})

test('spRest: builds site-relative URLs with the SharePoint token, refreshes on 401, retries 429, and unwraps SharePoint error messages', async () => {
  let token = 'old'
  const seen: { url: string; auth: string; accept: string; ifMatch?: string }[] = []
  let first = true
  let throttled = false
  const sleeps: number[] = []
  const impl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const headers = init.headers as Record<string, string>
    seen.push({ url: String(input), auth: headers.Authorization, accept: headers.Accept, ifMatch: headers['IF-MATCH'] })
    if (String(input).includes('/401')) {
      if (first) {
        first = false
        return new Response('', { status: 401 })
      }
      return Response.json({ ok: 1 })
    }
    if (String(input).includes('/429') && !throttled) {
      throttled = true
      return new Response('', { status: 429, headers: { 'retry-after': '3' } })
    }
    if (String(input).includes('/bad')) return Response.json({ 'odata.error': { code: 'x', message: { lang: 'en-US', value: 'Access denied.\nmore' } } }, { status: 403 })
    return Response.json({ value: [1] })
  }) as typeof fetch
  const api = createRestSetupApi({ token: () => token, refresh: async () => (token = 'new'), fetchImpl: impl, sleep: async (ms) => void sleeps.push(ms) })
  const ok = await api.http('https://t.sharepoint.com/sites/x/', { method: 'GET', uri: '/401' })
  assert.equal(ok.ok, true)
  assert.deepEqual(seen.map((s) => [s.url, s.auth]), [['https://t.sharepoint.com/sites/x/401', 'Bearer old'], ['https://t.sharepoint.com/sites/x/401', 'Bearer new']])
  assert.equal(seen[0].accept, 'application/json;odata=nometadata')
  assert.equal((await api.http('https://t.sharepoint.com', { method: 'GET', uri: '429', verbose: true })).ok, true)
  assert.deepEqual(sleeps, [3000])
  assert.equal(seen.at(-1)?.accept, 'application/json;odata=verbose')
  const denied = await api.http('https://t.sharepoint.com', { method: 'DELETE', uri: 'bad', headers: { 'IF-MATCH': '*' } })
  assert.deepEqual([denied.ok, denied.status, denied.message], [false, 403, 'Access denied.'])
  assert.equal(seen.at(-1)?.ifMatch, '*')
  const posted = await api.postItem('https://t.sharepoint.com/sites/x', "My'List", { Title: 'a' })
  assert.equal(posted.ok, true)
  assert.equal(seen.at(-1)?.url, "https://t.sharepoint.com/sites/x/_api/web/lists/getbytitle('My''List')/items")
  assert.equal(errorMessage({ error: { message: 'plain' } }, 'fallback'), 'plain')
  assert.equal(errorMessage(undefined, 'fallback'), 'fallback')
})

// ── CLI ─────────────────────────────────────────────────────────────────────
test('cli: plan runs offline on the fixture; execute merges into the lists; dry-run writes JSON; failures set the exit code; no site → asks for --site-url', async (t) => {
  t.after(() => setEntities(FIXTURE_ENTITIES)) // main 이 tables 로 법인 표를 바꾼다
  const lines: string[] = []
  const print = (m: string) => void lines.push(m)
  assert.equal(await main([], { print, env: {}, now: at() }), 0)
  const plan = lines.join('\n')
  assert.match(plan, /PLAN — nothing was called/)
  assert.match(plan, /groupMembers\s+\d+/)
  assert.match(plan, /FinOps_ENT05\s+4 rows\s+user=2 policy=0 corp=2/)
  assert.match(plan, /FinOps_ENT07\s+5 rows\s+user=2 policy=1 corp=2/)
  assert.match(plan, /User\.Read\.All/)
  assert.match(plan, /Target: \(set --site-url\) → lists FinOps_<entity> of the 18 entities \(ENT01, ENT03, .*, ENT02\) \+ FinOps_AllOrg/) // 예시 법인 표 (FIXTURE_ENTITIES)
  assert.match(plan, /example entities — a real run reads FinOps_Entities/)
  assert.doesNotMatch(plan, /placeholder IDs/)

  lines.length = 0
  const memory = new MemorySink()
  const site = ['--site-url', 'https://example.sharepoint.com/sites/finops']
  /** 픽스처 표 + ENT05 · ENT18 구독 ID 가 자리표시 ID → 한 실행에 경고 한 번 */
  const tables = { ...FIXTURE_TABLES, subscriptionTable: { ...FIXTURE_TABLES.subscriptionTable, ENT05: { id: subscriptionId(ENT05), placeholder: true }, ENT18: { id: subscriptionId(ENT18), placeholder: true } } }
  const deps = { print, env: {}, now: at(), makeApi: () => createFixtureApi(), makeSink: () => memory, tables }
  assert.equal(await main(['--execute', ...site, '--date', FIXTURE_TODAY], deps), 0)
  const out = lines.join('\n')
  assert.match(out, /unclassified \(mail domain is not a confirmed entity domain — usage skipped\): .*other\.example\.com 1/)
  assert.match(out, /unconfirmed entity \(domain not confirmed yet — usage skipped\): .*ENT15 1/)
  assert.equal(out.match(/placeholder IDs/g)?.length, 1) // 한 실행에 경고 한 번
  assert.match(out, /FinOps_ENT05\s+\+4 new, 0 updated, 0 unchanged/)
  assert.equal(memory.usage('ENT12').length, 2) // 사용자가 없어도 법인 월 행
  for (const c of ['ENT01', 'ENT15'] as const) assert.equal(memory.usage(c).length, 0, c) // 도메인이 확인되지 않은 법인에는 쓰지 않는다

  lines.length = 0
  assert.equal(await main(['--execute', ...site, '--date', FIXTURE_TODAY], deps), 0)
  assert.match(lines.join('\n'), /FinOps_ENT05\s+\+0 new, 0 updated, 4 unchanged/)

  lines.length = 0
  const broken = { ...deps, makeApi: () => ({ ...createFixtureApi(), subscriptions: async () => Promise.reject(new Error('403 forbidden')) }) }
  assert.equal(await main(['--execute', ...site, '--date', FIXTURE_TODAY], broken), 2)
  assert.match(lines.join('\n'), /Subscriptions \(403 forbidden\)/)
  assert.equal(memory.usage('ENT05').find((r) => r.rowKey === '2026-11|corp')?.subscriptionName, 'sub-ent05-cowork') // 실패한 값은 지우지 않는다

  const dir = scratch('dry-')
  try {
    assert.equal(await main(['--dry-run', ...site, '--date', FIXTURE_TODAY, '--out', dir], { print, env: {}, now: at(), makeApi: () => createFixtureApi(), tables: FIXTURE_TABLES }), 0)
    const files = readdirSync(dir)
    assert.ok(files.includes('FinOps_ENT05.json'))
    assert.ok(!files.some((f) => f.startsWith('FinOps_Inputs')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  lines.length = 0
  assert.equal(await main(['--execute', ...site], { print, env: {}, now: at() }), 1) // 토큰 없음 → 안내하고 종료
  assert.match(lines.join('\n'), /Missing GRAPH_ACCESS_TOKEN/)

  lines.length = 0
  assert.equal(await main(['--execute', '--date', FIXTURE_TODAY], deps), 1) // 기본 사이트는 없다
  assert.match(lines.join('\n'), /No SharePoint site: pass --site-url/)
})

test('cli --setup: runs the same Setup as the app with the SharePoint token, on the --site-url site, for every list of the --entities table (18 entities → 39 lists); no site → asks for --site-url', async (t) => {
  t.after(() => setEntities(FIXTURE_ENTITIES))
  const lines: string[] = []
  const print = (m: string) => void lines.push(m)
  // 만든 리스트와 열을 기억하는 가짜 SharePoint (열이 다 있어야 Setup 이 FinOps_Entities 를 읽고 법인 리스트를 만든다)
  const created = new Map<string, Map<string, { TypeAsString?: string; Indexed: boolean; EnforceUniqueValues: boolean }>>()
  const entityRows: Record<string, unknown>[] = []
  const fake: SpApi = {
    async http(_dataset, req) {
      if (req.uri.startsWith('_api/web?') || req.uri === '_api/web') return { ok: true, data: { Title: 'FinOps' } }
      if (req.method === 'POST' && req.uri === '_api/web/lists') {
        created.set((req.body as { Title: string }).Title, new Map())
        return { ok: true, data: {} }
      }
      const title = /getbytitle\('([^']+)'\)/.exec(req.uri)?.[1]
      const fields = title ? created.get(title) : undefined
      if (title && !fields) return req.method === 'GET' && !req.uri.includes('/fields') ? { ok: false, status: 404, message: 'does not exist' } : { ok: true, data: { value: [] } }
      if (fields && req.method === 'POST' && req.uri.endsWith('/fields/createfieldasxml')) {
        const xml = String((req.body as { parameters: { SchemaXml: string } }).parameters.SchemaXml)
        fields.set(/ Name="([^"]+)"/.exec(xml)?.[1] ?? '', { TypeAsString: / Type="([^"]+)"/.exec(xml)?.[1], Indexed: /Indexed="TRUE"/.test(xml), EnforceUniqueValues: /EnforceUniqueValues="TRUE"/.test(xml) })
        return { ok: true, data: {} }
      }
      if (fields && req.method === 'GET' && req.uri.includes('/fields?')) return { ok: true, data: { value: [...fields].map(([InternalName, f]) => ({ InternalName, ...f })) } }
      if (title === ENTITIES_LIST_TITLE && req.method === 'GET' && req.uri.includes('/items')) return { ok: true, data: { value: entityRows } }
      return { ok: true, data: { value: [], Id: 'x', ItemCount: 0 } }
    },
    postItem: async (_site, title, fields) => {
      if (title === ENTITIES_LIST_TITLE) entityRows.push({ Id: entityRows.length + 1, ...fields })
      return { ok: true }
    },
    currentUser: async () => undefined,
  }
  const dir = scratch('setup-')
  try {
    const file = join(dir, 'entities.json')
    writeFileSync(file, JSON.stringify(FIXTURE_ENTITIES))
    const site = 'https://example.sharepoint.com/sites/finops'
    await main(['--setup', '--site-url', site, '--entities', file], { print, env: { SHAREPOINT_ACCESS_TOKEN: 'sp-token', SP_GRAPH_ACCESS_TOKEN: 'g' }, now: at(), sleep: async () => {}, makeSetupApi: (token: string) => (token === 'sp-token' ? fake : (undefined as never)) })
    assert.match(lines.join('\n'), new RegExp(`Setup → ${site.replace(/[./]/g, '\\$&')}`))
    assert.deepEqual(entityRows.map((r) => r.Title), [...FIXTURE_ENTITY_CODES])
    assert.equal(created.size, listCountFor(FIXTURE_ENTITY_CODES.length))
    assert.deepEqual([...created.keys()].sort(), [...ALL_LIST_TITLES].sort())
    assert.match(lines.join('\n'), /Setup OK/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  lines.length = 0
  assert.equal(await main(['--setup'], { print, env: { SHAREPOINT_ACCESS_TOKEN: 'sp-token' }, now: at() }), 1) // 기본 사이트는 없다
  assert.match(lines.join('\n'), /No SharePoint site: pass --site-url/)

  lines.length = 0
  assert.equal(await main(['--setup', '--site-url', 'https://example.sharepoint.com/sites/finops'], { print, env: {}, now: at() }), 1) // 로그인 정보 없음 → 안내하고 종료
  assert.match(lines.join('\n'), /Missing GRAPH_ACCESS_TOKEN|--tenant/)
})

// ── 테스트용 DataSource ──────────────────────────────────────────────────────
test('fixtureSource: serves the whole fixture collection (6/1 ~ yesterday) as the site lists (plus FinOps_Entities); inputs are in memory; denied entities read as empty', async () => {
  const source = await fixtureSource({ ENT05: [{ month: '2026-11', monthlyBudget: 1000 }] }, undefined, { denied: ['ENT18'] })
  const status = await source.readStatus()
  assert.equal(status.length, ALL_LIST_TITLES.length)
  assert.deepEqual(status.filter((s) => s.state === 'denied').map((s) => s.title).sort(), ['FinOps_ENT18', 'FinOps_Inputs_ENT18'])
  const nov = await source.readUsage('ENT05', '2026-11')
  const user1 = nov.find((r) => r.rowKey === ENT05_USER1_NOV) as UsageRow
  assert.equal(Object.keys(user1.dailyCredits).length, 10) // 1 ~ 10일
  assert.ok(nov.every((r) => r.modified === `${FIXTURE_TODAY}T03:00:00Z` && typeof r.id === 'number'))
  assert.deepEqual(await source.readUsage('ENT18', '2026-11'), [])
  await source.saveInput('ENT05', { month: '2026-11', discountRate: 5 })
  assert.deepEqual((await source.readInputs('ENT05')).map((r) => [r.month, r.monthlyBudget, r.discountRate]), [['2026-11', 1000, 5]])
  assert.equal(source.saved.length, 1)
  assert.equal((await fixtureCollection()).window.months.length, 6)
})
