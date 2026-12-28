// SharePoint 리스트 스키마 (단일 출처) — 설계서: docs/sharepoint-list-schema.md
// 이 파일은 (1) 앱의 리스트 읽기/쓰기, (2) 사이트·리스트 만들기(Setup), (3) 수집기, (4) 테스트가 함께 쓴다.
//
// 리스트 = 법인 수 × 2 + 전사 3 (법인은 FinOps_Entities 에 적는다 — 코드에 고정하지 않는다)
//   FinOps_<법인>         수집 데이터. 1행 = 사용자 × 월 × 정책 (읽기 전용)
//   FinOps_Inputs_<법인>  법인 담당자 입력. 1행 = 적용 시작 월
//   FinOps_AllOrg         전사 총괄 (본사 전용, 수집기가 씀). 1행 = 월 × 법인 + 월마다 전사 합계(ALL) 행
//   FinOps_Inputs_AllOrg  전사 입력 (본사가 편집). 1행 = 적용 시작 월 — 전사 월 예산 · 공동 P3 계획
//   FinOps_Entities       법인 표 (본사가 편집, 모든 사용자 읽기). 1행 = 법인 — 코드 · 이름 · 메일 도메인 · Azure 구독
import { COUNTRY_CODES, ENTITY_NAME_MAX, onEntitiesChanged, splitList, type CountryCode, type EntityConfig } from '../config/countries.ts'

/** 사이트 기본값: 없음. 사이트는 Setup 화면(브라우저에 저장) · `?site=` 링크 · 빌드 설정 VITE_FINOPS_SP_SITE 로 정한다 (siteConfig.ts). */
export const DEFAULT_SITE_URL = ''

export const dataListTitle = (corp: CountryCode): string => `FinOps_${corp}`
export const inputsListTitle = (corp: CountryCode): string => `FinOps_Inputs_${corp}`

/** 전사 총괄 리스트 (본사 전용) */
export const ORG_LIST_TITLE = 'FinOps_AllOrg'
/** 전사 입력 리스트 (본사가 편집) */
export const ORG_INPUTS_LIST_TITLE = 'FinOps_Inputs_AllOrg'
/** 법인 표 리스트 (본사가 편집, 모든 사용자 읽기) */
export const ENTITIES_LIST_TITLE = 'FinOps_Entities'
/** FinOps_AllOrg 의 전사 합계 행 Corp 값 */
export const ORG_TOTAL = 'ALL'
export type RegionCorp = CountryCode | typeof ORG_TOTAL

/** 리스트 수 = 법인 수 × 2 + 전사 3 */
export const listCountFor = (entities: number): number => entities * 2 + 3

/** 만들 리스트 전체 (Setup · 상태 확인 순서): 법인 데이터 → 법인 입력 → 전사 2 → 법인 표. 법인 표가 바뀌면 제자리에서 다시 채운다 */
export const ALL_LIST_TITLES: string[] = []
onEntitiesChanged(() => {
  ALL_LIST_TITLES.splice(0, ALL_LIST_TITLES.length, ...COUNTRY_CODES.map(dataListTitle), ...COUNTRY_CODES.map(inputsListTitle), ORG_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ENTITIES_LIST_TITLE)
})

export type ColumnType = 'text' | 'number' | 'boolean' | 'datetime' | 'note'

export interface ColumnDef {
  /** SharePoint 내부 이름(공백 없음) */
  name: string
  /** 앱 행(row) 객체의 속성 이름 */
  prop: string
  type: ColumnType
  decimals?: number
  maxLength?: number
  /** SharePoint 열 인덱스 — 5,000건 목록 보기 임계값을 피하려면 필터에 쓰는 열은 반드시 인덱싱 */
  indexed?: boolean
  unique?: boolean
  required?: boolean
  /** SharePoint 에 보이는 열 설명 (영어 · 250자 이하). Setup 이 열을 만들 때 쓴다 (sharepoint/columnDescriptions.ts) */
  description: string
  /** ERD 2 에 없던 열 (화면 값 보완용 확장) */
  extension?: boolean
}

const text = (name: string, prop: string, description: string, o: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  prop,
  type: 'text',
  maxLength: 255,
  description,
  ...o,
})
const num = (name: string, prop: string, description: string, decimals = 0, o: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  prop,
  type: 'number',
  decimals,
  description,
  ...o,
})
const note = (name: string, prop: string, description: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ name, prop, type: 'note', description, ...o })

// ── FinOps_<법인> ───────────────────────────────────────────────────────────
/** 수집 데이터 열 (Title 은 SharePoint 기본 열 — RowKey 와 같은 값을 넣는다) */
export const USAGE_COLUMNS: readonly ColumnDef[] = [
  text('RowKey', 'rowKey', 'Unique row key: YYYY-MM|userId|policyId for a user (policyId is "none" if no policy), YYYY-MM|policy:policyId for a policy with no users, YYYY-MM|corp for the entity’s monthly summary.', { required: true, indexed: true, unique: true }),
  text('Month', 'month', 'Month the row belongs to (YYYY-MM). The app reads one month at a time using this column.', { required: true, indexed: true, maxLength: 7 }),
  text('UserId', 'userId', 'Microsoft Entra user ID (GUID). Empty on policy and summary rows.', { maxLength: 40 }),
  text('UserName', 'userName', 'User’s display name. Personal data: the app hides it unless ShowUserNames is 1 for this entity.'),
  note('DailyCredits', 'dailyCredits', 'Credits used per day, as JSON, e.g. {"1":300,"2":500}. Only days with usage are stored; a missing day means 0.'),
  text('PolicyName', 'policyName', 'Spending policy name. Empty if the user has no policy.'),
  text('PolicyStatus', 'policyStatus', 'Spending policy status.', { maxLength: 30 }),
  num('PolicyLimit', 'policyLimit', 'Monthly policy limit in credits. Empty means no limit.'),
  num('MemberCount', 'memberCount', 'Number of people the policy applies to.'),
  text('SubscriptionName', 'subscriptionName', 'The entity’s Azure subscription name.', { maxLength: 100 }),
  num('P3Tier', 'p3Tier', 'P3 tier number (0 = none).'),
  text('P3Expiry', 'p3Expiry', 'P3 expiry date (YYYY-MM-DD).', { maxLength: 10 }),
  num('UnitPrice', 'unitPrice', 'List price per credit (USD).', 6),
  num('P3CoveredCost', 'p3CoveredCost', 'Cost covered by P3 this month (USD). Same value on every row of the month, so do not add rows up.', 2),
  num('P3UnusedCost', 'p3UnusedCost', 'Unused P3 this month (USD). Same value on every row of the month, so do not add rows up.', 2),
  num('PaygCost', 'paygCost', 'Pay-as-you-go cost this month (USD). Same value on every row of the month, so do not add rows up.', 2),
  num('P3Utilization', 'p3Utilization', 'P3 utilization this month (%). Same value on every row of the month, so do not add rows up.', 1, { extension: true }),
  text('BilledThrough', 'billedThrough', 'Last usage day included in this month’s cost (P3 and pay-as-you-go), YYYY-MM-DD. Azure bills a day late, so later usage is still pending. Entity summary row only.', { maxLength: 10, extension: true }),
  note('PolicyBilling', 'policyBilling', 'Which entity each policy bills to and which entities use it, as JSON. Used to flag policies billed to another entity; no amounts. Entity summary row only.', { extension: true }),
  text('Department', 'department', 'User’s department from Microsoft Entra ID. Empty if not set, and on policy and summary rows.', { extension: true }),
  num('PolicyPerUserLimit', 'policyPerUserLimit', 'Per-user monthly limit of the spending policy, in credits. Empty means no per-user limit.', 0, { extension: true }),
  num('ConfiguredUsers', 'configuredUsers', 'People in this entity covered by an active user spending policy (all its users for an all-users policy). Entity summary row of the current month only.', 0, { extension: true }),
  text('BillingCurrency', 'billingCurrency', 'Currency Azure bills this month’s cost in (from Cost Management, e.g. EUR). Empty when billed in USD. Entity summary row only.', { maxLength: 10, extension: true }),
  num('BillingEurPerUsd', 'billingEurPerUsd', 'Azure billing exchange rate for this month when billed in EUR: 1 USD = this many EUR (Cost ÷ CostUSD from Cost Management). Empty when billed in USD. Entity summary row only.', 6, { extension: true }),
]

// ── FinOps_Inputs_<법인> ───────────────────────────────────────────────────
export const INPUT_COLUMNS: readonly ColumnDef[] = [
  text('Month', 'month', 'First month this row applies to (YYYY-MM). It stays in effect until the month of the next row. Unique key.', { required: true, indexed: true, unique: true, maxLength: 7 }),
  num('MonthlyBudget', 'monthlyBudget', 'Monthly budget (credits).'),
  num('DiscountRate', 'discountRate', 'Pay-as-you-go contract discount, from 0 to 1 (0.1 = 10%). Not applied to P3 tier amounts.', 4),
  num('P3PlanTier', 'p3PlanTier', 'Planned P3 tier (0 = none).'),
  num('ShowUserNames', 'showUserNames', 'Show user names: 1 = show, 0 = hide.'),
  text('EntityName', 'entityName', 'Display name of this entity in the app (up to 40 characters). Empty or “Entity N” = the default name. The newest row that has a value wins.', { maxLength: 40, extension: true }),
  num('EurPerUsd', 'eurPerUsd', 'Exchange rate set by hand for showing amounts in EUR: 1 USD = this many EUR. Overrides the Azure billing rate (BillingEurPerUsd) while above 0; 0 = back to the Azure rate. Display only. The newest row of any entity wins.', 6, { extension: true }),
  text('EurPerUsdSetBy', 'eurPerUsdSetBy', 'Who changed EurPerUsd and when: “<name>|<UTC time>”. Written by the app with EurPerUsd.', { maxLength: 255, extension: true }),
]

// ── FinOps_AllOrg (전사 총괄, 본사 전용) ───────────────────────────────────
/** 전사 열 (Title = RowKey). 법인 행 = 그 법인 리스트의 월 집계, ALL 행 = 그 달 법인 행의 합계 */
export const REGION_COLUMNS: readonly ColumnDef[] = [
  text('RowKey', 'rowKey', 'Unique row key: YYYY-MM|<entity> for an entity’s month, YYYY-MM|ALL for the organization total.', { required: true, indexed: true, unique: true, maxLength: 20 }),
  text('Month', 'month', 'Month the row belongs to (YYYY-MM). The app reads one month at a time using this column.', { required: true, indexed: true, maxLength: 7 }),
  text('Corp', 'corp', 'Entity code (from FinOps_Entities), or ALL for the organization total row.', { required: true, maxLength: 10 }),
  note('DailyCredits', 'dailyCredits', 'Credits used per day, as JSON, e.g. {"1":300,"2":500}. Entity row: sum of its user rows. ALL row: sum of the entity rows.'),
  num('ActiveUsers', 'activeUsers', 'Number of people with credits above 0 that month. ALL row: sum of the entity rows (each person belongs to one entity).'),
  num('ConfiguredUsers', 'configuredUsers', 'People covered by an active user spending policy, from the entity summary row. Empty for months collected before this column. ALL row: sum of the entity rows.'),
  text('SubscriptionName', 'subscriptionName', 'The entity’s Azure subscription name. Empty on the ALL row.', { maxLength: 100 }),
  num('P3Tier', 'p3Tier', 'P3 tier number (0 = none). Empty on the ALL row.'),
  text('P3Expiry', 'p3Expiry', 'P3 expiry date (YYYY-MM-DD). Empty on the ALL row.', { maxLength: 10 }),
  num('UnitPrice', 'unitPrice', 'List price per credit (USD). ALL row: filled only when every entity has the same price.', 6),
  num('P3CoveredCost', 'p3CoveredCost', 'Cost covered by P3 this month (USD). ALL row: sum of the entity rows.', 2),
  num('P3UnusedCost', 'p3UnusedCost', 'Unused P3 this month (USD). ALL row: sum of the entity rows.', 2),
  num('PaygCost', 'paygCost', 'Pay-as-you-go cost this month (USD). ALL row: sum of the entity rows.', 2),
  num('P3Utilization', 'p3Utilization', 'P3 utilization this month (%). Empty on the ALL row.', 1),
]

// ── FinOps_Inputs_AllOrg (전사 입력, 본사가 편집) ──────────────────────────
/** 종량제(PAYG) 할인율은 법인마다 다르므로 없다 (FinOps_Inputs_<법인>.DiscountRate) */
export const REGION_INPUT_COLUMNS: readonly ColumnDef[] = [
  text('Month', 'month', 'First month this row applies to (YYYY-MM). It stays in effect until the month of the next row. Unique key.', { required: true, indexed: true, unique: true, maxLength: 7 }),
  num('MonthlyBudget', 'monthlyBudget', 'Organization-wide monthly budget (credits).'),
  num('P3PlanTier', 'p3PlanTier', 'Planned P3 tier shared by the whole organization (0 = none). Used in the “One shared P3 for the whole organization” scenario.'),
]

// ── FinOps_Entities (법인 표, 본사가 편집 · 모든 사용자 읽기) ─────────────
/** 법인 표 열 (Title = 법인 코드). 앱 · 수집기가 실행할 때 읽어 법인 목록 · 메일 도메인 · 구독을 정한다 */
export const ENTITY_COLUMNS: readonly ColumnDef[] = [
  text('EntityName', 'name', 'Name shown in the app for this entity (up to 40 characters). Empty = “Entity N”. Entity managers can still rename it in the app (FinOps_Inputs_<code>.EntityName wins).', { maxLength: ENTITY_NAME_MAX }),
  note('EmailDomains', 'domains', 'Email domains of this entity’s users, separated by semicolons (e.g. contoso.com; fabrikam.com). A full address (name@domain) assigns just that user. One domain or address belongs to one entity.'),
  note('SubscriptionIds', 'subscriptionIds', 'Azure subscription IDs (GUIDs) that pay for this entity’s Copilot credits, separated by semicolons. Empty = no cost or P3 values for this entity.'),
]

/** SharePoint 항목 → 법인 표 행 (코드 = Title, 대문자). 코드가 비어 있으면 null */
export function itemToEntity(item: Record<string, unknown>): EntityConfig | null {
  const code = typeof item.Title === 'string' ? item.Title.trim().toUpperCase() : ''
  if (!code) return null
  const name = typeof item.EntityName === 'string' ? item.EntityName : undefined
  return { code, ...(name ? { name } : {}), domains: splitList(item.EmailDomains), subscriptionIds: splitList(item.SubscriptionIds) }
}

/** 법인 표 행 → SharePoint 필드 (Title = 코드, 목록은 "; " 로 잇는다) */
export function entityToFields(e: EntityConfig): Record<string, unknown> {
  return { Title: e.code, EntityName: e.name ?? '', EmailDomains: (e.domains ?? []).join('; '), SubscriptionIds: (e.subscriptionIds ?? []).join('; ') }
}

/** SharePoint 항목들 → 법인 표 (항목 ID 순 = 입력한 순서) */
export function entitiesFromItems(items: readonly Record<string, unknown>[]): EntityConfig[] {
  const id = (i: Record<string, unknown>) => Number(i.ID ?? i.Id ?? i.id ?? 0)
  return [...items]
    .sort((a, b) => id(a) - id(b))
    .map(itemToEntity)
    .filter((e): e is EntityConfig => e !== null)
}

// ── 행(row) 타입 ────────────────────────────────────────────────────────────
export type DailyCredits = Record<string, number>

/** RowKey 의 종류: 사용자 행 · 사용자 없는 정책 행 · 법인 월 요약 행(확장) */
export type RowKind = 'user' | 'policy' | 'corp'

export const NO_POLICY = 'none'

export interface UsageRow {
  /** SharePoint 항목 ID (쓰기 시 PATCH 대상) */
  id?: number
  rowKey: string
  month: string
  userId?: string
  userName?: string
  /** 사용자 행만: 부서 (Entra ID department) */
  department?: string
  dailyCredits: DailyCredits
  policyName?: string
  policyStatus?: string
  policyLimit?: number
  /** 정책 1인당 월 한도 (크레딧). 없으면 무제한 */
  policyPerUserLimit?: number
  memberCount?: number
  subscriptionName?: string
  p3Tier?: number
  p3Expiry?: string
  unitPrice?: number
  p3CoveredCost?: number
  p3UnusedCost?: number
  paygCost?: number
  p3Utilization?: number
  /** 법인 요약 행만: 이 월 비용에 반영된 마지막 사용일 YYYY-MM-DD */
  billedThrough?: string
  /** 법인 요약 행만: 정책별 청구 법인 JSON (src/data/policyBilling.ts) */
  policyBilling?: string
  /** 법인 요약 행만 (수집한 그 달): 활성 사용자 정책 대상 인원 */
  configuredUsers?: number
  /** 법인 요약 행만: 그 달 Azure 청구 통화 (USD · EUR …) */
  billingCurrency?: string
  /** 법인 요약 행만: 그 달 Azure 청구 환율 1 USD = ? EUR (EUR 청구일 때만) */
  billingEurPerUsd?: number
  /** SharePoint Modified (UTC ISO) — 정책 상태 · 월 값은 가장 최근에 바뀐 행에서 읽는다 */
  modified?: string
}

export interface InputRow {
  id?: number
  month: string
  monthlyBudget?: number
  discountRate?: number
  p3PlanTier?: number
  /** 1 / 0 */
  showUserNames?: number
  /** 관리자가 정한 법인 화면 이름. 없거나 "Entity N" 꼴이면 기본 이름 (EntityName 열은 Setup 으로 추가) */
  entityName?: string
  /** 본사가 정한 환율 1 USD = eurPerUsd EUR (화면 표시용, EurPerUsd 열은 Setup 으로 추가) */
  eurPerUsd?: number
  /** 환율을 바꾼 사람 · 시각 "<이름>|<UTC ISO>" (EurPerUsdSetBy 열, Setup 으로 추가) */
  eurPerUsdSetBy?: string
  modified?: string
}

/** 월 값 (그 법인 · 월의 모든 행에 반복되는 값) */
export const MONTHLY_VALUE_FIELDS = ['subscriptionName', 'p3Tier', 'p3Expiry', 'unitPrice', 'p3CoveredCost', 'p3UnusedCost', 'paygCost', 'p3Utilization'] as const
export type MonthlyValueField = (typeof MONTHLY_VALUE_FIELDS)[number]

/** FinOps_AllOrg 행: 법인 월 행(corp = 법인 코드) 또는 전사 합계 행(corp = ALL) */
export interface RegionRow extends Partial<Pick<UsageRow, MonthlyValueField>> {
  id?: number
  rowKey: string
  month: string
  corp: RegionCorp
  dailyCredits: DailyCredits
  activeUsers?: number
  /** 활성 사용자 정책 대상 인원 (법인 요약 행에서 옮김 · ALL 행 = 합계) */
  configuredUsers?: number
  modified?: string
}

/** FinOps_Inputs_AllOrg 행 */
export interface RegionInputRow {
  id?: number
  month: string
  monthlyBudget?: number
  p3PlanTier?: number
  modified?: string
}

// ── RowKey ──────────────────────────────────────────────────────────────────
export interface ParsedRowKey {
  month: string
  kind: RowKind
  userId?: string
  /** 사용자 행: 정책 ID 또는 none. 정책 행: 정책 ID. 요약 행: 없음 */
  policyId?: string
}

export function userRowKey(month: string, userId: string, policyId: string | undefined): string {
  return `${month}|${userId}|${policyId || NO_POLICY}`
}

export function policyRowKey(month: string, policyId: string): string {
  return `${month}|policy:${policyId}`
}

export function corpRowKey(month: string): string {
  return `${month}|corp`
}

export function parseRowKey(key: string): ParsedRowKey | null {
  const parts = key.split('|')
  const month = parts[0]
  if (!/^\d{4}-\d{2}$/.test(month ?? '')) return null
  if (parts.length === 2 && parts[1] === 'corp') return { month, kind: 'corp' }
  if (parts.length === 2 && parts[1].startsWith('policy:') && parts[1].length > 7) return { month, kind: 'policy', policyId: parts[1].slice(7) }
  if (parts.length === 3 && parts[1] && parts[2]) return { month, kind: 'user', userId: parts[1], policyId: parts[2] }
  return null
}

/** 행이 속한 정책 ID (정책 없음 · 요약 행이면 undefined) — 정책 ID 는 키에만 있다 */
export function policyIdOf(row: Pick<UsageRow, 'rowKey'>): string | undefined {
  const k = parseRowKey(row.rowKey)
  return k?.policyId && k.policyId !== NO_POLICY ? k.policyId : undefined
}

/** FinOps_AllOrg RowKey: `YYYY-MM|<법인>` · `YYYY-MM|ALL` */
export function regionRowKey(month: string, corp: RegionCorp): string {
  return `${month}|${corp}`
}

export function parseRegionRowKey(key: string): { month: string; corp: RegionCorp } | null {
  const [month, corp, ...rest] = key.split('|')
  if (rest.length || !/^\d{4}-\d{2}$/.test(month ?? '')) return null
  if (corp === ORG_TOTAL) return { month, corp: ORG_TOTAL }
  if ((COUNTRY_CODES as readonly string[]).includes(corp ?? '')) return { month, corp: corp as RegionCorp }
  return null
}

// ── DailyCredits JSON ───────────────────────────────────────────────────────
/** {"1":300,"2":500} → { '1': 300, '2': 500 }. 잘못된 값 · 0 이하 값은 버린다. */
export function parseDaily(raw: unknown): DailyCredits {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return {}
    try {
      obj = JSON.parse(raw)
    } catch {
      return {}
    }
  }
  const out: DailyCredits = {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const day = Number(k)
    const n = typeof v === 'number' ? v : Number(v)
    if (Number.isInteger(day) && day >= 1 && day <= 31 && Number.isFinite(n) && n > 0) out[String(day)] = n
  }
  return out
}

/** 날짜 순으로 정렬한 JSON 문자열 (쓴 날만) */
export function stringifyDaily(daily: DailyCredits): string {
  const keys = Object.keys(daily)
    .map(Number)
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 31 && daily[String(d)] > 0)
    .sort((a, b) => a - b)
  return JSON.stringify(Object.fromEntries(keys.map((d) => [String(d), round(daily[String(d)])])))
}

const round = (n: number) => Math.round(n * 1000) / 1000

/** 월의 일별 값 중 [start, end] (YYYY-MM-DD) 안의 합계 */
export function sumDaily(month: string, daily: DailyCredits, start: string, end: string): number {
  let s = 0
  for (const [k, v] of Object.entries(daily)) {
    const date = `${month}-${k.padStart(2, '0')}`
    if (date >= start && date <= end) s += v
  }
  return s
}

// ── SharePoint 항목 ↔ 행 변환 ───────────────────────────────────────────────
/** 선택(Choice) · 사용자 열은 `{ Value }` 객체로 오므로 값을 꺼낸다. */
function scalar(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'Value' in v) return (v as { Value: unknown }).Value
  return v
}

function coerce(def: ColumnDef, raw: unknown): unknown {
  const v = scalar(raw)
  if (v === null || v === undefined || v === '') return undefined
  switch (def.type) {
    case 'number': {
      const n = typeof v === 'number' ? v : Number(v)
      return Number.isFinite(n) ? n : undefined
    }
    case 'boolean':
      return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true' || String(v).toLowerCase() === 'yes'
    default:
      return String(v)
  }
}

function readFields(item: Record<string, unknown>, columns: readonly ColumnDef[]): Record<string, unknown> {
  const byName = new Map(columns.map((c) => [c.name, c]))
  const flat: Record<string, unknown> = {}
  for (const [name, raw] of Object.entries(item)) {
    const def = byName.get(name)
    if (!def) continue
    const value = coerce(def, raw)
    if (value !== undefined) flat[def.prop] = value
  }
  const idRaw = item.ID ?? item.Id ?? item.id
  if (idRaw !== undefined && idRaw !== null && idRaw !== '' && Number.isFinite(Number(idRaw))) flat.id = Number(idRaw)
  const modified = item.Modified ?? item.modified
  if (typeof modified === 'string' && modified) flat.modified = modified
  return flat
}

function writeFields(row: Record<string, unknown>, columns: readonly ColumnDef[], title: string): Record<string, unknown> {
  const fields: Record<string, unknown> = { Title: title.slice(0, 255) }
  for (const def of columns) {
    const v = row[def.prop]
    if (v === undefined || v === null || v === '') continue
    fields[def.name] = v
  }
  return fields
}

/** SharePoint 항목 → 사용량 행. RowKey · Month 가 없거나 키 모양이 틀리면 null (건너뜀). */
export function itemToUsage(item: Record<string, unknown>): UsageRow | null {
  const flat = readFields(item, USAGE_COLUMNS)
  if (typeof flat.rowKey !== 'string' || typeof flat.month !== 'string') return null
  const key = parseRowKey(flat.rowKey)
  if (!key || key.month !== flat.month) return null
  flat.dailyCredits = parseDaily(flat.dailyCredits)
  return flat as unknown as UsageRow
}

/** 사용량 행 → SharePoint 필드. DailyCredits 는 JSON 문자열로. 수집기 · 테스트가 같은 변환을 쓴다. */
export function usageToFields(row: UsageRow): Record<string, unknown> {
  return writeFields({ ...row, dailyCredits: stringifyDaily(row.dailyCredits) }, USAGE_COLUMNS, row.rowKey)
}

export function itemToInput(item: Record<string, unknown>): InputRow | null {
  const flat = readFields(item, INPUT_COLUMNS)
  if (typeof flat.month !== 'string' || !/^\d{4}-\d{2}$/.test(flat.month)) return null
  return flat as unknown as InputRow
}

export function inputToFields(row: InputRow): Record<string, unknown> {
  return writeFields(row as unknown as Record<string, unknown>, INPUT_COLUMNS, row.month)
}

/** SharePoint 항목 → FinOps_AllOrg 행. 키 모양 · 월 · 법인이 맞지 않으면 null (건너뜀). */
export function itemToRegion(item: Record<string, unknown>): RegionRow | null {
  const flat = readFields(item, REGION_COLUMNS)
  if (typeof flat.rowKey !== 'string' || typeof flat.month !== 'string') return null
  const key = parseRegionRowKey(flat.rowKey)
  if (!key || key.month !== flat.month || (flat.corp !== undefined && flat.corp !== key.corp)) return null
  flat.corp = key.corp
  flat.dailyCredits = parseDaily(flat.dailyCredits)
  return flat as unknown as RegionRow
}

export function regionToFields(row: RegionRow): Record<string, unknown> {
  return writeFields({ ...row, dailyCredits: stringifyDaily(row.dailyCredits) }, REGION_COLUMNS, row.rowKey)
}

export function itemToRegionInput(item: Record<string, unknown>): RegionInputRow | null {
  const flat = readFields(item, REGION_INPUT_COLUMNS)
  if (typeof flat.month !== 'string' || !/^\d{4}-\d{2}$/.test(flat.month)) return null
  return flat as unknown as RegionInputRow
}

export function regionInputToFields(row: RegionInputRow): Record<string, unknown> {
  return writeFields(row as unknown as Record<string, unknown>, REGION_INPUT_COLUMNS, row.month)
}

/** 같은 키의 행 중 가장 최근에 바뀐 행 (Modified 가 같으면 뒤의 행) */
export function latestModified<T extends { modified?: string }>(rows: readonly T[]): T | undefined {
  let best: T | undefined
  for (const r of rows) if (!best || (r.modified ?? '') >= (best.modified ?? '')) best = r
  return best
}

/** 월 값은 합치지 않고, 그 값이 있는 행 중 가장 최근에 바뀐 행에서 읽는다 (앱 · 수집기의 FinOps_AllOrg 계산이 같은 규칙). */
export function monthlyValueOf<K extends MonthlyValueField>(rows: readonly UsageRow[], field: K): UsageRow[K] | undefined {
  return latestModified(rows.filter((r) => r[field] !== undefined && r[field] !== null && r[field] !== ''))?.[field]
}
