// SharePoint Setup(앱 안 초기 설정) 테스트: 가짜 SharePoint REST 로 사이트 생성 → 소유자 → 예전 이름 바꾸기 → 법인 표 → 리스트 N × 2 + 3 개 → 열 → 멱등성을 확인한다.
// Setup 이 넣는 행은 법인 표(FinOps_Entities) 행뿐이다 — 데이터 · 입력 리스트에는 행을 넣지 않는다.
import './support/entities.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { FIXTURE_ENTITIES } from '../collector/fixtures.ts'
import { COUNTRY_CODES, setEntities } from '../src/config/countries.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  ENTITY_COLUMNS,
  INPUT_COLUMNS,
  ORG_INPUTS_LIST_TITLE,
  ORG_LIST_TITLE,
  REGION_COLUMNS,
  REGION_INPUT_COLUMNS,
  USAGE_COLUMNS,
  listCountFor,
  type ColumnDef,
} from '../src/data/schema.ts'
import { createConnectorSetupApi } from '../src/data/sharepoint/spApi.ts'
import { SETUP_LISTS, collection, discoverSites, duplicateColumnsOf, fieldSchemaXml, renameProblems, runSetup, type ApiResult, type HttpReq, type SetupEvent, type SpApi } from '../src/data/sharepoint/setup.ts'
import { columnDescription } from '../src/data/sharepoint/columnDescriptions.ts'

const SITE = 'https://example.sharepoint.com/sites/finops'
const claim = (email: string) => `i:0#.f|membership|${email}`

interface FakeField {
  type: string
  indexed: boolean
  unique: boolean
}

interface FakeList {
  fields: Map<string, FakeField>
  items: Record<string, unknown>[]
  baseTemplate: unknown
}

/**
 * 필요한 만큼만 흉내 낸 SharePoint: 사이트 · 리스트(이름 바꾸기) · 열 · 법인 표 항목(읽기 · 만들기 · 고치기 · 지우기) · 사용자 · 소유자 그룹.
 * `verboseOnly` 면 nometadata 본문을 거절한다. 법인 표가 아닌 리스트에 항목을 만들면 거절하고 센다.
 */
function fakeSharePoint(opts: { sites?: string[]; verboseOnly?: boolean; denyCreateSite?: boolean; users?: string[]; owners?: string[]; language?: { lcid: number; tag: string; ignoreHeader?: boolean } } = {}) {
  const sites = new Set(opts.sites ?? [])
  const lists = new Map<string, FakeList>()
  const users = new Set((opts.users ?? []).map((u) => u.toLowerCase()))
  const owners = new Set((opts.owners ?? []).map((u) => claim(u.toLowerCase())))
  const log: { method: string; uri: string; verbose?: boolean; body?: unknown; headers?: Record<string, string> }[] = []
  let postedItems = 0
  let nextItemId = 1
  const err = (status: number, message: string): ApiResult => ({ ok: false, status, message })
  const ok = (data: unknown): ApiResult => ({ ok: true, data })
  const listOf = (dataset: string, uri: string) => {
    const m = uri.match(/getbytitle\('([^']+)'\)/)
    return m ? lists.get(`${dataset}|${m[1].replace(/''/g, "'")}`) : undefined
  }

  const api: SpApi = {
    async http(dataset: string, req: HttpReq) {
      log.push({ method: req.method, uri: req.uri, verbose: req.verbose, body: req.body, headers: req.headers })
      const body = req.body as Record<string, unknown> | undefined
      if (req.method === 'POST' && opts.verboseOnly && !req.verbose) return err(400, 'The property __metadata is required.')
      if (req.uri.startsWith('_api/SPSiteManager/create')) {
        if (opts.denyCreateSite) return err(403, 'Access denied. Self-service site creation is disabled.')
        const url = (body?.request as { Url: string }).Url
        sites.add(url)
        return ok({ SiteStatus: 2, SiteUrl: url })
      }
      if (req.uri.startsWith('_api/web?')) return sites.has(dataset) ? ok({ Title: 'FinOps', Url: dataset, Language: opts.language?.lcid }) : err(404, 'Site not found')
      if (!sites.has(dataset)) return err(404, 'Site not found')
      if (req.uri === '_api/web/RegionalSettings/InstalledLanguages')
        return opts.language ? ok({ Items: [{ LanguageTag: 'ko-KR', Lcid: 1042 }, { LanguageTag: opts.language.tag, Lcid: opts.language.lcid }] }) : err(404, 'not found')
      if (req.method === 'POST' && req.uri === '_api/web/ensureuser') {
        const login = String(body?.logonName)
        const email = (login.split('|').pop() ?? '').toLowerCase()
        return users.has(email) ? ok({ Id: 7, LoginName: claim(email), Email: email }) : err(404, `The specified user ${login} could not be found.`)
      }
      if (req.uri.startsWith('_api/web/AssociatedOwnerGroup/users')) {
        if (req.method === 'GET') return ok({ value: [...owners].map((l) => ({ LoginName: l, Email: l.split('|').pop() })) })
        owners.add(String(body?.LoginName))
        return ok({ LoginName: body?.LoginName })
      }
      if (req.method === 'POST' && req.uri === '_api/web/lists') {
        const title = String(body?.Title)
        if (lists.has(`${dataset}|${title}`)) return err(409, 'A list with the same title already exists')
        lists.set(`${dataset}|${title}`, { fields: new Map([['Title', { type: 'Text', indexed: false, unique: false }]]), items: [], baseTemplate: body?.BaseTemplate })
        return ok({ Title: title })
      }
      const list = listOf(dataset, req.uri)
      if (!list) return err(404, "List 'x' does not exist at site")
      const rest = req.uri.replace(/^_api\/web\/lists\/getbytitle\('(?:[^']|'')+'\)/, '')
      const xMethod = req.headers?.['X-HTTP-Method']
      if (req.method === 'GET' && rest.startsWith('/items?')) {
        const eq = rest.match(/\$filter=RowKey eq '([^']*)'/)?.[1]
        return ok({ value: list.items.filter((i) => eq === undefined || i.RowKey === eq).map((i) => ({ ...i })) })
      }
      const itemId = rest.match(/^\/items\((\d+)\)$/)?.[1]
      if (req.method === 'POST' && itemId !== undefined && (xMethod === 'MERGE' || xMethod === 'DELETE')) {
        const at = list.items.findIndex((i) => i.Id === Number(itemId))
        if (at < 0) return err(404, `Item ${itemId} does not exist.`)
        if (xMethod === 'DELETE') list.items.splice(at, 1)
        else list.items[at] = { ...list.items[at], ...body }
        return ok(undefined)
      }
      if (req.method === 'POST' && rest === '' && xMethod === 'MERGE') {
        // 리스트 이름 바꾸기 (항목 · 열은 그대로)
        // 사이트 기본 언어가 아닌 요청은 그 언어의 제목만 바꾼다 — getbytitle 은 예전 이름 그대로 찾는다
        if (opts.language && (opts.language.ignoreHeader || req.headers?.['Accept-Language'] !== opts.language.tag)) return ok(undefined)
        const from = [...lists].find(([, l]) => l === list)?.[0] as string
        lists.delete(from)
        lists.set(`${dataset}|${String(body?.Title)}`, list)
        return ok(undefined)
      }
      if (req.method === 'GET' && req.uri.includes('/fields?'))
        return ok({ value: [...list.fields].map(([InternalName, f]) => ({ InternalName, TypeAsString: f.type, Indexed: f.indexed, EnforceUniqueValues: f.unique })) })
      if (req.method === 'GET') return ok({ Id: 'guid', ItemCount: list.items.length })
      if (req.method === 'POST' && req.uri.endsWith('/fields/createfieldasxml')) {
        const xml = String((body?.parameters as { SchemaXml: string }).SchemaXml)
        const name = xml.match(/ Name="([^"]+)"/)?.[1]
        const type = xml.match(/ Type="([^"]+)"/)?.[1]
        if (!name || !type) return err(400, 'Invalid schema')
        if (type === 'Note' && /Indexed="TRUE"/.test(xml)) return err(400, 'Multiple lines of text columns cannot be indexed')
        if (/EnforceUniqueValues="TRUE"/.test(xml) && !/Indexed="TRUE"/.test(xml)) return err(400, 'Unique columns must be indexed')
        // 실제 SharePoint 처럼: 같은 이름의 열이 있어도 오류 없이 `이름0`, `이름1` … 로 하나 더 만든다
        let internal = name
        for (let i = 0; list.fields.has(internal); i++) internal = `${name}${i}`
        list.fields.set(internal, { type, indexed: /Indexed="TRUE"/.test(xml), unique: /EnforceUniqueValues="TRUE"/.test(xml) })
        return ok({ InternalName: internal })
      }
      return err(400, `unsupported ${req.method} ${req.uri}`)
    },

    async postItem(dataset, table, item) {
      const list = lists.get(`${dataset}|${table}`)
      if (table === ENTITIES_LIST_TITLE && list) {
        list.items.push({ ...item, Id: nextItemId++ })
        return ok(item)
      }
      postedItems++
      return err(400, 'Setup must not write rows to the data or input lists')
    },

    async currentUser() {
      return undefined
    },
  }
  return { api, lists, sites, owners, log, postedItems: () => postedItems }
}

/** 기본: 화면에서 테스트 법인 표(18개)를 입력하고 Setup 을 누른 것과 같다 */
const run = (api: SpApi, extra: Partial<Parameters<typeof runSetup>[1]> = {}, events: SetupEvent[] = []) =>
  runSetup(api, { siteUrl: SITE, delay: async () => {}, entities: FIXTURE_ENTITIES, ...extra }, (e) => events.push(e))

const writes = <T extends { method: string }>(log: T[], from = 0) => log.slice(from).filter((c) => c.method !== 'GET')
const col = (cols: readonly ColumnDef[], name: string): ColumnDef => {
  const c = cols.find((x) => x.name === name)
  assert.ok(c, name)
  return c
}

test('setup: empty tenant → site, entity table and N × 2 + 3 lists (FinOps_<code> · FinOps_Inputs_<code> per entity · FinOps_AllOrg · FinOps_Inputs_AllOrg · FinOps_Entities) with every column and index — rows only in the entity table', async () => {
  const fake = fakeSharePoint()
  const events: SetupEvent[] = []
  const s = await run(fake.api, {}, events)
  assert.equal(s.ok, true, s.problems.join('; '))
  assert.equal(s.siteCreated, true)
  const create = fake.log.find((c) => c.uri.startsWith('_api/SPSiteManager/create'))?.body as { request: { Url: string; WebTemplate: string; Title: string } }
  assert.deepEqual([create.request.Url, create.request.WebTemplate, create.request.Title], [SITE, 'STS#3', 'FinOps'])

  const n = FIXTURE_ENTITIES.length
  assert.deepEqual(COUNTRY_CODES, FIXTURE_ENTITIES.map((e) => e.code))
  assert.deepEqual(s.entities.map((e) => e.code), COUNTRY_CODES)
  assert.equal(ALL_LIST_TITLES.length, listCountFor(n))
  assert.deepEqual(
    SETUP_LISTS.map((l) => l.title),
    ALL_LIST_TITLES,
  )
  assert.deepEqual(
    s.lists.map((l) => l.title),
    ALL_LIST_TITLES,
  )
  assert.equal(fake.lists.size, listCountFor(n))
  for (const spec of SETUP_LISTS) {
    const list = fake.lists.get(`${SITE}|${spec.title}`)
    assert.ok(list, spec.title)
    assert.equal(list.baseTemplate, 100)
    for (const c of spec.columns) assert.ok(list.fields.has(c.name), `${spec.title} is missing ${c.name}`)
    if (spec.title !== ENTITIES_LIST_TITLE) assert.equal(list.items.length, 0, `${spec.title} must stay empty`)
  }
  assert.deepEqual(
    fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map((i) => [i.Title, i.EmailDomains]),
    FIXTURE_ENTITIES.map((e) => [e.code, (e.domains ?? []).join('; ')]),
  )
  assert.deepEqual(
    [...new Set(SETUP_LISTS.map((l) => `${l.kind}:${l.columns === USAGE_COLUMNS ? 'usage' : l.columns === INPUT_COLUMNS ? 'inputs' : l.columns === REGION_COLUMNS ? 'region' : l.columns === REGION_INPUT_COLUMNS ? 'region-inputs' : l.columns === ENTITY_COLUMNS ? 'entities' : 'other'}`))],
    ['data:usage', 'inputs:inputs', 'region:region', 'region-inputs:region-inputs', 'entities:entities'],
  )
  assert.deepEqual(SETUP_LISTS.slice(2 * n).map((l) => l.title), ['FinOps_AllOrg', 'FinOps_Inputs_AllOrg', 'FinOps_Entities'])
  const fieldCalls = fake.log.filter((c) => c.uri.endsWith('/fields/createfieldasxml')).length
  assert.equal(fieldCalls, n * USAGE_COLUMNS.length + n * INPUT_COLUMNS.length + REGION_COLUMNS.length + REGION_INPUT_COLUMNS.length + ENTITY_COLUMNS.length)
  const org = fake.lists.get(`${SITE}|${ORG_LIST_TITLE}`)?.fields
  assert.deepEqual(org?.get('RowKey'), { type: 'Text', indexed: true, unique: true })
  assert.deepEqual(org?.get('Month'), { type: 'Text', indexed: true, unique: false })
  assert.deepEqual(org?.get('DailyCredits'), { type: 'Note', indexed: false, unique: false })
  assert.deepEqual(fake.lists.get(`${SITE}|${ORG_INPUTS_LIST_TITLE}`)?.fields.get('Month'), { type: 'Text', indexed: true, unique: true })
  assert.ok(!fake.lists.get(`${SITE}|${ORG_INPUTS_LIST_TITLE}`)?.fields.has('DiscountRate')) // 할인율은 법인별

  const ent05 = fake.lists.get(`${SITE}|FinOps_ENT05`)?.fields
  assert.deepEqual(ent05?.get('RowKey'), { type: 'Text', indexed: true, unique: true })
  assert.deepEqual(ent05?.get('Month'), { type: 'Text', indexed: true, unique: false })
  assert.deepEqual(ent05?.get('DailyCredits'), { type: 'Note', indexed: false, unique: false })
  assert.deepEqual(fake.lists.get(`${SITE}|FinOps_Inputs_ENT05`)?.fields.get('Month'), { type: 'Text', indexed: true, unique: true })

  assert.ok(s.lists.every((l) => l.created && l.columns === l.expectedColumns && l.warnings.length === 0))
  // 법인 표의 키는 SharePoint 기본 Title 열 (Setup 이 인덱스 · 고유 제약을 걸지 않는다)
  assert.ok(s.lists.filter((l) => l.title !== ENTITIES_LIST_TITLE).every((l) => l.keyUnique && l.keyIndexed && l.items === 0))
  assert.deepEqual(
    [...new Set(s.lists.map((l) => l.keyColumn))],
    ['RowKey', 'Month', 'Title'],
  )

  assert.equal(fake.postedItems(), 0, 'Setup never writes rows to the data or input lists')
  assert.ok(
    fake.log.every((c) => c.method !== 'DELETE' && c.headers?.['X-HTTP-Method'] !== 'DELETE' && !/delete|recycle|roleassignment|breakroleinheritance/i.test(c.uri)),
    'Setup never deletes or changes permissions',
  )
  assert.ok(fake.log.filter((c) => c.uri.includes('/items')).every((c) => c.uri.includes(`getbytitle('${ENTITIES_LIST_TITLE}')`)), 'only the entity table is read or written item by item')
  assert.deepEqual(s.owners, [])
  const perm = events.find((e) => e.id === 'permissions')
  assert.equal(perm?.status, 'skipped')
  assert.match(perm?.detail ?? '', /Stop inheriting permissions/)
  assert.match(perm?.detail ?? '', /Read on FinOps_XX.*Edit on FinOps_Inputs_XX/)
})

test('setup: running again creates nothing (idempotent) and a check-only run only reads', async () => {
  const fake = fakeSharePoint({ sites: [SITE], users: ['ana@contoso.com'] })
  const first = await run(fake.api, { extraOwners: ['ana@contoso.com'] })
  assert.equal(first.ok, true, first.problems.join('; '))
  assert.equal(first.siteCreated, false)

  const mark = fake.log.length
  const again = await run(fake.api, { extraOwners: ['ana@contoso.com'] })
  assert.equal(again.ok, true)
  assert.equal(again.siteCreated, false)
  assert.ok(again.lists.every((l) => l.exists && !l.created && l.columns === l.expectedColumns))
  assert.deepEqual(writes(fake.log, mark), [])
  assert.deepEqual(again.owners, [{ email: 'ana@contoso.com', ok: true, added: false, detail: 'Already a site owner.' }])

  const mark2 = fake.log.length
  const check = await run(fake.api, { checkOnly: true, extraOwners: ['ana@contoso.com'] })
  assert.equal(check.ok, true)
  assert.deepEqual(writes(fake.log, mark2), [])
})

test('setup: existing lists and columns are left as they are — only missing ones are added, differences are reported', async () => {
  const fake = fakeSharePoint({ sites: [SITE] })
  await run(fake.api)
  const ent05 = fake.lists.get(`${SITE}|FinOps_ENT05`)
  assert.ok(ent05)
  ent05.fields.delete('PaygCost')
  ent05.fields.set('DailyCredits', { type: 'Text', indexed: false, unique: false })
  ent05.fields.set('Month', { type: 'Text', indexed: false, unique: false })
  fake.lists.delete(`${SITE}|FinOps_Inputs_ENT18`)

  const mark = fake.log.length
  const events: SetupEvent[] = []
  const s = await run(fake.api, {}, events)
  assert.equal(s.ok, true, s.problems.join('; '))
  const w = writes(fake.log, mark)
  assert.deepEqual(
    w.filter((c) => c.uri === '_api/web/lists').map((c) => (c.body as { Title: string }).Title),
    ['FinOps_Inputs_ENT18'],
  )
  assert.equal(w.filter((c) => c.uri.endsWith('/fields/createfieldasxml')).length, INPUT_COLUMNS.length + 1)
  assert.ok(ent05.fields.has('PaygCost'))
  assert.equal(ent05.fields.get('DailyCredits')?.type, 'Text', 'an existing column is never changed')

  const report = s.lists.find((l) => l.title === 'FinOps_ENT05')
  assert.deepEqual(report?.warnings, ['Month is not indexed', 'DailyCredits is Text (expected Note)'])
  assert.equal(events.filter((e) => e.id === 'list:FinOps_ENT05').at(-1)?.status, 'warn')
  assert.equal(s.lists.find((l) => l.title === 'FinOps_Inputs_ENT18')?.created, true)
})

test('setup: falls back to verbose JSON when nometadata bodies are rejected', async () => {
  const fake = fakeSharePoint({ sites: [SITE], verboseOnly: true, users: ['ana@contoso.com'] })
  const s = await run(fake.api, { extraOwners: ['ana@contoso.com'] })
  assert.equal(s.ok, true, s.problems.join('; '))
  assert.equal(fake.lists.size, listCountFor(COUNTRY_CODES.length))
  assert.ok(fake.log.some((c) => c.verbose))
  assert.equal(s.owners[0]?.added, true)
  const ownerPost = fake.log.find((c) => c.method === 'POST' && c.uri === '_api/web/AssociatedOwnerGroup/users' && c.verbose)
  assert.deepEqual(ownerPost?.body, { __metadata: { type: 'SP.User' }, LoginName: claim('ana@contoso.com') })
})

test('setup: the connector\'s random 404s on lists that exist are retried — setup still finishes with every column', async () => {
  const fake = fakeSharePoint()
  let n = 0
  let flaked = 0
  const flaky: SpApi = {
    ...fake.api,
    async http(dataset, req) {
      n++
      if (n % 7 !== 0) return fake.api.http(dataset, req)
      flaked++
      // 홀수 번째: 아무 일 없이 404 / 짝수 번째: 실제로는 처리됐는데 404 (열을 그대로 다시 보내면 `이름0` 이 하나 더 생긴다)
      if (flaked % 2 === 0) await fake.api.http(dataset, req)
      return { ok: false, status: 404, message: '404 FILE NOT FOUND' }
    },
  }
  const waits: number[] = []
  const s = await runSetup(flaky, { siteUrl: SITE, delay: async (ms) => void waits.push(ms), entities: FIXTURE_ENTITIES }, () => {})
  assert.equal(s.ok, true, s.problems.join('; '))
  assert.ok(flaked > 50, `only ${flaked} flaky calls`)
  assert.ok(waits.length >= flaked)
  assert.equal(fake.lists.size, listCountFor(COUNTRY_CODES.length))
  for (const spec of SETUP_LISTS) {
    const list = fake.lists.get(`${SITE}|${spec.title}`)
    for (const c of spec.columns) assert.ok(list?.fields.has(c.name), `${spec.title} is missing ${c.name}`)
    assert.deepEqual(duplicateColumnsOf(spec.columns, list?.fields.keys() ?? []), [], `${spec.title} got a numbered copy of a column`)
  }
  assert.ok(s.lists.every((l) => l.columns === l.expectedColumns && l.duplicateColumns.length === 0))
  assert.ok(s.lists.filter((l) => l.title !== ENTITIES_LIST_TITLE).every((l) => l.keyUnique && l.keyIndexed))
})

test('setup: a column that keeps failing does not stop the other columns; it is reported as missing and the next run adds it', async () => {
  const fake = fakeSharePoint({ sites: [SITE] })
  let broken = true
  const api: SpApi = {
    ...fake.api,
    async http(dataset, req) {
      const xml = String((req.body as { parameters?: { SchemaXml?: string } } | undefined)?.parameters?.SchemaXml ?? '')
      if (broken && req.uri.includes("getbytitle('FinOps_ENT05')/fields/createfieldasxml") && xml.includes('Name="UnitPrice"'))
        return { ok: false, status: 404, message: '404 FILE NOT FOUND' }
      return fake.api.http(dataset, req)
    },
  }
  const events: SetupEvent[] = []
  const s = await run(api, {}, events)
  assert.equal(s.ok, false)
  const ent05 = s.lists.find((l) => l.title === 'FinOps_ENT05')
  assert.deepEqual(ent05?.missingColumns, ['UnitPrice'])
  const fields = fake.lists.get(`${SITE}|FinOps_ENT05`)?.fields
  for (const c of USAGE_COLUMNS) assert.equal(fields?.has(c.name), c.name !== 'UnitPrice', c.name)
  assert.equal(events.filter((e) => e.id === 'list:FinOps_ENT05').at(-1)?.status, 'error')
  assert.match(events.filter((e) => e.id === 'list:FinOps_ENT05').at(-1)?.detail ?? '', /1 column\(s\) missing \(UnitPrice: 404 FILE NOT FOUND\) — run Setup again/)
  assert.ok(s.lists.filter((l) => l.title !== 'FinOps_ENT05').every((l) => l.missingColumns.length === 0))

  broken = false
  const again = await run(api)
  assert.equal(again.ok, true, again.problems.join('; '))
  assert.ok(fake.lists.get(`${SITE}|FinOps_ENT05`)?.fields.has('UnitPrice'))
})

test('setup: when the column list cannot be read, no column is added — a failed read is never taken as "no columns"', async () => {
  const fake = fakeSharePoint({ sites: [SITE] })
  await run(fake.api)
  const ent05 = fake.lists.get(`${SITE}|FinOps_ENT05`)
  assert.ok(ent05)
  ent05.fields.delete('UnitPrice')
  const fieldsRead = (req: HttpReq) => req.method === 'GET' && req.uri.includes("getbytitle('FinOps_ENT05')/fields?")

  // 처음부터 못 읽음
  const mark = fake.log.length
  const events: SetupEvent[] = []
  const s = await run({ ...fake.api, http: async (dataset, req) => (fieldsRead(req) ? { ok: false, status: 500, message: 'Internal Server Error' } : fake.api.http(dataset, req)) }, {}, events)
  assert.equal(s.ok, false)
  assert.deepEqual(writes(fake.log, mark), [])
  assert.match(s.problems.join('\n'), /List FinOps_ENT05: could not read its columns \(Internal Server Error\) — nothing was created; run Setup again/)
  assert.equal(events.filter((e) => e.id === 'list:FinOps_ENT05').at(-1)?.status, 'error')

  // 첫 읽기는 됐지만 열을 만들기 직전의 확인 읽기가 실패
  let reads = 0
  const mark2 = fake.log.length
  const s2 = await run({ ...fake.api, http: async (dataset, req) => (fieldsRead(req) && reads++ > 0 ? { ok: false, status: 500, message: 'Internal Server Error' } : fake.api.http(dataset, req)) })
  assert.equal(s2.ok, false)
  assert.deepEqual(writes(fake.log, mark2), [])
  assert.ok(!ent05.fields.has('UnitPrice'))
  assert.deepEqual(duplicateColumnsOf(USAGE_COLUMNS, ent05.fields.keys()), [])
})

test('setup: a column the connector added but answered with 404 · 500 is not sent again — no numbered copy', async () => {
  for (const status of [404, 500]) {
    const fake = fakeSharePoint({ sites: [SITE] })
    await run(fake.api)
    const ent05 = fake.lists.get(`${SITE}|FinOps_ENT05`)
    assert.ok(ent05)
    ent05.fields.delete('UnitPrice')
    let lied = 0
    const api: SpApi = {
      ...fake.api,
      async http(dataset, req) {
        const res = await fake.api.http(dataset, req)
        if (req.uri.endsWith('/fields/createfieldasxml') && lied++ === 0) return { ok: false, status, message: `${status} from the connector` }
        return res
      },
    }
    const mark = fake.log.length
    const s = await run(api)
    assert.equal(s.ok, true, `${status}: ${s.problems.join('; ')}`)
    assert.equal(writes(fake.log, mark).filter((c) => c.uri.endsWith('/fields/createfieldasxml')).length, 1, `${status}: the column is sent once`)
    assert.ok(ent05.fields.has('UnitPrice'))
    assert.deepEqual(duplicateColumnsOf(USAGE_COLUMNS, ent05.fields.keys()), [])
  }
})

test('setup: a numbered copy of a column (Month0) is an error in run and check-only, and is never deleted', async () => {
  const fake = fakeSharePoint({ sites: [SITE] })
  await run(fake.api)
  const ent08 = fake.lists.get(`${SITE}|FinOps_Inputs_ENT08`)
  assert.ok(ent08)
  ent08.fields.set('Month0', { type: 'Text', indexed: false, unique: false })
  for (const checkOnly of [false, true]) {
    const mark = fake.log.length
    const events: SetupEvent[] = []
    const s = await run(fake.api, { checkOnly }, events)
    assert.equal(s.ok, false)
    assert.deepEqual(s.lists.find((l) => l.title === 'FinOps_Inputs_ENT08')?.duplicateColumns, ['Month0'])
    assert.ok(s.lists.filter((l) => l.title !== 'FinOps_Inputs_ENT08').every((l) => l.duplicateColumns.length === 0))
    const last = events.filter((e) => e.id === 'list:FinOps_Inputs_ENT08').at(-1)
    assert.equal(last?.status, 'error')
    assert.match(last?.detail ?? '', /duplicate column\(s\) Month0 — Setup does not delete columns/)
    assert.match(s.problems.join('\n'), /List FinOps_Inputs_ENT08: duplicate column\(s\) Month0/)
    assert.deepEqual(writes(fake.log, mark), [])
    assert.ok(ent08.fields.has('Month0') && ent08.fields.has('Month'))
  }
})

test('setup: if another run adds the same column at the same moment, the numbered copy is reported and left alone', async () => {
  const fake = fakeSharePoint({ sites: [SITE] })
  await run(fake.api)
  const ent05 = fake.lists.get(`${SITE}|FinOps_ENT05`)
  assert.ok(ent05)
  ent05.fields.delete('UnitPrice')
  let raced = false
  const api: SpApi = {
    ...fake.api,
    async http(dataset, req) {
      if (!raced && req.uri.endsWith('/fields/createfieldasxml')) {
        raced = true
        await fake.api.http(dataset, req) // 다른 곳의 Setup 이 확인과 보내기 사이에 같은 열을 만든다
      }
      return fake.api.http(dataset, req)
    },
  }
  const s = await run(api)
  assert.equal(s.ok, false)
  const report = s.lists.find((l) => l.title === 'FinOps_ENT05')
  assert.deepEqual(report?.duplicateColumns, ['UnitPrice0'])
  assert.deepEqual(report?.missingColumns, [])
  assert.match(s.problems.join('\n'), /List FinOps_ENT05: duplicate column\(s\) UnitPrice0/)
  assert.ok(ent05.fields.has('UnitPrice') && ent05.fields.has('UnitPrice0'))
  assert.ok(fake.log.every((c) => c.method === 'GET' || c.method === 'POST'))
})

test('setup: extra site owners are resolved and added; a failure is a warning, never a failed setup', async () => {
  const fake = fakeSharePoint({ sites: [SITE], users: ['ana@contoso.com', 'ben@contoso.com'], owners: ['ben@contoso.com'] })
  const events: SetupEvent[] = []
  const s = await run(fake.api, { extraOwners: [' Ana@Contoso.com ', 'ben@contoso.com', 'ghost@contoso.com', 'not-an-email', 'ana@contoso.com', ''] }, events)
  assert.equal(s.ok, true, s.problems.join('; '))
  assert.equal(fake.lists.size, listCountFor(COUNTRY_CODES.length))
  assert.deepEqual(
    s.owners.map((o) => [o.email, o.ok, o.added]),
    [
      ['Ana@Contoso.com', true, true],
      ['ben@contoso.com', true, false],
      ['ghost@contoso.com', false, false],
      ['not-an-email', false, false],
    ],
  )
  // 404 는 커넥터 오류일 수도 있어 다시 묻는다 — 없는 사용자는 몇 번 물어도 결과가 같다
  assert.deepEqual(
    [...new Set(fake.log.filter((c) => c.uri === '_api/web/ensureuser').map((c) => JSON.stringify(c.body)))],
    [{ logonName: claim('Ana@Contoso.com') }, { logonName: claim('ghost@contoso.com') }].map((b) => JSON.stringify(b)),
  )
  assert.deepEqual(
    fake.log.filter((c) => c.method === 'POST' && c.uri === '_api/web/AssociatedOwnerGroup/users').map((c) => c.body),
    [{ LoginName: claim('ana@contoso.com') }],
  )
  assert.ok(fake.owners.has(claim('ana@contoso.com')))
  assert.equal(events.filter((e) => e.id === 'owner:ghost@contoso.com').at(-1)?.status, 'warn')
  assert.match(s.owners[2].detail, /could not be found/)
  assert.equal(events.find((e) => e.id === 'owner:not-an-email')?.status, 'warn')

  const checkFake = fakeSharePoint({ sites: [SITE], users: ['ana@contoso.com'] })
  const check = await run(checkFake.api, { checkOnly: true, extraOwners: ['ana@contoso.com'] })
  assert.deepEqual(writes(checkFake.log), [])
  assert.equal(check.owners[0].ok, false)
  assert.match(check.owners[0].detail, /Not a site owner yet/)
})

test('setup: reports a clear problem when the site cannot be created or the check cannot reach it', async () => {
  const denied = await run(fakeSharePoint({ denyCreateSite: true }).api)
  assert.equal(denied.ok, false)
  assert.match(denied.problems.join(' '), /does not exist and could not be created/)

  const check = await run(fakeSharePoint().api, { checkOnly: true })
  assert.equal(check.ok, false)
  assert.match(check.problems.join(' '), /not reachable/)

  const noLists = await run(fakeSharePoint({ sites: [SITE] }).api, { checkOnly: true })
  assert.equal(noLists.ok, false)
  assert.match(noLists.problems.join(' '), /does not exist yet/)

  const fake = fakeSharePoint({ sites: [SITE] })
  await run(fake.api)
  fake.lists.get(`${SITE}|FinOps_ENT02`)?.fields.delete('UnitPrice')
  const partial = await run(fake.api, { checkOnly: true })
  assert.equal(partial.ok, false)
  assert.match(partial.problems.join(' '), /FinOps_ENT02: 1 column\(s\) missing \(UnitPrice\) — run Setup/)
})

test('setup: the entity table drives the lists — options.entities are saved to FinOps_Entities, N × 2 + 3 lists are made, and a legacy FinOps_EMEA is renamed with its rows', async () => {
  try {
    const fake = fakeSharePoint({ sites: [SITE] })
    // 예전 버전이 만든 조직 요약 리스트 (행 1개)
    const legacyRow = { Id: 99, Title: '2026-10|EMEA', RowKey: '2026-10|EMEA' }
    fake.lists.set(`${SITE}|FinOps_EMEA`, { fields: new Map([['Title', { type: 'Text', indexed: false, unique: false }]]), items: [legacyRow], baseTemplate: 100 })

    // 점검만: 예전 이름을 알리고 바꾸지 않는다
    const check = await run(fake.api, { checkOnly: true })
    assert.match(check.problems.join('\n'), /List FinOps_EMEA still has its old name — run Setup to rename it to FinOps_AllOrg/)
    assert.ok(fake.lists.has(`${SITE}|FinOps_EMEA`))

    // 법인 표가 비어 있으면: 예전 이름은 바꾸고 법인 표만 만든 뒤 실패로 알린다
    const empty = await run(fake.api, { entities: undefined })
    assert.equal(empty.ok, false)
    assert.match(empty.problems.join('\n'), /FinOps_Entities has no entities yet/)
    assert.deepEqual(empty.renamed, ['FinOps_EMEA → FinOps_AllOrg', '1 total row(s) …|EMEA → …|ALL'])
    assert.ok(!fake.lists.has(`${SITE}|FinOps_EMEA`))
    assert.ok(fake.lists.has(`${SITE}|${ENTITIES_LIST_TITLE}`))
    assert.ok(!fake.lists.has(`${SITE}|FinOps_AA1`))

    // 예전 리스트 이름과 겹치는 코드는 Setup 에서 쓸 수 없다
    const reserved = await run(fake.api, { entities: [{ code: 'EMEA', domains: ['x.example.com'] }] })
    assert.equal(reserved.ok, false)
    assert.match(reserved.problems.join('\n'), /"EMEA" is reserved/)

    const entities = [
      { code: 'aa1', name: 'Alpha', domains: ['alpha.example.com'], subscriptionIds: ['11111111-1111-4111-8111-111111111111'] },
      { code: 'BB1', domains: ['beta.example.com'] },
    ]
    const s = await run(fake.api, { entities })
    assert.equal(s.ok, true, s.problems.join('; '))
    assert.deepEqual(s.renamed, [])
    assert.deepEqual(COUNTRY_CODES, ['AA1', 'BB1'])
    assert.deepEqual(s.entities.map((e) => e.code), ['AA1', 'BB1'])
    assert.deepEqual(
      fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map(({ Title, EntityName, EmailDomains, SubscriptionIds }) => ({ Title, EntityName, EmailDomains, SubscriptionIds })),
      [
        { Title: 'AA1', EntityName: 'Alpha', EmailDomains: 'alpha.example.com', SubscriptionIds: '11111111-1111-4111-8111-111111111111' },
        { Title: 'BB1', EntityName: '', EmailDomains: 'beta.example.com', SubscriptionIds: '' },
      ],
    )
    assert.equal(s.lists.length, listCountFor(2))
    assert.deepEqual(
      [...fake.lists.keys()].map((k) => k.slice(SITE.length + 1)).sort(),
      ['FinOps_AA1', 'FinOps_AllOrg', 'FinOps_BB1', 'FinOps_Entities', 'FinOps_Inputs_AA1', 'FinOps_Inputs_AllOrg', 'FinOps_Inputs_BB1'],
    )
    // 이름만 바뀌고 열은 그대로 — 빠진 열만 더한다. 예전 합계 행(…|EMEA)은 같은 항목에서 …|ALL 로 고친다
    const org = fake.lists.get(`${SITE}|${ORG_LIST_TITLE}`)
    assert.deepEqual(org?.items.map(({ Id, Title, RowKey }) => ({ Id, Title, RowKey })), [{ Id: 99, Title: '2026-10|ALL', RowKey: '2026-10|ALL' }])
    for (const c of REGION_COLUMNS) assert.ok(org?.fields.has(c.name), c.name)

    // 법인 표를 고치면: 바뀐 행은 고치고, 빠진 법인 행은 지운다 (그 법인의 리스트는 지우지 않는다)
    const again = await run(fake.api, { entities: [{ ...entities[0], name: 'Alpha 2' }] })
    assert.equal(again.ok, true, again.problems.join('; '))
    assert.deepEqual(
      fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map((i) => [i.Title, i.EntityName]),
      [['AA1', 'Alpha 2']],
    )
    assert.equal(again.lists.length, listCountFor(1))
    assert.ok(fake.lists.has(`${SITE}|FinOps_BB1`) && fake.lists.has(`${SITE}|FinOps_Inputs_BB1`))
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

test('setup: changing a saved entity code renames its two lists, keeps rows and order, and rewrites the code inside rows', async () => {
  try {
    const fake = fakeSharePoint({ sites: [SITE] })
    const first = [
      { code: 'OLD1', name: 'Entity 1', domains: ['contoso.com'] },
      { code: 'OLD2', name: 'Entity 2', domains: ['fabrikam.com'] },
    ]
    assert.equal((await run(fake.api, { entities: first })).ok, true)
    // 수집기가 쌓은 것처럼: 데이터 · 입력 · 조직 요약 행
    const billing = JSON.stringify({ v: 1, policies: [{ id: 'p1', name: 'Shared', to: ['OLD1'], usedBy: ['OLD1', 'OLD2'], credits: { OLD1: 5, OLD2: 7 } }] })
    fake.lists.get(`${SITE}|FinOps_OLD1`)?.items.push({ Id: 1, Title: '2026-10|u1|none', RowKey: '2026-10|u1|none' }, { Id: 2, Title: '2026-10|corp', RowKey: '2026-10|corp', PolicyBilling: billing })
    fake.lists.get(`${SITE}|FinOps_OLD2`)?.items.push({ Id: 3, Title: '2026-10|corp', RowKey: '2026-10|corp', PolicyBilling: billing })
    fake.lists.get(`${SITE}|FinOps_Inputs_OLD1`)?.items.push({ Id: 4, Title: '2026-10', Month: '2026-10', MonthlyBudget: 100 })
    fake.lists.get(`${SITE}|${ORG_LIST_TITLE}`)?.items.push(
      { Id: 5, Title: '2026-10|OLD1', RowKey: '2026-10|OLD1', Month: '2026-10', Corp: 'OLD1' },
      { Id: 6, Title: '2026-10|OLD2', RowKey: '2026-10|OLD2', Month: '2026-10', Corp: 'OLD2' },
      { Id: 7, Title: '2026-10|ALL', RowKey: '2026-10|ALL', Month: '2026-10', Corp: 'ALL' },
    )
    const entityIds = fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map((i) => i.Id)
    const next = [
      { ...first[0], code: 'ENT1' },
      { ...first[1], code: 'ENT2' },
    ]
    const renames = [
      { from: 'OLD1', to: 'ENT1' },
      { from: 'old2', to: 'ent2' },
    ]

    // 점검만: 알리기만 하고 아무것도 바꾸지 않는다
    const before = fake.log.length
    await run(fake.api, { entities: next, renames, checkOnly: true })
    assert.deepEqual(writes(fake.log, before), [])

    const s = await run(fake.api, { entities: next, renames })
    assert.equal(s.ok, true, s.problems.join('; '))
    const titles = [...fake.lists.keys()].map((k) => k.slice(SITE.length + 1)).sort()
    assert.deepEqual(titles, ['FinOps_ENT1', 'FinOps_ENT2', 'FinOps_AllOrg', 'FinOps_Entities', 'FinOps_Inputs_AllOrg', 'FinOps_Inputs_ENT1', 'FinOps_Inputs_ENT2'].sort())
    // 법인 표: 같은 항목(ID) · 같은 순서에서 코드만 바뀐다
    const table = fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items
    assert.deepEqual(table?.map((i) => i.Id), entityIds)
    assert.deepEqual(table?.map((i) => [i.Title, i.EntityName]), [['ENT1', 'Entity 1'], ['ENT2', 'Entity 2']])
    // 리스트의 행은 그대로, 행 안의 코드는 새 코드로
    assert.equal(fake.lists.get(`${SITE}|FinOps_ENT1`)?.items.length, 2)
    assert.equal(fake.lists.get(`${SITE}|FinOps_Inputs_ENT1`)?.items[0].MonthlyBudget, 100)
    assert.deepEqual(
      fake.lists.get(`${SITE}|${ORG_LIST_TITLE}`)?.items.map((i) => [i.Id, i.RowKey, i.Title, i.Corp]),
      [[5, '2026-10|ENT1', '2026-10|ENT1', 'ENT1'], [6, '2026-10|ENT2', '2026-10|ENT2', 'ENT2'], [7, '2026-10|ALL', '2026-10|ALL', 'ALL']],
    )
    for (const code of ['ENT1', 'ENT2']) {
      const corp = fake.lists.get(`${SITE}|FinOps_${code}`)?.items.find((i) => i.RowKey === '2026-10|corp')
      assert.deepEqual(JSON.parse(String(corp?.PolicyBilling)).policies[0], { id: 'p1', name: 'Shared', to: ['ENT1'], usedBy: ['ENT1', 'ENT2'], credits: { ENT1: 5, ENT2: 7 } })
    }
    assert.deepEqual(COUNTRY_CODES, ['ENT1', 'ENT2'])

    // 다시 실행: 이미 바뀌었으므로 쓰기가 없다 (멱등)
    const again = fake.log.length
    const repeat = await run(fake.api, { entities: next, renames })
    assert.equal(repeat.ok, true, repeat.problems.join('; '))
    assert.deepEqual(writes(fake.log, again), [])
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

test('setup: list renames are sent in the site default language and checked, so getbytitle finds the new title', async () => {
  try {
    const first = [{ code: 'OLD1', name: 'Entity 1', domains: ['contoso.com'] }]
    const next = [{ ...first[0], code: 'ENT1' }]
    const renames = [{ from: 'OLD1', to: 'ENT1' }]

    const fake = fakeSharePoint({ sites: [SITE], language: { lcid: 1033, tag: 'en-US' } })
    assert.equal((await run(fake.api, { entities: first })).ok, true)
    const s = await run(fake.api, { entities: next, renames })
    assert.equal(s.ok, true, s.problems.join('; '))
    assert.ok(fake.lists.has(`${SITE}|FinOps_ENT1`) && fake.lists.has(`${SITE}|FinOps_Inputs_ENT1`))
    const renameCalls = fake.log.filter((c) => c.headers?.['X-HTTP-Method'] === 'MERGE' && !c.uri.includes('/items('))
    assert.ok(renameCalls.length >= 2 && renameCalls.every((c) => c.headers?.['Accept-Language'] === 'en-US'))

    // 언어를 맞춰도 새 이름이 안 잡히면: 성공으로 넘기지 않고 멈춘다 (행 안의 코드도 바꾸지 않는다)
    const stuck = fakeSharePoint({ sites: [SITE], language: { lcid: 1033, tag: 'en-US', ignoreHeader: true } })
    assert.equal((await run(stuck.api, { entities: first })).ok, true)
    const bad = await run(stuck.api, { entities: next, renames })
    assert.equal(bad.ok, false)
    assert.match(bad.problems.join('; '), /did not take effect in the site's default language \(en-US\)/)
    assert.ok(stuck.lists.has(`${SITE}|FinOps_OLD1`))
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

test('setup: an older site (FinOps_EMEA, no entity table) gets new codes in one run — old names and codes renamed, rows kept, unlisted entities left alone', async () => {
  try {
    const fake = fakeSharePoint({ sites: [SITE] })
    assert.equal((await run(fake.api, { entities: [{ code: 'OLD1' }, { code: 'OLD2' }] })).ok, true)
    // 예전 버전 사이트 모양으로 되돌린다: 법인 표 없음, 조직 리스트는 예전 이름
    const move = (from: string, to: string) => {
      const l = fake.lists.get(`${SITE}|${from}`)
      assert.ok(l, from)
      fake.lists.delete(`${SITE}|${from}`)
      fake.lists.set(`${SITE}|${to}`, l)
    }
    fake.lists.delete(`${SITE}|${ENTITIES_LIST_TITLE}`)
    move(ORG_LIST_TITLE, 'FinOps_EMEA')
    move('FinOps_Inputs_AllOrg', 'FinOps_Inputs_EMEA')
    fake.lists.get(`${SITE}|FinOps_EMEA`)?.items.push(
      { Id: 1, Title: '2026-10|OLD1', RowKey: '2026-10|OLD1', Month: '2026-10', Corp: 'OLD1' },
      { Id: 2, Title: '2026-10|OLD2', RowKey: '2026-10|OLD2', Month: '2026-10', Corp: 'OLD2' },
      { Id: 3, Title: '2026-10|EMEA', RowKey: '2026-10|EMEA', Month: '2026-10', Corp: 'EMEA' },
    )
    fake.lists.get(`${SITE}|FinOps_OLD1`)?.items.push({ Id: 4, Title: '2026-10|corp', RowKey: '2026-10|corp', PolicyBilling: JSON.stringify({ v: 1, policies: [{ id: 'p', name: 'P', to: ['OLD1'] }] }) })
    fake.lists.get(`${SITE}|FinOps_Inputs_OLD1`)?.items.push({ Id: 5, Title: '2026-10', Month: '2026-10', MonthlyBudget: 30000 })

    // Setup 화면의 "Load from site" 처럼: 법인 표가 없으니 리스트 이름에서 찾은 코드가 저장된 코드다. OLD2 는 표에서 뺀다
    const s = await run(fake.api, { entities: [{ code: 'ENT01', name: 'Entity 1', domains: ['contoso.com'] }], renames: [{ from: 'OLD1', to: 'ENT01' }] })
    assert.equal(s.ok, true, s.problems.join('; '))
    const titles = [...fake.lists.keys()].map((k) => k.slice(SITE.length + 1)).sort()
    assert.deepEqual(titles, ['FinOps_AllOrg', 'FinOps_ENT01', 'FinOps_Entities', 'FinOps_Inputs_AllOrg', 'FinOps_Inputs_ENT01', 'FinOps_Inputs_OLD2', 'FinOps_OLD2'])
    assert.deepEqual(fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map((i) => [i.Title, i.EntityName]), [['ENT01', 'Entity 1']])
    assert.deepEqual(
      fake.lists.get(`${SITE}|${ORG_LIST_TITLE}`)?.items.map((i) => [i.Id, i.RowKey, i.Corp]),
      [[1, '2026-10|ENT01', 'ENT01'], [2, '2026-10|OLD2', 'OLD2'], [3, '2026-10|ALL', 'ALL']],
    )
    assert.deepEqual(JSON.parse(String(fake.lists.get(`${SITE}|FinOps_ENT01`)?.items.find((i) => i.Id === 4)?.PolicyBilling)).policies[0].to, ['ENT01'])
    assert.equal(fake.lists.get(`${SITE}|FinOps_Inputs_ENT01`)?.items[0].MonthlyBudget, 30000)
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

test('setup: a code change stops before anything else when the new lists already exist or the change is invalid', async () => {
  try {
    const fake = fakeSharePoint({ sites: [SITE] })
    assert.equal((await run(fake.api, { entities: [{ code: 'OLD1' }] })).ok, true)
    fake.lists.set(`${SITE}|FinOps_ENT1`, { fields: new Map(), items: [], baseTemplate: 100 })
    const before = fake.log.length
    const s = await run(fake.api, { entities: [{ code: 'ENT1' }], renames: [{ from: 'OLD1', to: 'ENT1' }] })
    assert.equal(s.ok, false)
    assert.match(s.problems.join('\n'), /both FinOps_OLD1 and FinOps_ENT1 exist/)
    assert.deepEqual(writes(fake.log, before), [])
    assert.deepEqual(fake.lists.get(`${SITE}|${ENTITIES_LIST_TITLE}`)?.items.map((i) => i.Title), ['OLD1'])

    assert.deepEqual(renameProblems([{ from: 'A1', to: 'A1' }], []), [])
    assert.match(renameProblems([{ from: 'OLD1', to: 'ENT1' }], undefined).join(), /needs the entity table/)
    assert.match(renameProblems([{ from: 'OLD1', to: 'ENT9' }], [{ code: 'ENT1' }]).join(), /ENT9 is not in the entity table/)
    assert.match(renameProblems([{ from: 'OLD1', to: 'ENT1' }], [{ code: 'ENT1' }, { code: 'OLD1' }]).join(), /OLD1 is still used/)
    assert.match(renameProblems([{ from: 'OLD1', to: 'ENT1' }, { from: 'OLD2', to: 'ENT1' }], [{ code: 'ENT1' }]).join(), /Two codes are renamed to ENT1/)
  } finally {
    setEntities(FIXTURE_ENTITIES)
  }
})

test('column XML: note = plain multi-line text never indexed; unique implies indexed; required; number decimals; quotes are escaped', () => {
  const rowKey = fieldSchemaXml(col(USAGE_COLUMNS, 'RowKey'))
  for (const attr of ['Type="Text"', 'MaxLength="255"', 'Required="TRUE"', 'Indexed="TRUE"', 'EnforceUniqueValues="TRUE"']) assert.ok(rowKey.includes(attr), attr)

  const month = fieldSchemaXml(col(USAGE_COLUMNS, 'Month'))
  assert.ok(month.includes('MaxLength="7"') && month.includes('Indexed="TRUE"') && month.includes('Required="TRUE"'))
  assert.doesNotMatch(month, /EnforceUniqueValues/)
  const inputMonth = fieldSchemaXml(col(INPUT_COLUMNS, 'Month'))
  assert.ok(inputMonth.includes('Indexed="TRUE"') && inputMonth.includes('EnforceUniqueValues="TRUE"'))

  const daily = fieldSchemaXml(col(USAGE_COLUMNS, 'DailyCredits'))
  assert.ok(daily.includes('Type="Note" NumLines="6" RichText="FALSE" RichTextMode="Compatible" UnlimitedLengthInDocumentLibrary="FALSE"'), daily)
  assert.doesNotMatch(daily, /Indexed|EnforceUniqueValues|MaxLength|Required/)
  assert.doesNotMatch(fieldSchemaXml({ name: 'N', prop: 'n', type: 'note', indexed: true, unique: true, description: '' }), /Indexed|EnforceUniqueValues/)
  const uniqueOnly = fieldSchemaXml({ name: 'K', prop: 'k', type: 'text', unique: true, description: '' })
  assert.ok(uniqueOnly.includes('Indexed="TRUE"') && uniqueOnly.includes('EnforceUniqueValues="TRUE"'))
  assert.doesNotMatch(fieldSchemaXml(col(USAGE_COLUMNS, 'UserName')), /Required|Indexed/)

  assert.match(fieldSchemaXml(col(USAGE_COLUMNS, 'PaygCost')), /Type="Number" Decimals="2"/)
  assert.match(fieldSchemaXml(col(USAGE_COLUMNS, 'MemberCount')), /Decimals="0"/)
  assert.match(fieldSchemaXml(col(INPUT_COLUMNS, 'DiscountRate')), /Decimals="4"/)
  assert.doesNotMatch(fieldSchemaXml(col(USAGE_COLUMNS, 'UnitPrice')), /Decimals=/) // 6자리 → SharePoint 자동 (0~5 만 지정 가능)
  assert.ok(fieldSchemaXml({ name: 'X', prop: 'x', type: 'text', description: `a "quoted" <tag> & 'it'` }).includes('Description="a &quot;quoted&quot; &lt;tag&gt; &amp; '))
})

test('setup: every column description sent to SharePoint is English and fits SharePoint (≤ 250 characters)', async () => {
  const fake = fakeSharePoint()
  await run(fake.api)
  const xmls = fake.log.filter((c) => c.uri.endsWith('/fields/createfieldasxml')).map((c) => String((c.body as { parameters: { SchemaXml: string } }).parameters.SchemaXml))
  const n = COUNTRY_CODES.length
  assert.equal(xmls.length, n * USAGE_COLUMNS.length + n * INPUT_COLUMNS.length + REGION_COLUMNS.length + REGION_INPUT_COLUMNS.length + ENTITY_COLUMNS.length)
  for (const xml of xmls) {
    const description = xml.match(/ Description="([^"]*)"/)?.[1] ?? ''
    assert.ok(description.length > 0, `no description: ${xml}`)
    assert.doesNotMatch(description, /[\uAC00-\uD7A3]/, `Korean description: ${xml}`)
  }
  for (const spec of SETUP_LISTS) for (const c of spec.columns) assert.ok(columnDescription(spec.kind, c).length <= 250, `${spec.kind}.${c.name} is longer than 250 characters`)
  assert.match(xmls.find((x) => x.includes(' Name="DiscountRate"')) ?? '', /Description="Pay-as-you-go contract discount/)
})

test('discoverSites reads both nometadata and verbose search results', async () => {
  const cells = (title: string, path: string) => [
    { Key: 'Title', Value: title },
    { Key: 'Path', Value: path },
  ]
  const lite: SpApi = {
    http: async () => ({ ok: true, data: { PrimaryQueryResult: { RelevantResults: { Table: { Rows: [{ Cells: cells('A', 'https://t.sharepoint.com/sites/a') }] } } } } }),
    postItem: async () => ({ ok: true }),
    currentUser: async () => undefined,
  }
  const verbose: SpApi = {
    ...lite,
    http: async () => ({ ok: true, data: { d: { query: { PrimaryQueryResult: { RelevantResults: { Table: { Rows: { results: [{ Cells: { results: cells('B', 'https://t.sharepoint.com/sites/b') } }] } } } } } } } }),
  }
  assert.deepEqual((await discoverSites(lite, 'https://t.sharepoint.com')).sites, [{ title: 'A', url: 'https://t.sharepoint.com/sites/a' }])
  assert.deepEqual((await discoverSites(verbose, 'https://t.sharepoint.com')).sites, [{ title: 'B', url: 'https://t.sharepoint.com/sites/b' }])
  assert.deepEqual(collection({ d: { results: [{ a: 1 }] } }), [{ a: 1 }])
  assert.deepEqual(collection('{"value":[{"a":2}]}'), [{ a: 2 }])
  assert.deepEqual(collection({ statusCode: 200, headers: {}, body: { value: [{ a: 3 }] } }), [{ a: 3 }])
})

test('connector adapter: HttpRequest gets headers and a JSON string body; errors carry the status', async () => {
  const calls: { dataset: string; parameters: { method: string; uri: string; headers?: Record<string, unknown>; body?: string } }[] = []
  const api = await createConnectorSetupApi({
    HttpRequest: async (dataset, parameters) => {
      calls.push({ dataset, parameters })
      return parameters.uri.includes('missing') ? { success: false, error: new Error('Request failed with status 404: list does not exist') } : { success: true, data: { value: [] } }
    },
    PostItem: async () => ({ success: false, error: { message: 'boom', status: 429 } }),
  })
  const okRes = await api.http(SITE, { method: 'POST', uri: '_api/web/lists', body: { Title: 'x' } })
  assert.equal(okRes.ok, true)
  assert.equal(calls[0].dataset, SITE)
  assert.equal(calls[0].parameters.body, '{"Title":"x"}')
  assert.match(String(calls[0].parameters.headers?.Accept), /nometadata/)
  const verbose = await api.http(SITE, { method: 'GET', uri: '_api/web', verbose: true })
  assert.ok(verbose.ok)
  assert.match(String(calls[1].parameters.headers?.['Content-Type']), /verbose/)
  const miss = await api.http(SITE, { method: 'GET', uri: '_api/web/lists/getbytitle(missing)' })
  assert.equal(miss.ok, false)
  assert.equal(miss.status, 404)
  const post = await api.postItem(SITE, 'FinOps_ENT05', {})
  assert.deepEqual([post.ok, post.status], [false, 429])
})
