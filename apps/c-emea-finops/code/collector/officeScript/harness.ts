// 테스트 · 측정 전용 — 워크플로(HTTP 노드)를 흉내 낸다. 스크립트에 묶이지 않는다.
// - 수집기 API(픽스처 · 합성 데이터)의 값을 실제 응답 모양(페이지 · 다음 링크 · HTTP 노드 출력 { statusCode, body })으로 돌려준다
// - SharePoint: MemorySink 를 실제 사이트처럼 — 사이트 · 리스트 ID(`site` · `lists`), 항목 읽기(`items|<리스트>|<월>`), Graph $batch 쓰기(`write|…`)
import type { CollectorApi, CostQueryRequest, CostQueryResult, GraphUser } from '../types.ts'
import type { MemorySink, WriteCounts, WriteOp } from '../sink.ts'
import { BATCH_SIZE, WRITE_ATTEMPTS, errorMessage, isList, isObject, itemFieldNames, type Need, type SiteRef } from './replay.ts'

/** 묶은 스크립트 · 원본 스크립트의 run — JSON 문자열 → JSON 문자열 */
export type ScriptRun = (input: string) => Promise<string>

/** 실패시킬 쓰기: 리스트 · 그 리스트 쓰기 목록 안의 순번 · 시도(0부터) → HTTP 상태 · 메시지 */
export type WriteFailure = (list: string, index: number, attempt: number) => { status: number; message: string } | undefined

export interface WorkflowOptions {
  api: CollectorApi
  /** 워크플로가 읽고 쓰는 SharePoint 사이트 (리스트 = MemorySink 의 리스트, 리스트 ID = `list-<제목>`) */
  sink: MemorySink
  /** OData 페이지 크기 — 작게 주면 다음 링크를 따라간 여러 페이지로 넘긴다 */
  pageSize?: number
  /** 둘째 페이지마다 (그리고 $batch 응답은 늘) HTTP 노드 출력 그대로({ statusCode: 200, body: JSON 문자열 }) 넘긴다 */
  envelope?: boolean
  /** 이 호출의 응답을 바꾼다 (오류 흉내) — undefined 면 보통 응답 */
  override?: (need: Need) => unknown
  /** $batch 하위 요청을 실패시킨다 */
  fail?: WriteFailure
  /**
   * 워크플로가 리스트 쓰기 $batch 응답을 줄여 넘긴다 (하위 응답마다 id · status 와 실패 본문의 error 만) — 「응답 줄이기」 노드 흉내.
   * 스크립트는 하위 응답의 id · status · error.message 만 쓴다
   */
  trimWrites?: boolean
  /** 사용자 찾기(directory = needed) 하위 요청을 실패시킨다 */
  lookupFail?: LookupFailure
  /** 법인 사용자 수(directory = needed) 하위 요청을 실패시킨다 */
  countFail?: LookupFailure
}

const NEXT = 'https://example.invalid/next-page'
const LIST_ID = 'list-'

/** 사이트 · 리스트 ID 를 입력으로 바로 준다 (site · lists 호출 없음) */
export function memorySite(sink: MemorySink): SiteRef {
  const listIds: Record<string, string> = {}
  for (const title of sink.lists.keys()) listIds[title] = `${LIST_ID}${title}`
  return { siteId: 'site-memory', listIds, siteUrl: 'memory' }
}
function odataPages(values: readonly unknown[], o: WorkflowOptions, style: 'odata' | 'retail' = 'odata'): unknown[] {
  const size = o.pageSize ?? Number.MAX_SAFE_INTEGER
  const out: unknown[] = []
  for (let i = 0; i === 0 || i < values.length; i += size) {
    const chunk = values.slice(i, i + size)
    const more = i + size < values.length
    const page = style === 'retail' ? { Items: chunk, NextPageLink: more ? NEXT : null, Count: chunk.length } : more ? { value: chunk, '@odata.nextLink': NEXT } : { value: chunk }
    out.push(o.envelope && out.length % 2 === 1 ? { statusCode: 200, headers: {}, body: JSON.stringify(page) } : page)
  }
  return out
}

function costPages(res: CostQueryResult, o: WorkflowOptions): unknown[] {
  const size = o.pageSize ?? Number.MAX_SAFE_INTEGER
  const out: unknown[] = []
  for (let i = 0; i === 0 || i < res.rows.length; i += size) {
    const more = i + size < res.rows.length
    out.push({ id: 'query', type: 'Microsoft.CostManagement/query', properties: { nextLink: more ? NEXT : null, columns: res.columns, rows: res.rows.slice(i, i + size) } })
  }
  return out
}

/** SharePoint 리스트의 그 달 항목 (Graph listItem 모양, $select 한 열만). 달이 없으면 (법인 표 FinOps_Entities) 모든 항목 */
export function memoryItems(sink: MemorySink, list: string, month?: string): unknown[] {
  const items = sink.lists.get(list)
  if (!items) throw new Error(`no list ${list} on memory`)
  const names = itemFieldNames(list)
  const out: unknown[] = []
  for (const [id, f] of items) {
    if (month !== undefined && f.Month !== month) continue
    const fields: Record<string, unknown> = { '@odata.etag': `"${id},1"` }
    for (const n of names) if (f[n] !== undefined) fields[n] = f[n]
    out.push({ '@odata.etag': `"${id},1"`, id: String(id), lastModifiedDateTime: f.Modified, fields })
  }
  return out
}

/** $batch 하위 요청 하나를 MemorySink 에 실행 → Graph 하위 응답 (본문은 실제 Graph 와 비슷하게: POST = 새 항목, PATCH = 바뀐 뒤의 필드) */
async function execute(sink: MemorySink, list: string, op: WriteOp, index: number, attempt: number, fail?: WriteFailure): Promise<{ status: number; body: unknown }> {
  const f = fail ? fail(list, index, attempt) : undefined
  if (f) return { status: f.status, body: { error: { code: 'generalException', message: f.message } } }
  const items = sink.lists.get(list)
  if (!items) return { status: 404, body: { error: { code: 'itemNotFound', message: `list ${list} not found` } } }
  const c = await sink.write(list, [op])
  if (c.failed) return { status: 404, body: { error: { code: 'itemNotFound', message: (c.errors[0] ?? '').replace(/^404 /, '') } } }
  const id = op.id ?? Math.max(...items.keys())
  const fields: Record<string, unknown> = { '@odata.etag': `"${id},1"`, ...(items.get(id) ?? {}), id: String(id) }
  return op.id === undefined
    ? { status: 201, body: { '@odata.etag': `"${id},1"`, id: String(id), createdDateTime: fields.Modified, lastModifiedDateTime: fields.Modified, fields } }
    : { status: 200, body: fields }
}

/** Graph `POST /v1.0/$batch` 흉내: 요청 순서대로 실행하고 응답은 거꾸로 돌려준다 (실제 Graph 도 순서를 보장하지 않는다) */
export async function runBatch(sink: MemorySink, body: unknown, attempt: number, fail?: WriteFailure): Promise<{ responses: unknown[] }> {
  const requests = isObject(body) && isList(body.requests) ? body.requests : []
  const responses: unknown[] = []
  for (const req of requests) {
    if (!isObject(req)) continue
    const id = String(req.id)
    const m = new RegExp(`^/sites/[^/]+/lists/${LIST_ID}([^/]+)/items(?:/(\\d+)/fields)?$`).exec(String(req.url))
    if (!m) {
      responses.push({ id, status: 400, body: { error: { code: 'invalidRequest', message: `bad url ${String(req.url)}` } } })
      continue
    }
    const op: WriteOp =
      req.method === 'POST'
        ? { key: '', fields: isObject(req.body) && isObject(req.body.fields) ? req.body.fields : {} }
        : { id: Number(m[2]), key: '', fields: isObject(req.body) ? req.body : {} }
    const r = await execute(sink, m[1], op, Number(id), attempt, fail)
    responses.push({ id, status: r.status, body: r.body })
  }
  return { responses: responses.reverse() }
}

/** 「응답 줄이기」 노드와 같은 모양: 성공(< 300) 하위 응답 → { id, status } · 실패는 그대로 */
export function trimBatch(res: { responses: unknown[] }): { responses: unknown[] } {
  return {
    responses: res.responses.map((r) => {
      const x = isObject(r) ? r : {}
      const status = typeof x.status === 'number' ? x.status : 0
      return status < 300 ? { id: String(x.id), status } : r
    }),
  }
}

/** 테넌트 사용자 (소문자 ID → 사용자) — 워크플로 옵션마다 한 번만 만든다 */
const tenantOf = new WeakMap<WorkflowOptions, Promise<Map<string, GraphUser>>>()
function tenant(o: WorkflowOptions): Promise<Map<string, GraphUser>> {
  let t = tenantOf.get(o)
  if (!t) {
    t = o.api.users().then((users) => new Map(users.map((u) => [u.id.toLowerCase(), u])))
    tenantOf.set(o, t)
  }
  return t
}

/** 사용자 찾기 하위 요청 하나에 실패를 줄 때: 시도(0부터) · 하위 요청 id → HTTP 상태 */
export type LookupFailure = (attempt: number, requestId: string) => number | undefined

/** Graph `POST /v1.0/$batch` 의 `GET /users?$filter=id in (…)` 하위 요청들 → 사용자 목록 (없는 ID 는 빠진다 · 응답은 거꾸로) */
export async function runLookup(o: WorkflowOptions, body: unknown, attempt = 0, fail?: LookupFailure): Promise<{ responses: unknown[] }> {
  const users = await tenant(o)
  const requests = isObject(body) && isList(body.requests) ? body.requests : []
  const responses: unknown[] = []
  for (const req of requests) {
    if (!isObject(req)) continue
    const id = String(req.id)
    const status = fail ? fail(attempt, id) : undefined
    if (status !== undefined) {
      responses.push({ id, status, body: { error: { code: 'TooManyRequests', message: `lookup failed (${status})` } } })
      continue
    }
    const m = /^\/users\?\$filter=([^&]+)&\$select=id,displayName,mail,userPrincipalName,department$/.exec(String(req.url))
    const ids = m ? [...decodeURIComponent(m[1]).matchAll(/'([^']+)'/g)].map((x) => x[1].toLowerCase()) : []
    if (!m || req.method !== 'GET' || ids.length === 0 || ids.length > 15) {
      responses.push({ id, status: 400, body: { error: { code: 'BadRequest', message: `bad lookup ${String(req.url)}` } } })
      continue
    }
    const value: GraphUser[] = []
    for (const u of ids) {
      const found = users.get(u)
      if (found) value.push(found)
    }
    responses.push({ id, status: 200, headers: { 'Content-Type': 'application/json' }, body: { '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#users(id,displayName,mail,userPrincipalName,department)', value } })
  }
  return { responses: responses.reverse() }
}

/** Graph `POST /v1.0/$batch` 의 `GET /users?$filter=endswith(mail,'@도메인')&$count=true` 하위 요청들 → 메일이 그 도메인인 사용자 수 (응답은 거꾸로) */
export async function runCount(o: WorkflowOptions, body: unknown, attempt = 0, fail?: LookupFailure): Promise<{ responses: unknown[] }> {
  const users = [...(await tenant(o)).values()]
  const requests = isObject(body) && isList(body.requests) ? body.requests : []
  const responses: unknown[] = []
  for (const req of requests) {
    if (!isObject(req)) continue
    const id = String(req.id)
    const status = fail ? fail(attempt, id) : undefined
    if (status !== undefined) {
      responses.push({ id, status, body: { error: { code: 'TooManyRequests', message: `count failed (${status})` } } })
      continue
    }
    const m = /^\/users\?\$filter=([^&]+)&\$count=true&\$top=1&\$select=id$/.exec(String(req.url))
    const filter = m ? decodeURIComponent(m[1]) : ''
    const byMail = /^endswith\(mail,'@([^']+)'\)$/.exec(filter)
    const byUpn = /^mail eq null and endswith\(userPrincipalName,'@([^']+)'\)$/.exec(filter)
    const d = byMail ?? byUpn
    const headers = isObject(req.headers) ? req.headers : {}
    if (!d || req.method !== 'GET' || headers.ConsistencyLevel !== 'eventual') {
      responses.push({ id, status: 400, body: { error: { code: 'BadRequest', message: `bad count ${String(req.url)}` } } })
      continue
    }
    const suffix = `@${d[1].toLowerCase()}`
    const hits = users.filter((u) => (byMail ? (u.mail ?? '') : u.mail ? '' : (u.userPrincipalName ?? '')).toLowerCase().endsWith(suffix))
    responses.push({ id, status: 200, headers: { 'Content-Type': 'application/json' }, body: { '@odata.count': hits.length, value: hits.slice(0, 1).map((u) => ({ id: u.id })) } })
  }
  return { responses: responses.reverse() }
}

/** HTTP 노드 하나: need → responses[need.key] 에 넣을 값 (페이지 배열 · 한 페이지 · 오류) */
export async function respond(need: Need, o: WorkflowOptions): Promise<unknown> {
  const custom = o.override ? o.override(need) : undefined
  if (custom !== undefined) return custom
  const [, a = '', b = '', c = ''] = need.key.split('|')
  try {
    switch (need.call) {
      case 'users':
        return odataPages(await o.api.users(), o)
      case 'userUsage':
        return odataPages(await o.api.userUsage(a), o)
      case 'policies':
        return odataPages(await o.api.policies(), o)
      case 'assignedGroups':
        return odataPages(await o.api.assignedGroups(a), o)
      case 'groupMemberIds':
        return odataPages(
          (await o.api.groupMembers(a)).map((u) => ({ '@odata.type': '#microsoft.graph.user', id: u.id, mail: u.mail ?? null, userPrincipalName: u.userPrincipalName ?? null })),
          o,
        )
      case 'subscriptions':
        return odataPages(await o.api.subscriptions(), o)
      case 'costQuery':
        return costPages(await o.api.costQuery(a, need.body as CostQueryRequest), o)
      case 'retailPrices':
        return odataPages(await o.api.retailPrices(), o, 'retail')
      case 'reservations':
        return odataPages(await o.api.reservations(), o)
      case 'reservationSummaries':
        return odataPages(await o.api.reservationSummaries(a, b), o)
      case 'site':
        return { id: 'site-memory', displayName: 'memory', webUrl: need.site }
      case 'lists':
        return odataPages([...o.sink.lists.keys()].map((title) => ({ id: `${LIST_ID}${title}`, displayName: title })), o)
      case 'items':
        return odataPages(memoryItems(o.sink, need.list ?? '', need.month), o)
      case 'batch': {
        const res = await runBatch(o.sink, need.body, Number(c), o.fail)
        const sent = o.trimWrites ? trimBatch(res) : res
        return o.envelope ? { statusCode: 200, headers: {}, body: JSON.stringify(sent) } : sent
      }
      case 'usersById': {
        const res = await runLookup(o, need.body, Number(b), o.lookupFail)
        return o.envelope ? { statusCode: 200, headers: {}, body: JSON.stringify(res) } : res
      }
      case 'corpUserCount': {
        const res = await runCount(o, need.body, Number(b), o.countFail)
        return o.envelope ? { statusCode: 200, headers: {}, body: JSON.stringify(res) } : res
      }
      case 'userCount': {
        const users = [...(await tenant(o)).values()]
        return { '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#users(id)', '@odata.count': users.length, value: users.slice(0, 1).map((u) => ({ id: u.id })) }
      }
    }
  } catch (e) {
    return { error: { message: errorMessage(e) } }
  }
  throw new Error(`unknown call ${need.call}`)
}

export interface RoundTrace {
  /** needs 출력의 stage (read · write) — 마지막(done · error) 실행은 없음 */
  stage?: string
  needs: number
  deferred: number
  inputBytes: number
  outputBytes: number
}

export interface ScriptRound {
  output: Record<string, unknown>
  /** 마지막 실행의 입력 · 출력 (JSON 문자열) */
  input: string
  outputText: string
  /** needs 를 채워 다시 부른 횟수 포함 실행 횟수 */
  rounds: number
  responses: Record<string, unknown>
  /** 스크립트가 요청한 호출 (요청한 순서 = 워크플로가 실행한 순서) */
  asked: Need[]
  trace: RoundTrace[]
}

const utf8 = new TextEncoder()

/**
 * 워크플로의 Do-until: 스크립트가 needs 를 내면 HTTP 노드로 받아 responses 에 더하고 다시 부른다.
 * 이미 응답이 있는 호출을 다시 요청하면 던진다 (같은 쓰기를 두 번 보내면 안 된다).
 */
export async function runWithNeeds(
  run: ScriptRun,
  input: Record<string, unknown>,
  o: WorkflowOptions,
  responses: Record<string, unknown> = {},
  maxRounds = 40,
): Promise<ScriptRound> {
  const asked: Need[] = []
  const trace: RoundTrace[] = []
  for (let round = 1; round <= maxRounds; round++) {
    const text = JSON.stringify({ ...input, responses })
    const outputText = await run(text)
    const output = JSON.parse(outputText) as Record<string, unknown>
    const step: RoundTrace = { needs: 0, deferred: 0, inputBytes: utf8.encode(text).length, outputBytes: utf8.encode(outputText).length }
    trace.push(step)
    if (output.status !== 'needs') return { output, input: text, outputText, rounds: round, responses, asked, trace }
    const needs = output.needs as Need[]
    step.stage = String(output.stage)
    step.needs = needs.length
    step.deferred = typeof output.deferred === 'number' ? output.deferred : 0
    for (const need of needs) {
      if (need.key in responses) throw new Error(`round ${round}: the script asked again for ${need.key}, which already has a response`)
      asked.push(need)
      responses[need.key] = await respond(need, o)
    }
  }
  throw new Error(`the script kept asking for responses after ${maxRounds} rounds`)
}

/**
 * 기존 수집기 쪽 쓰기 — GraphListSink.write 와 같은 규칙 · 문구 (20건씩 $batch, 429 · 503 · 504 는 그 요청만 6번째 시도까지).
 * 하위 요청은 runBatch 와 같이 MemorySink 에 실행하고 응답을 거꾸로 받는다. down 이면 $batch 자체가 500.
 */
export async function executeOps(sink: MemorySink, list: string, ops: readonly WriteOp[], fail?: WriteFailure, down?: string): Promise<WriteCounts> {
  const result: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
  const add = (n: number, msg: string) => {
    result.failed += n
    if (result.errors.length < 5) result.errors.push(msg)
  }
  for (let i = 0; i < ops.length; i += BATCH_SIZE) {
    let pending = ops.slice(i, i + BATCH_SIZE).map((op, k) => ({ index: i + k, op }))
    for (let attempt = 0; pending.length > 0 && attempt < WRITE_ATTEMPTS; attempt++) {
      if (down !== undefined) {
        add(pending.length, `batch 500 ${down}`.trim())
        pending = []
        break
      }
      const answers: { p: (typeof pending)[number]; status: number; body: unknown }[] = []
      for (const p of pending) answers.push({ p, ...(await execute(sink, list, p.op, p.index, attempt, fail)) })
      const retry: typeof pending = []
      for (const r of answers.reverse()) {
        if (r.status >= 200 && r.status < 300) {
          if (r.p.op.id === undefined) result.created++
          else result.updated++
        } else if (r.status === 429 || r.status === 503 || r.status === 504) retry.push(r.p)
        else {
          const body = r.body as { error?: { message?: string } }
          add(1, `${r.status} ${body.error?.message ?? ''}`.trim())
        }
      }
      pending = retry
    }
    if (pending.length) add(pending.length, `still throttled after retries (${pending.length})`)
  }
  return result
}