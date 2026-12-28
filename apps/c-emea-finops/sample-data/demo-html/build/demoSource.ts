// In-memory DataSource for the offline demo: runs the real collector pipeline (collect → writeResult) on a
// sample tenant API, keeps the resulting SharePoint-list rows in memory and serves them like the SharePoint source.
import { collect } from '@repo/collector/collect.ts'
import { MemorySink, writeResult } from '@repo/collector/sink.ts'
import { COUNTRY_CODES, setEntities, type CountryCode } from '@repo/src/config/countries.ts'
import { addDays, eachDay } from '@repo/src/domain/dates.ts'
import { ALL_LIST_TITLES, ENTITIES_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, inputsListTitle, type InputRow, type RegionInputRow, type RegionRow, type UsageRow } from '@repo/src/data/schema.ts'
import type { DataSource, ListStatus, ViewerIdentity } from '@repo/src/data/source.ts'
import { DEMO_DATA_START, DEMO_ENTITIES, DEMO_ENTITY_CODES, DEMO_INPUTS, DEMO_REGION_INPUTS, DEMO_TODAY, demoApi } from './demoTenant.ts'

const MODIFIED = `${DEMO_TODAY}T03:00:00Z`

// Build-time view: VITE_DEMO_VIEW=allorg (all entities) | entity (one entity manager, VITE_DEMO_ENTITY)
const VIEW: 'allorg' | 'entity' = import.meta.env.VITE_DEMO_VIEW === 'entity' ? 'entity' : 'allorg'
const VIEW_ENTITY = (import.meta.env.VITE_DEMO_ENTITY || 'ENT01') as CountryCode
if (VIEW === 'entity' && !DEMO_ENTITY_CODES.includes(VIEW_ENTITY)) throw new Error(`Unknown demo entity ${VIEW_ENTITY}`)

/** Signed-in viewer. The SharePoint list permissions decide the role (resolveViewer); the address is never shown. */
const IDENTITY: ViewerIdentity =
  VIEW === 'allorg'
    ? { mail: 'sample.admin@example.com', name: 'Sample Admin', objectId: 'demo-viewer' }
    : { mail: `sample.manager@${VIEW_ENTITY.toLowerCase()}.example.com`, name: 'Sample Entity Manager', objectId: 'demo-viewer' }

/** SharePoint list permissions: All-Org reads everything; an entity manager reads its own two lists and the entity table */
function access(title: string): { read: boolean; edit: boolean } {
  if (title === ENTITIES_LIST_TITLE) return { read: true, edit: false }
  if (VIEW === 'allorg') return { read: true, edit: title === ORG_INPUTS_LIST_TITLE || COUNTRY_CODES.some((c) => inputsListTitle(c) === title) }
  if (title === dataListTitle(VIEW_ENTITY)) return { read: true, edit: false }
  if (title === inputsListTitle(VIEW_ENTITY)) return { read: true, edit: true }
  return { read: false, edit: false }
}
const canRead = (title: string) => access(title).read
const canEdit = (title: string) => access(title).edit
const denied = (title: string) => new Error(`Access denied — no permission on ${title}`)

export interface DemoData {
  usage: Map<CountryCode, UsageRow[]>
  region: RegionRow[]
}

export async function buildDemoData(): Promise<DemoData> {
  const result = await collect(demoApi(), {
    today: DEMO_TODAY,
    days: eachDay(DEMO_DATA_START, addDays(DEMO_TODAY, -1)).length,
    months: 6,
    testUsers: {},
    testSubscriptions: {},
    now: () => new Date(MODIFIED),
  })
  const sink = new MemorySink({ base: MODIFIED })
  await writeResult(sink, result)
  const usage = new Map<CountryCode, UsageRow[]>()
  for (const corp of COUNTRY_CODES) usage.set(corp, sink.usage(corp))
  return { usage, region: sink.region() }
}

export async function createDemoSource(): Promise<DataSource> {
  setEntities(DEMO_ENTITIES)
  const { usage, region } = await buildDemoData()
  const inputs = new Map<CountryCode, InputRow[]>(DEMO_ENTITY_CODES.map((c) => [c, (DEMO_INPUTS[c] ?? []).map((r) => ({ ...r, modified: MODIFIED }))]))
  const regionInputs: RegionInputRow[] = DEMO_REGION_INPUTS.map((r) => ({ ...r, modified: MODIFIED }))
  let nextId = 100_000
  const copyUsage = (r: UsageRow): UsageRow => ({ ...r, dailyCredits: { ...r.dailyCredits } })

  return {
    info: { kind: 'sharepoint', label: 'Sample data (offline demo)', detail: 'Sample data' },
    async readEntities() {
      setEntities(DEMO_ENTITIES)
      return { entities: DEMO_ENTITIES.map((e) => ({ ...e })), source: 'table' as const }
    },
    async readStatus() {
      const out: ListStatus[] = []
      for (const title of ALL_LIST_TITLES) {
        let items: number
        if (title === ORG_LIST_TITLE) items = region.length
        else if (title === ORG_INPUTS_LIST_TITLE) items = regionInputs.length
        else if (title === ENTITIES_LIST_TITLE) items = DEMO_ENTITIES.length
        else {
          const corp = COUNTRY_CODES.find((c) => dataListTitle(c) === title || inputsListTitle(c) === title)
          if (!corp) continue
          items = title === dataListTitle(corp) ? (usage.get(corp)?.length ?? 0) : (inputs.get(corp)?.length ?? 0)
        }
        out.push(
          canRead(title)
            ? { title, items, state: 'ok', canEdit: canEdit(title), lastModified: MODIFIED }
            : { title, items: null, state: 'denied', error: 'no permission to view the items of this list' },
        )
      }
      return out
    },
    async readUsage(corp, month) {
      if (!canRead(dataListTitle(corp))) return []
      return (usage.get(corp) ?? []).filter((r) => r.month === month).map(copyUsage)
    },
    async readInputs(corp) {
      if (!canRead(inputsListTitle(corp))) return []
      return (inputs.get(corp) ?? []).map((r) => ({ ...r }))
    },
    async saveInput(corp, row) {
      if (!canEdit(inputsListTitle(corp))) throw denied(inputsListTitle(corp))
      const rows = inputs.get(corp) ?? []
      inputs.set(corp, rows)
      const i = rows.findIndex((r) => r.month === row.month)
      const next: InputRow = { ...(i >= 0 ? rows[i] : {}), ...row, id: i >= 0 ? rows[i].id : nextId++, modified: new Date().toISOString() }
      if (i >= 0) rows[i] = next
      else rows.push(next)
      return { ...next }
    },
    async readRegion(month) {
      if (!canRead(ORG_LIST_TITLE)) return []
      return region.filter((r) => r.month === month).map((r) => ({ ...r, dailyCredits: { ...r.dailyCredits } }))
    },
    async readRegionInputs() {
      if (!canRead(ORG_INPUTS_LIST_TITLE)) return []
      return regionInputs.map((r) => ({ ...r }))
    },
    async saveRegionInput(row) {
      if (!canEdit(ORG_INPUTS_LIST_TITLE)) throw denied(ORG_INPUTS_LIST_TITLE)
      const i = regionInputs.findIndex((r) => r.month === row.month)
      const next: RegionInputRow = { ...(i >= 0 ? regionInputs[i] : {}), ...row, id: i >= 0 ? regionInputs[i].id : nextId++, modified: new Date().toISOString() }
      if (i >= 0) regionInputs[i] = next
      else regionInputs.push(next)
      return { ...next }
    },
    async getIdentity() {
      return IDENTITY
    },
    async readOrganization() {
      return 'Sample Organization'
    },
    diagnostics() {
      return []
    },
  }
}
