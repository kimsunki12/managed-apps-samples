import { useMemo, useSyncExternalStore } from 'react'
import { COUNTRY_CODES, isDefaultEntityLabel, normalizeEntityName, setEntityNames, type CountryCode } from '../config/countries.ts'
import { dayLabel, getClock, monthLabel, monthsBack } from '../domain/dates.ts'
import { getSource } from './index.ts'
import { inputsListTitle, latestModified, parseRowKey, type InputRow, type RegionInputRow, type UsageRow } from './schema.ts'

// 고객 입력값 (예산 · P3 구매 계획 · 계약 할인율 · 이름 표시 승인 · 법인 이름) — 법인별 `FinOps_Inputs_<법인>` 리스트가 저장소다 (ERD 2).
// 한 행 = 적용 시작 월(Month, PK). 값을 바꾸면 이번 달 행을 고치거나(있으면) 새로 만든다.
export interface CustomerInputs {
  /** 법인별 월 예산(크레딧) — D34, 합계 = 월 총예산 D31 */
  monthlyBudgetCredits: Record<CountryCode, number>
  /** 법인별 P3 구매 계획 Tier (0 = 계획 없음) — D38 */
  p3PlanTier: Record<CountryCode, number>
  /** 법인별 계약 할인율 0~1 (단가 = 정가 × (1 − 할인율)) — D06 */
  discountRate: Record<CountryCode, number>
  /** 법인별 할인율이 입력되어 있는가 — false 면 discountRate 0 은 "할인 없음"이 아니라 "모름"(정가로 계산 중) */
  discountSet: Record<CountryCode, boolean>
  /** 법인별 사용자 이름 표시 승인 — D22 */
  showUserNames: Record<CountryCode, boolean>
  /** 법인별 화면 이름 (관리자가 정함). '' = 기본 "Entity N" */
  entityName: Record<CountryCode, string>
}

export type InputsByCorp = Partial<Record<CountryCode, InputRow[]>>

/** 유럽 권역 입력 (FinOps_Inputs_AllOrg, 본사가 고친다) — 할인율은 법인별이라 여기 없다 */
export interface RegionInputs {
  /** 유럽 전체 월 예산(크레딧) */
  monthlyBudget: number
  /** 유럽 공동 P3 구매 계획 Tier (0 = 계획 없음) */
  p3PlanTier: number
}

const byCountry = <T>(v: T): Record<CountryCode, T> => Object.fromEntries(COUNTRY_CODES.map((c) => [c, v])) as Record<CountryCode, T>

export const EMPTY_INPUTS: CustomerInputs = {
  monthlyBudgetCredits: byCountry(0),
  p3PlanTier: byCountry(0),
  discountRate: byCountry(0),
  discountSet: byCountry(false),
  showUserNames: byCountry(false),
  entityName: byCountry(''),
}

type InputField = 'monthlyBudget' | 'discountRate' | 'p3PlanTier' | 'showUserNames' | 'entityName' | 'eurPerUsd'
type RegionInputField = 'monthlyBudget' | 'p3PlanTier'

/** 필드마다: Month ≤ month 이고 그 필드 값이 있는 행 중 가장 최근 달의 값 */
function latest<R extends { month: string; modified?: string }, K extends keyof R>(rows: readonly R[], field: K, month: string): R[K] | undefined {
  let best: R | undefined
  for (const r of rows) {
    if (r.month > month || r[field] === undefined || r[field] === null) continue
    if (!best || r.month > best.month || (r.month === best.month && (r.modified ?? '') > (best.modified ?? ''))) best = r
  }
  return best?.[field]
}

/** 입력 행 → 화면 계산에 쓰는 입력값 (순수 함수) */
export function deriveInputs(rows: InputsByCorp, month: string): CustomerInputs {
  const out: CustomerInputs = {
    monthlyBudgetCredits: byCountry(0),
    p3PlanTier: byCountry(0),
    discountRate: byCountry(0),
    discountSet: byCountry(false),
    showUserNames: byCountry(false),
    entityName: byCountry(''),
  }
  for (const c of COUNTRY_CODES) {
    const rs = rows[c] ?? []
    out.monthlyBudgetCredits[c] = latest(rs, 'monthlyBudget', month) ?? 0
    out.p3PlanTier[c] = latest(rs, 'p3PlanTier', month) ?? 0
    const discount = latest(rs, 'discountRate', month)
    out.discountRate[c] = Math.min(1, Math.max(0, discount ?? 0))
    out.discountSet[c] = discount !== undefined && discount !== null
    out.showUserNames[c] = latest(rs, 'showUserNames', month) === 1
    // 이름: 가장 최근 값. 비어 있거나 "Entity N" 꼴(= 이름을 지웠을 때 저장하는 기본 이름)이면 기본 이름 ('')
    const name = normalizeEntityName(latest(rs, 'entityName', month))
    out.entityName[c] = isDefaultEntityLabel(name) ? '' : name
  }
  return out
}

/**
 * 손으로 정한 환율 (1 USD = ? EUR) — 읽은 모든 법인 입력 행 중 Month ≤ month 이고 EurPerUsd 가 있는 가장 최근 행 (같은 달이면 나중에 바뀐 행).
 * 그 값이 0 이면 "Azure 청구 환율로 돌아감" — 손 환율 없음. 본사는 저장할 때 고칠 수 있는 모든 법인 리스트에 같이 쓴다
 * (법인 사용자는 자기 법인 리스트만 읽으므로 거기서 읽는다). 없으면 undefined.
 */
export function deriveManualFx(rows: InputsByCorp, month: string): ManualFx | undefined {
  // 같은 달 행끼리는 환율을 바꾼 시각(EurPerUsdSetBy 의 "|" 뒤)으로 고른다 — Modified 는 예산 등 다른 입력에도 바뀐다
  const setAt = (r: InputRow) => (r.eurPerUsdSetBy ?? '').split('|')[1]?.trim() || r.modified || ''
  let best: InputRow | undefined
  for (const c of COUNTRY_CODES)
    for (const r of rows[c] ?? []) {
      if (r.month > month || typeof r.eurPerUsd !== 'number' || !Number.isFinite(r.eurPerUsd)) continue
      if (!best || r.month > best.month || (r.month === best.month && setAt(r) > setAt(best))) best = r
    }
  if (!best || !((best.eurPerUsd ?? 0) > 0)) return undefined
  const [by, at] = (best.eurPerUsdSetBy ?? '').split('|')
  return { rate: best.eurPerUsd as number, month: best.month, ...(by?.trim() ? { by: by.trim() } : {}), ...(at?.trim() ? { at: at.trim() } : best.modified ? { at: best.modified } : {}) }
}

/** 손 환율 숫자만 (없으면 undefined) */
export function deriveEurPerUsd(rows: InputsByCorp, month: string): number | undefined {
  return deriveManualFx(rows, month)?.rate
}

export interface ManualFx {
  rate: number
  /** 그 값이 적힌 입력 행의 달 */
  month: string
  /** 바꾼 사람 (EurPerUsdSetBy) */
  by?: string
  /** 바꾼 시각 UTC ISO (EurPerUsdSetBy, 없으면 행의 Modified) */
  at?: string
}

// ── Azure 청구 환율 ─────────────────────────────────────────────────────────
// 수집기가 법인 요약 행(YYYY-MM|corp)에 그 달 Azure 청구 통화(BillingCurrency)와, EUR 청구면 Azure 청구 환율(BillingEurPerUsd = Cost ÷ CostUSD)을 쓴다.
// 앱은 손으로 정한 환율이 있으면 그것을 (Azure 값을 덮어씀), 없으면 Azure 청구 환율을, 둘 다 없으면 USD 로 둔다.
export interface BillingFx {
  /** 그 값을 읽은 달 */
  month: string
  /** Azure 청구 통화 (USD · EUR …) */
  currency: string
  /** 1 USD = ? EUR — EUR 청구일 때만 */
  eurPerUsd?: number
}

/**
 * 법인 요약 행 → Azure 청구 통화 · 환율. 가장 최근 달부터 보고, BillingCurrency 가 있는 첫 달의 값 (같은 달이면 가장 최근에 바뀐 행).
 * 그 달 청구 통화가 EUR 가 아니면 환율은 없다 (예전 달의 EUR 환율을 끌어오지 않는다). 아무 달에도 없으면 undefined.
 */
export function deriveBillingFx(rows: readonly UsageRow[], month: string): BillingFx | undefined {
  const withFx = rows.filter((r) => r.month <= month && parseRowKey(r.rowKey)?.kind === 'corp' && typeof r.billingCurrency === 'string' && r.billingCurrency.trim() !== '')
  if (!withFx.length) return undefined
  const newest = withFx.reduce((m, r) => (r.month > m ? r.month : m), '')
  const row = latestModified(withFx.filter((r) => r.month === newest && (r.billingEurPerUsd ?? 0) > 0)) ?? latestModified(withFx.filter((r) => r.month === newest))
  if (!row) return undefined
  const currency = (row.billingCurrency ?? '').trim().toUpperCase()
  const rate = row.billingEurPerUsd
  return { month: newest, currency, ...(currency === 'EUR' && typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? { eurPerUsd: rate } : {}) }
}

export interface FxRate {
  /** 1 USD = ? EUR. undefined = 쓸 환율이 없다 (금액은 USD 로 둔다) */
  rate?: number
  /** manual = 손으로 정함 (Azure 값을 덮어씀) · azure = Azure 청구 환율 · none = 없음 */
  source: 'azure' | 'manual' | 'none'
  /** azure 일 때: 그 환율의 달 */
  month?: string
  /** manual 일 때: 바꾼 사람 · 시각 */
  setBy?: string
  setAt?: string
  /** 덮어쓰지 않았다면 쓸 Azure 청구 환율 ("Azure 환율로 돌아가기" 에 보인다) */
  azureRate?: number
  azureMonth?: string
  /** 알고 있는 Azure 청구 통화 (수집기가 쓴 값) */
  billingCurrency?: string
}

/** 손으로 정한 환율이 먼저 (Azure 값을 덮어씀), 없으면 Azure 청구 환율 */
export function resolveFxRate(billing: BillingFx | undefined, manual: ManualFx | undefined): FxRate {
  const azure = billing?.eurPerUsd ? { azureRate: billing.eurPerUsd, azureMonth: billing.month } : {}
  const common = { ...azure, ...(billing?.currency ? { billingCurrency: billing.currency } : {}) }
  if (manual) return { rate: manual.rate, source: 'manual', ...(manual.by ? { setBy: manual.by } : {}), ...(manual.at ? { setAt: manual.at } : {}), ...common }
  if (billing?.eurPerUsd) return { rate: billing.eurPerUsd, source: 'azure', month: billing.month, ...common }
  return { source: 'none', ...common }
}

/** 화면에 보이는 환율 출처: "Azure billing rate · Nov 2026" · "Set manually by Alex · Nov 12, 2026" · 없음 */
export function fxSourceLabel(fx: FxRate): string | undefined {
  if (fx.source === 'azure') return `Azure billing rate · ${monthLabel(fx.month ?? '')}`
  if (fx.source !== 'manual') return undefined
  const at = fx.setAt && /^\d{4}-\d{2}-\d{2}/.test(fx.setAt) ? `${dayLabel(fx.setAt.slice(0, 10))}, ${fx.setAt.slice(0, 4)}` : undefined
  return `Set manually${fx.setBy ? ` by ${fx.setBy}` : ''}${at ? ` · ${at}` : ''}`
}

/** FinOps_Inputs_AllOrg 행 → 그 달의 유럽 입력값 (필드마다 Month ≤ month 인 가장 최근 값, 법인 입력과 같은 규칙) */
export function deriveRegionInputs(rows: readonly RegionInputRow[], month: string): RegionInputs {
  return {
    monthlyBudget: latest(rows, 'monthlyBudget', month) ?? 0,
    p3PlanTier: latest(rows, 'p3PlanTier', month) ?? 0,
  }
}

export interface InputsState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  rows: InputsByCorp
  /** FinOps_Inputs_AllOrg 행 (본사만 읽는다) */
  regionRows: RegionInputRow[]
  /** FinOps_Inputs_AllOrg 를 읽지 못한 이유 */
  regionError?: string
  /** Azure 청구 통화 · 환율 (법인 요약 행). undefined = 아직 없음 */
  billingFx?: BillingFx
  error?: string
  /** 마지막 저장 실패 메시지 (저장 전 값으로 되돌림) */
  saveError?: string
  saving: boolean
}

let state: InputsState = { status: 'idle', rows: {}, regionRows: [], saving: false }
const listeners = new Set<() => void>()

function set(next: Partial<InputsState>) {
  state = { ...state, ...next }
  // 입력 행이 바뀌면 화면 이름 표(법인 이름)도 같이 바꾼다 — 읽거나 저장(낙관적 갱신 · 되돌림)할 때마다 같은 규칙으로 다시 만든다
  if ('rows' in next) setEntityNames(namesFromRows(state.rows))
  listeners.forEach((l) => l())
}

/** 입력 행 → 법인 이름 표 (이름을 정한 법인만) */
function namesFromRows(rows: InputsByCorp): Partial<Record<CountryCode, string>> {
  const names = deriveInputs(rows, getClock().currentMonth).entityName
  return Object.fromEntries(COUNTRY_CODES.filter((c) => names[c] !== '').map((c) => [c, names[c]]))
}

export const getInputsState = (): InputsState => state

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useInputsState(): InputsState {
  return useSyncExternalStore(subscribe, getInputsState, getInputsState)
}

/** 현재 달 기준 입력값 */
export function useCustomerInputs(): CustomerInputs {
  const s = useInputsState()
  const month = getClock().currentMonth
  return useMemo(() => deriveInputs(s.rows, month), [s.rows, month])
}

/** 현재 달 기준 유럽 입력값 */
export function useRegionInputs(): RegionInputs {
  const s = useInputsState()
  const month = getClock().currentMonth
  return useMemo(() => deriveRegionInputs(s.regionRows, month), [s.regionRows, month])
}

/** 현재 달 기준 환율 (1 USD = ? EUR): 손으로 정한 환율, 없으면 Azure 청구 환율. 둘 다 없으면 undefined */
export function useEurPerUsd(): number | undefined {
  return useFxRate().rate
}

/** 현재 달 기준 환율과 그 출처 (손으로 정함 · Azure 청구 환율 · 없음) */
export function useFxRate(): FxRate {
  const s = useInputsState()
  const month = getClock().currentMonth
  return useMemo(() => resolveFxRate(s.billingFx, deriveManualFx(s.rows, month)), [s.billingFx, s.rows, month])
}

/** Azure 청구 환율을 찾을 최근 달 수 (이번 달 포함) */
const BILLING_FX_MONTHS = 3

/**
 * 읽을 수 있는 법인 리스트의 법인 요약 행에서 Azure 청구 통화 · 환율을 읽는다 (이번 달부터 거슬러, 값이 있는 첫 달).
 * 읽기 실패는 무시한다 — 본사 입력 환율로 계속.
 */
export async function loadBillingFx(corps: readonly CountryCode[], readUsage: (corp: CountryCode, month: string) => Promise<UsageRow[]>): Promise<BillingFx | undefined> {
  const month = getClock().currentMonth
  let found: BillingFx | undefined
  for (const m of [...monthsBack(month, BILLING_FX_MONTHS)].reverse()) {
    const parts = await Promise.all(corps.map((c) => readUsage(c, m).catch(() => [] as UsageRow[])))
    found = deriveBillingFx(parts.flat(), month)
    if (found) break
  }
  set({ billingFx: found })
  return found
}

/** 본사: FinOps_Inputs_AllOrg 를 읽는다. 실패해도 앱은 계속 (빈 입력 + regionError) */
export async function loadRegionInputs(): Promise<RegionInputRow[]> {
  try {
    const rows = await (await getSource()).readRegionInputs()
    set({ regionRows: rows, regionError: undefined })
    return rows
  } catch (e) {
    set({ regionRows: [], regionError: e instanceof Error ? e.message : String(e) })
    return []
  }
}

/** 읽을 수 있는 법인의 입력 리스트를 읽는다 */
export async function loadInputs(corps: readonly CountryCode[]): Promise<InputsByCorp> {
  set({ status: 'loading', error: undefined })
  try {
    const source = await getSource()
    const parts = await Promise.all(corps.map(async (c) => [c, await source.readInputs(c)] as const))
    const rows: InputsByCorp = Object.fromEntries(parts)
    set({ status: 'ready', rows })
    return rows
  } catch (e) {
    set({ status: 'error', error: e instanceof Error ? e.message : String(e) })
    throw e
  }
}

type Patch = Partial<Pick<InputRow, InputField>>

/** 이번 달 행에 값을 덮어쓴다 — 같은 행의 다른 필드는 그대로 둔다. 저장되면 true, 실패하면(저장 전 값으로 되돌리고 saveError 를 남김) false */
async function persist(corp: CountryCode, patch: Patch): Promise<boolean> {
  const month = getClock().currentMonth
  const before = state.rows
  const corpRows = before[corp] ?? []
  const prior = corpRows.find((r) => r.month === month)
  const next: InputRow = { ...prior, ...patch, month }
  const replace = (rows: InputRow[] | undefined, row: InputRow) => [...(rows ?? []).filter((r) => r.month !== month), row]
  set({ rows: { ...before, [corp]: replace(corpRows, next) }, saving: true, saveError: undefined })
  try {
    const saved = await (await getSource()).saveInput(corp, next)
    set({ rows: { ...state.rows, [corp]: replace(state.rows[corp], saved) }, saving: false })
    return true
  } catch (e) {
    set({ rows: before, saving: false, saveError: e instanceof Error ? e.message : String(e) })
    return false
  }
}

/** FinOps_Inputs_AllOrg 의 이번 달 행에 값을 덮어쓴다 — 법인 입력과 같은 규칙 */
async function persistRegion(patch: Partial<Pick<RegionInputRow, RegionInputField>>): Promise<void> {
  const month = getClock().currentMonth
  const before = state.regionRows
  const prior = before.find((r) => r.month === month)
  const next: RegionInputRow = { ...prior, ...patch, month }
  const replace = (rows: RegionInputRow[], row: RegionInputRow) => [...rows.filter((r) => r.month !== month), row]
  set({ regionRows: replace(before, next), saving: true, saveError: undefined })
  try {
    const saved = await (await getSource()).saveRegionInput(next)
    set({ regionRows: replace(state.regionRows, saved), saving: false })
  } catch (e) {
    set({ regionRows: before, saving: false, saveError: e instanceof Error ? e.message : String(e) })
  }
}

/** FinOps_Inputs_AllOrg 의 MonthlyBudget 열에 연 예산(크레딧) ÷ 12 를 저장한다 — 법인 예산(saveYearlyBudget)과 같은 방식: 열 구조는 그대로, 월 값은 반올림하지 않는다 */
export const saveRegionYearlyBudget = (yearly: number) => persistRegion({ monthlyBudget: Math.max(0, Math.round(yearly)) / 12 })

export const saveRegionPlanTier = (tier: number) => persistRegion({ p3PlanTier: tier })

export const saveBudget = (corp: CountryCode, credits: number) => persist(corp, { monthlyBudget: Math.round(credits) })

/** 연 예산(크레딧) → 법인 Inputs 리스트의 MonthlyBudget 열에 연 예산 ÷ 12 를 저장한다 (열 구조는 그대로). 월 값은 반올림하지 않는다 — 다시 읽어 × 12 하면 입력한 연 예산이 그대로 나온다. */
export const saveYearlyBudget = (corp: CountryCode, yearly: number) => persist(corp, { monthlyBudget: Math.max(0, Math.round(yearly)) / 12 })

/** 저장된 월 예산 → 화면의 연 예산 (정수). 월 값이 소수여도 × 12 를 반올림하면 입력한 연 예산이다. */
export const yearlyBudgetOf = (monthly: number): number => Math.round(monthly * 12)

export const savePlanTier = (corp: CountryCode, tier: number) => persist(corp, { p3PlanTier: tier })

export const saveDiscount = (corp: CountryCode, rate: number) => persist(corp, { discountRate: Math.min(1, Math.max(0, rate)) })

export const saveShowNames = (corp: CountryCode, show: boolean) => persist(corp, { showUserNames: show ? 1 : 0 })

/**
 * 법인 이름 저장 — `stored` 는 checkEntityName 이 정한 값 (이름을 지우면 기본 이름 "Entity N" 이 온다: 이전 달 행의 이름을 덮어 기본 이름으로 읽히게).
 * EntityName 열이 아직 없는 리스트(Setup 전)에서는 저장이 실패한다 — 그때는 "Setup 을 다시 실행해 열을 추가" 하라고 안내한다.
 */
export async function saveEntityName(corp: CountryCode, stored: string): Promise<boolean> {
  const ok = await persist(corp, { entityName: stored })
  if (!ok && state.saveError !== undefined) {
    const hint = `The EntityName column may be missing in ${inputsListTitle(corp)} — run Setup again (Setup tab) to add it.`
    set({ saveError: /entityname|field or property|does not exist/i.test(state.saveError) ? hint : `${state.saveError} — ${hint}` })
  }
  return ok
}

export function dismissSaveError(): void {
  set({ saveError: undefined })
}

/**
 * 환율 저장 (본사만) — 고칠 수 있는 모든 법인 리스트의 이번 달 행 EurPerUsd 에 같은 값을 쓴다 (법인 사용자는 자기 법인 리스트에서 읽는다).
 * rate > 0 = 손으로 정한 환율 (Azure 청구 환율을 덮어씀) · rate = 0 = Azure 청구 환율로 돌아감. EurPerUsdSetBy 에 "<by>|<UTC 시각>" 을 같이 쓴다.
 * 법인마다 따로 저장하고, 실패한 법인만 그 법인 행을 저장 전 값으로 되돌린다 (persist 의 통째 되돌림은 병렬 저장끼리 서로 지우므로 쓰지 않는다).
 * 실패한 법인 목록을 돌려준다 (빈 배열 = 모두 저장). 열이 아직 없으면(Setup 전) Setup 을 다시 실행하라고 안내한다.
 */
export async function saveEurPerUsd(corps: readonly CountryCode[], rate: number, by = ''): Promise<CountryCode[]> {
  if (!(Number.isFinite(rate) && rate >= 0) || corps.length === 0) return [...corps]
  const month = getClock().currentMonth
  const setBy = `${by.replace(/\|/g, '/').trim().slice(0, 200)}|${new Date().toISOString()}`
  const patch = { eurPerUsd: rate, eurPerUsdSetBy: setBy, month }
  const replace = (rows: InputRow[] | undefined, row: InputRow) => [...(rows ?? []).filter((r) => r.month !== month), row]
  const priors = new Map(corps.map((c) => [c, (state.rows[c] ?? []).find((r) => r.month === month)] as const))
  const optimistic: InputsByCorp = { ...state.rows }
  for (const c of corps) optimistic[c] = replace(state.rows[c], { ...priors.get(c), ...patch, modified: new Date().toISOString() })
  set({ rows: optimistic, saving: true, saveError: undefined })
  const source = await getSource()
  const results = await Promise.allSettled(corps.map((c) => source.saveInput(c, { ...priors.get(c), ...patch })))
  const rows: InputsByCorp = { ...state.rows }
  const failed: CountryCode[] = []
  let error: string | undefined
  results.forEach((r, i) => {
    const c = corps[i]
    if (r.status === 'fulfilled') rows[c] = replace(rows[c], r.value)
    else {
      failed.push(c)
      error ??= r.reason instanceof Error ? r.reason.message : String(r.reason)
      const prior = priors.get(c)
      rows[c] = prior ? replace(rows[c], prior) : (rows[c] ?? []).filter((x) => x.month !== month)
    }
  })
  let saveError: string | undefined
  if (error !== undefined) {
    const hint = `The EurPerUsd / EurPerUsdSetBy columns may be missing in ${failed.map(inputsListTitle).join(', ')} — run Setup again (Setup tab) to add them.`
    saveError = /eurperusd|field or property|does not exist/i.test(error) ? hint : `${error} — ${hint}`
  }
  set({ rows, saving: false, saveError })
  return failed
}
