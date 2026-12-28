// 앱 안의 적재(sink): Managed Runtime SharePoint 커넥터(SSO)의 "Send an HTTP request to SharePoint" 로 리스트 항목을 읽고 쓴다.
// 수집기의 Sink 를 그대로 구현하므로 합치기 규칙(writeResult)은 CLI 수집기와 같은 코드다. 로그인 · 토큰이 필요 없다(앱의 커넥터 연결을 쓴다).
// 읽기 · 쓰기 · 지우기는 리스트 제목 단위의 일반 함수(readItems · createItem · updateItem · deleteItem · writeOps)라 다른 리스트에도 그대로 쓸 수 있다.
import type { CountryCode } from '../../config/countries.ts'
import type { Sink, WriteCounts, WriteOp } from '../../../collector/sink.ts'
import { ORG_LIST_TITLE, REGION_COLUMNS, USAGE_COLUMNS, dataListTitle, itemToRegion, itemToUsage, type RegionRow, type UsageRow } from '../schema.ts'
import { collection, isMissing, unwrap, type ApiResult } from './setup.ts'

/** 커넥터의 "Send an HTTP request to SharePoint" 동작 (generated `SharePointService.HttpRequest` 의 모양). 테스트는 가짜를 넣는다. */
export interface SharePointHttpConnector {
  HttpRequest(dataset: string, parameters: ConnectorRequest): Promise<{ success: boolean; data?: unknown; error?: { message?: string; status?: number } | Error }>
}

export interface ConnectorRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  /** 사이트 기준 상대 경로 — 예: `_api/web/lists/getbytitle('X')/items` */
  uri: string
  headers?: Record<string, string>
  /** JSON 문자열 */
  body?: string
}

export interface ConnectorSinkOptions {
  /** SharePoint 사이트 URL (커넥터의 `dataset`) */
  siteUrl: string
  /** 테스트용 가짜 커넥터. 없으면 generated SharePointService 를 동적으로 불러온다 */
  connector?: SharePointHttpConnector
  sleep?: (ms: number) => Promise<void>
  /** 진행 상황 한 줄 (화면 표시용) */
  onProgress?: (message: string) => void
}

/** 항목 하나 쓰기 · 지우기 결과 */
export interface ItemResult {
  ok: boolean
  /** createItem: 새 항목 ID (응답에 있으면) */
  id?: number
  error?: string
}

const NOMETADATA = 'application/json;odata=nometadata'
const VERBOSE = 'application/json;odata=verbose'
/** 한 번에 읽는 최대 행 수 (SharePoint REST `$top` 상한). 넘으면 `odata.nextLink` 로 이어 읽는다 */
const PAGE_SIZE = 5000
/** 커넥터는 멀쩡한 리스트에도 가끔 404 를 준다 — 잠깐 쉬고 다시 묻는다 (정말 없으면 계속 404) */
const MISSING_RETRY_MS = [1000, 2000, 3000]
/** 429 · 503 등 일시 오류(스로틀링): 점점 길게 쉬고 다시 (최대 약 1분) */
const TRANSIENT_RETRY_MS = [2000, 4000, 8000, 15000, 30000]
const MAX_ERRORS = 5

const USAGE_SELECT = ['ID', 'Modified', 'Title', ...USAGE_COLUMNS.map((c) => c.name)]
const REGION_SELECT = ['ID', 'Modified', 'Title', ...REGION_COLUMNS.map((c) => c.name)]

const q = (s: string) => s.replace(/'/g, "''")
const listUri = (title: string) => `_api/web/lists/getbytitle('${q(title)}')`
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** 리스트가 없을 때의 안내 (CLI 수집기 sink 와 같은 문구 모양) */
export const missingListMessage = (title: string, siteUrl: string) => `List ${title} does not exist on ${siteUrl} — run Setup first (Setup tab → Run setup).`

/** 커넥터 결과 → ApiResult. 상태 코드는 오류 객체의 status 또는 메시지 속 4xx/5xx 에서 읽는다. */
function toResult(res: Awaited<ReturnType<SharePointHttpConnector['HttpRequest']>>): ApiResult {
  if (res.success) {
    // 일부 호스트는 응답을 { statusCode, body } 로 감싸서 성공으로 돌려준다
    const wrapped = res.data && typeof res.data === 'object' ? (res.data as { statusCode?: unknown }).statusCode : undefined
    if (typeof wrapped === 'number' && wrapped >= 400) return { ok: false, status: wrapped, message: errorText(res.data) ?? `SharePoint returned ${wrapped}`, data: res.data }
    return { ok: true, data: res.data }
  }
  const err = res.error as { message?: string; status?: number } | undefined
  const text = err?.message ?? 'The SharePoint connector returned an error'
  const status = err?.status ?? Number(text.match(/\b(4\d\d|5\d\d)\b/)?.[1])
  return { ok: false, status: Number.isFinite(status) ? status : undefined, message: text, data: res.data }
}

/** SharePoint 오류 본문(`odata.error` · `error`)의 메시지 */
function errorText(data: unknown): string | undefined {
  const v = unwrap(data) as Record<string, unknown> | undefined
  const e = (v?.['odata.error'] ?? v?.error) as { message?: { value?: string } | string } | undefined
  const m = typeof e?.message === 'string' ? e.message : e?.message?.value
  return m || undefined
}

/** 고유 열(RowKey)에 같은 값이 이미 있음 (SharePoint 는 500 으로 줄 때가 있다 — 일시 오류가 아니다) */
const isDuplicate = (r: ApiResult) => !r.ok && /duplicate value/i.test(r.message ?? '')

function isTransient(r: ApiResult): boolean {
  return !r.ok && !isDuplicate(r) && (r.status === 429 || (r.status !== undefined && r.status >= 500) || /throttl|too many requests|timeout|temporar|\b429\b|\b50[0-9]\b|0x8107140F/i.test(r.message ?? ''))
}

/** nometadata 본문을 받지 않는 사이트 → verbose(`__metadata`)로 다시 */
const wantsVerbose = (r: ApiResult) => !r.ok && !isDuplicate(r) && (r.status === 400 || /__metadata|odata=verbose|entity type|type name/i.test(r.message ?? ''))

/** 다음 페이지: nometadata `odata.nextLink` · `@odata.nextLink` · verbose `__next` (절대 주소 → 사이트 기준 `_api/...`) */
function nextUri(data: unknown): string | undefined {
  const v = unwrap(data)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const link = o['odata.nextLink'] ?? o['@odata.nextLink'] ?? o.__next
  if (typeof link !== 'string' || !link) return undefined
  const i = link.indexOf('_api/')
  return i >= 0 ? link.slice(i) : link
}

function readError(title: string, siteUrl: string, r: ApiResult): Error {
  const text = r.message ?? 'The SharePoint connector returned an error'
  // 없는 열을 $select 하면 400 "The field or property 'X' does not exist" — 리스트는 있다
  if (r.status === 400 || /field or property|column/i.test(text)) return new Error(`Could not read list ${title}: ${text} — run Setup again to add missing columns.`)
  if (isMissing(r)) return new Error(missingListMessage(title, siteUrl))
  return new Error(`Could not read list ${title}: ${text}`)
}

/**
 * 커넥터 기반 Sink. 읽기는 `$filter` + 페이지 이어 읽기, 쓰기는 항목 하나씩 차례로(스로틀링을 피한다):
 * 새 행 = POST `items`, 고칠 행 = POST `items(<id>)` + `X-HTTP-Method: MERGE` · `IF-MATCH: *` (준 열만 바꾼다, null = 열 비우기).
 * 실패한 항목은 세고 다음 항목으로 계속한다.
 */
export class ConnectorListSink implements Sink {
  readonly siteUrl: string
  private readonly override?: SharePointHttpConnector
  private readonly sleep: (ms: number) => Promise<void>
  private readonly onProgress?: (message: string) => void
  private connectorPromise?: Promise<SharePointHttpConnector>
  /** nometadata 쓰기가 거절되어 verbose 로 바꿨는지 (사이트 단위로 한 번 정한다) */
  private verbose = false
  private readonly entityTypes = new Map<string, string>()

  constructor(options: ConnectorSinkOptions) {
    this.siteUrl = options.siteUrl
    this.override = options.connector
    this.sleep = options.sleep ?? defaultSleep
    this.onProgress = options.onProgress
  }

  describe() {
    return `SharePoint ${this.siteUrl} (app connector)`
  }

  private connector(): Promise<SharePointHttpConnector> {
    // 호스트(Managed Runtime) 밖에서는 SDK 초기화가 실패할 수 있어 동적으로 불러온다 (spApi.ts 와 같은 방식)
    this.connectorPromise ??= this.override
      ? Promise.resolve(this.override)
      : import('../../../generated/index.ts').then((m) => (m as unknown as { SharePointService: SharePointHttpConnector }).SharePointService)
    return this.connectorPromise
  }

  private async once(req: ConnectorRequest, dataset: string): Promise<ApiResult> {
    try {
      return toResult(await (await this.connector()).HttpRequest(dataset, req))
    } catch (e) {
      return { ok: false, message: message(e) }
    }
  }

  /** 요청 하나 + 재시도 (일시 오류는 길게, 404 는 짧게). retried = 같은 요청을 다시 보냈는지 (앞 요청이 실제로는 처리됐을 수 있다) */
  private async send(req: ConnectorRequest, options: { dataset?: string; missingRetry?: readonly number[] } = {}): Promise<{ res: ApiResult; retried: boolean }> {
    const dataset = options.dataset ?? this.siteUrl
    const missingRetry = options.missingRetry ?? MISSING_RETRY_MS
    let res = await this.once(req, dataset)
    let retried = false
    let transient = 0
    let missing = 0
    while (!res.ok) {
      let wait: number
      if (isTransient(res) && transient < TRANSIENT_RETRY_MS.length) wait = TRANSIENT_RETRY_MS[transient++]
      else if (isMissing(res) && missing < missingRetry.length) wait = missingRetry[missing++]
      else break
      await this.sleep(wait)
      retried = true
      res = await this.once(req, dataset)
    }
    return { res, retried }
  }

  /** SharePoint REST 호출 하나 (재시도 포함). `dataset` 으로 다른 사이트(예: 테넌트 루트)를 부를 수 있다. */
  async request(req: ConnectorRequest, options: { dataset?: string; missingRetry?: readonly number[] } = {}): Promise<ApiResult> {
    return (await this.send(req, options)).res
  }

  private progress(text: string) {
    this.onProgress?.(text)
  }

  // ── 리스트 제목 단위의 일반 함수 ──────────────────────────────────────────
  /** 리스트 항목 전부(페이지 이어 읽기). 리스트가 없으면 "run Setup first" 오류를 던진다. `filter` 는 OData 식 그대로 (예: `Month eq '2026-11'`) */
  async readItems(listTitle: string, options: { select: readonly string[]; filter?: string }): Promise<Record<string, unknown>[]> {
    const params = [`$select=${options.select.join(',')}`, ...(options.filter ? [`$filter=${options.filter}`] : []), `$top=${PAGE_SIZE}`]
    const out: Record<string, unknown>[] = []
    const seen = new Set<string>()
    let uri: string | undefined = `${listUri(listTitle)}/items?${params.join('&')}`
    while (uri && !seen.has(uri)) {
      seen.add(uri)
      const { res } = await this.send({ method: 'GET', uri, headers: { Accept: NOMETADATA } })
      if (!res.ok) throw readError(listTitle, this.siteUrl, res)
      out.push(...collection(res.data))
      uri = nextUri(res.data)
    }
    return out
  }

  /** 새 항목. 일시 오류로 다시 보낸 뒤 "중복 값" 이 오면 앞 요청이 이미 만든 것이므로 성공으로 본다. */
  async createItem(listTitle: string, fields: Record<string, unknown>): Promise<ItemResult> {
    const { res, retried } = await this.postFields(listTitle, `${listUri(listTitle)}/items`, fields, {})
    if (res.ok) {
      const item = unwrap(res.data) as { ID?: unknown; Id?: unknown } | undefined
      const id = Number(item?.ID ?? item?.Id)
      return { ok: true, id: Number.isFinite(id) ? id : undefined }
    }
    if (retried && isDuplicate(res)) return { ok: true }
    return { ok: false, error: res.message ?? 'create failed' }
  }

  /** 준 열만 바꾼다 (MERGE). null = 그 열을 비운다. */
  async updateItem(listTitle: string, id: number, fields: Record<string, unknown>): Promise<ItemResult> {
    const { res } = await this.postFields(listTitle, `${listUri(listTitle)}/items(${id})`, fields, { 'X-HTTP-Method': 'MERGE', 'IF-MATCH': '*' })
    return res.ok ? { ok: true, id } : { ok: false, error: res.message ?? 'update failed' }
  }

  async deleteItem(listTitle: string, id: number): Promise<ItemResult> {
    const { res } = await this.send({ method: 'DELETE', uri: `${listUri(listTitle)}/items(${id})`, headers: { Accept: NOMETADATA, 'IF-MATCH': '*' } })
    return res.ok ? { ok: true, id } : { ok: false, error: res.message ?? 'delete failed' }
  }

  /** 쓰기 목록을 차례로 적용한다: id 없음 = 새 항목, id 있음 = 준 열만 수정. 실패는 세고 계속한다. */
  async writeOps(listTitle: string, ops: readonly WriteOp[]): Promise<WriteCounts> {
    const out: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
    for (const [i, op] of ops.entries()) {
      this.progress(`Writing ${listTitle}: ${i + 1} / ${ops.length}`)
      const r = op.id === undefined ? await this.createItem(listTitle, op.fields) : await this.updateItem(listTitle, op.id, op.fields)
      if (r.ok) {
        if (op.id === undefined) out.created++
        else out.updated++
      } else {
        out.failed++
        if (out.errors.length < MAX_ERRORS) out.errors.push(`${op.key}: ${r.error}`)
      }
    }
    return out
  }

  /** 리스트 항목의 엔터티 형식 (verbose 본문의 `__metadata.type`) */
  private async entityType(listTitle: string): Promise<string> {
    const known = this.entityTypes.get(listTitle)
    if (known) return known
    const { res } = await this.send({ method: 'GET', uri: `${listUri(listTitle)}?$select=ListItemEntityTypeFullName`, headers: { Accept: NOMETADATA } })
    const type = res.ok ? (unwrap(res.data) as { ListItemEntityTypeFullName?: unknown } | undefined)?.ListItemEntityTypeFullName : undefined
    if (typeof type !== 'string' || !type) throw new Error(`Could not read the item type of ${listTitle}: ${res.message ?? 'no ListItemEntityTypeFullName'}`)
    this.entityTypes.set(listTitle, type)
    return type
  }

  /** 필드 JSON 을 POST 한다: nometadata 먼저, 거절되면 verbose(`__metadata`)로 한 번 더 — 되면 이후로는 verbose 만 쓴다. */
  private async postFields(listTitle: string, uri: string, fields: Record<string, unknown>, extra: Record<string, string>): Promise<{ res: ApiResult; retried: boolean }> {
    const attempt = async (verbose: boolean) => {
      const type = verbose ? VERBOSE : NOMETADATA
      const body = verbose ? { __metadata: { type: await this.entityType(listTitle) }, ...fields } : fields
      return this.send({ method: 'POST', uri, headers: { Accept: type, 'Content-Type': type, ...extra }, body: JSON.stringify(body) })
    }
    if (this.verbose) {
      try {
        return await attempt(true)
      } catch (e) {
        return { res: { ok: false, message: message(e) }, retried: false }
      }
    }
    const first = await attempt(false)
    if (first.res.ok || !wantsVerbose(first.res)) return first
    try {
      const second = await attempt(true)
      if (!second.res.ok) return { res: first.res, retried: first.retried || second.retried }
      this.verbose = true
      return { res: second.res, retried: first.retried || second.retried }
    } catch {
      return first
    }
  }

  // ── Sink (법인 리스트 FinOps_<법인> · 유럽 권역 FinOps_AllOrg) ───────────────
  async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
    const title = dataListTitle(corp)
    this.progress(`Reading ${title} (${month})`)
    const items = await this.readItems(title, { select: USAGE_SELECT, filter: `Month eq '${q(month)}'` })
    return items.map((item) => itemToUsage(item)).filter((r): r is UsageRow => r !== null && r.month === month)
  }

  async readRegion(month: string): Promise<RegionRow[]> {
    this.progress(`Reading ${ORG_LIST_TITLE} (${month})`)
    const items = await this.readItems(ORG_LIST_TITLE, { select: REGION_SELECT, filter: `Month eq '${q(month)}'` })
    return items.map((item) => itemToRegion(item)).filter((r): r is RegionRow => r !== null && r.month === month)
  }

  write(list: string, ops: WriteOp[]): Promise<WriteCounts> {
    return this.writeOps(list, ops)
  }
}
