// 워크플로(Copilot Studio Agent flow)의 HTTP 노드가 받은 응답을 기존 수집기(collect · writeResult)에 그대로 돌려주는 계층.
// 수집기 코드는 고치지 않는다: CollectorApi · Sink 를 이 "리플레이" 구현으로 바꿔 끼울 뿐이다 (테스트가 fixtures.ts 를 끼우는 것과 같은 방식).
// 이 파일은 Office Script (Excel 「스크립트 실행」) 로 묶이므로 TypeScript 4.0 · Office Scripts 제한을 지킨다:
//   any 금지(명시 · 암시), 배열 메서드 콜백은 화살표 함수만, fetch 같은 외부 호출 없음, ES2017 표준 라이브러리만.
import { API_VERSION, ARM, COPILOT_COST, GRAPH, PRICES, query } from '../api.ts'
import type { CollectOptions } from '../collect.ts'
import type { Sink, WriteCounts, WriteOp } from '../sink.ts'
import type {
  AzureSubscription,
  CollectorApi,
  CostQueryRequest,
  CostQueryResult,
  GraphGroup,
  GraphUser,
  Reservation,
  ReservationSummary,
  RetailPriceItem,
  SpendingPolicy,
  UserUsageRecord,
} from '../types.ts'
import type { CorpDomainTable, CorpSubscriptionTable, CountryCode, EntityConfig, TestUserTable } from '../../src/config/countries.ts'
import { COUNTRY_CODES, activeCountries } from '../../src/config/countries.ts'
import { ENTITIES_LIST_TITLE, ENTITY_COLUMNS, ORG_LIST_TITLE, REGION_COLUMNS, USAGE_COLUMNS, dataListTitle, entitiesFromItems, itemToRegion, itemToUsage, parseRowKey, type RegionRow, type UsageRow } from '../../src/data/schema.ts'
import { addDays } from '../../src/domain/dates.ts'
import { num } from '../transform.ts'

// ── JSON ────────────────────────────────────────────────────────────────────
export interface JsonObject {
  [key: string]: unknown
}

export const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isList = (v: unknown): v is unknown[] => Array.isArray(v)
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function parseJson(text: string, what: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch (e) {
    // Office Scripts(TypeScript 4.0 · ES2017) 에는 Error 의 { cause } 인수가 없다
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`${what} is not valid JSON: ${errorMessage(e)}`)
  }
}

function parseJsonOrText(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    return text
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

// ── 필요한 HTTP 호출 (needs) ────────────────────────────────────────────────
/**
 * 워크플로가 실행할 HTTP 호출 하나. 스크립트가 아직 응답을 받지 못한 호출을 이 모양으로 알려 준다.
 * 워크플로는 method · url · headers · body 로 호출하고, 다음 페이지를 끝까지 따라간 뒤 모든 페이지를 responses[key] 에 넣는다.
 */
export interface Need {
  /** responses 의 키 (예: `users`, `userUsage|2026-11-10`, `site`, `lists`, `items|FinOps_ENT05|2026-11`, `write|FinOps_ENT05|0|0`) */
  key: string
  /**
   * 수집기 API 이름 (users · userUsage · policies · assignedGroups · groupMemberIds · subscriptions · costQuery · retailPrices · reservations · reservationSummaries)
   * 또는 SharePoint: site (사이트 ID) · lists (리스트 ID) · items (리스트 항목 읽기) · batch (리스트 쓰기 — Graph `$batch`)
   * 또는 directory = needed 의 사용자 찾기: usersById (Graph `$batch` 로 `id in (…)` 읽기) · userCount (테넌트 사용자 수) · corpUserCount (Graph `$batch` 로 법인 도메인별 사용자 수)
   */
  call: string
  method: 'GET' | 'POST'
  url: string
  /** 400 이면 이 URL 로 한 번 더 시도한다 (userUsage: endDate = startDate 형식) */
  fallbackUrl?: string
  headers: Record<string, string>
  /** POST 본문 (costQuery · batch). costQuery 는 다음 페이지도 같은 본문으로 POST 한다 */
  body?: unknown
  /** 토큰 대상: graph = https://graph.microsoft.com/.default · arm = https://management.azure.com/.default · none = 토큰 없음 */
  auth: 'graph' | 'arm' | 'none'
  /** 다음 페이지: odata = 응답의 `@odata.nextLink` (또는 nextLink · NextPageLink) 를 GET · cost = `properties.nextLink` 로 같은 본문을 POST · none = 한 페이지뿐 */
  paging: 'odata' | 'cost' | 'none'
  /** items · batch: 리스트 제목 · items: 월 */
  list?: string
  month?: string
  /** site · lists: 오류 문구용 사이트 주소 */
  site?: string
}

/**
 * SharePoint 사이트 · 리스트 ID. 없으면 응답에서 얻는다: siteId 가 없으면 `site` (siteUrl 로 찾기), listIds 가 없으면 `lists` 호출을 needs 로 낸다
 * (수집기 GraphListSink 처음 호출과 같은 순서 · URL). 테스트는 ID 를 바로 줄 수도 있다.
 */
export interface SiteRef {
  siteId?: string
  /** 리스트 제목 → 리스트 ID. 여기 없는 리스트는 "없는 리스트" 로 본다 (수집기와 같은 Setup 안내 오류) */
  listIds?: Record<string, string>
  /** 사이트 주소 (예: https://contoso.sharepoint.com/sites/finops) — siteId 가 없으면 이것으로 찾는다 · 오류 문구에도 쓴다 */
  siteUrl?: string
}

const JSON_ACCEPT = { Accept: 'application/json' }
const LIST_PREFER = { Accept: 'application/json', Prefer: 'HonorNonIndexedQueriesWarningMayFailRandomly' }

const graphGet = (key: string, call: string, url: string): Need => ({ key, call, method: 'GET', url, headers: JSON_ACCEPT, auth: 'graph', paging: 'odata' })
const armGet = (key: string, call: string, url: string): Need => ({ key, call, method: 'GET', url, headers: JSON_ACCEPT, auth: 'arm', paging: 'odata' })

/** 수집기 API(api.ts createHttpApi) 와 같은 URL · 쿼리. 테스트가 두 URL 이 같은지 확인한다. */
export const NEEDS = {
  users: (): Need => graphGet('users', 'users', `${GRAPH}/v1.0/users${query({ $select: 'id,displayName,mail,userPrincipalName,department', $top: 999 })}`),
  /** 테넌트 전체 사용자 수 (directory = needed — 사용자 목록 대신). `$count` 는 ConsistencyLevel: eventual 이 있어야 한다 */
  userCount: (): Need => ({
    ...graphGet('userCount', 'userCount', `${GRAPH}/v1.0/users${query({ $select: 'id', $top: 1, $count: 'true' })}`),
    headers: { Accept: 'application/json', ConsistencyLevel: 'eventual' },
    paging: 'none',
  }),
  /** 공식 문서 형식(endDate = 다음 날)으로 먼저, 400 이면 fallbackUrl(endDate = 같은 날) */
  userUsage: (day: string): Need => ({
    ...graphGet(`userUsage|${day}`, 'userUsage', `${COPILOT_COST}/usageReports/userUsageRecords${query({ startDate: day, endDate: addDays(day, 1) })}`),
    fallbackUrl: `${COPILOT_COST}/usageReports/userUsageRecords${query({ startDate: day, endDate: day })}`,
  }),
  policies: (): Need => graphGet('policies', 'policies', `${COPILOT_COST}/spendingPolicies`),
  assignedGroups: (policyId: string): Need =>
    graphGet(`assignedGroups|${policyId}`, 'assignedGroups', `${COPILOT_COST}/spendingPolicies/${policyId}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups`),
  /** 키 · call 이름은 그대로 둔다 (워크플로 호환) — 응답에 메일 · UPN 도 받아 법인별 ConfiguredUsers 를 센다 */
  groupMemberIds: (groupId: string): Need =>
    graphGet(`groupMemberIds|${groupId}`, 'groupMemberIds', `${GRAPH}/v1.0/groups/${groupId}/transitiveMembers/microsoft.graph.user${query({ $select: 'id,mail,userPrincipalName', $top: 999 })}`),
  subscriptions: (): Need => armGet('subscriptions', 'subscriptions', `${ARM}/subscriptions${query({ 'api-version': API_VERSION.subscriptions })}`),
  /**
   * 키 끝 = grouping 열 이름: Costs 단계 `PricingModel+ChargeType` · PolicyBilling 단계 `ResourceId` (같은 구독 · 기간이라 이것으로 나뉜다).
   * CostUSD 도 합산하는 본문은 `|usd` 를 붙인다 — 그 청구 계정이 CostUSD 를 받지 않으면 Cost 만인 본문으로 다시 묻는다 (다른 키)
   */
  costQuery: (subscriptionId: string, body: CostQueryRequest): Need => ({
    key: `costQuery|${subscriptionId}|${body.timePeriod.from}|${body.timePeriod.to}|${body.dataset.grouping.map((g) => g.name).join('+')}${Object.values(body.dataset.aggregation).some((a) => a.name === 'CostUSD') ? '|usd' : ''}`,
    call: 'costQuery',
    method: 'POST',
    url: `${ARM}/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query${query({ 'api-version': API_VERSION.costQuery })}`,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body,
    auth: 'arm',
    paging: 'cost',
  }),
  retailPrices: (): Need => ({
    key: 'retailPrices',
    call: 'retailPrices',
    method: 'GET',
    url: `${PRICES}/api/retail/prices${query({ currencyCode: "'USD'", $filter: "meterName eq 'Pay As You Go Copilot Credit'" })}`,
    headers: JSON_ACCEPT,
    auth: 'none',
    paging: 'odata',
  }),
  reservations: (): Need => armGet('reservations', 'reservations', `${ARM}/providers/Microsoft.Capacity/reservations${query({ 'api-version': API_VERSION.reservations })}`),
  reservationSummaries: (orderId: string, reservationId: string): Need =>
    armGet(
      `reservationSummaries|${orderId}|${reservationId}`,
      'reservationSummaries',
      `${ARM}/providers/Microsoft.Capacity/reservationorders/${orderId}/reservations/${reservationId}/providers/Microsoft.Consumption/reservationSummaries${query({ grain: 'monthly', 'api-version': API_VERSION.reservationSummaries })}`,
    ),
}

/** 리스트 항목 읽기에 쓰는 열 (그 밖의 SharePoint 시스템 열은 받지 않는다 → 입력 크기를 줄인다) */
export function itemFieldNames(list: string): string[] {
  const columns = list === ORG_LIST_TITLE ? REGION_COLUMNS : list === ENTITIES_LIST_TITLE ? ENTITY_COLUMNS : USAGE_COLUMNS
  return ['Title', 'Modified', ...columns.map((c) => c.name)]
}

const siteIdOf = (site: SiteRef) => site.siteId ?? '{siteId}'
const listIdOf = (site: SiteRef, list: string) => (site.listIds ? site.listIds[list] : undefined) ?? '{listId}'

/** 법인 리스트 · FinOps_AllOrg 의 그 달 항목 (수집기 GraphListSink.readItems 와 같은 필터 · 헤더, 열만 줄였다) */
export function itemsNeed(list: string, month: string, site: SiteRef): Need {
  const url =
    `${GRAPH}/v1.0/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items` +
    `?$select=id,lastModifiedDateTime&$expand=fields($select=${itemFieldNames(list).join(',')})&$top=999&$filter=${encodeURIComponent(`fields/Month eq '${month}'`)}`
  return { key: `items|${list}|${month}`, call: 'items', method: 'GET', url, headers: LIST_PREFER, auth: 'graph', paging: 'odata', list, month }
}

/** 법인 표 FinOps_Entities 의 모든 항목 (월 필터 없음) — 이번 실행의 법인 코드 · 메일 도메인 · 구독을 정한다 */
export function entitiesNeed(site: SiteRef): Need {
  const list = ENTITIES_LIST_TITLE
  const url =
    `${GRAPH}/v1.0/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items` +
    `?$select=id,lastModifiedDateTime&$expand=fields($select=${itemFieldNames(list).join(',')})&$top=999`
  return { key: `items|${list}`, call: 'items', method: 'GET', url, headers: LIST_PREFER, auth: 'graph', paging: 'odata', list }
}

/** 사이트 주소 → Graph 의 `호스트:경로` (GraphListSink.init 과 같다: 끝의 / 는 뺀다). Office Scripts 에는 URL 클래스가 없어 정규식으로 나눈다 */
function sitePath(siteUrl: string): string {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(siteUrl)
  if (!m) throw new Error(`input.site.siteUrl is not a site address: ${siteUrl}`)
  return `${m[1].toLowerCase()}:${(m[2] || '').replace(/\/+$/, '')}`
}

/** 사이트 ID (GraphListSink.init 의 첫 호출과 같은 URL) */
export function siteNeed(siteUrl: string): Need {
  return { ...graphGet('site', 'site', `${GRAPH}/v1.0/sites/${sitePath(siteUrl)}`), paging: 'none', site: siteUrl }
}

/** 사이트의 리스트 제목 → ID (GraphListSink.init 의 둘째 호출과 같은 URL) */
export function listsNeed(siteId: string, siteUrl: string): Need {
  return { ...graphGet('lists', 'lists', `${GRAPH}/v1.0/sites/${siteId}/lists?$select=id,displayName&$top=200`), site: siteUrl }
}

/** GraphListSink.init 과 같은 오류 문구 */
const siteError = (siteUrl: string, status: number, message: string | undefined) =>
  `Cannot open the site ${siteUrl} (${status}): ${message === undefined ? 'not found or no access' : message}. Run the app's Setup first and make sure this account can write to the lists.`
const listsError = (siteUrl: string, status: number, message: string | undefined) => `Cannot list the lists of ${siteUrl} (${status}): ${message === undefined ? '' : message}`

// ── 응답 리플레이 ────────────────────────────────────────────────────────────
/** SharePoint 리스트 항목 (Graph listItem) */
export interface GraphItem {
  id: string
  lastModifiedDateTime?: string
  fields: JsonObject
}

/** Graph listItem → 수집기가 읽는 평평한 필드 (GraphListSink.flat 과 같다) */
export function flatItem(item: GraphItem): Record<string, unknown> {
  return { ...item.fields, ID: item.id, Modified: item.fields.Modified ?? item.lastModifiedDateTime }
}

function bodyText(body: unknown): string {
  if (typeof body === 'string') return body
  try {
    return JSON.stringify(body) ?? ''
  } catch {
    return String(body)
  }
}

function graphErrorText(body: unknown): string | undefined {
  if (isObject(body) && isObject(body.error) && typeof body.error.message === 'string') return body.error.message
  return undefined
}

function graphErrorMessage(body: unknown): string {
  const text = graphErrorText(body)
  return text === undefined ? '' : text
}

function errorEntryText(error: unknown): string {
  if (typeof error === 'string') return error
  if (isObject(error) && typeof error.message === 'string') return error.message
  return bodyText(error)
}

/** 응답 한 페이지: 2xx 본문(그대로 · JSON 문자열) · HTTP 노드 출력 `{ statusCode, body }` · 오류 `{ error }` */
function pageBody(raw: unknown, need: Need): unknown {
  let page: unknown = typeof raw === 'string' ? parseJson(raw, `responses["${need.key}"]`) : raw
  if (isObject(page) && typeof page.statusCode === 'number' && 'body' in page) {
    const status = page.statusCode
    const body: unknown = typeof page.body === 'string' && page.body.trim() !== '' ? parseJsonOrText(page.body) : page.body
    if (status < 200 || status >= 300) {
      // 수집기의 오류 문구와 같게: 사이트 · 리스트 = GraphListSink, API = HttpError
      if (need.call === 'items') throw new Error(`Could not read ${need.list ?? ''} (${status}): ${graphErrorMessage(body)}`.trim())
      if (need.call === 'site') throw new Error(siteError(need.site ?? '', status, graphErrorText(body)))
      if (need.call === 'lists') throw new Error(listsError(need.site ?? '', status, graphErrorText(body)))
      throw new Error(`${status} ${need.url.split('?')[0]} — ${bodyText(body).slice(0, 300)}`)
    }
    page = body
  }
  if (isObject(page) && 'error' in page && !('value' in page) && !('properties' in page)) throw new Error(errorEntryText(page.error))
  return page
}

/** responses 입력 → 키별 페이지 목록. 객체 `{ key: page | page[] }` 또는 배열 `[{ key, page | pages | error | statusCode+body }]` */
export function indexResponses(responses: unknown): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>()
  const add = (key: string, page: unknown) => {
    const pages = out.get(key) ?? []
    pages.push(page)
    out.set(key, pages)
  }
  if (responses === undefined || responses === null) return out
  if (isList(responses)) {
    responses.forEach((entry, i) => {
      if (!isObject(entry) || typeof entry.key !== 'string') throw new Error(`responses[${i}] needs a string "key"`)
      const key = entry.key
      if (isList(entry.pages)) entry.pages.forEach((p) => add(key, p))
      else if ('page' in entry) add(key, entry.page)
      else if (typeof entry.statusCode === 'number') add(key, { statusCode: entry.statusCode, body: entry.body })
      else if ('error' in entry) add(key, { error: entry.error })
      else throw new Error(`responses[${i}] (${key}) needs "page", "pages", "statusCode" + "body" or "error"`)
    })
    return out
  }
  if (!isObject(responses)) throw new Error('"responses" must be an object or an array')
  for (const key of Object.keys(responses)) {
    const value = responses[key]
    if (isList(value)) value.forEach((p) => add(key, p))
    else add(key, value)
  }
  return out
}

/**
 * 받은 응답을 돌려주고, 없는 응답은 needs 에 적는다.
 * 없는 응답은 빈 값으로 대신하고 계산을 끝까지 돌린다 → 그 결과에서 다음에 필요한 호출(예: 정책 → 그룹 → 구성원)이 드러난다.
 * 읽기 needs 가 하나라도 있으면 그 실행의 계산 결과는 쓰지 않는다 (status = needs, 쓰기도 내지 않는다).
 */
export class Replay {
  readonly needs: Need[] = []
  /** 응답이 없어 빈 값으로 대신한 횟수 (같은 키를 두 번 찾아도 센다) — 어떤 계산이 아직 끝나지 않았는지 알 수 있다 */
  misses = 0
  /** 사이트 · 리스트 ID — 입력에 없으면 site · lists 응답으로 채운다 */
  readonly site: SiteRef
  private readonly pages: Map<string, unknown[]>
  private readonly asked = new Set<string>()

  constructor(responses: unknown, site: SiteRef) {
    this.pages = indexResponses(responses)
    this.site = { ...site }
  }

  /** 받은 응답 페이지 (그대로). 없으면 undefined — needs 에 적지 않는다 */
  peek(key: string): unknown[] | undefined {
    return this.pages.get(key)
  }

  /** 이 호출을 needs 에 적는다 (같은 키는 한 번만) */
  ask(need: Need): void {
    if (this.asked.has(need.key)) return
    this.asked.add(need.key)
    this.needs.push(need)
  }

  /** needs 에 읽기(쓰기 아닌 호출)가 있는가 — 있으면 계산이 아직 끝나지 않았다 */
  reading(): boolean {
    for (const n of this.needs) if (n.call !== 'batch') return true
    return false
  }

  /** 응답 페이지 본문들. 없으면 needs 에 적고 undefined. 오류 응답이면 그 문구로 던진다 */
  take(need: Need): unknown[] | undefined {
    const raw = this.peek(need.key)
    if (!raw) {
      this.misses++
      this.ask(need)
      return undefined
    }
    // 콜백 대신 루프 — pageBody 는 try/catch 에 닿는다 (Office Scripts 가 콜백을 async 로 바꾼다)
    const out: unknown[] = []
    for (const p of raw) out.push(pageBody(p, need))
    return out
  }

  /** OData 페이지들의 value 를 잇는다. 마지막 페이지에 다음 링크가 남아 있으면 (페이지를 다 받지 않았으면) 던진다 */
  odata<T>(need: Need): T[] {
    const pages = this.take(need)
    if (!pages) return []
    const out: unknown[] = []
    pages.forEach((page, i) => {
      if (!isObject(page)) throw new Error(`responses["${need.key}"] page ${i + 1} is not a JSON object`)
      const value = isList(page.value) ? page.value : isList(page.Items) ? page.Items : []
      value.forEach((v) => out.push(v))
      if (i === pages.length - 1 && (str(page['@odata.nextLink']) ?? str(page.nextLink) ?? str(page.NextPageLink)))
        throw new Error(`responses["${need.key}"] is incomplete — its last page still has a next link (follow it in the workflow and pass every page)`)
    })
    return out as T[]
  }

  /** 비용 쿼리 페이지들: columns 는 마지막 페이지, rows 는 이어 붙인다 (api.ts costQuery 와 같다) */
  cost(need: Need): CostQueryResult {
    const pages = this.take(need)
    const merged: CostQueryResult = { columns: [], rows: [] }
    if (!pages) return merged
    pages.forEach((page, i) => {
      const props = isObject(page) ? page.properties : undefined
      if (!isObject(props) || !isList(props.columns) || !isList(props.rows))
        throw new Error(`responses["${need.key}"] page ${i + 1} is not a cost query result ({ properties: { columns, rows } })`)
      merged.columns = props.columns as CostQueryResult['columns']
      props.rows.forEach((r) => merged.rows.push(r as CostQueryResult['rows'][number]))
      if (i === pages.length - 1 && str(props.nextLink))
        throw new Error(`responses["${need.key}"] is incomplete — its last page still has properties.nextLink (follow it in the workflow and pass every page)`)
    })
    return merged
  }

  /**
   * 사이트 · 리스트 ID 를 응답으로 채운다 (GraphListSink.init 과 같은 두 호출 · 오류 문구).
   * 아직 응답이 없으면 needs 에 적고 false — 그 실행은 리스트를 읽지 않는다.
   */
  private resolve(): boolean {
    const site = this.site
    const siteUrl = site.siteUrl ?? ''
    if (site.siteId === undefined) {
      const pages = this.take(siteNeed(siteUrl))
      if (!pages) return false
      const page = pages.length ? pages[pages.length - 1] : undefined
      const id = isObject(page) ? str(page.id) : undefined
      if (!id) throw new Error(siteError(siteUrl, 200, graphErrorText(page)))
      site.siteId = id
    }
    if (site.listIds === undefined) {
      const need = listsNeed(site.siteId, siteUrl)
      if (!this.peek(need.key)) {
        this.misses++
        this.ask(need)
        return false
      }
      const found = this.odata<unknown>(need)
      const ids: Record<string, string> = {}
      for (const l of found) if (isObject(l) && typeof l.displayName === 'string' && typeof l.id === 'string') ids[l.displayName] = l.id
      site.listIds = ids
    }
    return true
  }

  /**
   * 법인 표 (FinOps_Entities). 아직 응답이 없으면 needs 에 적고 undefined. 리스트가 없으면 "Setup 을 먼저" 오류.
   * 항목은 ID 순 (Setup 에서 입력한 순서)
   */
  entities(): EntityConfig[] | undefined {
    if (!this.resolve()) return undefined
    const ids = this.site.listIds
    if (!ids || !ids[ENTITIES_LIST_TITLE])
      throw new Error(`List ${ENTITIES_LIST_TITLE} does not exist on ${this.site.siteUrl ?? 'the site'} — open the app's Setup tab, add your entities and run Setup.`)
    const need = entitiesNeed(this.site)
    if (!this.peek(need.key)) {
      this.misses++
      this.ask(need)
      return undefined
    }
    const fields: Record<string, unknown>[] = []
    for (const item of this.odata<unknown>(need)) {
      if (!isObject(item) || !isObject(item.fields)) continue
      const f: Record<string, unknown> = { ...item.fields }
      f.ID = Number(item.id)
      fields.push(f)
    }
    return entitiesFromItems(fields)
  }

  /** 리스트의 그 달 항목. 리스트가 없으면 수집기와 같은 "Setup 을 먼저" 오류 */
  items(list: string, month: string): GraphItem[] {
    if (!this.resolve()) return []
    const ids = this.site.listIds
    if (!ids || !ids[list]) throw new Error(`List ${list} does not exist on ${this.site.siteUrl ?? 'the site'} — run Setup first (npm run collect -- --setup).`)
    const raw = this.odata<unknown>(itemsNeed(list, month, this.site))
    return raw.map((item, i) => {
      if (!isObject(item) || !isObject(item.fields) || (typeof item.id !== 'string' && typeof item.id !== 'number'))
        throw new Error(`responses["items|${list}|${month}"] item ${i + 1} is not a list item ({ id, fields })`)
      const out: GraphItem = { id: String(item.id), fields: item.fields }
      if (typeof item.lastModifiedDateTime === 'string') out.lastModifiedDateTime = item.lastModifiedDateTime
      return out
    })
  }
}

/**
 * 수집기 API 를 리플레이로 구현한다. 없는 응답은 빈 값 (Promise 를 거부하지 않는다 — pmap 이 Promise.all 이라서).
 * needed 를 주면 (directory = needed) users() 는 테넌트 전체 대신 이번 수집에 필요한 사용자만 찾고, userCount() 로 테넌트 사용자 수를 센다
 */
export function replayApi(r: Replay, needed?: NeededWindow): CollectorApi {
  const api: CollectorApi = {
    users: async () => r.odata<GraphUser>(NEEDS.users()),
    userUsage: async (day: string) => r.odata<UserUsageRecord>(NEEDS.userUsage(day)),
    policies: async () => r.odata<SpendingPolicy>(NEEDS.policies()),
    assignedGroups: async (policyId: string) => r.odata<GraphGroup>(NEEDS.assignedGroups(policyId)),
    groupMembers: async (groupId: string) => {
      const out: GraphUser[] = []
      for (const u of r.odata<unknown>(NEEDS.groupMemberIds(groupId)))
        if (isObject(u) && typeof u.id === 'string') out.push({ id: u.id, mail: typeof u.mail === 'string' ? u.mail : null, userPrincipalName: typeof u.userPrincipalName === 'string' ? u.userPrincipalName : null })
      return out
    },
    subscriptions: async () => r.odata<AzureSubscription>(NEEDS.subscriptions()),
    costQuery: async (subscriptionId: string, body: CostQueryRequest) => r.cost(NEEDS.costQuery(subscriptionId, body)),
    retailPrices: async () => r.odata<RetailPriceItem>(NEEDS.retailPrices()),
    reservations: async () => r.odata<Reservation>(NEEDS.reservations()),
    reservationSummaries: async (orderId: string, reservationId: string) => r.odata<ReservationSummary>(NEEDS.reservationSummaries(orderId, reservationId)),
  }
  if (needed) {
    api.users = async () => {
      const ids = await neededUserIds(r, needed)
      const users = ids === undefined ? undefined : await usersById(r, ids)
      return users === undefined ? [] : users
    }
    api.userCount = async () => tenantUserCount(r)
    api.corpUserCounts = async (table: CorpDomainTable, testUsers: TestUserTable) => corpUserCounts(r, table, testUsers)
  }
  return api
}

/**
 * 법인 리스트 · FinOps_AllOrg 를 응답에서 읽고, 쓰기는 respond 에 맡긴다 (쓰기 목록을 기록하고 respond 가 건수를 정한다).
 * respond 는 async 다 — $batch 응답을 읽는 respond 는 try/catch 에 닿아서 Office Scripts 가 async 로 바꾸므로, 처음부터 async 로 두고 기다린다.
 */
export class ReplaySink implements Sink {
  readonly written = new Map<string, WriteOp[]>()
  private readonly replay: Replay
  private readonly respond: (list: string, ops: WriteOp[]) => Promise<WriteCounts>

  constructor(replay: Replay, respond: (list: string, ops: WriteOp[]) => Promise<WriteCounts>) {
    this.replay = replay
    this.respond = respond
  }

  describe(): string {
    return 'workflow (replayed HTTP responses)'
  }

  async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
    const list = dataListTitle(corp)
    const out: UsageRow[] = []
    for (const i of this.replay.items(list, month)) {
      const r = itemToUsage(flatItem(i))
      if (r !== null && r.month === month) out.push(r)
    }
    return out
  }

  async readRegion(month: string): Promise<RegionRow[]> {
    const out: RegionRow[] = []
    for (const i of this.replay.items(ORG_LIST_TITLE, month)) {
      const r = itemToRegion(flatItem(i))
      if (r !== null && r.month === month) out.push(r)
    }
    return out
  }

  async write(list: string, ops: WriteOp[]): Promise<WriteCounts> {
    this.written.set(list, ops)
    return await this.respond(list, ops)
  }
}

/** 계획 건수: 모두 성공한다고 보고 POST = created, PATCH = updated */
export function plannedCounts(ops: readonly WriteOp[]): WriteCounts {
  const posts = ops.filter((o) => o.id === undefined).length
  return { created: posts, updated: ops.length - posts, failed: 0, errors: [] }
}

// ── Graph $batch (리스트 쓰기) ───────────────────────────────────────────────
export const BATCH_SIZE = 20
export const BATCH_URL = `${GRAPH}/v1.0/$batch`
/** 한 청크를 보내는 최대 횟수 (첫 요청 + 429 · 503 · 504 로 실패한 하위 요청만 다시 보내기) — GraphListSink.write 와 같다 */
export const WRITE_ATTEMPTS = 6
/** 한 실행이 내는 쓰기 요청(needs) 크기 상한 (UTF-8 바이트). 넘으면 다음 실행으로 미룬다 — 출력 5MB 한도 안에서 여유를 둔다 */
export const DEFAULT_MAX_WRITE_BYTES = 4000000

export interface BatchRequest {
  /** 그 리스트 쓰기 목록 안의 순번 (0부터). 응답을 이 id 로 맞춘다 */
  id: string
  method: 'POST' | 'PATCH'
  url: string
  headers: Record<string, string>
  body: unknown
}

export interface BatchBody {
  requests: BatchRequest[]
}

/** 쓰기 목록 → Graph $batch 본문들 (20건씩). GraphListSink.write 와 같은 요청 (id 만 리스트 전체 순번) */
export function toBatches(list: string, ops: readonly WriteOp[], site: SiteRef, size = BATCH_SIZE): BatchBody[] {
  const base = `/sites/${siteIdOf(site)}/lists/${listIdOf(site, list)}/items`
  const requests = ops.map(
    (op, i): BatchRequest =>
      op.id === undefined
        ? { id: String(i), method: 'POST', url: base, headers: { 'Content-Type': 'application/json' }, body: { fields: op.fields } }
        : { id: String(i), method: 'PATCH', url: `${base}/${op.id}/fields`, headers: { 'Content-Type': 'application/json' }, body: op.fields },
  )
  const out: BatchBody[] = []
  for (let i = 0; i < requests.length; i += size) out.push({ requests: requests.slice(i, i + size) })
  return out
}

/** 쓰기 요청 하나 = $batch 한 번. 키 `write|리스트|청크|시도` — 시도마다 키가 달라서, 응답을 받은 요청은 다시 내지 않는다 */
export function batchNeed(list: string, chunk: number, attempt: number, requests: BatchRequest[]): Need {
  return {
    key: `write|${list}|${chunk}|${attempt}`,
    call: 'batch',
    method: 'POST',
    url: BATCH_URL,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: { requests },
    auth: 'graph',
    paging: 'none',
    list,
  }
}

/** 문자열의 UTF-8 바이트 수 (Office Scripts 에는 TextEncoder 가 없다) */
export function utf8Bytes(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/**
 * 한 실행의 쓰기 요청 크기 예산. 첫 요청은 늘 넣고, 넘치면 그 요청부터 끝까지 모두 다음 실행으로 미룬다
 * (중간 것만 건너뛰지 않는다 → 쓰기 순서가 수집기와 같다).
 */
export class WriteBudget {
  readonly limit: number
  used = 0
  deferred = 0

  constructor(limit: number) {
    this.limit = limit
  }

  fits(need: Need): boolean {
    const size = utf8Bytes(JSON.stringify(need))
    if (this.deferred > 0 || (this.used > 0 && this.used + size > this.limit)) {
      this.deferred++
      return false
    }
    this.used += size
    return true
  }
}

export interface BatchAnswer {
  id: string
  status: number
  message: string
  /** 하위 응답 본문 (쓰기는 message 만 쓴다 · 사용자 찾기는 value) */
  body: unknown
}

/** $batch 응답 하나: status = HTTP 상태 (200 이 아니면 청크 전체 실패), responses = 하위 응답 */
export interface BatchOutcome {
  status: number
  message: string
  responses: BatchAnswer[]
}

/** GraphListSink.graph 와 같다: JSON 이 아닌 본문은 앞 200자를 오류 문구로 */
function batchMessage(body: unknown): string {
  return typeof body === 'string' ? body.slice(0, 200) : graphErrorMessage(body)
}

/**
 * $batch 응답 페이지 → 결과. 페이지 = 본문(그대로 · JSON 문자열) · HTTP 노드 출력 `{ statusCode, body }`.
 * `{ error }` (응답 없이 실패 — 연결 오류 등) 는 던진다: 수집기의 fetch 실패처럼 그 리스트 쓰기 전체가 실패로 남는다.
 */
export function batchResult(pages: readonly unknown[]): BatchOutcome {
  const out: BatchOutcome = { status: 200, message: '', responses: [] }
  for (const raw of pages) {
    let page: unknown = typeof raw === 'string' ? parseJsonOrText(raw) : raw
    let status = 200
    if (isObject(page) && typeof page.statusCode === 'number' && 'body' in page) {
      status = page.statusCode
      const body = page.body
      page = typeof body === 'string' ? (body.trim() === '' ? {} : parseJsonOrText(body)) : body
    } else if (isObject(page) && 'error' in page && !('responses' in page)) throw new Error(errorEntryText(page.error))
    if (status !== 200) return { status, message: batchMessage(page), responses: [] }
    const answers = isObject(page) && isList(page.responses) ? page.responses : []
    for (const r of answers) {
      if (!isObject(r) || typeof r.status !== 'number' || (typeof r.id !== 'string' && typeof r.id !== 'number')) continue
      out.responses.push({ id: String(r.id), status: r.status, message: graphErrorMessage(r.body), body: r.body })
    }
  }
  return out
}

function addFailure(counts: WriteCounts, n: number, msg: string): void {
  counts.failed += n
  if (counts.errors.length < 5) counts.errors.push(msg)
}

export interface WriteProgress {
  /** 받은 응답으로 센 건수 (GraphListSink.write 와 같은 규칙 · 문구) */
  counts: WriteCounts
  /** 응답을 기다리는 청크가 있다 (이번 실행에 요청했거나 예산이 넘쳐 미뤘다) → 그 리스트 쓰기는 아직 끝나지 않았다 */
  waiting: boolean
}

/**
 * 리스트 쓰기를 $batch 요청(needs)으로 낸다. 응답이 이미 있는 요청은 다시 내지 않고 그 결과를 센다.
 * 청크마다: 응답 순서대로 2xx = 성공, 429 · 503 · 504 = 그 하위 요청만 다음 시도로, 그 밖 = 실패. 6번째 시도까지 남으면 실패 (GraphListSink.write 와 같다).
 */
export async function batchWrites(replay: Replay, list: string, ops: readonly WriteOp[], budget: WriteBudget): Promise<WriteProgress> {
  const counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
  let waiting = false
  const batches = toBatches(list, ops, replay.site)
  for (let c = 0; c < batches.length; c++) {
    let pending = batches[c].requests
    let open = false
    for (let attempt = 0; pending.length > 0 && attempt < WRITE_ATTEMPTS; attempt++) {
      const need = batchNeed(list, c, attempt, pending)
      const pages = replay.peek(need.key)
      if (!pages) {
        if (budget.fits(need)) replay.ask(need)
        open = true
        break
      }
      const res = batchResult(pages)
      if (res.status !== 200) {
        // 배치 전체 실패 → 남은 요청 모두 실패
        addFailure(counts, pending.length, `batch ${res.status} ${res.message}`.trim())
        pending = []
        break
      }
      const retry: BatchRequest[] = []
      const answered: Record<string, boolean> = {}
      for (const r of res.responses) {
        let req: BatchRequest | undefined = undefined
        for (const p of pending) {
          if (p.id === r.id) {
            req = p
            break
          }
        }
        if (req === undefined) continue
        answered[r.id] = true
        if (r.status >= 200 && r.status < 300) {
          if (req.method === 'POST') counts.created++
          else counts.updated++
        } else if (r.status === 429 || r.status === 503 || r.status === 504) retry.push(req)
        else addFailure(counts, 1, `${r.status} ${r.message}`.trim())
      }
      let lost = 0
      for (const p of pending) if (answered[p.id] !== true) lost++
      if (lost) addFailure(counts, lost, `batch returned no response for ${lost} request(s)`)
      pending = retry
    }
    if (open) waiting = true
    else if (pending.length) addFailure(counts, pending.length, `still throttled after retries (${pending.length})`)
  }
  return { counts, waiting }
}

// ── directory = needed: 테넌트 전체 대신 이번 수집에 필요한 사용자만 ─────────
/** 필요한 사용자를 찾을 범위 — 수집 기간의 날(사용량) · 월(법인 리스트 기존 행) */
export interface NeededWindow {
  days: readonly string[]
  months: readonly string[]
}

/** `id in (…)` 하나에 넣는 ID 수 (Graph 상한 15) — $batch 하나 = 하위 요청 20개 × 15 = 300명 */
export const LOOKUP_IDS = 15
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface LookupRequest {
  id: string
  method: 'GET'
  url: string
}

/**
 * 이번 수집이 디렉터리에서 찾아야 하는 사용자 ID (소문자 · 정렬): 수집 기간 사용량의 사용자(크레딧 > 0) + 법인 리스트 그 달 사용자 행의 사용자.
 * 수집기가 디렉터리를 보는 사용자는 이들뿐이다 (UserUsage · PolicyBilling · 사용자 행 = 사용량의 사용자, planWrites = 사용량 + 기존 행의 사용자).
 * 응답이 덜 왔으면 needs 에 적고 undefined. 읽다 실패한 날 · 리스트는 건너뛴다 — 그 단계 · 리스트 쓰기가 수집기와 같은 오류로 알린다.
 * GUID 가 아닌 ID 는 디렉터리에 있을 수 없어 찾지 않는다 (전체 목록을 읽어도 없는 사용자다)
 */
export async function neededUserIds(r: Replay, window: NeededWindow): Promise<string[] | undefined> {
  const misses = r.misses
  const ids: Record<string, boolean> = {}
  for (const day of window.days) {
    try {
      for (const u of r.odata<UserUsageRecord>(NEEDS.userUsage(day))) {
        const credits = num(u.consumedQuantity)
        if (credits !== undefined && credits > 0 && typeof u.userId === 'string') ids[u.userId.toLowerCase()] = true
      }
    } catch {
      continue
    }
  }
  for (const corp of COUNTRY_CODES) {
    for (const month of window.months) {
      try {
        for (const i of r.items(dataListTitle(corp), month)) {
          const row = itemToUsage(flatItem(i))
          const key = row !== null && row.month === month ? parseRowKey(row.rowKey) : null
          if (key !== null && key.kind === 'user' && key.userId) ids[key.userId.toLowerCase()] = true
        }
      } catch {
        continue
      }
    }
  }
  if (r.misses > misses) return undefined
  return Object.keys(ids)
    .filter((id) => GUID.test(id))
    .sort()
}

/** 사용자 ID → `GET /users?$filter=id in (…)` 하위 요청들 (15명씩, 수집기 users 와 같은 열) */
export function usersByIdRequests(ids: readonly string[]): LookupRequest[] {
  const out: LookupRequest[] = []
  for (let i = 0; i < ids.length; i += LOOKUP_IDS) {
    const filter = `id in (${ids
      .slice(i, i + LOOKUP_IDS)
      .map((id) => `'${id}'`)
      .join(',')})`
    out.push({ id: String(out.length), method: 'GET', url: `/users?$filter=${encodeURIComponent(filter)}&$select=id,displayName,mail,userPrincipalName,department` })
  }
  return out
}

/** 사용자 찾기 한 번 = $batch 하나 (하위 요청 20개까지). 키 `usersById|첫 ID|시도` — 시도마다 키가 달라 429 등은 그 하위 요청만 다시 낸다 */
export function usersByIdNeed(first: string, attempt: number, requests: LookupRequest[]): Need {
  return {
    key: `usersById|${first}|${attempt}`,
    call: 'usersById',
    method: 'POST',
    url: BATCH_URL,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: { requests },
    auth: 'graph',
    paging: 'none',
  }
}

/**
 * 사용자 ID → Graph 사용자 (directory = needed). 하위 요청이 429 · 503 · 504 면 그것만 다음 시도로 (6번째까지 — 리스트 쓰기와 같다).
 * 그 밖의 실패는 던진다 — 사용자 목록 읽기가 실패한 것과 같이 Directory 단계 오류. 응답이 덜 왔으면 needs 에 적고 undefined
 */
export async function usersById(r: Replay, ids: readonly string[]): Promise<GraphUser[] | undefined> {
  const found: GraphUser[] = []
  let waiting = false
  const size = LOOKUP_IDS * BATCH_SIZE
  for (let c = 0; c < ids.length; c += size) {
    let pending = usersByIdRequests(ids.slice(c, c + size))
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= WRITE_ATTEMPTS) throw new Error(`user lookup still throttled after ${WRITE_ATTEMPTS} tries (${pending.length} request(s)) — ${GRAPH}/v1.0/users`)
      const need = usersByIdNeed(ids[c], attempt, pending)
      const pages = r.peek(need.key)
      if (!pages) {
        r.misses++
        r.ask(need)
        waiting = true
        break
      }
      const res = batchResult(pages)
      if (res.status !== 200) throw new Error(`${res.status} ${BATCH_URL} — ${res.message}`)
      const retry: LookupRequest[] = []
      for (const p of pending) {
        let answer: BatchAnswer | undefined = undefined
        for (const a of res.responses) {
          if (a.id === p.id) {
            answer = a
            break
          }
        }
        if (answer === undefined) throw new Error(`${BATCH_URL} returned no response for a user lookup (${need.key} request ${p.id})`)
        if (answer.status === 429 || answer.status === 503 || answer.status === 504) {
          retry.push(p)
          continue
        }
        const body = answer.body
        if (answer.status < 200 || answer.status >= 300) throw new Error(`${answer.status} ${GRAPH}/v1.0/users — ${answer.message || bodyText(body).slice(0, 300)}`)
        if (!isObject(body) || !isList(body.value)) throw new Error(`responses["${need.key}"] request ${p.id} is not a user list ({ value })`)
        if (str(body['@odata.nextLink'])) throw new Error(`responses["${need.key}"] request ${p.id} has a next page — a lookup of ${LOOKUP_IDS} ids should fit in one`)
        for (const u of body.value) if (isObject(u) && typeof u.id === 'string') found.push(u as unknown as GraphUser)
      }
      pending = retry
    }
  }
  return waiting ? undefined : found
}

/** 테넌트 사용자 수 (`@odata.count`). 응답이 아직 없으면 needs 에 적고 undefined */
export async function tenantUserCount(r: Replay): Promise<number | undefined> {
  const need = NEEDS.userCount()
  const pages = r.take(need)
  if (!pages) return undefined
  const page = pages.length ? pages[pages.length - 1] : undefined
  const count = isObject(page) ? page['@odata.count'] : undefined
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error(`responses["${need.key}"] has no "@odata.count" (send the ConsistencyLevel: eventual header)`)
  return count
}

/** 법인 도메인 하나의 사용자 수 하위 요청 (`$count` 는 ConsistencyLevel: eventual 이 있어야 한다) */
export interface CountRequest {
  id: string
  method: 'GET'
  url: string
  headers: Record<string, string>
}

/**
 * 확인된 법인의 메일 도메인마다 사용자 수 하위 요청 둘 (§8 규칙: 메일, 메일이 없으면 UPN) — 사용자 목록은 받지 않는다 ($top=1):
 * `endswith(mail,'@도메인')` + `mail eq null and endswith(userPrincipalName,'@도메인')`
 */
export function corpUserCountRequests(table: CorpDomainTable): { requests: CountRequest[]; corpOf: Record<string, CountryCode> } {
  const requests: CountRequest[] = []
  const corpOf: Record<string, CountryCode> = {}
  for (const corp of activeCountries(table)) {
    const domains = table[corp]?.domains ?? []
    for (const raw of domains) {
      const d = raw.trim().toLowerCase()
      if (!d) continue
      for (const filter of [`endswith(mail,'@${d}')`, `mail eq null and endswith(userPrincipalName,'@${d}')`]) {
        const id = String(requests.length)
        corpOf[id] = corp
        requests.push({ id, method: 'GET', url: `/users?$filter=${encodeURIComponent(filter)}&$count=true&$top=1&$select=id`, headers: { ConsistencyLevel: 'eventual' } })
      }
    }
  }
  return { requests, corpOf }
}

/** 법인 사용자 수 한 번 = $batch 하나 (하위 요청 20개까지). 키 `corpUserCount|첫 하위 요청 id|시도` */
export function corpUserCountNeed(first: string, attempt: number, requests: CountRequest[]): Need {
  return {
    key: `corpUserCount|${first}|${attempt}`,
    call: 'corpUserCount',
    method: 'POST',
    url: BATCH_URL,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: { requests },
    auth: 'graph',
    paging: 'none',
  }
}

/**
 * 법인별 테넌트 사용자 수 (directory = needed — 전체 사용자 정책의 ConfiguredUsers). 메일 도메인별 수 (메일 · 메일 없으면 UPN) + 테스트 사용자 표의 사용자.
 * 하위 요청이 429 · 503 · 504 면 그것만 다음 시도로. 그 밖의 실패는 던진다 (호출한 쪽이 단계 메모로 남기고 기존 값을 유지한다). 응답이 덜 왔으면 needs 에 적고 undefined
 */
export async function corpUserCounts(r: Replay, table: CorpDomainTable, testUsers: TestUserTable): Promise<Partial<Record<CountryCode, number>> | undefined> {
  const { requests, corpOf } = corpUserCountRequests(table)
  const out: Partial<Record<CountryCode, number>> = {}
  for (const corp of activeCountries(table)) out[corp] = 0
  for (const corp of Object.keys(testUsers).map((k) => testUsers[k])) if (out[corp] !== undefined) out[corp] = (out[corp] as number) + 1
  let waiting = false
  for (let c = 0; c < requests.length; c += BATCH_SIZE) {
    let pending = requests.slice(c, c + BATCH_SIZE)
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= WRITE_ATTEMPTS) throw new Error(`entity user count still throttled after ${WRITE_ATTEMPTS} tries (${pending.length} request(s)) — ${GRAPH}/v1.0/users`)
      const need = corpUserCountNeed(requests[c].id, attempt, pending)
      const pages = r.peek(need.key)
      if (!pages) {
        r.misses++
        r.ask(need)
        waiting = true
        break
      }
      const res = batchResult(pages)
      if (res.status !== 200) throw new Error(`${res.status} ${BATCH_URL} — ${res.message}`)
      const retry: CountRequest[] = []
      for (const p of pending) {
        let answer: BatchAnswer | undefined = undefined
        for (const a of res.responses) {
          if (a.id === p.id) {
            answer = a
            break
          }
        }
        if (answer === undefined) throw new Error(`${BATCH_URL} returned no response for a user count (${need.key} request ${p.id})`)
        if (answer.status === 429 || answer.status === 503 || answer.status === 504) {
          retry.push(p)
          continue
        }
        const body = answer.body
        if (answer.status < 200 || answer.status >= 300) throw new Error(`${answer.status} ${GRAPH}/v1.0/users — ${answer.message || bodyText(body).slice(0, 300)}`)
        const count = isObject(body) ? body['@odata.count'] : undefined
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error(`responses["${need.key}"] request ${p.id} has no "@odata.count" (send the ConsistencyLevel: eventual header)`)
        const corp = corpOf[p.id]
        out[corp] = (out[corp] ?? 0) + count
      }
      pending = retry
    }
  }
  return waiting ? undefined : out
}

// ── 스크립트 입력 ────────────────────────────────────────────────────────────
export interface ScriptTables {
  domainTable?: CorpDomainTable
  subscriptionTable?: CorpSubscriptionTable
  testUsers?: TestUserTable
  testSubscriptions?: CorpSubscriptionTable
}

export interface ScriptInput {
  /** 기준일(UTC) YYYY-MM-DD — 어제까지의 완료된 하루만 수집한다 */
  today: string
  days: number
  months: number
  azure: boolean
  reservationPattern?: string
  tables: ScriptTables
  site: SiteRef
  responses: unknown
  /** 한 실행이 내는 쓰기 요청 크기 상한 (UTF-8 바이트, 기본 4,000,000) */
  maxWriteBytes: number
  /**
   * 디렉터리 읽기: all (기본) = 테넌트 전체 사용자 목록 · needed = 사용량 · 기존 행에 나온 사용자만 ID 로 찾고 테넌트 사용자 수만 센다.
   * needed 는 입력 크기가 테넌트 크기와 상관없어진다 (쓰는 값은 같다 — 다른 것은 Directory · Policies 단계 notes 뿐)
   */
  directory: 'all' | 'needed'
}

const intOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback)

export function parseInput(text: string): ScriptInput {
  const raw = parseJson(text, 'input')
  if (!isObject(raw)) throw new Error('input must be a JSON object')
  if (typeof raw.today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.today)) throw new Error('input.today must be a date YYYY-MM-DD (UTC)')
  const tables = isObject(raw.tables) ? raw.tables : {}
  const site = isObject(raw.site) ? raw.site : {}
  const out: ScriptInput = {
    today: raw.today,
    days: intOr(raw.days, 2),
    months: intOr(raw.months, 2),
    azure: raw.azure !== false,
    tables: {
      domainTable: isObject(tables.domainTable) ? (tables.domainTable as CorpDomainTable) : undefined,
      subscriptionTable: isObject(tables.subscriptionTable) ? (tables.subscriptionTable as CorpSubscriptionTable) : undefined,
      testUsers: isObject(tables.testUsers) ? (tables.testUsers as TestUserTable) : undefined,
      testSubscriptions: isObject(tables.testSubscriptions) ? (tables.testSubscriptions as CorpSubscriptionTable) : undefined,
    },
    site: {
      siteId: str(site.siteId),
      listIds: isObject(site.listIds) ? (site.listIds as Record<string, string>) : undefined,
      siteUrl: str(site.siteUrl),
    },
    responses: raw.responses,
    maxWriteBytes: intOr(raw.maxWriteBytes, DEFAULT_MAX_WRITE_BYTES),
    directory: raw.directory === 'needed' ? 'needed' : 'all',
  }
  if (raw.directory !== undefined && raw.directory !== 'all' && raw.directory !== 'needed') throw new Error('input.directory must be "all" or "needed"')
  if (typeof raw.reservationPattern === 'string' && raw.reservationPattern) out.reservationPattern = raw.reservationPattern
  if (out.site.siteId === undefined) {
    if (out.site.siteUrl === undefined) throw new Error('input.site needs siteUrl (or siteId + listIds)')
    sitePath(out.site.siteUrl)
  }
  return out
}

export function collectOptions(input: ScriptInput): CollectOptions {
  const options: CollectOptions = { today: input.today, days: input.days, months: input.months, azure: input.azure }
  if (input.reservationPattern) options.reservationPattern = new RegExp(input.reservationPattern, 'i')
  if (input.tables.domainTable) options.domainTable = input.tables.domainTable
  if (input.tables.subscriptionTable) options.subscriptionTable = input.tables.subscriptionTable
  if (input.tables.testUsers) options.testUsers = input.tables.testUsers
  if (input.tables.testSubscriptions) options.testSubscriptions = input.tables.testSubscriptions
  return options
}
