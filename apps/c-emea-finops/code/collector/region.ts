// 조직 전체 요약 리스트 FinOps_AllOrg (본사 전용): 법인 리스트의 최종 상태 → 월 × 법인 행 + 월마다 조직 합계(ALL) 행.
// 수집기는 최근 2일만 다시 읽으므로, 법인 행은 이번 수집 결과가 아니라 "기존 행 + 이번 쓰기" 를 합친 법인 리스트 상태에서 계산한다.
// 조직 합계 행은 그 달 FinOps_AllOrg 법인 행(이번에 쓴 행 + 건너뛴 법인의 기존 행)의 합 → 리스트 안에서 언제나 합계 = 법인 행의 합.
import { COUNTRY_CODES, type CountryCode } from '../src/config/countries.ts'
import {
  ORG_LIST_TITLE,
  ORG_TOTAL,
  MONTHLY_VALUE_FIELDS,
  REGION_COLUMNS,
  dataListTitle,
  itemToUsage,
  latestModified,
  monthlyValueOf,
  parseRowKey,
  regionRowKey,
  regionToFields,
  usageToFields,
  type DailyCredits,
  type RegionRow,
  type UsageRow,
} from '../src/data/schema.ts'
import { diffFields, type ListWriteReport, type Sink, type WriteCounts, type WriteOp } from './sink.ts'

const REGION_NAMES = ['Title', ...REGION_COLUMNS.map((c) => c.name)]
/** 합계는 더하는 순서에 따라 소수점 끝이 달라지지 않게 반올림한다 (같은 데이터로 다시 돌려도 쓰지 않는다) */
const round = (v: number) => Math.round(v * 1e6) / 1e6
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** 이번 실행의 쓰기는 기존 행보다 나중에 바뀐 것으로 친다 (쓰기 순서대로) — 앱의 "가장 최근에 바뀐 행" 규칙과 같게 */
const runStamp = (i: number) => `9999-12-31T${String(i).padStart(9, '0')}`

/** 법인 리스트 기존 행 + 이번 쓰기(PATCH 는 바뀐 열만, null = 지움 · POST = 새 행) → 쓰기 뒤의 리스트 상태 */
export function applyOps(rows: readonly UsageRow[], ops: readonly WriteOp[]): UsageRow[] {
  const out = [...rows]
  // forEach 콜백으로 쓰지 않는다 — Office Scripts 는 try/catch 에 닿는 콜백(itemToUsage)을 async 로 바꾸고 forEach 는 그것을 기다리지 않는다
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    const Modified = runStamp(i)
    if (op.id === undefined) {
      const row = itemToUsage({ ...op.fields, Modified })
      if (row) out.push(row)
      continue
    }
    const at = out.findIndex((r) => r.id === op.id)
    if (at < 0) continue
    const fields: Record<string, unknown> = usageToFields(out[at])
    for (const [k, v] of Object.entries(op.fields)) {
      if (v === null) delete fields[k]
      else fields[k] = v
    }
    const row = itemToUsage({ ...fields, ID: op.id, Modified })
    if (row) out[at] = row
  }
  return out
}

/**
 * 법인 · 월 행: 그 달 법인 리스트 행에서
 * - DailyCredits = 사용자 행의 일별 합 · ActiveUsers = 그 달 크레딧 > 0 인 사용자 수
 * - 월 값 8개 = 그 값이 있는 행 중 가장 최근에 바뀐 행의 값 (앱과 같은 규칙, 합치지 않는다)
 * 그 달 행이 없으면 null.
 */
export function corpRegionRow(corp: CountryCode, month: string, rows: readonly UsageRow[]): RegionRow | null {
  const mine = rows.filter((r) => r.month === month)
  if (!mine.length) return null
  const daily: DailyCredits = {}
  const users = new Map<string, number>()
  for (const r of [...mine].sort((a, b) => a.rowKey.localeCompare(b.rowKey))) {
    const k = parseRowKey(r.rowKey)
    if (k?.kind !== 'user') continue
    let total = 0
    for (const [d, v] of Object.entries(r.dailyCredits)) {
      daily[d] = (daily[d] ?? 0) + v
      total += v
    }
    const id = (r.userId ?? k.userId ?? '').toLowerCase()
    if (id) users.set(id, (users.get(id) ?? 0) + total)
  }
  for (const d of Object.keys(daily)) daily[d] = round(daily[d])
  const row: RegionRow = {
    rowKey: regionRowKey(month, corp),
    month,
    corp,
    dailyCredits: daily,
    activeUsers: [...users.values()].filter((v) => v > 0).length,
  }
  const target = row as unknown as Record<string, unknown>
  for (const f of MONTHLY_VALUE_FIELDS) {
    const v = monthlyValueOf(mine, f)
    if (v !== undefined && v !== null && v !== '') target[f] = v
  }
  // 정책 대상 인원은 법인 요약 행에만 있다 (그 달에 수집한 적이 있을 때)
  const configured = latestModified(mine.filter((r) => parseRowKey(r.rowKey)?.kind === 'corp' && isNum(r.configuredUsers)))?.configuredUsers
  if (isNum(configured)) row.configuredUsers = configured
  return row
}

/**
 * 조직 합계 행(Corp = ALL): 그 달 FinOps_AllOrg 법인 행의 합.
 * DailyCredits(일별) · ActiveUsers(사용자는 한 법인에만 속한다) · ConfiguredUsers(값이 있는 법인만) · P3CoveredCost · P3UnusedCost · PaygCost 는 더한다.
 * UnitPrice 는 값이 있는 법인 행이 모두 같으면 그 값, 다르면 비우고 경고. SubscriptionName · P3Tier · P3Expiry · P3Utilization 은 비운다.
 */
export function totalRegionRow(month: string, corpRows: readonly RegionRow[]): { row: RegionRow; notes: string[] } {
  const daily: DailyCredits = {}
  for (const r of corpRows) for (const [d, v] of Object.entries(r.dailyCredits)) daily[d] = (daily[d] ?? 0) + v
  for (const d of Object.keys(daily)) daily[d] = round(daily[d])
  const sum = (f: 'p3CoveredCost' | 'p3UnusedCost' | 'paygCost') => {
    const values = corpRows.map((r) => r[f]).filter(isNum)
    return values.length ? round(values.reduce((s, v) => s + v, 0)) : undefined
  }
  const notes: string[] = []
  const prices = corpRows.filter((r) => isNum(r.unitPrice))
  let unitPrice: number | undefined
  if (prices.length) {
    const first = prices[0].unitPrice as number
    if (prices.every((r) => Math.abs((r.unitPrice as number) - first) < 1e-9)) unitPrice = first
    else notes.push(`${month}: UnitPrice differs between entities (${prices.map((r) => `${r.corp} ${r.unitPrice}`).join(', ')}) — left blank on the ${ORG_TOTAL} row.`)
  }
  const configured = corpRows.map((r) => r.configuredUsers).filter(isNum)
  const row: RegionRow = {
    rowKey: regionRowKey(month, ORG_TOTAL),
    month,
    corp: ORG_TOTAL,
    dailyCredits: daily,
    activeUsers: corpRows.reduce((s, r) => s + (r.activeUsers ?? 0), 0),
    ...(configured.length ? { configuredUsers: configured.reduce((s, v) => s + v, 0) } : {}),
    unitPrice,
    p3CoveredCost: sum('p3CoveredCost'),
    p3UnusedCost: sum('p3UnusedCost'),
    paygCost: sum('paygCost'),
  }
  return { row, notes }
}

export interface RegionPlan {
  ops: WriteOp[]
  unchanged: number
  notes: string[]
}

/**
 * 윈도 월마다: 쓰기를 마친 법인(settled)의 법인 행을 새로 계산하고, 나머지 법인은 기존 FinOps_AllOrg 행을 그대로 둔다.
 * 합계 행은 그 달 최종 법인 행(새 행 + 남긴 행)에서 계산한다. 기존 행과 같으면 쓰지 않는다.
 */
export function planRegion(months: readonly string[], settled: ReadonlyMap<CountryCode, readonly UsageRow[]>, existing: readonly RegionRow[]): RegionPlan {
  const byKey = new Map<string, RegionRow>()
  for (const r of existing) {
    const prev = byKey.get(r.rowKey)
    if (!prev || latestModified([prev, r]) === r) byKey.set(r.rowKey, r)
  }
  const ops: WriteOp[] = []
  const notes: string[] = []
  let unchanged = 0
  for (const month of months) {
    const finals: RegionRow[] = []
    const next: RegionRow[] = []
    for (const corp of COUNTRY_CODES) {
      const old = byKey.get(regionRowKey(month, corp))
      const rows = settled.get(corp)
      const fresh = rows ? corpRegionRow(corp, month, rows) : null
      if (fresh) {
        finals.push(fresh)
        next.push(fresh)
      } else if (old) finals.push(old)
    }
    if (!finals.length) continue
    const total = totalRegionRow(month, finals)
    notes.push(...total.notes)
    next.push(total.row)
    for (const row of next) {
      const fields = regionToFields(row)
      const old = byKey.get(row.rowKey)
      if (!old) ops.push({ key: row.rowKey, fields })
      else {
        const patch = diffFields(fields, regionToFields(old), REGION_NAMES)
        if (patch) ops.push({ id: old.id, key: row.rowKey, fields: patch })
        else unchanged++
      }
    }
  }
  return { ops, unchanged, notes }
}

/**
 * 법인 리스트를 다 쓴 뒤 FinOps_AllOrg 를 쓴다.
 * @param settled 이번에 읽기 · 쓰기가 모두 성공한 법인 → 쓰기 뒤의 그 법인 리스트 행 (윈도 월)
 * @param skipped 읽기 또는 쓰기에 실패한 법인 → 이유. 그 법인의 FinOps_AllOrg 행은 이전 값을 그대로 두고 경고(notes)로 알린다.
 */
export async function writeRegion(
  sink: Sink,
  months: readonly string[],
  settled: ReadonlyMap<CountryCode, readonly UsageRow[]>,
  skipped: ReadonlyMap<CountryCode, string>,
): Promise<ListWriteReport | null> {
  const list = ORG_LIST_TITLE
  const notes = [...skipped].map(([corp, why]) => `${corp}: ${dataListTitle(corp)} ${why} — kept the previous ${list} row(s) of ${corp}.`)
  const existing: RegionRow[] = []
  try {
    for (const m of months) existing.push(...(await sink.readRegion(m)))
  } catch (e) {
    const wanted = planRegion(months, settled, []).ops.length
    if (!wanted && !notes.length) return null
    return { list, created: 0, updated: 0, unchanged: 0, failed: wanted, errors: [message(e)], ...(notes.length ? { notes } : {}) }
  }
  const plan = planRegion(months, settled, existing)
  notes.push(...plan.notes)
  if (!plan.ops.length && !plan.unchanged && !notes.length) return null
  let counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
  if (plan.ops.length) {
    try {
      counts = await sink.write(list, plan.ops)
    } catch (e) {
      counts = { created: 0, updated: 0, failed: plan.ops.length, errors: [message(e)] }
    }
  }
  return { list, ...counts, unchanged: plan.unchanged, ...(notes.length ? { notes } : {}) }
}
