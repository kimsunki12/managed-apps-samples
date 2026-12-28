// 데모 전용 예시 데이터: 실제 수집기 파이프라인(collect → writeResult)을 내장 픽스처로 돌려, 앱의 SharePoint 커넥터로 법인 리스트에 넣고 지운다.
// 데모 테넌트에서는 실제 수집이 안 된다(Copilot 비용 API 403, Azure 구독 없음) — 화면 확인용 데이터가 필요할 때만 쓴다. 운영 테넌트에서는 쓰지 않는다.
import { collect, type CollectOptions, type CollectResult } from '../../../collector/collect.ts'
import { FIXTURE_TABLES, createFixtureApi } from '../../../collector/fixtures.ts'
import { writeRegion } from '../../../collector/region.ts'
import { writeResult, type ListWriteReport } from '../../../collector/sink.ts'
import { COUNTRY_CODES, type CountryCode } from '../../config/countries.ts'
import { addDays, addMonths, eachDay, monthOf, monthStart, toIso } from '../../domain/dates.ts'
import { ORG_LIST_TITLE, dataListTitle, parseRowKey, type UsageRow } from '../schema.ts'
import { getSiteUrl } from '../siteConfig.ts'
import { ConnectorListSink, type SharePointHttpConnector } from './connectorSink.ts'

export interface SampleDataOptions {
  /** 기본: 앱이 읽는 사이트 (getSiteUrl) */
  siteUrl?: string
  /** 테스트용 가짜 커넥터 */
  connector?: SharePointHttpConnector
  /** 기준일(UTC) YYYY-MM-DD — 기본은 오늘 */
  today?: string
  sleep?: (ms: number) => Promise<void>
  onProgress?: (message: string) => void
}

export interface LoadSampleReport {
  siteUrl: string
  today: string
  window: { days: string[]; months: string[] }
  /** 리스트별 결과 (writeResult 그대로) */
  lists: ListWriteReport[]
  /** 픽스처 수집 단계 오류 (보통 없음) */
  stepErrors: string[]
}

export interface ClearListReport {
  list: string
  deleted: number
  /** 지우지 못한 행 수 */
  failed: number
  /** 지우기 실패 · 리스트를 읽지 못함(없음 → "run Setup first") */
  errors: string[]
}

export interface ClearSampleReport {
  siteUrl: string
  lists: ClearListReport[]
  /** FinOps_AllOrg 를 남은 법인 행으로 다시 만든 결과 (지운 뒤). 유럽 리스트를 읽지 못했으면 null */
  region: ListWriteReport | null
}

/** 예시 데이터의 월 수: 지난 달 + 이번 달 */
const SAMPLE_MONTHS = 2
const MAX_ERRORS = 5
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 지난 달 1일 ~ 어제의 모든 날 + 2개월 (backfillMonths 는 쓰지 않는다 — days 를 직접 계산) */
export function sampleCollectOptions(today: string): CollectOptions {
  const first = monthStart(addMonths(monthOf(today), -(SAMPLE_MONTHS - 1)))
  return { today, days: eachDay(first, addDays(today, -1)).length, months: SAMPLE_MONTHS }
}

/** 픽스처로 수집기를 돌린 결과 (네트워크 없음). 법인 판정은 픽스처 도메인 표(example.com — 확인 법인 6개: ENT08 · ENT05 · ENT18 · ENT07 · ENT04 · ENT12) */
export function collectSample(today: string): Promise<CollectResult> {
  return collect(createFixtureApi(today), { ...sampleCollectOptions(today), ...FIXTURE_TABLES })
}

function makeSink(options: SampleDataOptions, siteUrl: string): ConnectorListSink {
  return new ConnectorListSink({ siteUrl, connector: options.connector, sleep: options.sleep, onProgress: options.onProgress })
}

/** 예시 데이터 넣기: 수집기와 같은 합치기 규칙으로 법인 리스트에 쓰고, 조직 리스트 FinOps_AllOrg(법인 행 + 합계 행)도 갱신한다. 다시 실행하면 바뀌는 것이 없다(멱등). */
export async function loadSampleData(options: SampleDataOptions = {}): Promise<LoadSampleReport> {
  const today = options.today ?? toIso(new Date())
  const siteUrl = options.siteUrl ?? getSiteUrl()
  options.onProgress?.('Generating sample data')
  const result = await collectSample(today)
  const lists = await writeResult(makeSink(options, siteUrl), result)
  return { siteUrl, today, window: result.window, lists, stepErrors: result.steps.filter((s) => s.error).map((s) => `${s.step}: ${s.error}`) }
}

/** 예시 데이터가 쓰는 사용자 · 정책 ID (소문자) — 픽스처에서 읽는다 */
async function sampleIds(): Promise<{ users: Set<string>; policies: Set<string> }> {
  const api = createFixtureApi()
  return {
    users: new Set((await api.users()).map((u) => u.id.toLowerCase())),
    policies: new Set((await api.policies()).map((p) => p.id.toLowerCase())),
  }
}

/**
 * 지우기 규칙 — 다음 중 하나면 예시 데이터 행으로 본다:
 * 1) RowKey 의 사용자 ID 또는 UserId 열이 픽스처 사용자, 2) RowKey 의 정책 ID 가 픽스처 정책 (`policy:<id>` 행 포함),
 * 3) 법인 월 요약 행 `<YYYY-MM>|corp` (모든 월) — 데모 사이트에서는 예시 데이터만 이 행을 쓴다. 운영에서는 수집기가 쓰므로 운영에서 쓰면 안 된다.
 */
function isSampleItem(item: Record<string, unknown>, ids: { users: Set<string>; policies: Set<string> }): boolean {
  const key = parseRowKey(typeof item.RowKey === 'string' ? item.RowKey : '')
  if (key?.kind === 'corp') return true
  const users = [key?.userId, item.UserId].map((v) => (typeof v === 'string' ? v.toLowerCase() : ''))
  if (users.some((u) => u && ids.users.has(u))) return true
  return key?.policyId !== undefined && ids.policies.has(key.policyId.toLowerCase())
}

/**
 * 예시 데이터 지우기: 18개 FinOps_<법인> 리스트에서 예시 행만 지운다. FinOps_Inputs_<법인> 은 건드리지 않는다.
 * 그다음 FinOps_AllOrg(법인 리스트에서 계산한 리스트)를 비우고, 그 달들의 남은 법인 행(실제 수집분)으로 다시 만든다.
 */
export async function clearSampleData(options: SampleDataOptions = {}): Promise<ClearSampleReport> {
  const siteUrl = options.siteUrl ?? getSiteUrl()
  const sink = makeSink(options, siteUrl)
  const ids = await sampleIds()
  const lists: ClearListReport[] = []
  for (const corp of COUNTRY_CODES) {
    const list = dataListTitle(corp)
    const report: ClearListReport = { list, deleted: 0, failed: 0, errors: [] }
    lists.push(report)
    let doomed: number[]
    try {
      options.onProgress?.(`Reading ${list}`)
      const items = await sink.readItems(list, { select: ['ID', 'RowKey', 'UserId'] })
      doomed = items
        .filter((i) => isSampleItem(i, ids))
        .map((i) => Number(i.ID ?? i.Id))
        .filter((id) => Number.isFinite(id))
    } catch (e) {
      report.errors.push(message(e))
      continue
    }
    for (const [n, id] of doomed.entries()) {
      options.onProgress?.(`Deleting from ${list}: ${n + 1} / ${doomed.length}`)
      const r = await sink.deleteItem(list, id)
      if (r.ok) report.deleted++
      else {
        report.failed++
        if (report.errors.length < MAX_ERRORS) report.errors.push(`item ${id}: ${r.error}`)
      }
    }
  }
  return { siteUrl, lists, region: await rebuildRegion(sink, lists, options) }
}

/**
 * FinOps_AllOrg 를 비우고 남은 법인 행으로 다시 만든다. 지우지 못한 행이 있으면 그 리스트를 실패로 더한다.
 * 법인 리스트를 먼저 모두 읽는다 — 하나라도 못 읽으면 그 법인의 권역 행을 되살릴 수 없으므로 FinOps_AllOrg 는 건드리지 않고 실패로 알린다.
 */
async function rebuildRegion(sink: ConnectorListSink, lists: ClearListReport[], options: SampleDataOptions): Promise<ListWriteReport | null> {
  const report: ClearListReport = { list: ORG_LIST_TITLE, deleted: 0, failed: 0, errors: [] }
  lists.push(report)
  let items: Record<string, unknown>[]
  try {
    options.onProgress?.(`Reading ${ORG_LIST_TITLE}`)
    items = await sink.readItems(ORG_LIST_TITLE, { select: ['ID', 'Month'] })
  } catch (e) {
    report.errors.push(message(e))
    return null
  }
  const months = [...new Set(items.map((i) => i.Month).filter((m): m is string => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m)))].sort()
  const settled = new Map<CountryCode, UsageRow[]>()
  if (months.length) {
    for (const corp of COUNTRY_CODES) {
      try {
        options.onProgress?.(`Reading ${dataListTitle(corp)}`)
        const rows: UsageRow[] = []
        for (const m of months) rows.push(...(await sink.readUsage(corp, m)))
        settled.set(corp, rows)
      } catch (e) {
        report.errors.push(`${dataListTitle(corp)} could not be read (${message(e)}) — ${ORG_LIST_TITLE} was left unchanged. Clear again once every list can be read.`)
        return null
      }
    }
  }
  for (const [n, item] of items.entries()) {
    const id = Number(item.ID ?? item.Id)
    if (!Number.isFinite(id)) continue
    options.onProgress?.(`Deleting from ${ORG_LIST_TITLE}: ${n + 1} / ${items.length}`)
    const r = await sink.deleteItem(ORG_LIST_TITLE, id)
    if (r.ok) report.deleted++
    else {
      report.failed++
      if (report.errors.length < MAX_ERRORS) report.errors.push(`item ${id}: ${r.error}`)
    }
  }
  if (!months.length) return null
  return writeRegion(sink, months, settled, new Map())
}
