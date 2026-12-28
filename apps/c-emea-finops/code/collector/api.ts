// 실제 HTTP 호출: Graph(beta · v1.0) · Azure Resource Manager · Azure Retail Prices. Swagger 의 서버 · 경로 · api-version 과 1:1.
import { addDays } from '../src/domain/dates.ts'
import type {
  AzureSubscription,
  CollectorApi,
  CostQueryRequest,
  CostQueryResult,
  GraphGroup,
  GraphUser,
  ODataList,
  Reservation,
  ReservationSummary,
  RetailPriceItem,
  SpendingPolicy,
  UserUsageRecord,
} from './types.ts'

export const GRAPH = 'https://graph.microsoft.com'
export const ARM = 'https://management.azure.com'
export const PRICES = 'https://prices.azure.com'
export const COPILOT_COST = `${GRAPH}/beta/copilot/costManagement`

export const API_VERSION = {
  subscriptions: '2022-12-01',
  costQuery: '2026-06-01',
  reservations: '2022-11-01',
  reservationSummaries: '2026-06-01',
} as const

export interface Tokens {
  graph?: string
  arm?: string
  /** ARM 토큰을 받지 못한 이유 — Azure 단계가 이 문구와 함께 실패로 보고된다 */
  armError?: string
}

export class HttpError extends Error {
  status: number
  url: string
  constructor(status: number, url: string, body: string) {
    super(`${status} ${url.split('?')[0]} — ${body.slice(0, 300)}`)
    this.status = status
    this.url = url
  }
}

export interface HttpConfig {
  tokens: Tokens
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** 사용량 API 의 날짜 범위: 공식 문서는 endDate = startDate + 1일(배타). 400 이면 같은 날짜로 한 번 더 시도한다. */
  dayEnd?: 'next-day' | 'same-day'
  /** 성공한 응답의 표본을 받는다 (실제 응답 모양을 설계서 매핑과 대조하는 용도) — key = `METHOD host/path` (GUID → {id}) */
  onSample?: (key: string, status: number, body: unknown) => void
  /** 401(토큰 만료) 때 새 토큰을 받아 온다 (저장된 로그인의 refresh) */
  refresh?: () => Promise<Tokens>
}

const RETRY_HEADERS = ['retry-after', 'x-ms-ratelimit-microsoft.costmanagement-entity-retry-after', 'x-ms-ratelimit-microsoft.costmanagement-clienttype-retry-after', 'x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after']

/** `GET host/path` — GUID · 날짜 · 숫자 ID 를 {id} 로 바꿔 같은 엔드포인트끼리 묶는다 */
export function sampleKey(method: string, url: string): string {
  const u = new URL(url)
  return `${method} ${u.host}${u.pathname.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{id}')}`
}

export function query(params: Record<string, string | number | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

export function createHttpApi(config: HttpConfig): CollectorApi {
  const doFetch = config.fetchImpl ?? fetch
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let dayEnd = config.dayEnd ?? 'next-day'
  let dayEndLocked = config.dayEnd !== undefined

  function tokenFor(url: string): string | undefined {
    const host = new URL(url).host
    if (host === 'graph.microsoft.com') {
      if (!config.tokens.graph) throw new Error('No Microsoft Graph token (set GRAPH_ACCESS_TOKEN or sign in with --client-id).')
      return config.tokens.graph
    }
    if (host === 'management.azure.com') {
      if (!config.tokens.arm) throw new Error(config.tokens.armError ?? 'No Azure Resource Manager token (set ARM_ACCESS_TOKEN or sign in with --client-id).')
      return config.tokens.arm
    }
    return undefined
  }

  async function request<T>(method: 'GET' | 'POST', url: string, opts: { headers?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    let refreshed = false
    for (let attempt = 0; ; attempt++) {
      const token = tokenFor(url)
      const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers }
      if (token) headers.Authorization = `Bearer ${token}`
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
      let res: Response
      try {
        res = await doFetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
      } catch (e) {
        if (attempt >= 5) throw e
        await sleep(1000 * 2 ** attempt)
        continue
      }
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 6) {
        const hinted = RETRY_HEADERS.map((h) => Number(res.headers.get(h))).find((n) => Number.isFinite(n) && n > 0)
        await sleep(Math.min(120_000, (hinted ?? 2 ** attempt * 2) * 1000))
        continue
      }
      // 토큰이 만료되면(긴 실행) 저장된 로그인으로 새 토큰을 받아 이어간다 — 재로그인 없음
      if (res.status === 401 && token && config.refresh && !refreshed) {
        refreshed = true
        Object.assign(config.tokens, await config.refresh())
        continue
      }
      const text = await res.text()
      if (!res.ok) {
        config.onSample?.(sampleKey(method, url), res.status, text.slice(0, 600))
        throw new HttpError(res.status, url, text)
      }
      if (!text) return undefined as T
      let parsed: T
      try {
        parsed = JSON.parse(text) as T
      } catch {
        parsed = text as T
      }
      config.onSample?.(sampleKey(method, url), res.status, parsed)
      return parsed
    }
  }

  async function pageAll<T>(url: string, headers?: Record<string, string>): Promise<T[]> {
    const out: T[] = []
    let next: string | null | undefined = url
    for (let page = 0; next && page < 500; page++) {
      const res: ODataList<T> & { NextPageLink?: string | null; Items?: T[] } = await request('GET', next, { headers })
      out.push(...(res.value ?? res.Items ?? []))
      next = res['@odata.nextLink'] ?? res.nextLink ?? res.NextPageLink
    }
    return out
  }

  const dayParams = (day: string) => ({ startDate: day, endDate: dayEnd === 'next-day' ? addDays(day, 1) : day })

  /** 완료된 UTC 하루 조회. 날짜 범위 형식 때문에 400 이면 다른 형식으로 한 번 더 시도하고, 성공한 형식을 기억한다. */
  async function perDay<T>(base: string, day: string, extra: Record<string, string | number | undefined> = {}, run: (url: string) => Promise<T>): Promise<T> {
    try {
      const out = await run(`${base}${query({ ...dayParams(day), ...extra })}`)
      dayEndLocked = true
      return out
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400 || dayEndLocked) throw e
      dayEnd = dayEnd === 'next-day' ? 'same-day' : 'next-day'
      dayEndLocked = true
      return run(`${base}${query({ ...dayParams(day), ...extra })}`)
    }
  }

  return {
    users: () => pageAll<GraphUser>(`${GRAPH}/v1.0/users${query({ $select: 'id,displayName,mail,userPrincipalName,department', $top: 999 })}`),

    userUsage: (day) => perDay(`${COPILOT_COST}/usageReports/userUsageRecords`, day, {}, (url) => pageAll<UserUsageRecord>(url)),

    policies: () => pageAll<SpendingPolicy>(`${COPILOT_COST}/spendingPolicies`),

    assignedGroups: (policyId) => pageAll<GraphGroup>(`${COPILOT_COST}/spendingPolicies/${policyId}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups`),

    // 중첩 그룹까지 펼친 사용자 구성원만 (기기 · 서비스 주체 제외). 메일 · UPN 은 법인별 ConfiguredUsers 를 세는 데 쓴다
    groupMembers: (groupId) => pageAll<GraphUser>(`${GRAPH}/v1.0/groups/${groupId}/transitiveMembers/microsoft.graph.user${query({ $select: 'id,mail,userPrincipalName', $top: 999 })}`),

    subscriptions: () => pageAll<AzureSubscription>(`${ARM}/subscriptions${query({ 'api-version': API_VERSION.subscriptions })}`),

    async costQuery(subscriptionId: string, body: CostQueryRequest): Promise<CostQueryResult> {
      type Page = { properties: CostQueryResult & { nextLink?: string | null } }
      let url: string | null = `${ARM}/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query${query({ 'api-version': API_VERSION.costQuery })}`
      const merged: CostQueryResult = { columns: [], rows: [] }
      for (let page = 0; url && page < 50; page++) {
        const res: Page = await request<Page>('POST', url, { body })
        merged.columns = res.properties.columns
        merged.rows.push(...res.properties.rows)
        url = res.properties.nextLink ?? null
      }
      return merged
    },

    retailPrices: () => pageAll<RetailPriceItem>(`${PRICES}/api/retail/prices${query({ currencyCode: "'USD'", $filter: "meterName eq 'Pay As You Go Copilot Credit'" })}`),

    reservations: () => pageAll<Reservation>(`${ARM}/providers/Microsoft.Capacity/reservations${query({ 'api-version': API_VERSION.reservations })}`),

    reservationSummaries: (orderId, reservationId) =>
      pageAll<ReservationSummary>(
        `${ARM}/providers/Microsoft.Capacity/reservationorders/${orderId}/reservations/${reservationId}/providers/Microsoft.Consumption/reservationSummaries${query({ grain: 'monthly', 'api-version': API_VERSION.reservationSummaries })}`,
      ),
  }
}

/** 호출 횟수를 세는 래퍼 (plan · 보고용) */
export function countCalls(api: CollectorApi): { api: CollectorApi; calls: Map<string, number> } {
  const calls = new Map<string, number>()
  const wrapped = Object.fromEntries(
    Object.entries(api).map(([name, fn]) => [
      name,
      (...args: unknown[]) => {
        calls.set(name, (calls.get(name) ?? 0) + 1)
        return (fn as (...a: unknown[]) => unknown)(...args)
      },
    ]),
  ) as unknown as CollectorApi
  return { api: wrapped, calls }
}
