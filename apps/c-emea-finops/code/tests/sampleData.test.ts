// 예시 데이터 테스트: 가짜 SharePoint REST 커넥터(메모리)로 넣기(collect → writeResult → ConnectorListSink) · 다시 넣기 · 지우기 · 없는 리스트를 확인한다. 네트워크 없음.
import './support/entities.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { FIXTURE_TODAY } from '../collector/fixtures.ts'
import { MemorySink, writeResult } from '../collector/sink.ts'
import { COUNTRY_CODES } from '../src/config/countries.ts'
import { ALL_LIST_TITLES, ORG_LIST_TITLE, dataListTitle, inputsListTitle, userRowKey } from '../src/data/schema.ts'
import type { ConnectorRequest, SharePointHttpConnector } from '../src/data/sharepoint/connectorSink.ts'
import { clearSampleData, collectSample, loadSampleData } from '../src/data/sharepoint/sampleData.ts'

const SITE = 'https://example.sharepoint.com/sites/finops'
const OTHER_USER = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER_POLICY = 'bbbbbbbb-0000-4000-8000-000000000001'

type Fields = Record<string, unknown>

/**
 * 필요한 만큼만 흉내 낸 SharePoint REST (커넥터 HttpRequest 모양): 항목 읽기($select · `Month eq` 필터 · 작은 페이지 + odata.nextLink),
 * 만들기(RowKey 고유), MERGE 수정(null = 열 비우기), 지우기. `throttle` 이면 n 번째 요청마다 한 번 429 를 준다.
 */
function fakeConnector(opts: { lists?: readonly string[]; pageSize?: number; throttle?: number } = {}) {
  const lists = new Map<string, Map<number, Fields>>()
  for (const t of opts.lists ?? ALL_LIST_TITLES) lists.set(t, new Map())
  const pageSize = opts.pageSize ?? 2
  const log: ConnectorRequest[] = []
  let nextId = 1
  let tick = 0
  let calls = 0
  const stamp = () => new Date(Date.parse('2026-11-11T00:00:00Z') + 1000 * tick++).toISOString().replace(/\.\d+Z$/, 'Z')
  const fail = (status: number, message: string) => ({ success: false, error: { status, message } })
  const ok = (data?: unknown) => ({ success: true, data })

  const connector: SharePointHttpConnector = {
    async HttpRequest(dataset, req) {
      assert.equal(dataset, SITE)
      if (opts.throttle && ++calls % opts.throttle === 0) return fail(429, 'Too many requests')
      log.push(req)
      const m = req.uri.match(/^_api\/web\/lists\/getbytitle\('((?:[^']|'')+)'\)(\/items(?:\((\d+)\))?)?(?:\?(.*))?$/)
      if (!m) return fail(400, `unexpected uri ${req.uri}`)
      const title = m[1].replace(/''/g, "'")
      const list = lists.get(title)
      if (!list) return fail(404, `List '${title}' does not exist at site with URL '${SITE}'.`)
      const query = new Map((m[4] ?? '').split('&').filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] as const))
      const id = m[3] === undefined ? undefined : Number(m[3])
      const body = () => JSON.parse(req.body ?? '{}') as Fields

      if (!m[2]) return query.get('$select') === 'ListItemEntityTypeFullName' ? ok({ ListItemEntityTypeFullName: `SP.Data.${title}ListItem` }) : fail(400, 'unsupported')
      if (req.method === 'GET' && id === undefined) {
        const filter = query.get('$filter')
        const month = filter?.match(/^Month eq '([^']*)'$/)?.[1]
        if (filter !== undefined && month === undefined) return fail(400, `unsupported filter ${filter}`)
        const select = query.get('$select')?.split(',')
        const rows = [...list.entries()].filter(([, f]) => month === undefined || f.Month === month).map(([itemId, f]) => ({ ...f, ID: itemId }) as Fields)
        const picked = select ? rows.map((r) => Object.fromEntries(select.filter((k) => k in r).map((k) => [k, r[k]]))) : rows
        const skip = Number(query.get('$skiptoken') ?? 0)
        const page = picked.slice(skip, skip + pageSize)
        const more = skip + pageSize < picked.length
        return ok({ value: page, ...(more ? { 'odata.nextLink': `${SITE}/${req.uri.replace(/&\$skiptoken=\d+/, '')}&$skiptoken=${skip + pageSize}` } : {}) })
      }
      if (req.method === 'POST' && id === undefined) {
        const fields = body()
        if ([...list.values()].some((f) => f.RowKey === fields.RowKey)) return fail(500, 'The list item could not be added or updated because duplicate values were found in the following field(s) in the list: [RowKey].')
        const newId = nextId++
        list.set(newId, { ...fields, Modified: stamp() })
        return ok({ ...fields, ID: newId })
      }
      if (id !== undefined && req.headers?.['IF-MATCH'] !== '*') return fail(412, 'IF-MATCH header missing')
      const prev = id === undefined ? undefined : list.get(id)
      if (id !== undefined && !prev) return fail(404, `Item ${id} does not exist.`)
      if (req.method === 'POST' && req.headers?.['X-HTTP-Method'] === 'MERGE' && prev) {
        const next: Fields = { ...prev }
        for (const [k, v] of Object.entries(body())) {
          if (v === null) delete next[k]
          else next[k] = v
        }
        list.set(id as number, { ...next, Modified: stamp() })
        return ok()
      }
      if (req.method === 'DELETE' && prev) {
        list.delete(id as number)
        return ok()
      }
      return fail(400, `unsupported ${req.method} ${req.uri}`)
    },
  }
  const add = (title: string, fields: Fields) => (lists.get(title) as Map<number, Fields>).set(nextId++, fields)
  return { connector, lists, log, add }
}

const sleeps: number[] = []
const options = (fake: ReturnType<typeof fakeConnector>) => ({
  siteUrl: SITE,
  connector: fake.connector,
  today: FIXTURE_TODAY,
  sleep: async (ms: number) => {
    sleeps.push(ms)
  },
})
/** 리스트의 행: RowKey → 필드 (ID · Modified 빼고) */
const rowsOf = (items: Map<number, Fields>) =>
  new Map(
    [...items.values()].map((f) => {
      const copy = { ...f }
      delete copy.Modified
      delete copy.ID
      return [f.RowKey as string, copy]
    }),
  )
const total = (reports: { created: number }[]) => reports.reduce((s, r) => s + r.created, 0)

test('load sample data: same rows as the collector writes, over paged reads and 429 retries', async () => {
  const fake = fakeConnector({ throttle: 25 })
  sleeps.length = 0
  const report = await loadSampleData(options(fake))
  // 지난 달 1일 ~ 어제, 2개월
  assert.equal(report.window.days[0], '2026-10-01')
  assert.equal(report.window.days.at(-1), '2026-11-10')
  assert.deepEqual(report.window.months, ['2026-10', '2026-11'])
  assert.deepEqual(report.stepErrors, [])
  assert.ok(report.lists.every((l) => l.failed === 0 && l.errors.length === 0 && l.updated === 0 && l.unchanged === 0))
  assert.ok(sleeps.includes(2000), 'retried after 429')

  const memory = new MemorySink()
  await writeResult(memory, await collectSample(FIXTURE_TODAY))
  assert.equal(total(report.lists), [...memory.lists.values()].reduce((s, l) => s + l.size, 0))
  for (const corp of COUNTRY_CODES) {
    const got = rowsOf(fake.lists.get(dataListTitle(corp)) as Map<number, Fields>)
    const want = rowsOf(memory.lists.get(dataListTitle(corp)) as Map<number, Fields>)
    assert.deepEqual([...got.keys()].sort(), [...want.keys()].sort(), `${corp} RowKeys`)
    for (const [key, f] of want) assert.equal(got.get(key)?.DailyCredits, f.DailyCredits, `${key} DailyCredits`)
    assert.deepEqual(got, want, `${corp} fields`)
    assert.equal(fake.lists.get(inputsListTitle(corp))?.size, 0)
  }
  // 조직 전체 요약: 법인 표의 모든 법인 행 + 월마다 합계(ALL) 행 (CLI 수집기와 같은 값)
  const region = rowsOf(fake.lists.get(ORG_LIST_TITLE) as Map<number, Fields>)
  assert.deepEqual(region, rowsOf(memory.lists.get(ORG_LIST_TITLE) as Map<number, Fields>))
  assert.ok(region.has('2026-11|ALL') && region.has('2026-11|ENT05') && !region.has('2026-11|EMEA'))
})

test('load sample data twice: the second run creates and updates nothing', async () => {
  const fake = fakeConnector()
  const first = await loadSampleData(options(fake))
  const writes = fake.log.filter((r) => r.method !== 'GET').length
  const second = await loadSampleData(options(fake))
  assert.ok(total(first.lists) > 0)
  assert.equal(total(second.lists), 0)
  assert.equal(second.lists.reduce((s, r) => s + r.updated + r.failed, 0), 0)
  assert.equal(second.lists.reduce((s, r) => s + r.unchanged, 0), total(first.lists))
  assert.equal(fake.log.filter((r) => r.method !== 'GET').length, writes, 'no write requests on the second run')
  assert.ok(fake.log.some((r) => r.uri.includes('$skiptoken=')), 'followed odata.nextLink')
})

test('clear sample data: removes only sample rows, keeps other rows and the Inputs lists', async () => {
  const fake = fakeConnector()
  const loaded = await loadSampleData(options(fake))
  const keptKey = userRowKey('2026-11', OTHER_USER, OTHER_POLICY)
  fake.add(dataListTitle('ENT05'), { Title: keptKey, RowKey: keptKey, Month: '2026-11', UserId: OTHER_USER, PolicyId: OTHER_POLICY, Modified: '2026-11-01T00:00:00Z' })
  const input = { Title: '2026-11', Month: '2026-11', Modified: '2026-11-01T00:00:00Z' }
  fake.add(inputsListTitle('ENT05'), input)
  fake.log.length = 0

  const report = await clearSampleData(options(fake))
  assert.equal(report.lists.length, COUNTRY_CODES.length + 1) // + FinOps_AllOrg
  assert.ok(report.lists.every((l) => l.failed === 0 && l.errors.length === 0))
  assert.equal(
    report.lists.reduce((s, l) => s + l.deleted, 0),
    total(loaded.lists),
  )
  for (const corp of COUNTRY_CODES) {
    const keys = [...(fake.lists.get(dataListTitle(corp)) as Map<number, Fields>).values()].map((f) => f.RowKey)
    assert.deepEqual(keys, corp === 'ENT05' ? [keptKey] : [], corp)
  }
  // FinOps_AllOrg 는 남은 행(ENT05 의 다른 사용자)으로 다시 만든다 — 예시 법인 행은 남지 않는다
  const region = [...(fake.lists.get(ORG_LIST_TITLE) as Map<number, Fields>).values()].map((f) => f.RowKey).sort()
  assert.deepEqual(region, ['2026-11|ALL', '2026-11|ENT05'])
  assert.equal(report.region?.created, 2)
  assert.deepEqual([...(fake.lists.get(inputsListTitle('ENT05')) as Map<number, Fields>).values()], [input])
  assert.ok(!fake.log.some((r) => r.uri.includes('FinOps_Inputs_')), 'Inputs lists are never read or written')
})

test('missing list: readable "run Setup first" error, the other lists are still written', async () => {
  const fake = fakeConnector({ lists: ALL_LIST_TITLES.filter((t) => t !== 'FinOps_ENT18') })
  const loaded = await loadSampleData(options(fake))
  const ent18 = loaded.lists.find((l) => l.list === 'FinOps_ENT18')
  assert.ok(ent18 && ent18.failed > 0 && ent18.created === 0)
  assert.match(ent18.errors[0], /FinOps_ENT18 does not exist .*run Setup first/)
  for (const list of ['FinOps_ENT08', 'FinOps_ENT05', 'FinOps_ENT07', 'FinOps_ENT04']) {
    const r = loaded.lists.find((l) => l.list === list)
    assert.ok(r && r.created > 0 && r.failed === 0, list)
  }

  const cleared = await clearSampleData(options(fake))
  assert.match(cleared.lists.find((l) => l.list === 'FinOps_ENT18')?.errors[0] ?? '', /run Setup first/)
  assert.ok((cleared.lists.find((l) => l.list === 'FinOps_ENT05')?.deleted ?? 0) > 0)
})

test('clear sample data: an entity list that cannot be read leaves FinOps_AllOrg unchanged and is reported', async () => {
  const fake = fakeConnector()
  await loadSampleData(options(fake))
  const before = rowsOf(fake.lists.get(ORG_LIST_TITLE) as Map<number, Fields>)
  assert.ok(before.has('2026-11|ENT07'))
  fake.lists.delete(dataListTitle('ENT07'))

  const cleared = await clearSampleData(options(fake))
  const region = cleared.lists.find((l) => l.list === ORG_LIST_TITLE)
  assert.equal(region?.deleted, 0)
  assert.match(region?.errors[0] ?? '', /FinOps_ENT07 could not be read .*FinOps_AllOrg was left unchanged/)
  assert.equal(cleared.region, null)
  assert.deepEqual(rowsOf(fake.lists.get(ORG_LIST_TITLE) as Map<number, Fields>), before)
})
