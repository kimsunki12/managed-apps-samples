// PolicyBilling 열 (법인 월 요약 행 `YYYY-MM|corp`): 지출 정책 → 그 정책을 청구한 Azure 구독의 법인 · 그 정책을 쓴 사용자의 법인.
// 수집기가 쓰고(collector/collect.ts PolicyBilling 단계, 기존 값과 합침) 앱이 읽는다(정책 경고 ①·②, 청구 법인 단가). 금액은 담지 않는다.
// 형식: {"policies":[{"account":"power user policy","id":"…","name":"Power User Policy","to":["ENT08"],"usedBy":["ENT05","ENT08"],"credits":{"ENT05":787.058}}]}
import { COUNTRY_CODES, type CountryCode } from '../config/countries.ts'

export interface PolicyBillingEntry {
  /** Azure 비용 행 ResourceId 의 청구 계정 (…/microsoft.powerplatform/accounts/<account>, 소문자) — 오래된 정책은 표시 이름, 새 정책은 정책 GUID */
  account: string
  /** 맞춘 지출 정책 ID (못 맞추면 없음) */
  id?: string
  /** 맞춘 지출 정책 이름 */
  name?: string
  /** 이 정책을 청구한 구독의 법인 (보통 하나) */
  to: CountryCode[]
  /** 이 정책을 쓴 사용자의 법인 (그 달 수집한 날 기준, 실행마다 누적) */
  usedBy: CountryCode[]
  /**
   * 청구 법인 요약 행에만: 다른 법인(to 밖) 사용자가 이 정책으로 쓴, Azure 가 이미 청구한 크레딧 (그 달 1일 ~ BilledThrough).
   * 청구 법인만 볼 수 있는 사용자도 이 구독 비용에 든 다른 법인 사용분을 알 수 있게 한다.
   */
  credits?: Partial<Record<CountryCode, number>>
}

/** 한 칸에 담는 정책 수 상한 (메모 열 길이 보호) */
export const POLICY_BILLING_MAX = 200

const isCorp = (v: unknown): v is CountryCode => typeof v === 'string' && (COUNTRY_CODES as readonly string[]).includes(v)
const corps = (v: unknown): CountryCode[] => (Array.isArray(v) ? [...new Set(v.filter(isCorp))].sort() : [])

/** 법인 → 크레딧 (법인 코드 · 0 이상 유한 수만, 소수 셋째 자리, 법인 순서 고정). 남는 게 없으면 undefined */
function creditsOf(v: unknown): Partial<Record<CountryCode, number>> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const src = v as Record<string, unknown>
  const out: Partial<Record<CountryCode, number>> = {}
  for (const c of COUNTRY_CODES) {
    const n = src[c]
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[c] = Math.round(n * 1000) / 1000
  }
  return Object.keys(out).length ? out : undefined
}

/** 정렬 · 상한 — 같은 입력이면 같은 문자열 (다시 실행해도 바뀌지 않는다) */
function normalize(entries: readonly PolicyBillingEntry[]): PolicyBillingEntry[] {
  return [...entries]
    .map((e) => {
      const credits = creditsOf(e.credits)
      return { account: e.account, ...(e.id ? { id: e.id } : {}), ...(e.name ? { name: e.name } : {}), to: corps(e.to), usedBy: corps(e.usedBy), ...(credits ? { credits } : {}) }
    })
    .sort((a, b) => a.account.localeCompare(b.account))
    .slice(0, POLICY_BILLING_MAX)
}

export function policyBillingJson(entries: readonly PolicyBillingEntry[]): string {
  return JSON.stringify({ policies: normalize(entries) })
}

/** 열 값 → 항목. 비었거나 잘못된 값이면 undefined (= 모름) */
export function parsePolicyBilling(raw: unknown): PolicyBillingEntry[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return undefined
  }
  const list = (obj as { policies?: unknown } | null)?.policies
  if (!Array.isArray(list)) return undefined
  const out: PolicyBillingEntry[] = []
  for (const p of list as Record<string, unknown>[]) {
    if (!p || typeof p.account !== 'string' || !p.account) continue
    out.push({
      account: p.account,
      id: typeof p.id === 'string' ? p.id : undefined,
      name: typeof p.name === 'string' ? p.name : undefined,
      to: corps(p.to),
      usedBy: corps(p.usedBy),
      credits: creditsOf(p.credits),
    })
  }
  return normalize(out)
}

/**
 * 기존 열 값 + 이번 실행 값 → 합친 값. 청구 계정 기준 합집합: 청구 법인 · 정책 이름은 이번 값, 사용 법인은 합집합,
 * 크레딧은 법인별로 이번 값(그 달 전체를 다시 센 값)이 이전 값을 덮는다.
 * 수집기는 최근 며칠의 사용자만 보므로, 합쳐 두어야 한 달 동안 그 정책을 쓴 법인이 모두 남는다.
 */
export function mergePolicyBilling(prev: unknown, next: readonly PolicyBillingEntry[]): string {
  const merged = new Map((parsePolicyBilling(prev) ?? []).map((e) => [e.account, e]))
  for (const e of next) {
    const old = merged.get(e.account)
    merged.set(e.account, {
      ...e,
      id: e.id ?? old?.id,
      name: e.name ?? old?.name,
      usedBy: [...new Set([...(old?.usedBy ?? []), ...e.usedBy])],
      credits: old?.credits || e.credits ? { ...old?.credits, ...e.credits } : undefined,
    })
  }
  return policyBillingJson([...merged.values()])
}

/**
 * 법인 코드 바꾸기(Setup): 열 값 안의 코드(to · usedBy · credits 키)를 새 코드로. 지금 법인 표와 상관없이 글자 그대로 바꾼다.
 * 바꿀 것이 없거나 JSON 이 아니면 undefined (= 그대로 둔다)
 */
export function renameCodesInPolicyBilling(raw: unknown, renames: ReadonlyMap<string, string>): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return undefined
  }
  const list = (obj as { policies?: unknown } | null)?.policies
  if (!Array.isArray(list)) return undefined
  let changed = false
  const code = (c: unknown) => {
    const next = typeof c === 'string' ? renames.get(c) : undefined
    if (next === undefined) return c
    changed = true
    return next
  }
  const codes = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(code))].sort() : v)
  const policies = list.map((p: unknown) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return p
    const e = p as Record<string, unknown>
    const credits =
      e.credits && typeof e.credits === 'object' && !Array.isArray(e.credits)
        ? Object.fromEntries(Object.entries(e.credits as Record<string, unknown>).map(([k, n]) => [code(k) as string, n]))
        : e.credits
    return { ...e, to: codes(e.to), usedBy: codes(e.usedBy), ...(credits === undefined ? {} : { credits }) }
  })
  return changed ? JSON.stringify({ ...(obj as object), policies }) : undefined
}

/** 정책을 청구한 법인이 아닌 사용 법인 (①: 다른 법인 정책을 쓴 사용자 · ②: 여러 법인이 함께 쓰는 정책) */
export const crossBilledCorps = (e: PolicyBillingEntry): CountryCode[] => (e.to.length ? e.usedBy.filter((c) => !e.to.includes(c)) : [])
