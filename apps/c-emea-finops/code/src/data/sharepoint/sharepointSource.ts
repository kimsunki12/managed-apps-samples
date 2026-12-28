import { RESERVED_ENTITY_CODES, entityCodeProblem, setEntities, type CountryCode, type EntityConfig } from '../../config/countries.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  entitiesFromItems,
  ORG_INPUTS_LIST_TITLE,
  ORG_LIST_TITLE,
  dataListTitle,
  inputToFields,
  inputsListTitle,
  itemToInput,
  itemToRegion,
  itemToRegionInput,
  itemToUsage,
  regionInputToFields,
  type InputRow,
  type RegionInputRow,
  type RegionRow,
  type UsageRow,
} from '../schema.ts'
import { getSiteUrl } from '../siteConfig.ts'
import type { DataSource, ListState, ListStatus, ViewerIdentity } from '../source.ts'
import { LEGACY_ENTITY_CODES } from './setup.ts'

/** 커넥터 한 번 호출로 가져올 수 있는 최대 행 수 (SharePoint 커넥터 `$top` 상한) */
const PAGE_LIMIT = 5000
/** 404 를 받은 읽기를 다시 묻기 전에 쉬는 시간 */
const READ_RETRY_MS = [500, 1500]
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const q = (s: string) => s.replace(/'/g, "''")

/** `ms app add data-source --connector sharepointonline --as action --use-sso` 가 만든 서비스 모양 */
export interface SharePointApi {
  GetItems(dataset: string, table: string, $filter?: string, $orderby?: string, $top?: number): Promise<ConnectorResult<{ value?: Record<string, unknown>[] }>>
  PostItem(dataset: string, table: string, item: Record<string, unknown>): Promise<ConnectorResult<Record<string, unknown>>>
  PatchItem(dataset: string, table: string, id: number, item: Record<string, unknown>): Promise<ConnectorResult<Record<string, unknown>>>
  /** "Send an HTTP request to SharePoint" — 리스트 항목 수(`ItemCount`)를 싸게 읽는 데 쓴다 */
  HttpRequest(dataset: string, parameters: { method: string; uri: string; headers?: Record<string, unknown>; body?: string }): Promise<ConnectorResult<unknown>>
}

export interface ConnectorResult<T> {
  success: boolean
  data: T
  error?: Error
}

function flatten(item: Record<string, unknown>): Record<string, unknown> {
  const extra = item.dynamicProperties
  return extra && typeof extra === 'object' ? { ...item, ...(extra as Record<string, unknown>) } : item
}

function fail(what: string, error: Error | undefined): never {
  throw new Error(`${what}: ${error?.message ?? 'the SharePoint connector returned an error'}`)
}

/**
 * 오류 메시지 → 상태. SharePoint 는 권한 없는 리스트를 "없음(404)" 으로 돌려주기도 하므로
 * missing 은 "없거나 볼 권한이 없음" 으로 읽어야 한다.
 */
export function classifyError(message: string): ListState {
  const m = message.toLowerCase()
  if (/\b404\b|does not exist|not found|notfound/.test(m)) return 'missing'
  if (/\b40[13]\b|access denied|forbidden|unauthori[sz]ed|accessdenied/.test(m)) return 'denied'
  return 'error'
}

/** JSON 문자열 · { d: ... } 로 올 수 있는 HttpRequest 응답 본문을 객체로 */
function responseBody(data: unknown): Record<string, unknown> | undefined {
  let value = data
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (value && typeof value === 'object' && 'd' in value) value = (value as { d: unknown }).d
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

/** SharePoint 날짜 값(문자열) → UTC ISO. 날짜가 아니면 undefined */
function isoTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const t = Date.parse(value)
  return Number.isNaN(t) ? undefined : new Date(t).toISOString()
}

/** SharePoint `_api/SP.Directory.DirectorySession/Tenant` 응답 → 조직(테넌트) 표시 이름 (일반 사용자도 읽는 SharePoint 디렉터리 — Graph 동의 불필요). 없으면 undefined */
export function organizationName(data: unknown): string | undefined {
  const name = responseBody(data)?.displayName
  return typeof name === 'string' && name.trim() ? name.trim() : undefined
}

/** SharePoint `_api/web/currentuser` 응답 → 로그인 메일 (Email → UserPrincipalName → LoginName 의 마지막 '|' 뒤). 없으면 빈 값 */
export function currentUserMail(data: unknown): string {
  const body = responseBody(data)
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const login = text(body?.LoginName)
  const fromLogin = login.slice(login.lastIndexOf('|') + 1)
  for (const candidate of [text(body?.Email), text(body?.UserPrincipalName), fromLogin]) if (candidate.includes('@')) return candidate
  return ''
}

/** SharePoint REST 컬렉션 응답(`value` · `d.results`) → 항목 배열 */
function collectionOf(data: unknown): Record<string, unknown>[] {
  const body = responseBody(data)
  const value = body?.value ?? body?.results
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
}

/**
 * 법인 표가 없는 사이트(Setup 이전 버전으로 만든 사이트)용: 사이트의 리스트 제목에서 법인 코드를 찾는다.
 * `FinOps_<code>` 와 `FinOps_Inputs_<code>` 가 둘 다 있는 코드만 (조직 · 법인 표 리스트는 뺀다). 정렬된 코드 순.
 */
export function entitiesFromListTitles(titles: readonly string[]): EntityConfig[] {
  const set = new Set(titles)
  const codes: string[] = []
  for (const t of titles) {
    const m = /^FinOps_(?!Inputs_)([A-Za-z0-9]+)$/.exec(t)
    if (!m) continue
    const code = m[1]!.toUpperCase()
    if (RESERVED_ENTITY_CODES.includes(code) || LEGACY_ENTITY_CODES.includes(code) || entityCodeProblem(code)) continue
    if (set.has(`FinOps_Inputs_${m[1]}`) && !codes.includes(code)) codes.push(code)
  }
  return codes.sort().map((code) => ({ code }))
}

/** Managed Runtime SharePoint 커넥터(SSO 연결)로 법인 리스트를 읽는 어댑터. `apiOverride` · `wait` 는 테스트용. */
export async function createSharePointSource(siteUrl: string = getSiteUrl(), apiOverride?: SharePointApi, wait: (ms: number) => Promise<void> = sleep): Promise<DataSource> {
  // 호스트 밖(예: 일반 브라우저의 localhost)에서는 SDK 초기화가 실패할 수 있어 동적으로 불러온다.
  const api = apiOverride ?? ((await import('../../../generated/index.ts')) as unknown as { SharePointService: SharePointApi }).SharePointService
  const warnings: string[] = []
  /** readStatus 가 읽지 못한 리스트 — 다시 부르지 않고 빈 결과로 돌려준다 (보기 범위 밖) */
  const unreadable = new Set<string>()

  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message)
  }

  /** 읽기 호출: 커넥터가 멀쩡한 리스트에 가끔 404 를 돌려주므로 404 면 잠깐 쉬고 다시 묻는다 (정말 없으면 계속 404) */
  async function read<T>(call: () => Promise<ConnectorResult<T>>): Promise<ConnectorResult<T>> {
    const once = async (): Promise<ConnectorResult<T>> => {
      try {
        return await call()
      } catch (e) {
        return { success: false, data: undefined as T, error: e instanceof Error ? e : new Error(String(e)) }
      }
    }
    let res = await once()
    for (const ms of READ_RETRY_MS) {
      if (res.success || classifyError(res.error?.message ?? '') !== 'missing') break
      await wait(ms)
      res = await once()
    }
    return res
  }

  /** 리스트마다 저장을 한 번에 하나씩 — 같은 달 행을 두 저장이 동시에 새로 만들면 Month(고유) 중복으로 하나가 실패한다 */
  const saveQueues = new Map<string, Promise<unknown>>()
  function oneAtATime<T>(title: string, task: () => Promise<T>): Promise<T> {
    const run = (saveQueues.get(title) ?? Promise.resolve()).then(task, task)
    saveQueues.set(title, run.catch(() => undefined))
    return run
  }

  /** 입력 리스트의 그 달 행(Month 고유)을 만들거나 고친다. id 를 모르면 Month 로 찾고, 새로 만들다 중복이면(다른 사용자 · 창이 먼저 만듦) 찾아서 고친다 */
  function saveMonthRow<R extends { id?: number; month: string; modified?: string }>(title: string, row: R, fields: Record<string, unknown>, toRow: (item: Record<string, unknown>) => R | null): Promise<R> {
    const lookup = async (): Promise<number | undefined> => {
      const found = await read(() => api.GetItems(siteUrl, title, `Month eq '${q(row.month)}'`, undefined, 1))
      if (!found.success) fail(`Could not look up ${row.month} in '${title}'`, found.error)
      return found.data?.value?.[0] ? toRow(flatten(found.data.value[0]))?.id : undefined
    }
    const call = async (c: () => Promise<ConnectorResult<Record<string, unknown>>>): Promise<ConnectorResult<Record<string, unknown>>> => {
      try {
        return await c()
      } catch (e) {
        return { success: false, data: {}, error: e instanceof Error ? e : new Error(String(e)) }
      }
    }
    return oneAtATime(title, async () => {
      let id = row.id ?? (await lookup())
      let res = await call(() => (id !== undefined ? api.PatchItem(siteUrl, title, id, fields) : api.PostItem(siteUrl, title, fields)))
      if (!res.success && id === undefined && /duplicate|unique/i.test(res.error?.message ?? '')) {
        id = await lookup()
        const found = id
        if (found !== undefined) res = await call(() => api.PatchItem(siteUrl, title, found, fields))
      }
      if (!res.success) fail(`Could not save ${row.month} to '${title}'`, res.error)
      const returned = res.data ? toRow(flatten(res.data)) : null
      return { ...row, id: returned?.id ?? id, modified: returned?.modified ?? row.modified }
    })
  }

  async function getAll(title: string, filter: string | undefined, what: string): Promise<Record<string, unknown>[]> {
    const res = await read(() => api.GetItems(siteUrl, title, filter, undefined, PAGE_LIMIT))
    if (!res.success) fail(`Could not read list '${title}'${what ? ` (${what})` : ''}`, res.error)
    const items = (res.data?.value ?? []).map(flatten)
    if (items.length >= PAGE_LIMIT) warn(`${title}${what ? ` · ${what}` : ''}: ${PAGE_LIMIT} rows returned — the result may be truncated.`)
    return items
  }

  function convert<T>(title: string, items: Record<string, unknown>[], fn: (item: Record<string, unknown>) => T | null): T[] {
    const rows: T[] = []
    let skipped = 0
    for (const item of items) {
      const row = fn(item)
      if (row) rows.push(row)
      else skipped++
    }
    if (skipped > 0) warn(`${title}: ${skipped} row(s) skipped (missing or malformed RowKey / Month).`)
    return rows
  }

  return {
    info: { kind: 'sharepoint', label: 'SharePoint', detail: siteUrl },

    async readEntities() {
      const http = (uri: string) => read(() => api.HttpRequest(siteUrl, { method: 'GET', uri, headers: { Accept: 'application/json;odata=nometadata' } }))
      // $select 없이 읽는다 — 열 하나가 빠진 사이트에서도 도메인 · 구독을 잃지 않게
      const res = await http(`_api/web/lists/getbytitle('${q(ENTITIES_LIST_TITLE)}')/items?$orderby=Id&$top=${PAGE_LIMIT}`)
      if (res.success) {
        const entities = entitiesFromItems(collectionOf(res.data))
        setEntities(entities)
        return { entities, source: 'table' as const }
      }
      // 법인 표가 없거나 읽을 수 없음 → 사이트의 리스트 이름으로 추정 (읽기 권한이 있는 리스트만 보인다)
      const catalog = await http(`_api/web/lists?$select=Title&$filter=startswith(Title,'FinOps_')&$top=${PAGE_LIMIT}`)
      const entities = catalog.success ? entitiesFromListTitles(collectionOf(catalog.data).map((l) => String(l.Title ?? ''))) : []
      setEntities(entities)
      warn(`${ENTITIES_LIST_TITLE} could not be read (${res.error?.message ?? 'unknown error'}) — entities were taken from the list names on the site. A site owner should open Setup and run it once.`)
      return { entities, source: 'lists' as const }
    },

    async readStatus() {
      unreadable.clear()
      const out = await Promise.all(
        ALL_LIST_TITLES.map(async (title): Promise<ListStatus> => {
          try {
            const res = await read(() =>
              api.HttpRequest(siteUrl, {
                method: 'GET',
                uri: `_api/web/lists/getbytitle('${q(title)}')?$select=ItemCount,EffectiveBasePermissions,LastItemUserModifiedDate,LastItemModifiedDate`,
                headers: { Accept: 'application/json;odata=nometadata' },
              }),
            )
            if (!res.success) {
              const error = res.error?.message ?? 'The list could not be read'
              return { title, items: null, state: classifyError(error), error }
            }
            let data: unknown = res.data
            if (typeof data === 'string') {
              try {
                data = JSON.parse(data)
              } catch {
                /* 아래에서 숫자가 아니면 오류로 처리 */
              }
            }
            const body = data && typeof data === 'object' && 'd' in data ? (data as { d: unknown }).d : data
            const parsed = body as
              | { ItemCount?: unknown; EffectiveBasePermissions?: { Low?: unknown }; LastItemUserModifiedDate?: unknown; LastItemModifiedDate?: unknown }
              | undefined
            const count = Number(parsed?.ItemCount)
            // EffectiveBasePermissions.Low: ViewListItems = 0x1, AddListItems = 0x2, EditListItems = 0x4 (Inputs 저장 = 행 추가 + 수정)
            const perms = parsed?.EffectiveBasePermissions
            const low = Number(perms?.Low ?? 0)
            // 리스트별 권한을 주면 SharePoint 가 사이트에 '제한된 액세스'를 붙인다 — 그 권한으로는 다른 리스트의 정보(항목 수)는 열려도
            // 행은 보이지 않으므로(빈 결과), 항목 보기 권한이 없는 리스트는 읽을 수 없는 리스트로 친다
            if (perms !== undefined && Number.isFinite(low) && (low & 0x1) === 0) {
              return { title, items: null, state: 'denied', error: 'Limited access only — no permission to view the items of this list' }
            }
            const canEdit = Number.isFinite(low) && (low & 0x2) !== 0 && (low & 0x4) !== 0
            const lastModified = isoTimestamp(parsed?.LastItemUserModifiedDate) ?? isoTimestamp(parsed?.LastItemModifiedDate)
            return Number.isFinite(count)
              ? { title, items: count, state: 'ok', canEdit, ...(lastModified ? { lastModified } : {}) }
              : { title, items: null, state: 'error', error: 'Unexpected response while reading the item count' }
          } catch (e) {
            const error = e instanceof Error ? e.message : String(e)
            return { title, items: null, state: classifyError(error), error }
          }
        }),
      )
      for (const s of out) if (s.state !== 'ok') unreadable.add(s.title)
      return out
    },

    async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
      const title = dataListTitle(corp)
      if (unreadable.has(title)) return []
      const items = await getAll(title, `Month eq '${q(month)}'`, month)
      return convert(title, items, itemToUsage).filter((r) => r.month === month)
    },

    async readInputs(corp: CountryCode): Promise<InputRow[]> {
      const title = inputsListTitle(corp)
      if (unreadable.has(title)) return []
      return convert(title, await getAll(title, undefined, ''), itemToInput)
    },

    async saveInput(corp: CountryCode, row: InputRow) {
      return saveMonthRow(inputsListTitle(corp), row, inputToFields(row), itemToInput)
    },

    async readRegion(month: string): Promise<RegionRow[]> {
      if (unreadable.has(ORG_LIST_TITLE)) return []
      const items = await getAll(ORG_LIST_TITLE, `Month eq '${q(month)}'`, month)
      return convert(ORG_LIST_TITLE, items, itemToRegion).filter((r) => r.month === month)
    },

    async readRegionInputs(): Promise<RegionInputRow[]> {
      if (unreadable.has(ORG_INPUTS_LIST_TITLE)) return []
      return convert(ORG_INPUTS_LIST_TITLE, await getAll(ORG_INPUTS_LIST_TITLE, undefined, ''), itemToRegionInput)
    },

    async saveRegionInput(row: RegionInputRow) {
      return saveMonthRow(ORG_INPUTS_LIST_TITLE, row, regionInputToFields(row), itemToRegionInput)
    },

    async getIdentity(): Promise<ViewerIdentity> {
      const { getUser } = await import('@microsoft/managed-apps/auth')
      const user = await getUser()
      // SDK 사용자 정보에는 메일이 없다 — 중앙 팀 판단용 메일은 SharePoint 로그인 사용자에서 읽는다 (실패하면 빈 값 = 중앙 팀 아님)
      let mail = ''
      try {
        const res = await api.HttpRequest(siteUrl, {
          method: 'GET',
          uri: '_api/web/currentuser?$select=Email,UserPrincipalName,LoginName',
          headers: { Accept: 'application/json;odata=nometadata' },
        })
        if (res.success) mail = currentUserMail(res.data)
      } catch {
        /* 메일 없음 */
      }
      return { mail, name: user.fullName, objectId: user.objectId }
    },

    async readOrganization(): Promise<string | undefined> {
      try {
        const res = await api.HttpRequest(siteUrl, {
          method: 'GET',
          uri: '_api/SP.Directory.DirectorySession/Tenant',
          headers: { Accept: 'application/json;odata=nometadata' },
        })
        return res.success ? organizationName(res.data) : undefined
      } catch {
        return undefined
      }
    },

    diagnostics: () => [...warnings],
  }
}
