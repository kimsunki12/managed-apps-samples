// 앱 안에서 실행하는 SharePoint 초기 설정(Setup): 사이트 확인/생성 → (선택) 사이트 소유자 추가 → 예전 리스트 이름 바꾸기 → 법인 표 FinOps_Entities
// → 리스트 N × 2 + 3 개(법인마다 데이터 · 입력 + 조직 전체 요약 · 조직 입력 · 법인 표) → 열·인덱스. 사용량 행은 넣지 않는다(수집기가 적재).
// 로그인한 사용자(앱 소유자)의 SharePoint 커넥터 연결(SSO)로 SharePoint REST 를 호출하므로 Graph 관리자 동의가 필요 없다.
// 모든 단계는 멱등이다 — 중간에 끊겨도 다시 실행하면 이어서 진행한다. 있는 리스트 · 열은 건드리지 않고 지우지도 않는다. 설계서: docs/sharepoint-list-schema.md §9
import { COUNTRY_CODES, ENTITY_CODE_PATTERN, configuredEntities, onEntitiesChanged, setEntities, validateEntities, type EntityConfig } from '../../config/countries.ts'
import { renameCodesInPolicyBilling } from '../policyBilling.ts'
import {
  ENTITIES_LIST_TITLE,
  ENTITY_COLUMNS,
  ORG_INPUTS_LIST_TITLE,
  ORG_LIST_TITLE,
  ORG_TOTAL,
  INPUT_COLUMNS,
  REGION_COLUMNS,
  REGION_INPUT_COLUMNS,
  USAGE_COLUMNS,
  dataListTitle,
  entitiesFromItems,
  entityToFields,
  inputsListTitle,
  listCountFor,
  type ColumnDef,
} from '../schema.ts'
import { columnDescription } from './columnDescriptions.ts'

// ── 이전 버전 올리기 (앱의 Setup 만 쓴다 — 수집기 · Office Script 에는 들어가지 않는다) ──────────
/** 이전 버전의 조직 리스트 이름 → 새 이름. Setup 이 이름만 바꾼다 (데이터는 그대로) */
export const LEGACY_LIST_TITLES: Readonly<Record<string, string>> = { FinOps_EMEA: ORG_LIST_TITLE, FinOps_Inputs_EMEA: ORG_INPUTS_LIST_TITLE }
/** 이전 버전의 합계 행 Corp 값. Setup 이 `YYYY-MM|EMEA` 행을 `YYYY-MM|ALL` 로 한 번 고친다 */
export const LEGACY_ORG_TOTAL = 'EMEA'
/** 이전 리스트 이름과 겹치므로 Setup 에서 법인 코드로 쓸 수 없다 */
export const LEGACY_ENTITY_CODES: readonly string[] = [LEGACY_ORG_TOTAL]

// ── SharePoint 호출 추상화 (앱: 커넥터 / 테스트: 가짜) ─────────────────────────
export interface ApiResult {
  ok: boolean
  status?: number
  data?: unknown
  message?: string
}

export interface HttpReq {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  /** 사이트 기준 상대 경로 — 예: `_api/web/lists/getbytitle('X')` */
  uri: string
  body?: unknown
  /** 구조 변경(리스트·열 생성)은 기본 JSON(nometadata)을 먼저, 실패하면 verbose 로 다시 시도한다 */
  verbose?: boolean
  /** 추가 요청 헤더 (예: 항목 고치기 · 지우기의 `IF-MATCH` · `X-HTTP-Method`) */
  headers?: Record<string, string>
}

export interface SpApi {
  http(dataset: string, req: HttpReq): Promise<ApiResult>
  /** 커넥터의 "항목 만들기" 동작 */
  postItem(dataset: string, table: string, item: Record<string, unknown>): Promise<ApiResult>
  /** SDK 의 로그인 사용자 (Entra objectId) */
  currentUser(): Promise<{ objectId: string; fullName: string } | undefined>
}

export type StepStatus = 'running' | 'ok' | 'warn' | 'error' | 'skipped'

export interface SetupEvent {
  id: string
  label: string
  status: StepStatus
  detail?: string
  progress?: { done: number; total: number }
}

export interface SetupOptions {
  siteUrl: string
  /** 사이트를 만들 때 SPSiteManager 를 호출할 기준 주소 (기본: 사이트 URL 의 origin) */
  anchorUrl?: string
  siteTitle?: string
  /** true 면 읽기만 한다 (점검) */
  checkOnly?: boolean
  concurrency?: number
  delay?: (ms: number) => Promise<void>
  /** 사이트 소유자 그룹에 더할 로그인 메일 (선택). 실패해도 Setup 은 계속한다 */
  extraOwners?: string[]
  /**
   * 법인 표 (Setup 화면에서 입력한 전체 목록). 주면 FinOps_Entities 를 이 목록과 같게 맞춘다 (더하기 · 고치기 · 빠진 법인 행 지우기 — 그 법인의 리스트는 지우지 않는다).
   * 없으면 사이트의 FinOps_Entities 를 그대로 읽어 쓴다.
   */
  entities?: readonly EntityConfig[]
  /**
   * 법인 코드 바꾸기 (entities 와 함께만). from 의 리스트 2개를 to 이름으로 바꾸고(데이터 · 열 그대로), 조직 요약 행 `YYYY-MM|from` 을 `YYYY-MM|to` 로,
   * 법인 요약 행의 PolicyBilling 안 코드를 to 로 고치고, 법인 표에서는 같은 행(순서 · Entity N 번호 그대로)의 코드만 바꾼다.
   */
  renames?: readonly EntityRename[]
}

/** 법인 코드 바꾸기: 예전 코드 → 새 코드 */
export interface EntityRename {
  from: string
  to: string
}

/** 코드 바꾸기 검사 (대문자로 맞춘 뒤). 문제를 영어 문구로 돌려준다 — 바꿀 것이 같은 코드뿐이면 문제 없음 */
export function renameProblems(renames: readonly EntityRename[], entities: readonly EntityConfig[] | undefined): string[] {
  const out: string[] = []
  const pairs = normalizeRenames(renames)
  if (pairs.length === 0) return out
  if (!entities) return ['A code change needs the entity table — edit the table and run Setup again']
  const codes = new Set(entities.map((e) => e.code.trim().toUpperCase()))
  const seenFrom = new Set<string>()
  const seenTo = new Set<string>()
  for (const { from, to } of pairs) {
    if (!ENTITY_CODE_PATTERN.test(from)) out.push(`"${from}" is not a valid old code`)
    if (!codes.has(to)) out.push(`New code ${to} is not in the entity table`)
    if (codes.has(from)) out.push(`${from} → ${to}: ${from} is still used by another row — each code can be used once`)
    if (seenFrom.has(from)) out.push(`${from} is renamed twice`)
    if (seenTo.has(to)) out.push(`Two codes are renamed to ${to}`)
    seenFrom.add(from)
    seenTo.add(to)
  }
  return out
}

/** 대문자 · 공백 제거, 같은 코드로 바꾸는 쌍은 뺀다 */
export function normalizeRenames(renames: readonly EntityRename[] | undefined): EntityRename[] {
  return (renames ?? []).map((r) => ({ from: r.from.trim().toUpperCase(), to: r.to.trim().toUpperCase() })).filter((r) => r.from && r.to && r.from !== r.to)
}

export interface ListReport {
  title: string
  exists: boolean
  created: boolean
  columns: number
  expectedColumns: number
  missingColumns: string[]
  /** 고유 키 열 (FinOps_<법인> · FinOps_AllOrg: RowKey · 입력: Month · 법인 표: Title) */
  keyColumn: string
  keyUnique: boolean
  keyIndexed: boolean
  /** 이미 있던 열의 형식 · 인덱스가 스키마와 다를 때 (Setup 은 고치지 않고 알리기만 한다) */
  warnings: string[]
  /** 같은 이름의 열이 두 번 만들어져 SharePoint 가 이름 뒤에 숫자를 붙인 열 (예: `Month0`). 실패로 보고만 하고 지우지 않는다 */
  duplicateColumns: string[]
  /** 리스트의 항목 수 (Setup 은 행을 넣지 않으므로 처음에는 0) */
  items?: number
}

export interface OwnerReport {
  email: string
  ok: boolean
  /** 이번 실행에서 소유자 그룹에 더했는지 */
  added: boolean
  detail: string
}

export interface SetupSummary {
  ok: boolean
  siteUrl: string
  siteCreated: boolean
  lists: ListReport[]
  /** extraOwners 결과 (실패는 problems 가 아니라 여기와 경고 단계로만 알린다) */
  owners: OwnerReport[]
  /** Setup 이 사용한 법인 표 (FinOps_Entities) */
  entities: EntityConfig[]
  /** 예전 이름에서 바꾼 리스트 (예: `FinOps_EMEA → FinOps_AllOrg`) */
  renamed: string[]
  problems: string[]
}

/** 법인별 권한 안내 — Setup 은 권한을 바꾸지 않는다 (테넌트의 담당자 · 그룹을 모르므로). */
export const PERMISSION_GUIDE: readonly string[] = [
  'Setup does not change permissions: every list inherits the site permissions (site owners can read and edit everything).',
  `Everyone who uses the app needs Read on ${ENTITIES_LIST_TITLE} (the entity table). Only site owners should edit it.`,
  'To limit an entity (code XX) to its own data: open FinOps_XX and FinOps_Inputs_XX → List settings → Permissions for this list → Stop inheriting permissions.',
  "Then give that entity's managers Read on FinOps_XX (collected data stays read-only) and Edit on FinOps_Inputs_XX (budget, pay-as-you-go discount, P3 plan, show user names). Remove other site groups from both lists if they must not see them.",
  `The account that runs the collector needs Edit on every FinOps_<code> list and on ${ORG_LIST_TITLE}, and Read on ${ENTITIES_LIST_TITLE}. Each person sees exactly the lists they can read — there is no separate viewer list to maintain.`,
  `The organization lists are for the central team only: give them Read on ${ORG_LIST_TITLE} and Edit on ${ORG_INPUTS_LIST_TITLE}, and remove the entity groups from both. The app shows the all-entity views to whoever can read ${ORG_LIST_TITLE}.`,
  'The central team also needs Edit on every FinOps_Inputs_<code> list to set the EUR exchange rate by hand: the rate is saved to each entity list they can edit, and an entity whose list they cannot edit keeps the Azure billing rate (or USD).',
]

// ── 유틸 ────────────────────────────────────────────────────────────────────
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const q = (s: string) => s.replace(/'/g, "''")
const listUri = (title: string) => `_api/web/lists/getbytitle('${q(title)}')`
const ZERO_GUID = '00000000-0000-0000-0000-000000000000'

function parse(data: unknown): unknown {
  let v = data
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return v
    }
  }
  // 일부 호스트는 응답을 { statusCode, headers, body } 로 감싸서 준다
  if (v && typeof v === 'object' && 'body' in v && ('statusCode' in v || 'headers' in v)) return parse((v as { body: unknown }).body)
  return v
}

/** verbose(`d`) · nometadata 응답을 같은 모양으로 푼다. */
export function unwrap(data: unknown): unknown {
  const v = parse(data)
  return v && typeof v === 'object' && 'd' in (v as object) ? (v as { d: unknown }).d : v
}

export function collection(data: unknown): Record<string, unknown>[] {
  const v = unwrap(data)
  if (Array.isArray(v)) return v as Record<string, unknown>[]
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (Array.isArray(o.value)) return o.value as Record<string, unknown>[]
    if (Array.isArray(o.results)) return o.results as Record<string, unknown>[]
  }
  return []
}

function entity(data: unknown): Record<string, unknown> {
  const v = unwrap(data)
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** 응답 어디에 있든 속성 하나를 찾는다 (SPSiteManager 응답은 `d.Create` 아래에 올 수 있다). */
function findProp(data: unknown, name: string, depth = 0): unknown {
  const v = parse(data)
  if (!v || typeof v !== 'object' || depth > 4) return undefined
  const o = v as Record<string, unknown>
  if (name in o) return o[name]
  for (const child of Object.values(o)) {
    const hit = findProp(child, name, depth + 1)
    if (hit !== undefined) return hit
  }
  return undefined
}

export function isMissing(r: ApiResult): boolean {
  return !r.ok && (r.status === 404 || /does not exist|not found|cannot find|404/i.test(r.message ?? ''))
}

function isTransient(r: ApiResult): boolean {
  return !r.ok && (r.status === 429 || (r.status !== undefined && r.status >= 500) || /throttl|too many|timeout|temporar|429|50[0-9]|0x8107140F/i.test(r.message ?? ''))
}

const GET_RETRY_MS = [1000, 2000, 3000]
const WRITE_RETRY_MS = [2000, 4000, 8000, 15000, 30000]

/**
 * 커넥터는 멀쩡한 사이트 · 리스트에도 가끔 404 를 돌려준다 (새로 만든 사이트에서 실측: 몇 초씩 몰려서 온다).
 * 404 · 일시 오류는 잠깐 쉬고 다시 묻는다 — 정말 없는 것은 계속 404 라 결과는 같고 늦어질 뿐이다.
 * 읽기(GET)는 정말 없을 때도 404 라 짧게, 구조 변경(POST)은 대상이 있다는 걸 확인한 뒤라 길게(최대 약 1분) 기다린다.
 * 커넥터는 실제로 처리한 POST 에도 404 · 500 을 돌려줄 때가 있다. 리스트 만들기는 다시 보내도 "already exists" 로 거절되어 안전하지만,
 * 열 만들기(createfieldasxml)는 안전하지 않다: 같은 이름의 열이 있어도 오류 없이 `이름0` 열을 하나 더 만든다.
 * 그래서 runSetup 은 열 만들기를 이 재시도로 보내지 않고, 보낼 때마다 그 열이 이미 있는지 먼저 확인한다 (`createField`).
 */
export function withRetry(api: SpApi, wait: (ms: number) => Promise<void>): SpApi {
  return {
    async http(dataset, req) {
      const schedule = req.method === 'GET' || req.uri.endsWith('/ensureuser') ? GET_RETRY_MS : WRITE_RETRY_MS
      let res = await api.http(dataset, req)
      for (let i = 0; i < schedule.length && !res.ok && (isMissing(res) || isTransient(res)); i++) {
        await wait(schedule[i])
        res = await api.http(dataset, req)
      }
      return res
    },
    postItem: (dataset, table, item) => api.postItem(dataset, table, item),
    currentUser: () => api.currentUser(),
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** 열 정의 → SharePoint 열 스키마 XML (`fields/createfieldasxml`). 인덱스 · 고유 제약도 XML 로 함께 만든다. `description` = SharePoint 에 보이는 열 설명 */
export function fieldSchemaXml(def: ColumnDef, description: string = def.description): string {
  const a: string[] = [`Name="${def.name}"`, `StaticName="${def.name}"`, `DisplayName="${def.name}"`]
  switch (def.type) {
    case 'text':
      a.push('Type="Text"', `MaxLength="${def.maxLength ?? 255}"`)
      break
    case 'note':
      // 여러 줄 일반 텍스트 (서식 없음)
      a.push('Type="Note"', 'NumLines="6"', 'RichText="FALSE"', 'RichTextMode="Compatible"', 'UnlimitedLengthInDocumentLibrary="FALSE"')
      break
    case 'number':
      a.push('Type="Number"')
      if (def.decimals !== undefined && def.decimals <= 5) a.push(`Decimals="${def.decimals}"`)
      break
    case 'boolean':
      a.push('Type="Boolean"')
      break
    case 'datetime':
      a.push('Type="DateTime"', 'Format="DateTime"')
      break
  }
  if (def.required) a.push('Required="TRUE"')
  // 여러 줄 텍스트는 인덱스 · 고유 제약을 걸 수 없다. 고유 제약은 인덱스가 있어야 한다
  if (def.type !== 'note' && (def.indexed || def.unique)) a.push('Indexed="TRUE"')
  if (def.type !== 'note' && def.unique) a.push('EnforceUniqueValues="TRUE"')
  a.push(`Description="${esc(description.slice(0, 250))}"`)
  return def.type === 'boolean' ? `<Field ${a.join(' ')}><Default>0</Default></Field>` : `<Field ${a.join(' ')}/>`
}

const SP_TYPE: Record<ColumnDef['type'], string> = { text: 'Text', note: 'Note', number: 'Number', boolean: 'Boolean', datetime: 'DateTime' }

/** 구조 변경 응답이 본문 형식(nometadata/verbose) 때문에 거절된 것 같을 때 — 다른 형식으로 한 번 더 보내 본다 */
const isFormatProblem = (r: ApiResult) => !r.ok && (r.status === undefined || r.status === 400 || r.status === 415 || r.status === 500) && !/already exists|duplicate/i.test(r.message ?? '')

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 스키마 열 이름 뒤에 숫자만 붙은 열 (`Month` → `Month0`, `Month1` …) — SharePoint 가 같은 이름의 열을 또 만들 때 붙이는 이름 */
export function duplicateColumnsOf(columns: readonly ColumnDef[], internalNames: Iterable<string>): string[] {
  const own = new Set(columns.map((c) => c.name))
  const pattern = new RegExp(`^(?:${columns.map((c) => escRe(c.name)).join('|')})\\d+$`)
  return [...new Set(internalNames)].filter((n) => !own.has(n) && pattern.test(n)).sort()
}

async function pool<T>(items: T[], size: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++
      await work(items[i], i)
    }
  })
  await Promise.all(runners)
}

// ── 접근 가능한 사이트 찾기 ──────────────────────────────────────────────────
export interface FoundSite {
  title: string
  url: string
}

/** SharePoint 검색(REST)으로 로그인 사용자가 볼 수 있는 사이트 컬렉션을 나열한다. */
export async function discoverSites(api: SpApi, anchorUrl: string): Promise<{ sites: FoundSite[]; error?: string }> {
  const res = await api.http(anchorUrl.replace(/\/+$/, ''), {
    method: 'GET',
    uri: "_api/search/query?querytext='contentclass:STS_Site'&selectproperties='Title,Path'&rowlimit=50&trimduplicates=false",
  })
  if (!res.ok) return { sites: [], error: res.message ?? String(res.status ?? 'error') }
  const root = unwrap(res.data) as { query?: unknown; PrimaryQueryResult?: unknown } | undefined
  const result = (root?.query ?? root) as { PrimaryQueryResult?: { RelevantResults?: { Table?: { Rows?: unknown } } } } | undefined
  const rowsRaw = result?.PrimaryQueryResult?.RelevantResults?.Table?.Rows
  const rows = (Array.isArray(rowsRaw) ? rowsRaw : ((rowsRaw as { results?: unknown[] } | undefined)?.results ?? [])) as { Cells?: unknown }[]
  const sites: FoundSite[] = []
  for (const row of rows) {
    const cellsRaw = row.Cells
    const cells = (Array.isArray(cellsRaw) ? cellsRaw : ((cellsRaw as { results?: unknown[] } | undefined)?.results ?? [])) as { Key?: string; Value?: string }[]
    const get = (key: string) => cells.find((c) => c.Key === key)?.Value ?? ''
    const url = get('Path')
    if (url) sites.push({ title: get('Title') || url, url })
  }
  return { sites }
}

// ── 실행기 ──────────────────────────────────────────────────────────────────
export type ListKind = 'data' | 'inputs' | 'region' | 'region-inputs' | 'entities'

export interface ListSpec {
  title: string
  kind: ListKind
  columns: readonly ColumnDef[]
  /** SharePoint 리스트 설명 */
  description: string
}

/** 법인 표 리스트 (Setup 이 가장 먼저 만든다) */
export const ENTITIES_LIST_SPEC: ListSpec = {
  title: ENTITIES_LIST_TITLE,
  kind: 'entities',
  columns: ENTITY_COLUMNS,
  description: 'FinOps — entity table: one row per entity (Title = entity code). Read by the app and the collector. Edited by site owners in the app Setup tab.',
}

/** 지금 법인 표로 만들 리스트 N × 2 + 3 개 — `ALL_LIST_TITLES` 와 같은 순서 (수집 데이터 N → 입력 N → 조직 요약 · 조직 입력 · 법인 표) */
export function setupLists(codes: readonly string[] = COUNTRY_CODES): ListSpec[] {
  return [
    ...codes.map(
      (c): ListSpec => ({
        title: dataListTitle(c),
        kind: 'data',
        columns: USAGE_COLUMNS,
        description: `FinOps — ${c} collected usage (one row per user × month × policy). Written by the collector; read-only for ${c} managers.`,
      }),
    ),
    ...codes.map(
      (c): ListSpec => ({
        title: inputsListTitle(c),
        kind: 'inputs',
        columns: INPUT_COLUMNS,
        description: `FinOps — ${c} inputs (monthly budget, pay-as-you-go discount, P3 plan, show user names, entity name, EUR display rate). One row per effective-from month; edited by ${c} managers.`,
      }),
    ),
    {
      title: ORG_LIST_TITLE,
      kind: 'region',
      columns: REGION_COLUMNS,
      description: 'FinOps — organization summary (one row per month × entity, plus one ALL total row per month). Written by the collector; central team only.',
    },
    {
      title: ORG_INPUTS_LIST_TITLE,
      kind: 'region-inputs',
      columns: REGION_INPUT_COLUMNS,
      description: 'FinOps — organization inputs (organization-wide monthly budget and shared P3 plan). One row per effective-from month; edited by the central team.',
    },
    ENTITIES_LIST_SPEC,
  ]
}

/** 지금 법인 표의 리스트 (setEntities 때마다 다시 채운다) */
export const SETUP_LISTS: ListSpec[] = []
onEntitiesChanged(() => {
  SETUP_LISTS.splice(0, SETUP_LISTS.length, ...setupLists())
})

/** 고유 키 열 (스키마에서 unique 인 열) */
const keyColumnOf = (spec: ListSpec) => spec.columns.find((c) => c.unique)?.name ?? 'Title'

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
/** 로그인 메일 → SharePoint 클레임 로그인 이름 */
const claim = (email: string) => `i:0#.f|membership|${email}`

export async function runSetup(connectorApi: SpApi, options: SetupOptions, emit: (e: SetupEvent) => void): Promise<SetupSummary> {
  const wait = options.delay ?? sleep
  const api = withRetry(connectorApi, wait)
  const site = options.siteUrl.replace(/\/+$/, '')
  const anchor = (options.anchorUrl ?? new URL(site).origin).replace(/\/+$/, '')
  const check = options.checkOnly === true
  const summary: SetupSummary = { ok: false, siteUrl: site, siteCreated: false, lists: [], owners: [], entities: [], renamed: [], problems: [] }
  const problem = (text: string) => {
    if (!summary.problems.includes(text)) summary.problems.push(text)
  }
  if (options.entities) {
    const invalid = validateEntities(options.entities)
    for (const e of options.entities) {
      const code = e.code.trim().toUpperCase()
      if (LEGACY_ENTITY_CODES.includes(code)) invalid.push(`"${code}" is reserved — choose another code`)
    }
    if (invalid.length > 0) {
      emit({ id: 'entities', label: 'Entities', status: 'error', detail: invalid.join(' · ') })
      for (const p of invalid) problem(p)
      return summary
    }
  }
  const renames = normalizeRenames(options.renames)
  {
    const invalid = renameProblems(renames, options.entities)
    if (invalid.length > 0) {
      emit({ id: 'renames', label: 'Code changes', status: 'error', detail: invalid.join(' · ') })
      for (const p of invalid) problem(p)
      return summary
    }
  }
  /** 예전 코드 → 새 코드 */
  const renameTo = new Map(renames.map((r) => [r.from, r.to]))
  /** 새 코드 → 예전 코드 */
  const renameFrom = new Map(renames.map((r) => [r.to, r.from]))

  /** 구조를 바꾸는 호출: nometadata 로 먼저, 메타데이터 형식 때문에 거절된 것 같으면 verbose 로 한 번 더. */
  let verboseMode = false
  async function write(dataset: string, uri: string, body: (verbose: boolean) => unknown): Promise<ApiResult> {
    const res = await api.http(dataset, { method: 'POST', uri, body: body(verboseMode), verbose: verboseMode })
    if (!isFormatProblem(res)) return res
    const retry = await api.http(dataset, { method: 'POST', uri, body: body(!verboseMode), verbose: !verboseMode })
    if (retry.ok) verboseMode = !verboseMode
    return retry.ok ? retry : res
  }

  /** 항목 · 리스트 고치기 (POST + X-HTTP-Method: MERGE). nometadata 로 먼저, 형식 때문에 거절되면 verbose(type 이 있을 때만) */
  async function merge(dataset: string, uri: string, fields: Record<string, unknown>, verboseType?: string, extraHeaders?: Record<string, string>): Promise<ApiResult> {
    const headers = { 'IF-MATCH': '*', 'X-HTTP-Method': 'MERGE', ...extraHeaders }
    const res = await api.http(dataset, { method: 'POST', uri, body: fields, headers })
    if (res.ok || !verboseType || !isFormatProblem(res)) return res
    return api.http(dataset, { method: 'POST', uri, body: { __metadata: { type: verboseType }, ...fields }, verbose: true, headers })
  }

  // A list title is per language: a rename sent in another UI language only changes that language's title,
  // while getbytitle (used by the app and the collector) matches the site's default-language title.
  let siteLanguage: Promise<string | undefined> | undefined
  const siteLanguageTag = () =>
    (siteLanguage ??= (async () => {
      const web = await api.http(site, { method: 'GET', uri: '_api/web?$select=Language' })
      const lcid = web.ok ? Number(entity(web.data).Language) : NaN
      if (!Number.isFinite(lcid)) return undefined
      const langs = await api.http(site, { method: 'GET', uri: '_api/web/RegionalSettings/InstalledLanguages' })
      const items = langs.ok ? collection(entity(langs.data).Items) : []
      const tag = items.find((l) => Number(l.Lcid) === lcid)?.LanguageTag
      return typeof tag === 'string' && tag ? tag : undefined
    })())

  /** Renames a list in the site's default language, then checks that the new title resolves. */
  async function renameList(oldTitle: string, newTitle: string): Promise<ApiResult> {
    const tag = await siteLanguageTag()
    const res = await merge(site, listUri(oldTitle), { Title: newTitle }, 'SP.List', tag ? { 'Accept-Language': tag } : undefined)
    if (!res.ok) return res
    const now = await api.http(site, { method: 'GET', uri: `${listUri(newTitle)}?$select=Id` })
    if (now.ok) return res
    return {
      ok: false,
      status: now.status,
      message: `the new title did not take effect in the site's default language${tag ? ` (${tag})` : ''} — set your SharePoint display language to the site's language, or rename it in List settings`,
    }
  }

  /**
   * FinOps_Entities 행을 options.entities 와 같게 맞추고(점검 모드는 읽기만) 다시 읽은 법인 표를 돌려준다. 읽지 못하면 undefined.
   * 코드(Title)가 같은 행은 고치고, 없는 법인은 더하고, 목록에서 빠진 법인 행은 지운다 (그 법인의 리스트 · 데이터는 그대로 둔다).
   */
  const ENTITY_FIELDS = ['EntityName', 'EmailDomains', 'SubscriptionIds'] as const
  async function syncEntities(): Promise<EntityConfig[] | undefined> {
    const id = 'entities'
    const label = `Entities (${ENTITIES_LIST_TITLE})`
    // $select 를 쓰지 않는다: 없는 열을 고르면 읽기 전체가 실패하고, $select=DisplayName 같은 이름은 항목의 기본 속성으로 읽힌다.
    const itemsUri = `${listUri(ENTITIES_LIST_TITLE)}/items?$orderby=Id&$top=5000`
    const readRows = async () => {
      const res = await api.http(site, { method: 'GET', uri: itemsUri })
      return res.ok ? { ok: true as const, rows: collection(res.data) } : { ok: false as const, message: String(res.message ?? res.status ?? 'unknown error') }
    }
    let read = await readRows()
    if (!read.ok) {
      emit({ id, label, status: 'error', detail: `Could not read the entity table: ${read.message}` })
      problem(`${ENTITIES_LIST_TITLE} could not be read: ${read.message}`)
      return undefined
    }
    if (options.entities && !check) {
      const byCode = new Map(read.rows.map((r) => [String(r.Title ?? '').trim().toUpperCase(), r]))
      const wanted = new Set<string>()
      const failed: string[] = []
      let changed = 0
      for (const e of options.entities) {
        const code = e.code.trim().toUpperCase()
        wanted.add(code)
        const fields = entityToFields({ ...e, code })
        let row = byCode.get(code)
        const from = renameFrom.get(code)
        if (!row && from !== undefined) {
          // 코드 바꾸기: 예전 코드의 행을 그대로 고친다 (지우고 더하면 항목 ID 가 바뀌어 순서 · Entity N 번호가 달라진다)
          row = byCode.get(from)
          if (row) wanted.add(from)
        }
        if (!row) {
          emit({ id, label, status: 'running', detail: `Adding ${code}…` })
          const res = await api.postItem(site, ENTITIES_LIST_TITLE, fields)
          if (res.ok) changed++
          else failed.push(`${code}: ${res.message ?? res.status}`)
          continue
        }
        const cur = row
        const same = String(cur.Title ?? '') === fields.Title && ENTITY_FIELDS.every((k) => String(cur[k] ?? '') === String(fields[k] ?? ''))
        if (same) continue
        const oldCode = String(cur.Title ?? '').trim().toUpperCase()
        emit({ id, label, status: 'running', detail: oldCode !== code ? `Changing code ${oldCode} → ${code}…` : `Updating ${code}…` })
        const res = await merge(site, `${listUri(ENTITIES_LIST_TITLE)}/items(${Number(row.Id ?? row.ID)})`, fields)
        if (res.ok) changed++
        else failed.push(`${code}: ${res.message ?? res.status}`)
      }
      for (const [code, row] of byCode) {
        if (wanted.has(code)) continue
        emit({ id, label, status: 'running', detail: `Removing ${code || '(empty code)'} from the entity table…` })
        const res = await api.http(site, { method: 'POST', uri: `${listUri(ENTITIES_LIST_TITLE)}/items(${Number(row.Id ?? row.ID)})`, headers: { 'IF-MATCH': '*', 'X-HTTP-Method': 'DELETE' } })
        if (res.ok) changed++
        else failed.push(`${code}: ${res.message ?? res.status}`)
      }
      if (failed.length > 0) {
        emit({ id, label, status: 'error', detail: `Could not save ${failed.length} entit${failed.length === 1 ? 'y' : 'ies'}: ${failed.join('; ').slice(0, 300)}` })
        problem(`${ENTITIES_LIST_TITLE}: ${failed.length} row(s) could not be saved — ${failed[0]}`)
      }
      if (changed > 0) read = await readRows()
      if (!read.ok) {
        emit({ id, label, status: 'error', detail: `Saved, but could not read the entity table back: ${read.message}` })
        problem(`${ENTITIES_LIST_TITLE} could not be read back: ${read.message}`)
        return undefined
      }
    }
    const entities = entitiesFromItems(read.rows)
    const invalid = validateEntities(entities)
    const n = entities.length
    emit({
      id,
      label,
      status: n === 0 || invalid.length ? 'warn' : 'ok',
      detail:
        n === 0
          ? 'No entities yet — add them above and run Setup again.'
          : `${n} entit${n === 1 ? 'y' : 'ies'} (${entities.map((e) => e.code).join(', ')}) → ${listCountFor(n)} lists${invalid.length ? ` · ${invalid.join(' · ')}` : ''}`,
    })
    for (const p of invalid) problem(`${ENTITIES_LIST_TITLE}: ${p}`)
    return entities
  }

  // 1) 사이트
  emit({ id: 'site', label: 'SharePoint site', status: 'running', detail: site })
  let web = await api.http(site, { method: 'GET', uri: '_api/web?$select=Title,Url' })
  if (!web.ok) {
    if (check) {
      emit({ id: 'site', label: 'SharePoint site', status: 'error', detail: `Cannot open ${site}: ${web.message ?? web.status ?? 'unknown error'}` })
      problem(`Site ${site} is not reachable with your account.`)
      return summary
    }
    emit({ id: 'site', label: 'SharePoint site', status: 'running', detail: `Cannot open ${site} (${web.message ?? web.status}). Trying to create it…` })
    const created = await write(anchor, '_api/SPSiteManager/create', (verbose) => ({
      request: {
        ...(verbose ? { __metadata: { type: 'Microsoft.SharePoint.Portal.SPSiteCreationRequest' } } : {}),
        Title: options.siteTitle ?? 'FinOps',
        Url: site,
        Lcid: 1033,
        ShareByEmailEnabled: false,
        Description: 'Copilot credit FinOps data (two lists per entity, loaded by the collector)',
        WebTemplate: 'STS#3',
        WebTemplateExtensionId: ZERO_GUID,
        SiteDesignId: ZERO_GUID,
        HubSiteId: ZERO_GUID,
        Classification: '',
      },
    }))
    if (!created.ok) {
      emit({
        id: 'site',
        label: 'SharePoint site',
        status: 'error',
        detail: `Could not create ${site}: ${created.message ?? created.status}. Create a Team or Communication site yourself in SharePoint (as the app owner), then enter its URL here and run Setup again.`,
      })
      problem(`The site ${site} does not exist and could not be created from the app.`)
      return summary
    }
    summary.siteCreated = true
    const siteStatus = findProp(created.data, 'SiteStatus')
    emit({ id: 'site', label: 'SharePoint site', status: 'running', detail: `Site creation requested (status ${String(siteStatus ?? 'unknown')}). Waiting for it to become ready…` })
    for (let i = 0; i < 36; i++) {
      await wait(5000)
      web = await api.http(site, { method: 'GET', uri: '_api/web?$select=Title,Url' })
      if (web.ok) break
    }
    if (!web.ok) {
      emit({ id: 'site', label: 'SharePoint site', status: 'warn', detail: `The site is still being provisioned (${web.message ?? web.status}). Wait a minute and run Setup again.` })
      problem('The site was requested but is not ready yet — run Setup again in a minute.')
      return summary
    }
  }
  const title = (entity(web.data).Title as string | undefined) ?? ''
  emit({ id: 'site', label: 'SharePoint site', status: 'ok', detail: `${site}${title ? ` — “${title}”` : ''}${summary.siteCreated ? ' (created)' : ''}` })

  // 2) (선택) 사이트 소유자 추가: ensureuser → 소유자 그룹. 실패는 경고만 하고 계속한다
  const wanted: string[] = []
  for (const m of (options.extraOwners ?? []).map((s) => s.trim()).filter(Boolean)) {
    if (!wanted.some((w) => w.toLowerCase() === m.toLowerCase())) wanted.push(m)
  }
  if (wanted.length > 0) {
    const ownersUri = '_api/web/AssociatedOwnerGroup/users'
    const current = await api.http(site, { method: 'GET', uri: `${ownersUri}?$select=LoginName,Email` })
    const have = new Set(
      collection(current.data)
        .flatMap((u) => [String(u.LoginName ?? ''), String(u.Email ?? '')])
        .filter(Boolean)
        .map((s) => s.toLowerCase()),
    )
    for (const email of wanted) {
      const id = `owner:${email.toLowerCase()}`
      const label = `Site owner ${email}`
      const report = (ok: boolean, added: boolean, detail: string) => {
        summary.owners.push({ email, ok, added, detail })
        emit({ id, label, status: ok ? 'ok' : 'warn', detail })
      }
      if (!EMAIL.test(email)) {
        report(false, false, 'Not an email address — skipped.')
        continue
      }
      if (current.ok && (have.has(email.toLowerCase()) || have.has(claim(email).toLowerCase()))) {
        report(true, false, 'Already a site owner.')
        continue
      }
      if (check) {
        report(false, false, current.ok ? 'Not a site owner yet — Run setup adds it.' : `Could not read the site owners group: ${current.message ?? current.status}`)
        continue
      }
      emit({ id, label, status: 'running', detail: 'Adding to the site owners group…' })
      const user = await write(site, '_api/web/ensureuser', () => ({ logonName: claim(email) }))
      if (!user.ok) {
        report(false, false, `Could not find this user in the tenant: ${user.message ?? user.status}`)
        continue
      }
      const loginName = String(entity(user.data).LoginName ?? '') || claim(email)
      const added = await write(site, ownersUri, (verbose) => ({ ...(verbose ? { __metadata: { type: 'SP.User' } } : {}), LoginName: loginName }))
      if (added.ok) report(true, true, 'Added to the site owners group.')
      else report(false, false, `Could not add to the site owners group: ${added.message ?? added.status}`)
    }
  }

  // 3) 예전 이름의 조직 리스트 (FinOps_EMEA · FinOps_Inputs_EMEA) → 새 이름. 새 이름 리스트가 아직 없을 때만 바꾼다 (데이터 · 열은 그대로)
  for (const [legacy, current] of Object.entries(LEGACY_LIST_TITLES)) {
    const old = await api.http(site, { method: 'GET', uri: `${listUri(legacy)}?$select=Id` })
    if (!old.ok) continue
    const now = await api.http(site, { method: 'GET', uri: `${listUri(current)}?$select=Id` })
    const id = `rename:${legacy}`
    if (now.ok) {
      emit({ id, label: `List ${legacy}`, status: 'warn', detail: `Both ${legacy} and ${current} exist — the app uses ${current}. Move any rows you need, then delete ${legacy}.` })
      continue
    }
    if (check) {
      emit({ id, label: `List ${legacy}`, status: 'warn', detail: `Old name — Run setup renames it to ${current} (rows are kept).` })
      problem(`List ${legacy} still has its old name — run Setup to rename it to ${current}.`)
      continue
    }
    const res = await renameList(legacy, current)
    if (res.ok) {
      summary.renamed.push(`${legacy} → ${current}`)
      emit({ id, label: `List ${legacy}`, status: 'ok', detail: `Renamed to ${current} (rows are kept).` })
    } else {
      emit({ id, label: `List ${legacy}`, status: 'error', detail: `Could not rename it to ${current}: ${res.message ?? res.status}. Rename it in List settings.` })
      problem(`List ${legacy} could not be renamed to ${current}: ${res.message ?? res.status}`)
    }
  }

  // 3-1) 이번에 이름을 바꾼 조직 리스트의 예전 합계 행 (…|EMEA) → …|ALL. 같은 항목(ID)을 고친다
  if (summary.renamed.includes(`FinOps_EMEA → ${ORG_LIST_TITLE}`)) {
    const rows = await api.http(site, { method: 'GET', uri: `${listUri(ORG_LIST_TITLE)}/items?$orderby=Id&$top=5000` })
    const old = rows.ok ? collection(rows.data).filter((r) => String(r.RowKey ?? '').endsWith(`|${LEGACY_ORG_TOTAL}`)) : []
    const id = `legacy-rows:${ORG_LIST_TITLE}`
    const label = `List ${ORG_LIST_TITLE} (old total rows)`
    if (old.length > 0) {
      const failed: string[] = []
      for (const row of old) {
        const month = String(row.RowKey).slice(0, -(LEGACY_ORG_TOTAL.length + 1))
        const res = await merge(site, `${listUri(ORG_LIST_TITLE)}/items(${Number(row.Id ?? row.ID)})`, { Title: `${month}|${ORG_TOTAL}`, RowKey: `${month}|${ORG_TOTAL}`, ...('Corp' in row ? { Corp: ORG_TOTAL } : {}) })
        if (!res.ok) failed.push(`${month}: ${res.message ?? res.status}`)
      }
      if (failed.length > 0) {
        emit({ id, label, status: 'error', detail: `Could not update ${failed.length} of ${old.length} old total row(s): ${failed.join('; ').slice(0, 300)}` })
        problem(`List ${ORG_LIST_TITLE}: ${failed.length} old total row(s) could not be updated (${failed[0]}) — in the list, change their RowKey and Title from …|${LEGACY_ORG_TOTAL} to …|${ORG_TOTAL} and Corp to ${ORG_TOTAL}`)
      } else {
        summary.renamed.push(`${old.length} total row(s) …|${LEGACY_ORG_TOTAL} → …|${ORG_TOTAL}`)
        emit({ id, label, status: 'ok', detail: `${old.length} total row(s) now use the key …|${ORG_TOTAL}.` })
      }
    }
  }

  // 3-2) 법인 코드 바꾸기: FinOps_<from> · FinOps_Inputs_<from> → <to> (데이터 · 열 그대로). 먼저 모두 확인하고, 문제가 하나라도 있으면
  // 아무것도 바꾸지 않고 멈춘다 — 법인 표를 바꾸거나 빈 FinOps_<to> 를 새로 만들지 않도록. 다시 실행하면 남은 것만 이어서 바꾼다
  let renameFailed = false
  const toRename: { oldTitle: string; newTitle: string }[] = []
  for (const { from, to } of renames) {
    for (const [oldTitle, newTitle] of [
      [dataListTitle(from), dataListTitle(to)],
      [inputsListTitle(from), inputsListTitle(to)],
    ] as const) {
      const id = `rename:${oldTitle}`
      const label = `List ${oldTitle}`
      const old = await api.http(site, { method: 'GET', uri: `${listUri(oldTitle)}?$select=Id,ItemCount` })
      if (!old.ok && !isMissing(old)) {
        emit({ id, label, status: 'error', detail: `Could not check it: ${old.message ?? old.status}` })
        problem(`List ${oldTitle} could not be checked for the code change ${from} → ${to}: ${old.message ?? old.status}`)
        renameFailed = true
        continue
      }
      const now = await api.http(site, { method: 'GET', uri: `${listUri(newTitle)}?$select=Id,ItemCount` })
      if (!old.ok) {
        // 예전 리스트가 없다: 이미 바꿨거나(새 리스트가 있다) 처음부터 없었다 — 바꿀 것이 없다
        if (now.ok) emit({ id, label, status: 'ok', detail: `Already renamed to ${newTitle}.` })
        continue
      }
      if (now.ok) {
        const items = Number(entity(now.data).ItemCount)
        emit({ id, label, status: 'error', detail: `Both ${oldTitle} and ${newTitle} exist${Number.isFinite(items) ? ` (${newTitle}: ${items} items)` : ''} — nothing was renamed.` })
        problem(`Code change ${from} → ${to}: both ${oldTitle} and ${newTitle} exist. Delete ${newTitle} if it is empty (or move its rows), then run Setup again.`)
        renameFailed = true
        continue
      }
      if (!now.ok && !isMissing(now)) {
        emit({ id, label, status: 'error', detail: `Could not check ${newTitle}: ${now.message ?? now.status}` })
        problem(`List ${newTitle} could not be checked for the code change ${from} → ${to}: ${now.message ?? now.status}`)
        renameFailed = true
        continue
      }
      if (check) emit({ id, label, status: 'warn', detail: `Code change — Run setup renames it to ${newTitle} (rows are kept).` })
      else toRename.push({ oldTitle, newTitle })
    }
  }
  if (renameFailed) return summary
  for (const { oldTitle, newTitle } of toRename) {
    const id = `rename:${oldTitle}`
    const label = `List ${oldTitle}`
    const res = await renameList(oldTitle, newTitle)
    if (res.ok) {
      summary.renamed.push(`${oldTitle} → ${newTitle}`)
      emit({ id, label, status: 'ok', detail: `Renamed to ${newTitle} (rows are kept).` })
    } else {
      emit({ id, label, status: 'error', detail: `Could not rename it to ${newTitle}: ${res.message ?? res.status}` })
      problem(`List ${oldTitle} could not be renamed to ${newTitle}: ${res.message ?? res.status} — run Setup again, or rename it in List settings`)
      renameFailed = true
    }
  }
  if (renameFailed) return summary

  // 3-3) 코드 바꾸기: 행 안의 코드. 조직 요약 행 YYYY-MM|from → YYYY-MM|to (Title · RowKey · Corp), 법인 요약 행(YYYY-MM|corp)의 PolicyBilling 안 코드.
  // 같은 항목(ID)을 고친다. 멱등 — 이미 바뀐 행은 건드리지 않는다
  if (renames.length > 0 && !check) {
    const id = 'rename-rows'
    const label = 'Code change (rows)'
    const failed: string[] = []
    let fixed = 0
    const months = new Set<string>()
    const org = await api.http(site, { method: 'GET', uri: `${listUri(ORG_LIST_TITLE)}/items?$orderby=Id&$top=5000` })
    if (!org.ok && !isMissing(org)) {
      failed.push(`${ORG_LIST_TITLE}: ${org.message ?? org.status}`)
    }
    for (const row of org.ok ? collection(org.data) : []) {
      const [month, corp] = String(row.RowKey ?? '').split('|')
      if (!/^\d{4}-\d{2}$/.test(month ?? '')) continue
      months.add(month)
      const to = renameTo.get(String(corp ?? '').toUpperCase())
      if (to === undefined) continue
      emit({ id, label, status: 'running', detail: `${ORG_LIST_TITLE}: ${month}|${corp} → ${month}|${to}…` })
      const res = await merge(site, `${listUri(ORG_LIST_TITLE)}/items(${Number(row.Id ?? row.ID)})`, { Title: `${month}|${to}`, RowKey: `${month}|${to}`, ...('Corp' in row ? { Corp: to } : {}) })
      if (res.ok) fixed++
      else failed.push(`${ORG_LIST_TITLE} ${month}|${corp}: ${res.message ?? res.status}`)
    }
    // 법인 요약 행은 달마다 하나 — 조직 요약에 있는 달만 본다 (RowKey 는 인덱스 열이라 큰 리스트도 읽을 수 있다)
    const codes = (options.entities ?? []).map((e) => e.code.trim().toUpperCase())
    for (const code of codes) {
      for (const month of [...months].sort()) {
        const title = dataListTitle(code)
        const got = await api.http(site, { method: 'GET', uri: `${listUri(title)}/items?$filter=RowKey eq '${month}|corp'&$top=5` })
        if (!got.ok) {
          if (!isMissing(got)) failed.push(`${title} ${month}: ${got.message ?? got.status}`)
          if (isMissing(got)) break
          continue
        }
        for (const row of collection(got.data)) {
          const next = renameCodesInPolicyBilling(row.PolicyBilling, renameTo)
          if (next === undefined) continue
          emit({ id, label, status: 'running', detail: `${title}: ${month} policy billing…` })
          const res = await merge(site, `${listUri(title)}/items(${Number(row.Id ?? row.ID)})`, { PolicyBilling: next })
          if (res.ok) fixed++
          else failed.push(`${title} ${month}: ${res.message ?? res.status}`)
        }
      }
    }
    if (failed.length > 0) {
      emit({ id, label, status: 'error', detail: `Could not update ${failed.length} row(s): ${failed.join('; ').slice(0, 300)}` })
      problem(`Code change: ${failed.length} row(s) could not be updated (${failed[0]}) — run Setup again`)
      return summary
    }
    if (fixed > 0) summary.renamed.push(`${fixed} row(s) now use the new code(s)`)
    emit({ id, label, status: 'ok', detail: fixed > 0 ? `${fixed} row(s) now use the new code(s).` : 'No rows to update.' })
  }

  // 4) 리스트 + 열 (기본: 한 번에 리스트 1개 — 동시에 여러 개를 바꾸면 커넥터 404 가 더 자주 몰려 온다). 있는 리스트 · 열은 그대로 두고 빠진 것만 만든다
  const reports = new Map<string, ListReport>()
  const ensureList = async (spec: ListSpec) => {
    const id = `list:${spec.title}`
    const keyColumn = keyColumnOf(spec)
    const report: ListReport = {
      title: spec.title,
      exists: false,
      created: false,
      columns: 0,
      expectedColumns: spec.columns.length + 1,
      missingColumns: [],
      keyColumn,
      keyUnique: false,
      keyIndexed: false,
      warnings: [],
      duplicateColumns: [],
    }
    reports.set(spec.title, report)
    emit({ id, label: `List ${spec.title}`, status: 'running', detail: 'Checking…' })

    let got = await api.http(site, { method: 'GET', uri: `${listUri(spec.title)}?$select=Id,ItemCount` })
    if (got.ok) report.exists = true
    else if (isMissing(got) && !check) {
      emit({ id, label: `List ${spec.title}`, status: 'running', detail: 'Creating list…' })
      const made = await write(site, '_api/web/lists', (verbose) => ({
        ...(verbose ? { __metadata: { type: 'SP.List' } } : {}),
        Title: spec.title,
        BaseTemplate: 100,
        AllowContentTypes: false,
        ContentTypesEnabled: false,
        Description: spec.description,
      }))
      if (!made.ok && !/already exists|duplicate/i.test(made.message ?? '')) {
        emit({ id, label: `List ${spec.title}`, status: 'error', detail: `Could not create the list: ${made.message ?? made.status}` })
        problem(`List ${spec.title} could not be created: ${made.message ?? made.status}`)
        return
      }
      report.exists = true
      report.created = true
      got = await api.http(site, { method: 'GET', uri: `${listUri(spec.title)}?$select=Id,ItemCount` })
    } else if (!got.ok) {
      emit({ id, label: `List ${spec.title}`, status: check && isMissing(got) ? 'warn' : 'error', detail: check && isMissing(got) ? 'Not created yet.' : `Could not read the list: ${got.message ?? got.status}` })
      if (!(check && isMissing(got))) problem(`List ${spec.title} could not be read: ${got.message ?? got.status}`)
      else problem(`List ${spec.title} does not exist yet.`)
      return
    }
    const count = Number(entity(got.data).ItemCount)
    if (Number.isFinite(count)) report.items = count

    type FieldsRead = { ok: true; fields: Record<string, unknown>[] } | { ok: false; message: string }
    const readFields = async (): Promise<FieldsRead> => {
      const res = await api.http(site, { method: 'GET', uri: `${listUri(spec.title)}/fields?$select=InternalName,TypeAsString,Indexed,EnforceUniqueValues&$top=500` })
      return res.ok ? { ok: true, fields: collection(res.data) } : { ok: false, message: String(res.message ?? res.status ?? 'unknown error') }
    }
    const cannotRead = (message: string, detail: string, problemText: string) => {
      report.warnings.push(`columns could not be read (${message})`)
      emit({ id, label: `List ${spec.title}`, status: 'error', detail })
      problem(problemText)
    }

    /**
     * 열 하나 만들기. createfieldasxml 은 같은 이름의 열이 있어도 오류 없이 `이름0` 을 하나 더 만들고, 커넥터는 실제로 만든 뒤에도 404 · 500 을 돌려줄 때가 있다.
     * 그래서 보내기 직전마다(첫 시도 · 재시도 · 다른 본문 형식으로 다시 보내기) 열 목록을 다시 읽어 이미 있으면 보내지 않는다. 열 목록을 못 읽으면 만들지 않는다.
     */
    const createField = async (col: ColumnDef): Promise<{ ok: true; internalName?: string } | { ok: false; message: string }> => {
      const uri = `${listUri(spec.title)}/fields/createfieldasxml`
      const body = (verbose: boolean) => ({
        parameters: { ...(verbose ? { __metadata: { type: 'SP.XmlSchemaFieldCreationInformation' } } : {}), SchemaXml: fieldSchemaXml(col, columnDescription(spec.kind, col)), Options: 24 },
      })
      let last: ApiResult = { ok: false, message: 'not sent' }
      for (let attempt = 0; attempt <= WRITE_RETRY_MS.length; attempt++) {
        if (attempt > 0) await wait(WRITE_RETRY_MS[attempt - 1])
        let retry = false
        for (const verbose of [verboseMode, !verboseMode]) {
          const before = await readFields()
          if (!before.ok) return { ok: false, message: `could not check the existing columns before adding it (${before.message})` }
          if (before.fields.some((f) => f.InternalName === col.name)) return { ok: true }
          const res = await connectorApi.http(site, { method: 'POST', uri, body: body(verbose), verbose })
          if (res.ok) {
            verboseMode = verbose
            const name = findProp(res.data, 'InternalName')
            return { ok: true, internalName: typeof name === 'string' ? name : undefined }
          }
          if (verbose === verboseMode) last = res
          if (isMissing(res) || isTransient(res)) retry = true
          if (!isFormatProblem(res)) break
        }
        if (/already exists|duplicate/i.test(last.message ?? '')) return { ok: true }
        if (!retry) break
      }
      return { ok: false, message: String(last.message ?? last.status) }
    }

    const first = await readFields()
    if (!first.ok) {
      cannotRead(
        first.message,
        `Could not read the columns of this list: ${first.message}. Nothing was changed — run Setup again.`,
        `List ${spec.title}: could not read its columns (${first.message}) — nothing was created; run Setup again`,
      )
      return
    }
    let fields = first.fields
    const have = new Set(fields.map((f) => String(f.InternalName)))
    const missing = spec.columns.filter((c) => !have.has(c.name))
    const failed: string[] = []
    const createdAs: string[] = []
    if (!check) {
      let done = 0
      for (const col of missing) {
        emit({ id, label: `List ${spec.title}`, status: 'running', detail: `Creating columns… ${done}/${missing.length} (${col.name})`, progress: { done, total: missing.length } })
        const res = await createField(col)
        // 한 열이 실패해도 나머지 열은 계속 만든다 — 빠진 열은 아래에서 다시 읽어 보고한다 (Setup 을 다시 누르면 그 열만 다시 시도)
        if (!res.ok) failed.push(`${col.name}: ${res.message.slice(0, 120)}`)
        else {
          done++
          if (res.internalName !== undefined && res.internalName !== col.name) createdAs.push(res.internalName)
        }
      }
      if (missing.length > 0) {
        const after = await readFields()
        if (!after.ok) {
          cannotRead(
            after.message,
            `Columns were added but could not be read back: ${after.message}. Click Check only to confirm.`,
            `List ${spec.title}: could not read its columns after adding them (${after.message}) — click Check only`,
          )
          return
        }
        fields = after.fields
      }
    }
    const now = new Map(fields.map((f) => [String(f.InternalName), f]))
    report.missingColumns = spec.columns.filter((c) => !now.has(c.name)).map((c) => c.name)
    // 만든 열이 다른 이름으로 생겼으면(SharePoint 가 숫자를 붙임) 그것도 중복으로 본다. 지우지 않는다 — 값이 있을 수 있으므로 사람이 확인한다
    report.duplicateColumns = [...new Set([...duplicateColumnsOf(spec.columns, now.keys()), ...createdAs])].sort()
    report.columns = spec.columns.length - report.missingColumns.length + (now.has('Title') ? 1 : 0)
    const key = now.get(keyColumn)
    report.keyIndexed = key?.Indexed === true
    report.keyUnique = key?.EnforceUniqueValues === true
    // 이미 있던 열은 고치지 않는다 — 형식 · 인덱스가 다르면 알리기만
    for (const col of spec.columns) {
      const f = now.get(col.name)
      if (!f) continue
      const type = typeof f.TypeAsString === 'string' ? f.TypeAsString : ''
      if (type && type !== SP_TYPE[col.type]) report.warnings.push(`${col.name} is ${type} (expected ${SP_TYPE[col.type]})`)
      else if (col.type !== 'note' && (col.indexed || col.unique) && f.Indexed !== true) report.warnings.push(`${col.name} is not indexed`)
      else if (col.type !== 'note' && col.unique && f.EnforceUniqueValues !== true) report.warnings.push(`${col.name} is not unique`)
    }
    const notes: string[] = []
    if (report.missingColumns.length > 0) notes.push(`${report.missingColumns.length} column(s) missing${failed.length ? ` (${failed[0]})` : ''} — run Setup again`)
    const duplicates = report.duplicateColumns.join(', ')
    if (report.duplicateColumns.length > 0) notes.push(`duplicate column(s) ${duplicates} — Setup does not delete columns; check they are empty, then delete them in List settings`)
    if (report.warnings.length > 0) notes.push(`${report.warnings.join(', ')} — existing columns are left as they are; fix them in List settings`)
    const status: StepStatus = report.duplicateColumns.length > 0 ? 'error' : report.missingColumns.length > 0 ? (check ? 'warn' : 'error') : report.warnings.length > 0 ? 'warn' : 'ok'
    emit({
      id,
      label: `List ${spec.title}`,
      status,
      detail: `${report.columns}/${report.expectedColumns} columns${report.created ? ' · created' : ''}${report.items !== undefined ? ` · ${report.items} items` : ''}${notes.length ? ` · ${notes.join('; ')}` : ''}`,
    })
    if (report.missingColumns.length > 0) problem(`List ${spec.title}: ${report.missingColumns.length} column(s) missing (${report.missingColumns.join(', ')})${check ? ' — run Setup' : ''}`)
    if (report.duplicateColumns.length > 0)
      problem(`List ${spec.title}: duplicate column(s) ${duplicates} (a column was added twice and SharePoint numbered the copy) — Setup does not delete columns; check they are empty, then delete them in List settings`)
  }

  // 4-1) 법인 표: 리스트를 먼저 만들고, 화면에서 입력한 목록이 있으면 그대로 맞춘 뒤, 다시 읽어 이번 Setup 의 법인으로 쓴다
  await ensureList(ENTITIES_LIST_SPEC)
  const entityList = reports.get(ENTITIES_LIST_TITLE)
  const entities = entityList?.exists && entityList.missingColumns.length === 0 ? await syncEntities() : undefined
  if (entities) {
    setEntities(entities)
    summary.entities = [...configuredEntities()]
  }
  // 4-2) 나머지 리스트 (법인마다 2개 + 조직 2개)
  const lists = setupLists(entities ? COUNTRY_CODES : [])
  await pool(
    lists.filter((s) => s.title !== ENTITIES_LIST_TITLE),
    options.concurrency ?? 1,
    ensureList,
  )
  summary.lists = lists.map((s) => reports.get(s.title)).filter((r): r is ListReport => r !== undefined)
  if (entities && entities.length === 0) problem(`${ENTITIES_LIST_TITLE} has no entities yet — add your entities and run Setup again.`)

  // 5) 권한: 자동으로 바꾸지 않는다 (안내만)
  emit({ id: 'permissions', label: 'Per-entity permissions (manual)', status: 'skipped', detail: PERMISSION_GUIDE.join(' ') })
  summary.ok = summary.problems.length === 0
  return summary
}
