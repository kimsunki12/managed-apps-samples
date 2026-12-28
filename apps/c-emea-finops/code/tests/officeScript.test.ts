// Office Script(Excel 「스크립트 실행」) 로 묶은 수집기가 기존 수집기와 같은 결과를 내는지 — 네트워크 없음.
// 묶은 파일(office-scripts/collector-script.ts)을 그대로 불러 가짜 workbook 으로 실행하고, 워크플로(HTTP 노드)는 harness.ts 가 흉내 낸다.
// 기존 수집기: collect → writeResult(planWrites → 법인 리스트 $batch 쓰기 → writeRegion) on MemorySink A
// 묶은 스크립트: needs 루프 (법인 표 → 읽기 → 법인 리스트 $batch → FinOps_AllOrg $batch) on MemorySink B  →  $batch 요청 · 보고 · 최종 리스트가 같아야 한다
import './support/entities.ts'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  BATCH_URL,
  DEFAULT_MAX_WRITE_BYTES,
  LOOKUP_IDS,
  NEEDS,
  Replay,
  WriteBudget,
  batchNeed,
  batchWrites,
  corpUserCountNeed,
  corpUserCountRequests,
  itemFieldNames,
  itemsNeed,
  listsNeed,
  replayApi,
  siteNeed,
  toBatches,
  usersByIdRequests,
  type BatchBody,
  type LookupRequest,
  type Need,
  type SiteRef,
} from '../collector/officeScript/replay.ts'
import { HttpError, createHttpApi } from '../collector/api.ts'
import { collect, type StepReport } from '../collector/collect.ts'
import {
  BASELINE_ACCOUNT,
  BASELINE_POLICY,
  CASE_USER,
  CASE_POWER_POLICY,
  CASE_SEED_ROWS,
  FIXTURE_COUNTRIES,
  FIXTURE_ENTITIES,
  FIXTURE_ENTITY_CODES,
  FIXTURE_TABLES,
  FIXTURE_TODAY,
  createPolicyCaseApi,
  createFixtureApi,
  fixtureBilledThrough,
  groupId,
  membersById,
  monthBilling,
  policyId,
  subscriptionId,
  userId,
  type FixtureCountry,
} from '../collector/fixtures.ts'
import { parsePolicyBilling } from '../src/data/policyBilling.ts'
import { OFFICE_TS, ROOT, SCRIPTS, bundleScript, checkOfficeScript, createProgram, loadScript, outFile, sameText } from '../collector/officeScript/build.ts'
import { executeOps, memorySite, runWithNeeds, type LookupFailure, type ScriptRun, type WorkflowOptions, type WriteFailure } from '../collector/officeScript/harness.ts'
import type { CollectorOutput, NeedsOutput } from '../collector/officeScript/script.ts'
import { GraphListSink, MemorySink, writeResult, type ListWriteReport, type Sink, type WriteOp } from '../collector/sink.ts'
import type { CollectorApi, CostQueryRequest } from '../collector/types.ts'
import { COUNTRY_CODES, entitiesFromTables, setEntities, type CountryCode } from '../src/config/countries.ts'
import { ALL_LIST_TITLES, ENTITIES_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, entitiesFromItems, entityToFields, usageToFields, type RegionRow, type UsageRow } from '../src/data/schema.ts'

// ── 묶은 스크립트 (Excel 이 실행하는 파일 그대로) ─────────────────────────────
/** 스크립트는 workbook 을 쓰지 않는다 — 건드리면 실패 */
const workbook = new Proxy(
  {},
  {
    get: (_t, p) => {
      throw new Error(`the script must not use the workbook (workbook.${String(p)})`)
    },
  },
)
const bundle = loadScript(readFileSync(outFile(SCRIPTS[0]), 'utf8'))

// ── 법인 표 ──────────────────────────────────────────────────────────────────
// 워크플로 입력에 tables 가 있으면 스크립트는 그 표로 법인을 정한다 (run.ts 의 tables 와 같다) → 기존 수집기도 같은 법인 표로 돌린다
const TABLE_ENTITIES = entitiesFromTables(FIXTURE_TABLES.domainTable, FIXTURE_TABLES.subscriptionTable)
setEntities(TABLE_ENTITIES)
/** 사이트의 FinOps_Entities 항목 (ID 순) — tables 가 없으면 스크립트가 읽는다 */
const ENTITY_ITEMS = FIXTURE_ENTITIES.map((e, i) => ({ ID: i + 1, ...entityToFields(e) }))
/** 수집기가 GraphListSink.readEntities 로 읽는 법인 표 */
const LIST_ENTITIES = entitiesFromItems(ENTITY_ITEMS)
const seedEntities = (sink: MemorySink) => {
  const rows = sink.lists.get(ENTITIES_LIST_TITLE)
  if (!rows) throw new Error(`no ${ENTITIES_LIST_TITLE} on memory`)
  for (const { ID, ...fields } of ENTITY_ITEMS) rows.set(ID, fields)
}
const script: ScriptRun = (input) => bundle.main(workbook, input)

const corp = (code: CountryCode) => FIXTURE_COUNTRIES.find((c) => c.code === code) as FixtureCountry
const ENT05 = corp('ENT05')
const ENT18 = corp('ENT18')
const ENT05_LIST = dataListTitle('ENT05')
const ENT18_LIST = dataListTitle('ENT18')
const SITE_URL = 'https://contoso.sharepoint.com/sites/finops'
const norm = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
/** 리스트 → 항목 ID → 필드 (JSON 으로 맞춘다: Graph 도 JSON 으로 보낸다) */
const snapshot = (sink: MemorySink) => norm(Object.fromEntries([...sink.lists].map(([title, items]) => [title, Object.fromEntries(items)])))
/** 쓰는 순서가 다르면 항목 ID · Modified 만 다르다 → 내용으로 비교 */
const content = (sink: MemorySink) =>
  Object.fromEntries([...sink.lists].map(([title, items]) => [title, [...items.values()].map((f) => JSON.stringify({ ...f, Modified: undefined })).sort()]))

// ── 픽스처 날들 (tests/collector.test.ts 와 같은 시나리오) ─────────────────────
const lateApi = (): CollectorApi => {
  const base = createFixtureApi('2026-11-12')
  return { ...base, userUsage: async (day) => (await base.userUsage(day)).map((u) => (day === '2026-11-10' && u.userId === userId(ENT05, 1) ? { ...u, consumedQuantity: 7777 } : u)) }
}
const movedApi = (): CollectorApi => {
  const base = createFixtureApi('2026-11-13')
  return {
    ...base,
    policies: async () => (await base.policies()).filter((p) => p.id !== BASELINE_POLICY),
    groupMembers: async (g) => (g === groupId(ENT05) ? membersById([userId(ENT05, 2)]) : base.groupMembers(g)),
  }
}
const brokenApi = (): CollectorApi => {
  const base = createFixtureApi()
  return {
    ...base,
    userUsage: async (day) => (day === '2026-11-10' ? Promise.reject(new Error('503 unavailable')) : base.userUsage(day)),
    costQuery: async (sub, body) => (sub === subscriptionId(ENT05) ? Promise.reject(new Error('403 forbidden')) : base.costQuery(sub, body)),
  }
}

interface Day {
  today: string
  api: CollectorApi
  /** 이 쓰기를 실패시킨다 (리스트 쓰기 목록 안의 순번 · 시도) */
  fail?: WriteFailure
  /** 이 리스트 읽기가 403 */
  blocked?: ReadonlySet<string>
  /** 이 리스트의 $batch 가 통째로 500 */
  batchDown?: ReadonlySet<string>
  /** 사용자 찾기(directory = needed) 하위 요청 실패 */
  lookupFail?: LookupFailure
  /** 법인 사용자 수(corpUserCount) 하위 요청 실패 */
  countFail?: LookupFailure
  /** 워크플로 tables 없이: 스크립트는 사이트의 FinOps_Entities 를, 수집기는 같은 법인 표(setEntities)를 쓴다 */
  entitiesFromList?: boolean
}

interface Flow {
  name: string
  /** OData 페이지 크기 (작으면 다음 링크를 따라간 여러 페이지) */
  pageSize?: number
  /** 둘째 페이지마다 · $batch 응답을 HTTP 노드 출력 그대로({ statusCode, body: JSON 문자열 }) 넘긴다 */
  envelope?: boolean
  /** 사이트 · 리스트 ID 없이 siteUrl 만 준다 → 스크립트가 site · lists 호출을 낸다 */
  lookup?: boolean
  /** 한 실행의 쓰기 요청 크기 상한 → 쓰기가 여러 실행으로 나뉜다 */
  maxWriteBytes?: number
  /** 입력 directory = needed (사용량 · 기존 행의 사용자만 ID 로 찾는다) */
  directory?: 'needed'
  /** 워크플로가 쓰기 $batch 응답을 줄여 넘긴다 (「응답 줄이기」 노드) */
  trim?: boolean
}

const PAGED: Flow = { name: 'paged', pageSize: 3, envelope: true }
const LOOKUP: Flow = { name: 'site lookup', pageSize: 2, lookup: true }
const SPLIT: Flow = { name: 'writes split across runs', maxWriteBytes: 6000 }
const NEEDED: Flow = { name: 'directory = needed, site lookup, trimmed write responses', pageSize: 3, envelope: true, lookup: true, directory: 'needed', trim: true }
const DOWN = 'Internal server error'
const readDenied = (list: string) => `Could not read ${list} (403): Forbidden`

/** 기존 수집기 쪽 Sink: MemorySink 에 GraphListSink.write 처럼 쓰고 쓰기 목록을 기록한다 (실패 · 읽기 403 · 배치 500 은 Graph 와 같은 문구) */
class OldSink implements Sink {
  readonly written = new Map<string, WriteOp[]>()
  private readonly inner: MemorySink
  private readonly day: Day

  constructor(inner: MemorySink, day: Day) {
    this.inner = inner
    this.day = day
  }

  describe() {
    return 'memory (recorded)'
  }

  private check(list: string) {
    if (this.day.blocked?.has(list)) throw new Error(readDenied(list))
  }

  async readUsage(c: CountryCode, month: string): Promise<UsageRow[]> {
    this.check(dataListTitle(c))
    return this.inner.readUsage(c, month)
  }

  async readRegion(month: string): Promise<RegionRow[]> {
    this.check(ORG_LIST_TITLE)
    return this.inner.readRegion(month)
  }

  async write(list: string, ops: WriteOp[]) {
    this.written.set(list, ops)
    return executeOps(this.inner, list, ops, this.day.fail, this.day.batchDown?.has(list) ? DOWN : undefined)
  }
}

/** 첫 시도($batch 키 `write|리스트|청크|0`)의 요청들 → 리스트별 청크 순서 */
function firstBatches(asked: readonly Need[]): Record<string, unknown[][]> {
  const out: Record<string, unknown[][]> = {}
  for (const n of asked) {
    const [, list, chunk, attempt] = n.key.split('|')
    if (n.call !== 'batch' || attempt !== '0') continue
    const chunks = out[list] ?? (out[list] = [])
    assert.equal(chunks.length, Number(chunk), `${n.key}: chunks are asked in order`)
    chunks.push((n.body as BatchBody).requests)
  }
  return out
}

/** 하루치 수집을 두 길로 돌리고 같은지 확인한다 */
async function sameDay(day: Day, a: MemorySink, b: MemorySink, flow: Flow) {
  // 기존 수집기 (tests/collector.test.ts 의 run 과 같은 옵션)
  const tables = day.entitiesFromList ? {} : FIXTURE_TABLES
  const result = await collect(day.api, { today: day.today, days: 2, months: 2, now: () => new Date(`${day.today}T03:00:00Z`), ...tables })
  const old = new OldSink(a, day)
  const oldReports = await writeResult(old, result)

  // 워크플로 + 묶은 스크립트
  const site: SiteRef = flow.lookup ? { siteUrl: SITE_URL } : memorySite(b)
  const o: WorkflowOptions = {
    api: day.api,
    sink: b,
    pageSize: flow.pageSize,
    envelope: flow.envelope,
    fail: day.fail,
    trimWrites: flow.trim,
    lookupFail: day.lookupFail,
    countFail: day.countFail,
    override: (need: Need) => {
      if (need.call === 'items' && day.blocked?.has(need.list ?? '')) return { statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: 'accessDenied', message: 'Forbidden' } }) }
      if (need.call === 'batch' && day.batchDown?.has(need.list ?? '')) return { statusCode: 500, headers: {}, body: JSON.stringify({ error: { code: 'generalException', message: DOWN } }) }
      return undefined
    },
  }
  const input = {
    today: day.today,
    days: 2,
    months: 2,
    azure: true,
    ...(day.entitiesFromList ? {} : { tables: FIXTURE_TABLES }),
    site,
    ...(flow.maxWriteBytes ? { maxWriteBytes: flow.maxWriteBytes } : {}),
    ...(flow.directory ? { directory: flow.directory } : {}),
  }
  const r = await runWithNeeds(script, input, o)
  assert.equal(r.output.status, 'done', r.outputText.slice(0, 600))
  const out = r.output as unknown as CollectorOutput

  // 비교 (directory = needed: 디렉터리가 테넌트 일부라 Directory 단계 건수 · notes 와 Policies notes 의 사용자 수만 다르다)
  const steps = (s: StepReport[]) => (flow.directory ? norm(s).map((x) => (x.step === 'Directory' ? { ...x, rows: 0, notes: [] } : x.step === 'Policies' ? { ...x, notes: [] } : x)) : norm(s))
  assert.deepEqual(steps(out.steps), steps(result.steps), 'steps')
  assert.deepEqual(out.warnings, norm(result.warnings), 'warnings')
  assert.deepEqual(out.reports, norm(oldReports), 'reports (counted from the $batch responses = collector)')
  const sent = firstBatches(r.asked)
  const ids = memorySite(b)
  for (const list of [...COUNTRY_CODES.map((c) => dataListTitle(c)), ORG_LIST_TITLE])
    assert.deepEqual(sent[list] ?? [], norm(toBatches(list, old.written.get(list) ?? [], ids).map((x) => x.requests)), `${list} write list ($batch requests)`)
  // 읽기가 모두 끝난 뒤에만 쓴다
  const stages = r.trace.map((t) => t.stage ?? 'done')
  const firstWrite = stages.indexOf('write')
  if (firstWrite >= 0) assert.deepEqual(stages.slice(firstWrite, -1), stages.slice(firstWrite, -1).map(() => 'write'), stages.join(' → '))
  // 다시 보낸 하위 요청(429 · 503 · 504)은 다음 실행에 가서 쓰는 순서가 달라진다 → 항목 ID · Modified 를 빼고 내용으로 비교
  const retried = r.asked.some((n) => n.call === 'batch' && !n.key.endsWith('|0'))
  if (retried) assert.deepEqual(content(b), content(a), 'final list items (content)')
  else assert.deepEqual(snapshot(b), snapshot(a), 'final list items')
  return { out, oldReports, rounds: r.rounds, responses: r.responses, asked: r.asked, trace: r.trace }
}

const writesOf = (out: CollectorOutput) => out.checks.posts + out.checks.patches
const orgWrites = (out: CollectorOutput) => out.checks.orgChecks.posts + out.checks.orgChecks.patches
const reportOf = (reports: ListWriteReport[], list: string) => reports.find((r) => r.list === list)
const orgNotes = (out: CollectorOutput) => (reportOf(out.reports, ORG_LIST_TITLE)?.notes ?? []).join(' ')
const itemCount = (sink: MemorySink, list: string) => sink.lists.get(list)?.size ?? 0

const SEQUENCE = (): Day[] => [
  { today: FIXTURE_TODAY, api: createFixtureApi() }, // 첫 실행 (빈 리스트 → 모두 새 행)
  { today: '2026-11-12', api: lateApi() }, // 늦게 바뀐 값 → PATCH
  { today: '2026-11-13', api: movedApi() }, // 정책 이동 → 행 나뉨
  { today: '2026-11-13', api: movedApi() }, // 같은 날 다시 → 쓰기 없음
  { today: '2026-12-02', api: createFixtureApi('2026-12-02') }, // 달이 바뀐 윈도 (11-30 · 12-01)
]

for (const flow of [PAGED, LOOKUP, SPLIT, NEEDED]) {
  test(`Office Script = collector (${flow.name}): first run on empty lists, late values, a policy move, a re-run and a month change give the same $batch requests, reports and final lists`, async () => {
    const a = new MemorySink()
    const b = new MemorySink()
    const days = SEQUENCE()
    const runs = []
    for (const day of days) runs.push(await sameDay(day, a, b, flow))
    const [first, late, moved, again, december] = runs
    assert.ok(first.rounds >= 3, `the needs loop ran ${first.rounds} rounds (policies → groups → members)`)
    assert.ok(writesOf(first.out) > 0 && first.out.checks.patches === 0, 'first run: only new rows')
    assert.ok(orgWrites(first.out) > 0)
    assert.equal(first.out.checks.failed, 0)
    assert.ok(late.out.checks.patches > 0, 'late values: PATCH')
    assert.ok(writesOf(moved.out) > 0)
    assert.equal(writesOf(again.out), 0, 're-run: nothing to write')
    assert.equal(orgWrites(again.out), 0)
    assert.ok(!again.asked.some((n) => n.call === 'batch'), 're-run: no $batch')
    assert.ok(december.out.checks.posts > 0, 'new month: new rows')
    assert.ok(itemCount(b, ENT05_LIST) > 0 && itemCount(b, ORG_LIST_TITLE) > 0)
    const lookups = first.asked.filter((n) => n.call === 'site' || n.call === 'lists').map((n) => n.key)
    assert.deepEqual(lookups, flow.lookup ? ['site', 'lists'] : [], 'site · list IDs are looked up only without siteId · listIds')
    if (flow.maxWriteBytes) {
      const writes = first.trace.filter((t) => t.stage === 'write')
      assert.ok(writes.some((t) => t.deferred > 0), 'some $batch requests were deferred to a later run')
      for (const t of writes) assert.ok(t.needs === 1 || t.outputBytes < flow.maxWriteBytes + 2000, `a write run asked for ${t.outputBytes} bytes`)
    }
  })
}

test('Office Script = collector (entities from FinOps_Entities): without workflow tables the script reads the entity table on the site first, then collects all 18 entities like the collector with the same table', async (t) => {
  setEntities(LIST_ENTITIES)
  t.after(() => setEntities(TABLE_ENTITIES))
  const a = new MemorySink()
  const b = new MemorySink()
  seedEntities(a)
  seedEntities(b)
  const first = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi(), entitiesFromList: true }, a, b, LOOKUP)
  const entityReads = first.asked.filter((n) => n.list === ENTITIES_LIST_TITLE)
  assert.deepEqual(entityReads.map((n) => n.key), [`items|${ENTITIES_LIST_TITLE}`], 'one read of the entity table, no writes')
  assert.deepEqual(first.asked.slice(0, 3).map((n) => n.key), ['site', 'lists', `items|${ENTITIES_LIST_TITLE}`], 'site → list IDs → entity table, before any other read')
  assert.deepEqual([...COUNTRY_CODES], [...FIXTURE_ENTITY_CODES])
  assert.ok(writesOf(first.out) > 0 && first.out.checks.failed === 0)
  assert.deepEqual(first.out.checks.unconfirmed, {}, 'every entity of the table is active')
  const again = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi(), entitiesFromList: true }, a, b, PAGED)
  assert.equal(writesOf(again.out), 0, 're-run: nothing to write')
})

test('Office Script = collector: a missing entity list is reported like the collector (run Setup first) and its FinOps_AllOrg rows are left alone', async () => {
  const lists = ALL_LIST_TITLES.filter((t) => t !== ENT18_LIST)
  const a = new MemorySink({ lists })
  const b = new MemorySink({ lists })
  const { out } = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, PAGED)
  assert.match(reportOf(out.reports, ENT18_LIST)?.errors[0] ?? '', /FinOps_ENT18 does not exist on memory — run Setup first/)
  assert.match(orgNotes(out), /ENT18: FinOps_ENT18 could not be read — kept the previous FinOps_AllOrg row\(s\) of ENT18/)
})

test('Office Script = collector: an entity list that answers 403 keeps its FinOps_AllOrg rows, and catches up on the next run', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, PAGED)
  const blocked = await sameDay({ today: '2026-11-12', api: createFixtureApi('2026-11-12'), blocked: new Set([ENT18_LIST]) }, a, b, PAGED)
  assert.equal(reportOf(blocked.out.reports, ENT18_LIST)?.errors[0], readDenied(ENT18_LIST))
  assert.match(orgNotes(blocked.out), /ENT18: FinOps_ENT18 could not be read/)
  const caughtUp = await sameDay({ today: '2026-11-12', api: createFixtureApi('2026-11-12') }, a, b, LOOKUP)
  assert.ok(writesOf(caughtUp.out) > 0)
})

for (const flow of [PAGED, LOOKUP, NEEDED]) {
  test(`Office Script = collector (${flow.name}): failed writes (ENT18 one row, ENT05 every row) keep those entities' FinOps_AllOrg rows; the next run catches up`, async () => {
    const a = new MemorySink()
    const b = new MemorySink()
    const fail: WriteFailure = (list, i) =>
      list === ENT18_LIST && i === 0 ? { status: 500, message: 'boom' } : list === ENT05_LIST ? { status: 403, message: 'Access denied' } : undefined
    const failed = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi(), fail }, a, b, flow)
    const ent05 = reportOf(failed.out.reports, ENT05_LIST)
    assert.ok(ent05 && ent05.failed > 0 && ent05.created === 0, JSON.stringify(ent05))
    assert.deepEqual(ent05?.errors.slice(0, 1), ['403 Access denied'])
    assert.equal(reportOf(failed.out.reports, ENT18_LIST)?.failed, 1)
    assert.equal(failed.out.checks.failed, (ent05?.failed ?? 0) + 1)
    const notes = orgNotes(failed.out)
    assert.match(notes, new RegExp(`ENT05: FinOps_ENT05 had ${ent05?.failed} failed write\\(s\\)`))
    assert.match(notes, /ENT18: FinOps_ENT18 had 1 failed write\(s\)/)
    assert.ok(!b.region().some((r) => r.corp === 'ENT05' || r.corp === 'ENT18'), 'no FinOps_AllOrg rows for entities whose writes failed')
    const next = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, flow)
    assert.ok(!/failed write/.test(orgNotes(next.out)), orgNotes(next.out))
    assert.ok(b.region().some((r) => r.corp === ENT18.code))
  })
}

test('Office Script = collector (throttled writes): sub-requests that answer 429 go out again in a later run with only those requests until they succeed; one that answers 503 every time fails after 6 tries; an answered request is never sent again', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const fail: WriteFailure = (list, i, attempt) =>
    list === ENT05_LIST && i % 3 === 0 && attempt < 2 ? { status: 429, message: 'Too many requests' } : list === ENT18_LIST && i === 0 ? { status: 503, message: 'Service unavailable' } : undefined
  // runWithNeeds 는 응답이 있는 키를 다시 요청하면 던진다 → 같은 쓰기를 두 번 보내지 않는다
  const r = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi(), fail }, a, b, PAGED)
  /** 그 $batch 로 보낸 요청 id (리스트 쓰기 목록 안의 순번) */
  const sent = (key: string) =>
    (r.asked.find((n) => n.key === key)?.body as BatchBody | undefined)?.requests.map((x) => Number(x.id)).sort((x, y) => x - y)
  const first = sent(`write|${ENT05_LIST}|0|0`) ?? []
  assert.ok(first.length > 3)
  const throttled = first.filter((id) => id % 3 === 0)
  assert.deepEqual(sent(`write|${ENT05_LIST}|0|1`), throttled, 'attempt 1 = only the throttled requests')
  assert.deepEqual(sent(`write|${ENT05_LIST}|0|2`), throttled)
  assert.equal(sent(`write|${ENT05_LIST}|0|3`), undefined, 'all written on the third try')
  assert.equal(reportOf(r.out.reports, ENT05_LIST)?.failed, 0)
  assert.deepEqual(sent(`write|${ENT18_LIST}|0|5`), [0])
  assert.equal(sent(`write|${ENT18_LIST}|0|6`), undefined, 'at most 6 tries')
  assert.deepEqual(reportOf(r.out.reports, ENT18_LIST)?.errors, ['still throttled after retries (1)'])
  assert.match(orgNotes(r.out), /ENT18: FinOps_ENT18 had 1 failed write\(s\)/)
  assert.ok(!/FinOps_ENT05 had/.test(orgNotes(r.out)), 'ENT05 wrote everything → its FinOps_AllOrg rows are written')
})

test('Office Script = collector: a $batch that fails as a whole (500) counts the requests as failed with the collector\'s text and keeps that entity\'s FinOps_AllOrg rows', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, PAGED)
  const down = await sameDay({ today: '2026-11-12', api: lateApi(), batchDown: new Set([ENT05_LIST]) }, a, b, PAGED)
  const errors = reportOf(down.out.reports, ENT05_LIST)?.errors ?? []
  assert.ok(errors.length > 0 && errors.every((e) => e === `batch 500 ${DOWN}`), errors.join('\n'))
  assert.match(orgNotes(down.out), /ENT05: FinOps_ENT05 had \d+ failed write\(s\)/)
})

test('Office Script = collector: API errors (one usage day 503, one cost query 403) give the same steps, warnings and writes', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const { out } = await sameDay({ today: FIXTURE_TODAY, api: brokenApi() }, a, b, PAGED)
  assert.match(out.steps.find((s) => s.step === 'UserUsage')?.error ?? '', /2026-11-10 503 unavailable/)
  assert.match(out.steps.find((s) => s.step === 'Costs')?.error ?? '', /403 forbidden/)
  assert.deepEqual(out.checks.collectedDays, ['2026-11-09'])
})

// ── directory = needed: 테넌트 전체 대신 사용량 · 기존 행의 사용자만 ID 로 찾는다 ──
const otherId = (i: number) => `00000009-0000-4000-8000-${String(i).padStart(12, '0')}`
/** Copilot 을 쓰지 않는 테넌트 사용자 n명 (그룹 · 사용량 없음 → 전체 사용자 정책 Tenant wide baseline 의 MemberCount 에만 든다). 앞의 active 명은 사용량이 있다 */
const withOthers = (api: CollectorApi, n: number, active = 0): CollectorApi => ({
  ...api,
  users: async () => [
    ...(await api.users()),
    ...Array.from({ length: n }, (_, i) => ({ id: otherId(i + 1), displayName: `Person ${i + 1}`, mail: `person${i + 1}@${ENT05.domain}`, userPrincipalName: `person${i + 1}@${ENT05.domain}` })),
  ],
  userUsage: async (day) => {
    const base = await api.userUsage(day)
    return base.length ? [...base, ...Array.from({ length: active }, (_, i) => ({ userId: otherId(i + 1), consumedQuantity: 2, unit: 'copilotCredit', sessionCount: 1 }))] : base
  },
})
const lookups = (asked: readonly Need[]) => asked.filter((n) => n.call === 'usersById')
const lookedUp = (asked: readonly Need[]) =>
  lookups(asked).flatMap((n) => (n.body as { requests: LookupRequest[] }).requests.flatMap((q) => [...decodeURIComponent(q.url).matchAll(/'([^']+)'/g)].map((m) => m[1])))

test('Office Script = collector (directory = needed): with 40 tenant users who do not use Copilot only users with usage or an existing row are looked up, and the lists — MemberCount of the all-users policy included — are the same', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const first = await sameDay({ today: FIXTURE_TODAY, api: withOthers(createFixtureApi(), 40) }, a, b, NEEDED)
  const tenantIds = new Set((await withOthers(createFixtureApi(), 40).users()).map((u) => u.id.toLowerCase()))
  const tenant = tenantIds.size
  const ids = lookedUp(first.asked)
  assert.ok(ids.length > 0 && ids.every((id) => !id.startsWith('00000009-')), ids.join(' '))
  assert.ok(!first.asked.some((n) => n.call === 'users'), 'the tenant user list is not read')
  assert.deepEqual(
    first.asked.filter((n) => n.call === 'userCount').map((n) => n.key),
    ['userCount'],
  )
  // 사용량에만 있고 테넌트에 없는 사용자(UNKNOWN_USER)는 찾아도 없다 — 전체 목록을 읽을 때와 같다
  const found = ids.filter((id) => tenantIds.has(id)).length
  assert.ok(found < ids.length)
  const dir = first.out.steps.find((s) => s.step === 'Directory')
  assert.equal(dir?.rows, found)
  assert.equal(dir?.notes[0], `tenant ${tenant} users — read only the ${found} with usage or an existing row`)
  const baseline = b.usage('ENT04').find((r) => r.policyName === 'Tenant wide baseline')
  assert.ok((baseline?.memberCount ?? 0) > 40, `MemberCount ${baseline?.memberCount} counts the whole tenant`)

  // 사용량이 없는 날에도 그 달 행이 있는 사용자는 찾는다 (쓰기 계획이 그 행을 본다)
  const quiet = userId(ENT05, 2)
  const base = withOthers(createFixtureApi('2026-11-12'), 40)
  const next = await sameDay({ today: '2026-11-12', api: { ...base, userUsage: async (day) => (await base.userUsage(day)).filter((u) => u.userId !== quiet) } }, a, b, NEEDED)
  assert.ok(lookedUp(next.asked).includes(quiet.toLowerCase()))
})

test('Office Script = collector (directory = needed): a user lookup that answers 429 goes out again with only that request; one that answers 403 fails the Directory step like an unreadable user list', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const lookupFail: LookupFailure = (attempt, id) => (id === '0' && attempt < 2 ? 429 : undefined)
  const r = await sameDay({ today: FIXTURE_TODAY, api: withOthers(createFixtureApi(), 40, 5), lookupFail }, a, b, NEEDED)
  const tries = lookups(r.asked).map((n) => (n.body as { requests: LookupRequest[] }).requests.map((q) => q.id))
  assert.deepEqual(
    lookups(r.asked).map((n) => n.key.split('|')[2]),
    ['0', '1', '2'],
  )
  assert.deepEqual(tries, [['0', '1'], ['0'], ['0']], 'only the throttled request goes out again')
  assert.equal(lookedUp(lookups(r.asked).slice(0, 1)).filter((id) => id.startsWith('00000009-')).length, 5, 'the 5 active tenant users are looked up')

  const sink = new MemorySink()
  const denied = await runWithNeeds(
    script,
    { today: FIXTURE_TODAY, days: 2, months: 2, azure: true, tables: FIXTURE_TABLES, site: memorySite(sink), directory: 'needed' },
    { api: createFixtureApi(), sink, lookupFail: () => 403 },
  )
  assert.equal(denied.output.status, 'done', denied.outputText.slice(0, 600))
  const text = `403 https://graph.microsoft.com/v1.0/users — lookup failed (403)`
  const unreadable = await collect(
    { ...createFixtureApi(), users: () => Promise.reject(new Error(text)) },
    { today: FIXTURE_TODAY, days: 2, months: 2, now: () => new Date(`${FIXTURE_TODAY}T03:00:00Z`), ...FIXTURE_TABLES },
  )
  assert.deepEqual((denied.output as unknown as CollectorOutput).steps, norm(unreadable.steps), 'the same steps as the collector whose user list fails')
  assert.equal(unreadable.steps.find((s) => s.step === 'Directory')?.error, text)
})

test('Office Script needs (directory = needed): a user lookup asks up to 15 ids per `id in (…)` filter with the collector\'s user columns; the tenant count asks $count with ConsistencyLevel: eventual', () => {
  const ids = Array.from({ length: LOOKUP_IDS * 2 + 1 }, (_, i) => otherId(i))
  const requests = usersByIdRequests(ids)
  assert.deepEqual(
    requests.map((q) => [q.id, q.method]),
    [
      ['0', 'GET'],
      ['1', 'GET'],
      ['2', 'GET'],
    ],
  )
  assert.equal(decodeURIComponent(requests[2].url), `/users?$filter=id in ('${ids[30]}')&$select=id,displayName,mail,userPrincipalName,department`)
  assert.equal(decodeURIComponent(requests[0].url).split("'").filter((_, i) => i % 2 === 1).length, LOOKUP_IDS)
  assert.ok(decodeURIComponent(NEEDS.users().url).includes('$select=id,displayName,mail,userPrincipalName,department'), 'same columns as the tenant user list')
  const count = NEEDS.userCount()
  assert.equal(decodeURIComponent(count.url), 'https://graph.microsoft.com/v1.0/users?$select=id&$top=1&$count=true')
  assert.deepEqual([count.method, count.paging, count.headers.ConsistencyLevel], ['GET', 'none', 'eventual'])
})

test('Office Script (directory = needed) ConfiguredUsers: per confirmed domain two $count sub-requests (mail · UPN when mail is empty) with ConsistencyLevel: eventual; a 429 goes out again with only that request, and the corp rows match the collector that read every user', async () => {
  const { requests, corpOf } = corpUserCountRequests(FIXTURE_TABLES.domainTable)
  const ent05 = requests.filter((q) => corpOf[q.id] === 'ENT05').map((q) => decodeURIComponent(q.url))
  const d = ENT05.domain.toLowerCase()
  assert.deepEqual(ent05, [
    `/users?$filter=endswith(mail,'@${d}')&$count=true&$top=1&$select=id`,
    `/users?$filter=mail eq null and endswith(userPrincipalName,'@${d}')&$count=true&$top=1&$select=id`,
  ])
  assert.ok(requests.every((q) => q.headers.ConsistencyLevel === 'eventual'))
  const need = corpUserCountNeed('0', 0, requests)
  assert.deepEqual([need.key, need.call, need.method, need.paging, need.auth], ['corpUserCount|0|0', 'corpUserCount', 'POST', 'none', 'graph'])

  const a = new MemorySink()
  const b = new MemorySink()
  const countFail: LookupFailure = (attempt, id) => (id === '0' && attempt < 1 ? 429 : undefined)
  const r = await sameDay({ today: FIXTURE_TODAY, api: withOthers(createFixtureApi(), 40), countFail }, a, b, NEEDED)
  const tries = r.asked.filter((n) => n.call === 'corpUserCount').map((n) => (n.body as { requests: { id: string }[] }).requests.map((q) => q.id))
  assert.deepEqual(tries.map((t) => t.length), [Math.min(requests.length, 20), 1], 'only the throttled request goes out again')
  assert.ok((corpRow(b, 'ENT05', '2026-11')?.configuredUsers ?? 0) > 40, 'the all-users policy covers the whole entity')
})

// ── 청구 지연 · 정책별 청구 (Costs 일별 쿼리 · PolicyBilling 단계) ──────────────
const isPolicyQuery = (body: CostQueryRequest) => body.dataset.grouping.some((g) => g.name === 'ResourceId')
const corpRow = (sink: MemorySink, c: CountryCode, month: string) => sink.usage(c).find((x) => x.rowKey === `${month}|corp`)
const stepNotes = (out: CollectorOutput, name: string) => out.steps.find((s) => s.step === name)?.notes.join(' ') ?? ''
const costKeys = (responses: Record<string, unknown>, c: FixtureCountry) => Object.keys(responses).filter((k) => k.startsWith(`costQuery|${subscriptionId(c)}|`)).sort()
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-4, `${a} ≈ ${b}`)
const POLICY_WARNING = "2026-11: policy 'Tenant wide baseline' is billed to ENT08's subscription but was used by ENT04 users — ENT08 pays for that usage (warning only; amounts are not moved)"

/** Azure 가 아직 아무것도 청구하지 않았다 (일별 비용 행 없음) */
const unbilledApi = (): CollectorApi => {
  const base = createFixtureApi()
  return { ...base, costQuery: async (sub, body) => ({ ...(await base.costQuery(sub, body)), rows: [] }) }
}
/** ENT05 사용자 2 도 ENT05 그룹에서 빠져 Tenant wide baseline (ENT08 구독 청구) 을 받는다 */
const baselineApi = (): CollectorApi => {
  const base = createFixtureApi('2026-11-12')
  return { ...base, groupMembers: async (g) => (g === groupId(ENT05) ? membersById([userId(ENT05, 1)]) : base.groupMembers(g)) }
}
/** ResourceId 의 청구 계정 형식: ENT05 정책 = 소문자 이름, ENT08 정책 = 대문자 GUID, baseline = % 인코딩 · 대소문자 섞인 이름, ENT18 = 지운 정책 이름 (맞는 정책 없음) */
const resourceIdApi = (): CollectorApi => {
  const base = createFixtureApi()
  const account = (c: FixtureCountry) => `/accounts/${policyId(c)}`
  return {
    ...base,
    costQuery: async (sub, body) => {
      const r = await base.costQuery(sub, body)
      if (!isPolicyQuery(body)) return r
      const i = r.columns.findIndex((c) => c.name === 'ResourceId')
      const rows = r.rows.map((row) => {
        const id = String(row[i])
          .replace(account(ENT05), '/accounts/ent05-its-power')
          .replace(account(corp('ENT08')), `/accounts/${policyId(corp('ENT08')).toUpperCase()}`)
          .replace(`/accounts/${BASELINE_ACCOUNT}`, '/accounts/Tenant%20Wide%20BASELINE')
        return row.map((v, j) => (j === i ? id : v))
      })
      if (sub === subscriptionId(ENT18) && rows.length)
        rows.push(rows[0].map((v, j) => (j === i ? String(v).replace(account(ENT18), '/accounts/Old%20Pilot%20Policy') : j === 0 ? 1.5 : v)))
      return { ...r, rows }
    },
  }
}
/** ENT08 구독의 정책별 청구 쿼리(ResourceId)만 실패 — Costs 쿼리는 성공 */
const policyFailApi = (): CollectorApi => {
  const base = createFixtureApi('2026-11-12')
  return { ...base, costQuery: async (sub, body) => (sub === subscriptionId(corp('ENT08')) && isPolicyQuery(body) ? Promise.reject(new Error('429 too many requests')) : base.costQuery(sub, body)) }
}

test('Office Script = collector (pending billing): with nothing billed yet no BilledThrough is written; once Azure bills, BilledThrough (one day behind the collected days) is PATCHed onto the corp rows of subscribed entities', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const pending = await sameDay({ today: FIXTURE_TODAY, api: unbilledApi() }, a, b, PAGED)
  assert.equal(pending.out.checks.billedThrough, undefined)
  assert.match(stepNotes(pending.out, 'Costs'), /no billed Copilot usage yet in the window/)
  assert.equal(corpRow(b, 'ENT05', '2026-11')?.billedThrough, undefined)

  const billed = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, LOOKUP)
  assert.equal(billed.out.checks.billedThrough, fixtureBilledThrough())
  assert.equal(fixtureBilledThrough(), '2026-11-09')
  assert.deepEqual(billed.out.checks.collectedDays, ['2026-11-09', '2026-11-10'], '11-10 is collected but pending billing')
  assert.match(stepNotes(billed.out, 'Costs'), /Azure has billed usage through 2026-11-09 \(it records usage 1 day later — later days are pending billing\)/)
  assert.ok(billed.out.checks.patches > 0, 'corp rows PATCHed')
  for (const c of ['ENT05', 'ENT04', 'ENT08'] as const) assert.equal(corpRow(b, c, '2026-11')?.billedThrough, '2026-11-09', c)
  assert.equal(corpRow(b, 'ENT12', '2026-11')?.billedThrough, undefined, 'no subscription → no BilledThrough')
  near(corpRow(b, 'ENT05', '2026-11')?.paygCost ?? 0, monthBilling(ENT05, '2026-11').paygCost)
})

test('Office Script = collector (policy billed to another entity): the ENT04 user on the all-users policy billed to ENT08 gives the same warning and PolicyBilling JSON on both corp rows; a later ENT05 user is merged into usedBy', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const first = await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, PAGED)
  assert.deepEqual(first.out.warnings.filter((w) => w.includes("policy '")), [POLICY_WARNING])
  const baseline = (c: CountryCode) => parsePolicyBilling(corpRow(b, c, '2026-11')?.policyBilling)?.find((e) => e.account === BASELINE_ACCOUNT)
  const expected = { account: BASELINE_ACCOUNT, id: BASELINE_POLICY, name: 'Tenant wide baseline', to: ['ENT08'], usedBy: ['ENT04'] }
  assert.deepEqual(baseline('ENT04'), expected)
  assert.deepEqual(baseline('ENT08'), { ...expected, credits: { ENT04: 1000 } })
  assert.equal(baseline('ENT05'), undefined)
  assert.match(stepNotes(first.out, 'PolicyBilling'), /user entities come from the collected days only/)

  const later = await sameDay({ today: '2026-11-12', api: baselineApi() }, a, b, LOOKUP)
  assert.ok(later.out.warnings.some((w) => w.includes("policy 'Tenant wide baseline'") && w.includes('ENT05')), later.out.warnings.join('\n'))
  for (const c of ['ENT04', 'ENT05', 'ENT08'] as const) assert.deepEqual(baseline(c)?.usedBy, ['ENT04', 'ENT05'], c)
})

test('Office Script = collector (per-day policy, case 2026-11): the 11-12 usage filed under ENT05 Cowork (created 11-13 05:05Z) moves to Power User, 11-14 stays, ENT08 is warned that ENT05 used Power User; a recorded day keeps its policy', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  for (const s of [a, b]) await s.write(ENT05_LIST, CASE_SEED_ROWS.map((row) => ({ key: row.rowKey, fields: usageToFields(row) })))
  const user1Days = (s: MemorySink) => Object.fromEntries(s.usage('ENT05').filter((x) => x.userId === CASE_USER && x.month === '2026-11').map((x) => [x.policyName, x.dailyCredits]))
  const first = await sameDay({ today: '2026-11-15', api: createPolicyCaseApi('2026-11-15') }, a, b, PAGED)
  assert.deepEqual(user1Days(b), { 'Power User Policy': { '11': 9.3, '12': 777.758 }, 'ENT05 Cowork Policy': { '14': 17.9 } })
  assert.ok(first.out.warnings.some((w) => w.startsWith("2026-11: policy 'Power User Policy' is billed to ENT08's subscription but was used by ENT05 users")), first.out.warnings.join('\n'))
  assert.ok(first.out.warnings.some((w) => w.startsWith("2026-11-13: 1 user(s) (ENT05) used credits on the day policy 'ENT05 Cowork Policy' was created")), first.out.warnings.join('\n'))
  const powerUserOf = (c: CountryCode) => parsePolicyBilling(corpRow(b, c, '2026-11')?.policyBilling)?.find((e) => e.id === CASE_POWER_POLICY)
  assert.deepEqual(powerUserOf('ENT08')?.usedBy, ['ENT05'])
  assert.deepEqual(powerUserOf('ENT08')?.credits, { ENT05: 787.058 })
  assert.equal(powerUserOf('ENT05')?.credits, undefined)

  await sameDay({ today: '2026-11-16', api: createPolicyCaseApi('2026-11-16', { coworkMembers: [userId(ENT05, 2)] }) }, a, b, LOOKUP)
  assert.deepEqual(user1Days(b), { 'Power User Policy': { '11': 9.3, '12': 777.758, '15': 5 }, 'ENT05 Cowork Policy': { '14': 17.9 } })
})

test('Office Script = collector (billing lag at a month end): on 12-01 December has no billed day yet (no cost query); on 12-02 the usage of 11-30 (UsageDate 12-01) is counted in November', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  await sameDay({ today: '2026-11-30', api: createFixtureApi('2026-11-30') }, a, b, PAGED)
  const dec1 = await sameDay({ today: '2026-12-01', api: createFixtureApi('2026-12-01') }, a, b, LOOKUP)
  const sub = subscriptionId(ENT05)
  assert.deepEqual(costKeys(dec1.responses, ENT05), [`costQuery|${sub}|2026-11-02|2026-12-01|PricingModel+ChargeType|usd`, `costQuery|${sub}|2026-11-02|2026-12-01|ResourceId`])
  assert.equal(dec1.out.checks.billedThrough, '2026-11-29')
  assert.equal(corpRow(b, 'ENT05', '2026-11')?.billedThrough, '2026-11-29')

  const dec2 = await sameDay({ today: '2026-12-02', api: createFixtureApi('2026-12-02') }, a, b, PAGED)
  assert.deepEqual(costKeys(dec2.responses, ENT05), [
    `costQuery|${sub}|2026-11-02|2026-12-01|PricingModel+ChargeType|usd`,
    `costQuery|${sub}|2026-11-02|2026-12-01|ResourceId`,
    `costQuery|${sub}|2026-12-02|2026-12-02|PricingModel+ChargeType|usd`,
    `costQuery|${sub}|2026-12-02|2026-12-02|ResourceId`,
  ])
  assert.equal(dec2.out.checks.billedThrough, '2026-11-30')
  const nov = corpRow(b, 'ENT05', '2026-11')
  const bill = monthBilling(ENT05, '2026-11', '2026-12-02')
  assert.equal(bill.days, 30)
  assert.equal(nov?.billedThrough, '2026-11-30')
  near(nov?.p3CoveredCost, bill.coveredCost)
  near(nov?.p3UnusedCost, bill.unusedCost)
  near(nov?.paygCost, bill.paygCost)
})

test('Office Script = collector (ResourceId formats): a corp policy by lower-case name or upper-case GUID, a %-encoded mixed-case baseline name and a deleted policy give the same PolicyBilling entries, warning and "not matched" note', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  const { out } = await sameDay({ today: FIXTURE_TODAY, api: resourceIdApi() }, a, b, PAGED)
  const entries = (c: CountryCode) => parsePolicyBilling(corpRow(b, c, '2026-11')?.policyBilling) ?? []
  assert.deepEqual(entries('ENT05').find((e) => e.account === 'ent05-its-power'), { account: 'ent05-its-power', id: policyId(ENT05), name: 'ENT05-ITS-POWER', to: ['ENT05'], usedBy: ['ENT05'] })
  const ent08 = policyId(corp('ENT08'))
  assert.deepEqual(entries('ENT08').find((e) => e.account === ent08), { account: ent08, id: ent08, name: 'ENT08-ITS-POWER', to: ['ENT08'], usedBy: ['ENT08'] })
  assert.equal(entries('ENT04').find((e) => e.account === BASELINE_ACCOUNT)?.id, BASELINE_POLICY)
  assert.deepEqual(out.warnings.filter((w) => w.includes("policy '")), [POLICY_WARNING])
  assert.match(stepNotes(out, 'PolicyBilling'), /1 billed account\(s\) not matched to a current policy \(renamed or deleted\?\): old pilot policy/)
})

test('Office Script = collector (policy billing query fails): the PolicyBilling step errors, the existing PolicyBilling values are kept, and Costs still writes BilledThrough', async () => {
  const a = new MemorySink()
  const b = new MemorySink()
  await sameDay({ today: FIXTURE_TODAY, api: createFixtureApi() }, a, b, PAGED)
  const before = corpRow(b, 'ENT08', '2026-11')?.policyBilling
  assert.ok(before?.includes(BASELINE_ACCOUNT))
  const { out } = await sameDay({ today: '2026-11-12', api: policyFailApi() }, a, b, LOOKUP)
  assert.match(out.steps.find((s) => s.step === 'PolicyBilling')?.error ?? '', /429 too many requests — policy billing is not checked this run \(existing values kept\)/)
  assert.equal(out.steps.find((s) => s.step === 'Costs')?.error, undefined)
  assert.deepEqual(out.warnings.filter((w) => w.includes("policy '")), [])
  assert.equal(corpRow(b, 'ENT08', '2026-11')?.policyBilling, before)
  assert.equal(corpRow(b, 'ENT08', '2026-11')?.billedThrough, fixtureBilledThrough('2026-11-12'))
})

test('Office Script needs: per subscription × month one daily Costs query (PricingModel + ChargeType) and one PolicyBilling query (ResourceId) with the collector\'s bodies; without the ResourceId responses the script asks for exactly those and no writes', async () => {
  const sink = new MemorySink()
  const site = memorySite(sink)
  const bodies = new Map<string, CostQueryRequest>()
  const base = createFixtureApi()
  const api: CollectorApi = { ...base, costQuery: async (sub, body) => (bodies.set(NEEDS.costQuery(sub, body).key, body), base.costQuery(sub, body)) }
  await collect(api, { today: FIXTURE_TODAY, days: 2, months: 2, now: () => new Date(`${FIXTURE_TODAY}T03:00:00Z`), ...FIXTURE_TABLES })
  const input = { today: FIXTURE_TODAY, days: 2, months: 2, azure: true, tables: FIXTURE_TABLES, site }
  const full = await runWithNeeds(script, input, { api: createFixtureApi(), sink })
  const keys = Object.keys(full.responses).filter((k) => k.startsWith('costQuery|'))
  assert.deepEqual(keys.sort(), [...bodies.keys()].sort(), 'same queries as the collector')
  const sub = subscriptionId(ENT05)
  assert.deepEqual(costKeys(full.responses, ENT05), [
    `costQuery|${sub}|2026-10-02|2026-11-01|PricingModel+ChargeType|usd`,
    `costQuery|${sub}|2026-10-02|2026-11-01|ResourceId`,
    `costQuery|${sub}|2026-11-02|2026-11-11|PricingModel+ChargeType|usd`,
    `costQuery|${sub}|2026-11-02|2026-11-11|ResourceId`,
  ])
  for (const body of bodies.values()) assert.equal(body.dataset.granularity, 'Daily')

  // 쓰기 응답이 있어도 읽기가 덜 끝났으면 (ResourceId 응답 없음) 읽기만 낸다
  const without = Object.fromEntries(Object.entries(full.responses).filter(([k]) => !k.endsWith('|ResourceId')))
  assert.ok(Object.keys(without).some((k) => k.startsWith('write|')))
  const out = JSON.parse(await script(JSON.stringify({ ...input, responses: without }))) as NeedsOutput
  assert.equal(out.status, 'needs')
  assert.equal(out.stage, 'read')
  const policyKeys = keys.filter((k) => k.endsWith('|ResourceId'))
  assert.deepEqual(out.needs.map((n) => n.key).sort(), policyKeys.sort())
  for (const n of out.needs) assert.deepEqual(n.body, norm(bodies.get(n.key)))
})

test('Office Script: bad input comes back as status = error (the script does not throw); an incomplete page is a step error like any failed call', async () => {
  assert.match(JSON.parse(await script('not json')).error, /input is not valid JSON/)
  assert.match(JSON.parse(await script('{"days": 2}')).error, /input.today must be a date/)
  assert.match(JSON.parse(await script('{"today": "2026-11-11"}')).error, /input.site needs siteUrl \(or siteId \+ listIds\)/)
  assert.match(JSON.parse(await script('{"today": "2026-11-11", "site": {"siteUrl": "finops"}}')).error, /input.site.siteUrl is not a site address/)
  assert.match(JSON.parse(await script('{"today": "2026-11-11", "directory": "some"}')).error, /input.directory must be "all" or "needed"/)
  const sink = new MemorySink()
  const site = memorySite(sink)
  const input = { today: FIXTURE_TODAY, days: 2, months: 2, azure: true, tables: FIXTURE_TABLES, site }
  const responses = { users: [{ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=x' }] }
  const out = (await runWithNeeds(script, input, { api: createFixtureApi(), sink }, responses)).output as unknown as CollectorOutput
  assert.equal(out.status, 'done')
  assert.match(out.steps.find((s) => s.step === 'Directory')?.error ?? '', /responses\["users"\] is incomplete/)
})

// ── 단위: HTTP 호출 · $batch 가 기존 수집기와 같다 ───────────────────────────
const COST_BODY: CostQueryRequest = {
  type: 'ActualCost',
  timeframe: 'Custom',
  timePeriod: { from: '2026-11-01', to: '2026-11-30' },
  dataset: { granularity: 'Monthly', aggregation: { totalCost: { name: 'Cost', function: 'Sum' } }, grouping: [{ type: 'Dimension', name: 'ResourceId' }] },
}

test('Office Script needs: the same URLs, methods and bodies as the collector\'s HTTP API (createHttpApi), including the usage-day fallback', async () => {
  const calls: { method: string; url: string; body?: string }[] = []
  let status = 200
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), body: typeof init?.body === 'string' ? init.body : undefined })
    const s = status
    status = 200
    const body = String(url).includes('Microsoft.CostManagement/query') ? { properties: { columns: [], rows: [] } } : { value: [] }
    return new Response(s === 200 ? JSON.stringify(body) : '{"error":{"message":"bad date"}}', { status: s })
  }) as typeof fetch
  const api = createHttpApi({ tokens: { graph: 'g', arm: 'a' }, fetchImpl, sleep: async () => {} })
  const pairs: [() => Promise<unknown>, Need][] = [
    [() => api.users(), NEEDS.users()],
    [() => api.userUsage('2026-11-10'), NEEDS.userUsage('2026-11-10')],
    [() => api.policies(), NEEDS.policies()],
    [() => api.assignedGroups('p1'), NEEDS.assignedGroups('p1')],
    [() => api.groupMembers('g1'), NEEDS.groupMemberIds('g1')],
    [() => api.subscriptions(), NEEDS.subscriptions()],
    [() => api.costQuery('s1', COST_BODY), NEEDS.costQuery('s1', COST_BODY)],
    [() => api.retailPrices(), NEEDS.retailPrices()],
    [() => api.reservations(), NEEDS.reservations()],
    [() => api.reservationSummaries('o1', 'r1'), NEEDS.reservationSummaries('o1', 'r1')],
  ]
  for (const [call, need] of pairs) {
    calls.length = 0
    await call()
    assert.deepEqual(
      calls.map((c) => [c.method, c.url]),
      [[need.method, need.url]],
      need.key,
    )
    if (need.body !== undefined) assert.deepEqual(JSON.parse(calls[0].body ?? ''), need.body)
  }
  // 400 → 같은 날짜 형식으로 한 번 더 (워크플로는 fallbackUrl 로)
  const fresh = createHttpApi({ tokens: { graph: 'g', arm: 'a' }, fetchImpl, sleep: async () => {} })
  calls.length = 0
  status = 400
  await fresh.userUsage('2026-11-10')
  assert.deepEqual(
    calls.map((c) => c.url),
    [NEEDS.userUsage('2026-11-10').url, NEEDS.userUsage('2026-11-10').fallbackUrl],
  )
})

test('Office Script needs · $batch: list items are read with the same filter as GraphListSink, and the $batch bodies match GraphListSink.write', async () => {
  const seen: string[] = []
  const posted: { requests: Record<string, unknown>[] }[] = []
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    seen.push(u)
    if (u.endsWith('/$batch')) {
      const body = JSON.parse(String(init?.body)) as { requests: Record<string, unknown>[] }
      posted.push(body)
      return json({ responses: body.requests.map((r) => ({ id: r.id, status: r.method === 'POST' ? 201 : 200, body: {} })) })
    }
    if (u.includes('/lists?')) return json({ value: [{ id: 'list-ent05', displayName: ENT05_LIST }] })
    if (/\/sites\/[^/]+:\//.test(u)) return json({ id: 'site-1' })
    return json({ value: [] })
  }) as typeof fetch
  const sink = new GraphListSink({ token: 't', siteUrl: SITE_URL, fetchImpl, sleep: async () => {} })
  const site: SiteRef = { siteId: 'site-1', listIds: { [ENT05_LIST]: 'list-ent05' } }

  await sink.readUsage('ENT05', '2026-11')
  assert.deepEqual(seen.slice(0, 2), [siteNeed(SITE_URL).url, listsNeed('site-1', SITE_URL).url], 'site · lists IDs: the same two calls as GraphListSink.init')
  const got = new URL(seen[seen.length - 1])
  const want = new URL(itemsNeed(ENT05_LIST, '2026-11', site).url)
  assert.equal(want.pathname, got.pathname)
  for (const p of ['$filter', '$top']) assert.equal(want.searchParams.get(p), got.searchParams.get(p), p)
  // 다른 점은 $select 뿐 (입력 크기를 줄인다): 수집기가 읽는 열은 모두 받는다
  assert.equal(want.searchParams.get('$expand'), `fields($select=${itemFieldNames(ENT05_LIST).join(',')})`)

  const ops: WriteOp[] = Array.from({ length: 23 }, (_, i) => (i % 3 === 0 ? { id: 100 + i, key: `k${i}`, fields: { Title: `t${i}`, Note: null } } : { key: `k${i}`, fields: { Title: `t${i}`, Month: '2026-11' } }))
  const counts = await sink.write(ENT05_LIST, ops)
  const patches = ops.filter((o) => o.id !== undefined).length
  assert.deepEqual(counts, { created: ops.length - patches, updated: patches, failed: 0, errors: [] })
  assert.equal(seen[seen.length - 1], BATCH_URL)
  const mine = toBatches(ENT05_LIST, ops, site)
  const withoutId = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'id'))
  assert.deepEqual(
    mine.map((b) => b.requests.map((r) => withoutId({ ...r }))),
    posted.map((b) => b.requests.map(withoutId)),
  )
  assert.deepEqual(mine.map((b) => b.requests.length), [20, 3])
})

test('Office Script site · lists: a site or list lookup that fails gives GraphListSink\'s error text (site 403 · a site without id · lists 403)', async () => {
  const denied = { error: { code: 'accessDenied', message: 'Access denied' } }
  const cases: { site: [number, unknown]; lists?: [number, unknown] }[] = [
    { site: [403, denied] },
    { site: [200, { displayName: 'finops' }] },
    { site: [200, { id: 'site-1' }], lists: [403, denied] },
  ]
  for (const c of cases) {
    const fetchImpl = (async (url: string | URL | Request) => {
      const [status, body] = String(url).includes('/lists?') ? (c.lists ?? [200, { value: [] }]) : c.site
      return new Response(JSON.stringify(body), { status })
    }) as typeof fetch
    const graph = new GraphListSink({ token: 't', siteUrl: SITE_URL, fetchImpl, sleep: async () => {} })
    const want = await graph.readUsage('ENT05', '2026-11').then(
      () => 'no error',
      (e: Error) => e.message,
    )
    assert.match(want, /^Cannot (open the site|list the lists of) /)
    const responses: Record<string, unknown> = { site: { statusCode: c.site[0], headers: {}, body: JSON.stringify(c.site[1]) } }
    if (c.lists) responses[listsNeed('site-1', SITE_URL).key] = [{ statusCode: c.lists[0], body: c.lists[1] }]
    const r = new Replay(responses, { siteUrl: SITE_URL })
    assert.throws(() => r.items(ENT05_LIST, '2026-11'), { message: want })
  }
})

test('Office Script $batch: 429 twice then OK, 500, no response and 503 every time are counted like GraphListSink.write; each request is sent as often as the collector sends it', async () => {
  const ops: WriteOp[] = Array.from({ length: 23 }, (_, i) => (i % 4 === 1 ? { id: 100 + i, key: `k${i}`, fields: { Title: `t${i}` } } : { key: `k${i}`, fields: { Title: `t${i}`, Month: '2026-11' } }))
  /** 같은 규칙으로 답한다 (요청은 Title 로 알아본다 — 수집기는 청크 안 순번, 스크립트는 리스트 전체 순번을 id 로 쓴다). 응답은 거꾸로 */
  const answer = (requests: readonly unknown[], tries: Map<string, number>) => {
    const responses: unknown[] = []
    for (const req of requests as { id: string; method: string; body: Record<string, unknown> }[]) {
      const title = String((req.method === 'POST' ? (req.body.fields as Record<string, unknown>) : req.body).Title)
      const i = Number(title.slice(1))
      const n = tries.get(title) ?? 0
      tries.set(title, n + 1)
      if (i === 21) continue
      const status = i === 3 ? 503 : i === 7 ? 500 : i % 5 === 0 && n < 2 ? 429 : req.method === 'POST' ? 201 : 200
      responses.push({ id: req.id, status, body: status >= 400 ? { error: { code: 'x', message: status === 500 ? 'boom' : 'busy' } } : {} })
    }
    return { responses: responses.reverse() }
  }
  const graphTries = new Map<string, number>()
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 })
    if (u.endsWith('/$batch')) return json(answer((JSON.parse(String(init?.body)) as BatchBody).requests, graphTries))
    if (u.includes('/lists?')) return json({ value: [{ id: 'list-ent05', displayName: ENT05_LIST }] })
    return json({ id: 'site-1' })
  }) as typeof fetch
  const want = await new GraphListSink({ token: 't', siteUrl: SITE_URL, fetchImpl, sleep: async () => {} }).write(ENT05_LIST, ops)
  assert.deepEqual(want, { created: 15, updated: 5, failed: 3, errors: ['500 boom', 'still throttled after retries (1)', 'batch returned no response for 1 request(s)'] })

  const site: SiteRef = { siteId: 'site-1', listIds: { [ENT05_LIST]: 'list-ent05' } }
  const responses: Record<string, unknown> = {}
  const tries = new Map<string, number>()
  for (let run = 1; ; run++) {
    const r = new Replay(responses, site)
    const w = await batchWrites(r, ENT05_LIST, ops, new WriteBudget(DEFAULT_MAX_WRITE_BYTES))
    if (!w.waiting) {
      assert.deepEqual(w.counts, want)
      assert.equal(run, 7, '6 tries of the first chunk + the run that counts them')
      break
    }
    assert.ok(r.needs.length > 0 && r.needs.every((n) => n.call === 'batch' && !(n.key in responses)), 'asks only for $batch requests without a response')
    for (const need of r.needs) responses[need.key] = { statusCode: 200, headers: {}, body: JSON.stringify(answer((need.body as BatchBody).requests, tries)) }
  }
  assert.deepEqual(tries, graphTries, 'each request was sent as many times as GraphListSink.write sends it')
})

test('Office Script $batch: the write budget always lets the first request through and, once one is deferred, defers every later one (the write order stays the collector\'s)', () => {
  const site: SiteRef = { siteId: 'site-1', listIds: { [ENT05_LIST]: 'list-ent05' } }
  const ops: WriteOp[] = Array.from({ length: 60 }, (_, i) => ({ key: `k${i}`, fields: { Title: `t${i}`, Month: '2026-11' } }))
  const needs = toBatches(ENT05_LIST, ops, site).map((b, c) => batchNeed(ENT05_LIST, c, 0, b.requests))
  const size = (n: Need) => JSON.stringify(n).length
  const tiny = new WriteBudget(10)
  assert.deepEqual(needs.map((n) => tiny.fits(n)), [true, false, false])
  const two = new WriteBudget(size(needs[0]) + size(needs[1]))
  assert.deepEqual(needs.map((n) => two.fits(n)), [true, true, false])
  assert.equal(two.deferred, 1)
  const small = batchNeed(ENT05_LIST, 9, 0, needs[0].body ? (needs[0].body as BatchBody).requests.slice(0, 1) : [])
  assert.equal(two.fits(small), false, 'a smaller request after a deferred one waits too')
  assert.equal(two.deferred, 2)
})

test('Office Script responses: an HTTP node error page gives the collector\'s error text (HttpError · GraphListSink)', async () => {
  const text = '{"error":{"code":"Authorization_RequestDenied","message":"Insufficient privileges"}}'
  const site: SiteRef = { siteId: 'site-1', listIds: { [ENT05_LIST]: 'list-ent05' } }
  const r = new Replay({ users: { statusCode: 403, headers: {}, body: text }, [`items|${ENT05_LIST}|2026-11`]: [{ statusCode: 403, body: JSON.parse(text) }] }, site)
  await assert.rejects(replayApi(r).users(), { message: new HttpError(403, NEEDS.users().url, text).message })
  assert.throws(() => r.items(ENT05_LIST, '2026-11'), { message: `Could not read ${ENT05_LIST} (403): Insufficient privileges` })
  assert.throws(() => r.items(ENT18_LIST, '2026-11'), { message: `List ${ENT18_LIST} does not exist on the site — run Setup first (npm run collect -- --setup).` })
})

// ── 빌드 · Office Scripts 제한 ───────────────────────────────────────────────
test('office-scripts/*.ts are up to date with the collector sources (npm run build:office-scripts)', () => {
  const program = createProgram(SCRIPTS.map((s) => resolve(ROOT, s.entry)))
  for (const s of SCRIPTS) assert.ok(sameText(readFileSync(outFile(s), 'utf8'), bundleScript(s, program).text), `${s.name} is out of date — run: npm run build:office-scripts`)
})

const hasOfficeTs = existsSync(OFFICE_TS)
test('Office Scripts check (TypeScript 4.0.3 strict): the bundles pass, and any · eval · console · non-arrow callbacks · import are caught', { skip: hasOfficeTs ? false : 'TypeScript 4.0.3 is not installed — npm run setup:office-scripts' }, () => {
  for (const s of SCRIPTS) assert.deepEqual(checkOfficeScript(readFileSync(outFile(s), 'utf8')), [], s.name)
  const bad = [
    "import { x } from './x'",
    'function f(v) { return v }',
    'function main(workbook: ExcelScript.Workbook, input: string): string {',
    '  const a: any = JSON.parse(input)',
    "  const n = ['1'].map(Number)",
    '  console.log(a)',
    "  return String(eval('1')) + n.length + f(1)",
    '}',
  ].join('\n')
  const problems = checkOfficeScript(bad).join('\n')
  for (const p of [/explicit any/, /implicit any: v|TS7006/, /forbidden identifier: eval/, /forbidden identifier: console/, /\.map\(\) needs an arrow function/, /import \/ export/])
    assert.match(problems, p)
})

test('Office Scripts check: what the runtime breaks (async rewrite of try/catch callers · callbacks it does not await · ES5 without downlevelIteration) is caught', { skip: hasOfficeTs ? false : 'TypeScript 4.0.3 is not installed — npm run setup:office-scripts' }, () => {
  const bad = [
    'function parse(s: string): number {',
    '  try { return Number(s) } catch (e: unknown) { return 0 }',
    '}',
    'class Box {',
    '  readonly n: number',
    '  constructor() {',
    "    this.n = parse('1')",
    '  }',
    '  // a comment here keeps the runtime from making take() async',
    '  take(): number {',
    "    return parse('2')",
    '  }',
    '}',
    'async function total(xs: string[], m: Map<string, number>): Promise<number> {',
    '  let t = 0',
    '  for (const x of xs) {',
    '    const k = xs.filter((y) => y === x).length',
    '    t += (m.get(x) ?? 0) + k',
    '    await Promise.resolve()',
    '  }',
    '  return t',
    '}',
    'function sum(xs: string[], add: (s: string) => number): number {',
    '  let t = 0',
    '  xs.forEach((x) => {',
    '    t += parse(x)',
    '  })',
    '  return t + add(xs[0])',
    '}',
    'function main(workbook: ExcelScript.Workbook, input: string): string {',
    '  const s = new Set([input])',
    '  let n = 0',
    '  for (const v of s) n += v.length',
    '  return [...s].join() + n + new Box().take() + sum([input], parse)',
    '}',
  ].join('\n')
  const problems = checkOfficeScript(bad).join('\n')
  for (const p of [/comment before method take/, /constructor reaches try\/catch \(constructor of Box → parse\)/, /TS2569 .*Set<string>/, /in total a temporary overwrites the async state/, /function value reaches try\/catch \(\(function\) → parse\)/, /parse reaches try\/catch \(parse\) and is passed as a value/])
    assert.match(problems, p)
})
