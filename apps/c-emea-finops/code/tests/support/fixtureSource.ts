// 테스트 전용 DataSource: 수집기 픽스처(collector/fixtures.ts)를 collect() 로 돌린 결과를 SharePoint 리스트처럼 돌려준다.
// 같은 RowKey 행은 적재기처럼 합친다(날짜 합집합). Modified · ID 는 결정적이다. FinOps_AllOrg 는 수집기와 같은 계산(region.ts)으로 만든다. FinOps_Entities 는 지금 설정된 법인 표(configuredEntities)다.
import { collect, type CollectResult } from '../../collector/collect.ts'
import { FIXTURE_DATA_START, FIXTURE_TABLES, FIXTURE_TODAY, createFixtureApi } from '../../collector/fixtures.ts'
import { planRegion } from '../../collector/region.ts'
import { COUNTRY_CODES, configuredEntities, type CountryCode } from '../../src/config/countries.ts'
import { addDays, eachDay } from '../../src/domain/dates.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  ORG_INPUTS_LIST_TITLE,
  ORG_LIST_TITLE,
  dataListTitle,
  inputsListTitle,
  itemToRegion,
  type InputRow,
  type RegionInputRow,
  type RegionRow,
  type UsageRow,
} from '../../src/data/schema.ts'
import type { DataSource, ListStatus, ViewerIdentity } from '../../src/data/source.ts'

export const FIXTURE_MODIFIED = `${FIXTURE_TODAY}T03:00:00Z`

let cached: Promise<CollectResult> | undefined

/** 픽스처 테넌트의 데이터 전체(6/1 ~ 어제, 6개월)를 한 번에 수집한 결과 (한 번만 계산). 법인 표는 픽스처 표 */
export function fixtureCollection(): Promise<CollectResult> {
  cached ??= collect(createFixtureApi(FIXTURE_TODAY), {
    today: FIXTURE_TODAY,
    days: eachDay(FIXTURE_DATA_START, addDays(FIXTURE_TODAY, -1)).length,
    months: 6,
    ...FIXTURE_TABLES,
    now: () => new Date(FIXTURE_MODIFIED),
  })
  return cached
}

export interface FixtureSourceOptions {
  /** 보기 권한이 없는 법인 (데이터 · 입력 리스트 모두 denied) */
  denied?: CountryCode[]
  /** FinOps_AllOrg · FinOps_Inputs_AllOrg 를 읽을 수 없음 (denied) */
  regionDenied?: boolean
  /** FinOps_Inputs_AllOrg 의 처음 행 */
  regionInputs?: RegionInputRow[]
}

export type FixtureSource = DataSource & { saved: { corp: CountryCode; row: InputRow }[] }

const merge = (a: UsageRow, b: UsageRow): UsageRow => ({ ...a, ...b, dailyCredits: { ...a.dailyCredits, ...b.dailyCredits } })

export async function fixtureSource(
  inputs: Partial<Record<CountryCode, InputRow[]>> = {},
  identity: ViewerIdentity = { mail: '', name: 'Test User', objectId: 'obj-test' },
  options: FixtureSourceOptions = {},
): Promise<FixtureSource> {
  const result = await fixtureCollection()
  const denied = new Set(options.denied ?? [])
  let nextId = 1

  const usage = new Map<CountryCode, UsageRow[]>()
  for (const { corp, row } of result.usage) {
    const rows = usage.get(corp) ?? []
    const i = rows.findIndex((r) => r.rowKey === row.rowKey)
    if (i >= 0) rows[i] = merge(rows[i], row)
    else rows.push({ ...row, dailyCredits: { ...row.dailyCredits }, id: nextId++, modified: FIXTURE_MODIFIED })
    usage.set(corp, rows)
  }
  const region: RegionRow[] = planRegion(result.window.months, usage, []).ops
    .map((op) => itemToRegion({ ...op.fields, ID: nextId++, Modified: FIXTURE_MODIFIED }))
    .filter((r): r is RegionRow => r !== null)
  const regionInputs: RegionInputRow[] = (options.regionInputs ?? []).map((r) => ({ ...r }))
  const regionDenied = options.regionDenied === true
  const store: Partial<Record<CountryCode, InputRow[]>> = Object.fromEntries(Object.entries(inputs).map(([c, rows]) => [c, (rows ?? []).map((r) => ({ ...r }))]))
  const saved: { corp: CountryCode; row: InputRow }[] = []

  const status = (title: string, items: number, corp?: CountryCode): ListStatus =>
    corp && denied.has(corp) ? { title, items: null, state: 'denied', error: 'Access denied (fixture)' } : { title, items, state: 'ok', canEdit: title.startsWith('FinOps_Inputs_') }

  return {
    info: { kind: 'sharepoint', label: 'SharePoint', detail: 'fixture' },
    saved,
    async readEntities() {
      return { entities: configuredEntities().map((e) => ({ ...e })), source: 'table' as const }
    },
    async readStatus() {
      const out: ListStatus[] = []
      for (const title of ALL_LIST_TITLES) {
        if (title === ENTITIES_LIST_TITLE) {
          out.push({ title, items: configuredEntities().length, state: 'ok', canEdit: false })
          continue
        }
        if (title === ORG_LIST_TITLE || title === ORG_INPUTS_LIST_TITLE) {
          const items = title === ORG_LIST_TITLE ? region.length : regionInputs.length
          out.push(regionDenied ? { title, items: null, state: 'denied', error: 'Access denied (fixture)' } : { title, items, state: 'ok', canEdit: title === ORG_INPUTS_LIST_TITLE })
          continue
        }
        const corp = COUNTRY_CODES.find((c) => dataListTitle(c) === title || inputsListTitle(c) === title)
        if (!corp) continue
        out.push(status(title, title === dataListTitle(corp) ? (usage.get(corp)?.length ?? 0) : (store[corp]?.length ?? 0), corp))
      }
      return out
    },
    async readUsage(corp, month) {
      if (denied.has(corp)) return []
      return (usage.get(corp) ?? []).filter((r) => r.month === month).map((r) => ({ ...r, dailyCredits: { ...r.dailyCredits } }))
    },
    async readInputs(corp) {
      if (denied.has(corp)) return []
      return (store[corp] ?? []).map((r) => ({ ...r }))
    },
    async saveInput(corp, row) {
      if (denied.has(corp)) throw new Error(`Access denied: ${inputsListTitle(corp)}`)
      const rows = (store[corp] ??= [])
      const i = rows.findIndex((r) => r.month === row.month)
      const next: InputRow = { ...(i >= 0 ? rows[i] : {}), ...row, id: i >= 0 ? rows[i].id : nextId++, modified: FIXTURE_MODIFIED }
      if (i >= 0) rows[i] = next
      else rows.push(next)
      saved.push({ corp, row: next })
      return { ...next }
    },
    async readRegion(month) {
      if (regionDenied) return []
      return region.filter((r) => r.month === month).map((r) => ({ ...r, dailyCredits: { ...r.dailyCredits } }))
    },
    async readRegionInputs() {
      if (regionDenied) return []
      return regionInputs.map((r) => ({ ...r }))
    },
    async saveRegionInput(row) {
      if (regionDenied) throw new Error(`Access denied: ${ORG_INPUTS_LIST_TITLE}`)
      const i = regionInputs.findIndex((r) => r.month === row.month)
      const next: RegionInputRow = { ...(i >= 0 ? regionInputs[i] : {}), ...row, id: i >= 0 ? regionInputs[i].id : nextId++, modified: FIXTURE_MODIFIED }
      if (i >= 0) regionInputs[i] = next
      else regionInputs.push(next)
      return { ...next }
    },
    async getIdentity() {
      return identity
    },
    async readOrganization() {
      return undefined
    },
    diagnostics() {
      return []
    },
  }
}
