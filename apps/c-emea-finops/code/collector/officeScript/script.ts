// 수집기 스크립트 — Excel 「스크립트 실행」(Office Script)으로 묶인다. 나중에 워크플로 Code 노드로 바꿀 때는 run(inputJson) 만 옮기면 된다.
// 워크플로는 이 스크립트를 needs 가 없어질 때까지 되풀이해 부르고, 그 사이에 needs 의 HTTP 호출을 실행해 응답을 responses 에 더한다.
// 계산은 기존 수집기 그대로: collect(리플레이 API) → writeResult(리플레이 Sink) — planWrites · diffFields · applyOps · planRegion 을 그대로 탄다.
//   0. 법인 표: input.tables.domainTable 이 없으면 사이트의 FinOps_Entities 를 먼저 읽어 법인 코드 · 메일 도메인 · 구독을 정한다 (코드에 고정된 법인 없음).
//   1. 읽기: 수집기 API · 사이트 · 리스트 ID · 리스트 항목을 needs 로 낸다 (stage = read). 이때는 쓰지 않는다.
//   2. 쓰기: 읽기가 끝나면 법인 리스트 쓰기를 $batch needs 로 낸다 (stage = write). 받은 $batch 응답으로 실제 건수를 센다
//      (429 · 503 · 504 로 실패한 하위 요청만 다음 시도로 · 응답을 받은 요청은 다시 내지 않는다).
//   3. 법인 리스트 쓰기가 모두 끝나면 실제 결과로 FinOps_AllOrg 를 계산해 같은 방법으로 쓴다 (읽기 · 쓰기에 실패한 법인은 이전 행 유지).
//   4. needs 가 없으면 done — 수집기와 같은 보고(reports) · 단계(steps) · 경고(warnings) + 검증용 checks.
import { collect, collectionWindow, type StepReport } from '../collect.ts'
import { writeResult, type ListWriteReport, type WriteCounts, type WriteOp } from '../sink.ts'
import { entitiesFromTables, setEntities, type CountryCode } from '../../src/config/countries.ts'
import { ENTITIES_LIST_TITLE, ORG_LIST_TITLE } from '../../src/data/schema.ts'
import { Replay, ReplaySink, WriteBudget, batchWrites, collectOptions, errorMessage, parseInput, plannedCounts, replayApi, type Need, type ScriptInput } from './replay.ts'

export interface CollectWindow {
  days: string[]
  months: string[]
}

/** 아직 받지 못한 HTTP 응답이 있다 → 워크플로가 needs 를 호출해 responses 에 더하고 같은 입력으로 다시 부른다 */
export interface NeedsOutput {
  status: 'needs'
  /** read = 아직 읽는 중 (쓰기 없음) · write = 리스트 쓰기 ($batch) */
  stage: 'read' | 'write'
  window: CollectWindow
  needs: Need[]
  /** 크기 상한(maxWriteBytes)을 넘어 다음 실행으로 미룬 쓰기 요청 수 */
  deferred?: number
}

export interface ErrorOutput {
  status: 'error'
  error: string
}

export interface PlanCounts {
  posts: number
  patches: number
  unchanged: number
}

export interface CollectorChecks extends PlanCounts {
  /** 법인별 이번 수집 행 수 (사용자 행 + 정책 행 + 법인 월 요약 행) */
  usageRows: Record<string, number>
  /** 법인별 이번에 수집한 날의 크레딧 합 */
  credits: Record<string, number>
  /** 응답을 받은 날 (이 날들의 값만 덮어쓴다) */
  collectedDays: string[]
  /** Azure 청구에 반영된 마지막 사용일 (Costs 단계 · 법인 공통). collectedDays 중 이보다 늦은 날은 청구 대기. 비용을 못 읽었으면 없음 */
  billedThrough?: string
  activeCorps: CountryCode[]
  unclassified: Record<string, number>
  unconfirmed: Record<string, number>
  /** FinOps_AllOrg 쓰기 계획 (posts · patches · unchanged — 위 세 값은 법인 리스트 합) */
  orgChecks: PlanCounts
  /** 실패한 쓰기 합 (reports 의 failed 합) — 0 이 아니면 reports 의 errors · notes 를 본다 */
  failed: number
}

export interface CollectorOutput {
  status: 'done'
  window: CollectWindow
  /** 수집기 보고와 같은 모양 — 받은 $batch 응답으로 센 실제 건수 (FinOps_AllOrg 는 notes 포함) */
  reports: ListWriteReport[]
  steps: StepReport[]
  warnings: string[]
  checks: CollectorChecks
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6

function planCounts(ops: readonly WriteOp[] | undefined, unchanged: number): PlanCounts {
  let posts = 0
  let patches = 0
  if (ops) {
    for (const o of ops) {
      if (o.id === undefined) posts++
      else patches++
    }
  }
  return { posts, patches, unchanged }
}

export async function collectorScript(input: ScriptInput): Promise<CollectorOutput | NeedsOutput> {
  const replay = new Replay(input.responses, input.site)
  if (input.tables.domainTable) setEntities(entitiesFromTables(input.tables.domainTable, input.tables.subscriptionTable))
  else {
    const entities = replay.entities()
    if (entities === undefined) return { status: 'needs', stage: 'read', window: collectionWindow(collectOptions(input)), needs: replay.needs }
    const { invalid } = setEntities(entities)
    if (!entities.length || invalid.length === entities.length) throw new Error(`${ENTITIES_LIST_TITLE} has no valid entity — open the app's Setup tab and add your entities.`)
  }
  const options = collectOptions(input)
  const result = await collect(replayApi(replay, input.directory === 'needed' ? collectionWindow(options) : undefined), options)
  const budget = new WriteBudget(input.maxWriteBytes)
  let corpWaiting = false
  // 읽는 중이면 쓰지 않고 계획 건수로 계산만 끝낸다 (다음 needs 를 찾으려고). 법인 리스트 쓰기가 덜 끝났으면 FinOps_AllOrg 도 아직 쓰지 않는다.
  const respond = async (list: string, ops: WriteOp[]): Promise<WriteCounts> => {
    if (replay.reading()) return plannedCounts(ops)
    const orgChecks = list === ORG_LIST_TITLE
    if (orgChecks && corpWaiting) return plannedCounts(ops)
    const w = await batchWrites(replay, list, ops, budget)
    if (!w.waiting) return w.counts
    if (!orgChecks) corpWaiting = true
    return plannedCounts(ops)
  }
  const sink = new ReplaySink(replay, respond)
  const reports = await writeResult(sink, result)
  if (replay.needs.length) {
    const needs: NeedsOutput = { status: 'needs', stage: replay.reading() ? 'read' : 'write', window: result.window, needs: replay.needs }
    if (budget.deferred) needs.deferred = budget.deferred
    return needs
  }

  const usageRows: Record<string, number> = {}
  const credits: Record<string, number> = {}
  let billedThrough: string | undefined
  for (const u of result.usage) {
    const billed = u.row.billedThrough
    if (billed && (!billedThrough || billed > billedThrough)) billedThrough = billed
    let sum = 0
    for (const k of Object.keys(u.row.dailyCredits)) sum += u.row.dailyCredits[k]
    usageRows[u.corp] = (usageRows[u.corp] ?? 0) + 1
    credits[u.corp] = round6((credits[u.corp] ?? 0) + sum)
  }
  const corp: PlanCounts = { posts: 0, patches: 0, unchanged: 0 }
  let orgChecks: PlanCounts = { posts: 0, patches: 0, unchanged: 0 }
  let failed = 0
  for (const r of reports) {
    failed += r.failed
    const plan = planCounts(sink.written.get(r.list), r.unchanged)
    if (r.list === ORG_LIST_TITLE) orgChecks = plan
    else {
      corp.posts += plan.posts
      corp.patches += plan.patches
      corp.unchanged += plan.unchanged
    }
  }
  return {
    status: 'done',
    window: result.window,
    reports,
    steps: result.steps,
    warnings: result.warnings,
    checks: {
      usageRows,
      credits,
      collectedDays: result.collected.userDays,
      ...(billedThrough ? { billedThrough } : {}),
      activeCorps: result.activeCorps,
      unclassified: result.unclassified,
      unconfirmed: result.unconfirmed,
      ...corp,
      orgChecks,
      failed,
    },
  }
}

/** Office Script main · 워크플로 Code 노드가 부르는 순수 함수: JSON 문자열 → JSON 문자열. 던지지 않는다 (status = error) */
export async function run(input: string): Promise<string> {
  try {
    return JSON.stringify(await collectorScript(parseInput(input)))
  } catch (e) {
    const out: ErrorOutput = { status: 'error', error: errorMessage(e) }
    return JSON.stringify(out)
  }
}
