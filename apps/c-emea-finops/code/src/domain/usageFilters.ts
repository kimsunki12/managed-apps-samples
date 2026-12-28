import type { CountryCode } from '../config/countries.ts'
import type { CountryRow, PolicyRow, UserRow } from './consumption.ts'

/** Usage details 의 드롭다운 값. 'ALL' = 거르지 않음. 사용자 · 정책은 ID 로 고른다 */
export const ALL = 'ALL'

export interface UsageFilters {
  country: string
  policy: string
  subscription: string
  /** 부서 (사용자 행 Department — Entra ID). 값이 없는 사용자는 부서를 고르면 빠진다 */
  department: string
  user: string
}

export const NO_FILTERS: UsageFilters = { country: ALL, policy: ALL, subscription: ALL, department: ALL, user: ALL }

export const hasFilters = (f: UsageFilters): boolean =>
  f.country !== ALL || f.policy !== ALL || f.subscription !== ALL || f.department !== ALL || f.user !== ALL

export interface FilterData {
  policies: readonly PolicyRow[]
  users: readonly UserRow[]
  /** 법인의 Azure 구독 이름 (법인 하나 = 구독 하나) */
  subscriptionOf: (c: CountryCode) => string
}

/** 현재 선택지에 없는 값(위의 법인 선택이 바뀌어 사라진 항목 등)은 거르지 않음으로 본다 */
export function validFilter(value: string, options: readonly string[]): string {
  return value === ALL || options.includes(value) ? value : ALL
}

// 세 표는 같은 다섯 필터를 각자의 행에 맞게 적용한다. 행의 숫자는 거르기 전과 같다 — 필터는 행을 고를 뿐 다시 계산하지 않는다.
// 부서는 사용자 행에만 있으므로, 정책 · 법인 표는 그 부서 사용자가 있는 행만 남긴다.

const inDepartment = (f: UsageFilters, d: FilterData) => d.users.filter((u) => u.department === f.department)

export function filterPolicies(rows: readonly PolicyRow[], f: UsageFilters, d: FilterData): PolicyRow[] {
  const user = f.user === ALL ? undefined : d.users.find((u) => u.id === f.user)
  const dept = f.department === ALL ? undefined : inDepartment(f, d)
  return rows.filter(
    (r) =>
      (f.country === ALL || r.corps.includes(f.country as CountryCode)) &&
      (f.policy === ALL || r.id === f.policy) &&
      (f.subscription === ALL || r.corps.some((c) => d.subscriptionOf(c) === f.subscription)) &&
      (!dept || dept.some((u) => u.policyIds.includes(r.id))) &&
      (f.user === ALL || Boolean(user?.policyIds.includes(r.id))),
  )
}

export function filterCountries(rows: readonly CountryRow[], f: UsageFilters, d: FilterData): CountryRow[] {
  const policy = f.policy === ALL ? undefined : d.policies.find((p) => p.id === f.policy)
  const user = f.user === ALL ? undefined : d.users.find((u) => u.id === f.user)
  const dept = f.department === ALL ? undefined : inDepartment(f, d)
  return rows.filter(
    (r) =>
      (f.country === ALL || r.country === f.country) &&
      (f.policy === ALL || Boolean(policy?.corps.includes(r.country))) &&
      (f.subscription === ALL || d.subscriptionOf(r.country) === f.subscription) &&
      (!dept || dept.some((u) => u.country === r.country)) &&
      (f.user === ALL || user?.country === r.country),
  )
}

export function filterUsers(rows: readonly UserRow[], f: UsageFilters, d: FilterData): UserRow[] {
  return rows.filter(
    (r) =>
      (f.country === ALL || r.country === f.country) &&
      (f.policy === ALL || r.policyIds.includes(f.policy)) &&
      (f.subscription === ALL || d.subscriptionOf(r.country) === f.subscription) &&
      (f.department === ALL || r.department === f.department) &&
      (f.user === ALL || r.id === f.user),
  )
}

/**
 * 정책별 부서 목록 (정책 표의 Department 열) — 그 정책으로 크레딧을 쓴 사용자들의 부서를 중복 없이 이름순으로.
 * 부서 필터가 정책을 고르는 기준과 같다. 부서를 모르는 사용자는 빠지고, 아무도 없으면 정책이 맵에 없다.
 */
export function departmentsByPolicy(users: readonly UserRow[]): Map<string, string[]> {
  const sets = new Map<string, Set<string>>()
  for (const u of users) {
    if (!u.department) continue
    for (const id of u.policyIds) sets.set(id, (sets.get(id) ?? new Set<string>()).add(u.department))
  }
  return new Map([...sets].map(([id, set]) => [id, [...set].sort()]))
}
