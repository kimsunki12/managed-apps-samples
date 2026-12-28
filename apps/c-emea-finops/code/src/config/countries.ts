// 법인(entity) 표 — 코드에 고정하지 않는다. 고객사가 SharePoint 리스트 FinOps_Entities 에 법인을 적으면 (앱 Setup 탭에서 편집)
// 앱 · 수집기가 실행할 때 그 표를 읽어 setEntities() 로 채운다. 아래 배열 · 표는 그때 같은 객체를 제자리에서 바꾼다 (다른 모듈이 가진 참조가 그대로 맞다).
// 사용자 → 법인: 메일(비어 있으면 UPN)이 EmailDomains 의 개별 주소와 같으면 그 법인, 아니면 메일 도메인으로 정한다.
// Azure 구독 → 법인: SubscriptionIds 표 (법인 하나에 구독 여러 개 가능, 구독 하나 = 법인 하나).
export type CountryCode = string

export interface Country {
  code: CountryCode
  name: string
  color: string
}

/** FinOps_Entities 의 한 행 (앱 Setup · 수집기 공용) */
export interface EntityConfig {
  /** 법인 코드 — 리스트 이름 FinOps_<코드> 에 쓴다 (영문 대문자 · 숫자 2–10자) */
  code: string
  /** 화면 이름 (비우면 "Entity N") */
  name?: string
  /** 메일 도메인 (`@` 뒤) 또는 개별 메일 주소 (그 주소만 이 법인) */
  domains?: readonly string[]
  /** Azure 구독 ID */
  subscriptionIds?: readonly string[]
}

const PALETTE = [
  '#2b4acb', '#e8a317', '#17a398', '#8e5cf0', '#e5524f', '#3d8bd9',
  '#c2410c', '#0f766e', '#a21caf', '#65a30d', '#be123c', '#0369a1',
  '#b45309', '#4d7c0f', '#7c3aed', '#0e7490', '#9f1239', '#475569',
]

/** 법인 코드 모양: 영문 대문자로 시작, 영문 대문자 · 숫자 2–10자 */
export const ENTITY_CODE_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/
/** 법인 코드로 쓸 수 없는 이름 (전사 리스트 · 합계 행과 겹친다) */
export const RESERVED_ENTITY_CODES: readonly string[] = ['ALL', 'ALLORG', 'ENTITIES', 'INPUTS']

/** 코드 검사: 문제가 있으면 영어 문구, 없으면 undefined */
export function entityCodeProblem(code: string): string | undefined {
  if (!ENTITY_CODE_PATTERN.test(code)) return `"${code}" is not a valid code — use 2–10 capital letters or digits, starting with a letter (e.g. ENT1)`
  if (RESERVED_ENTITY_CODES.includes(code)) return `"${code}" is reserved — choose another code`
  return undefined
}

/** 지금 설정된 법인 (설정 순서) */
export const COUNTRIES: Country[] = []
export const COUNTRY_CODES: CountryCode[] = []
/** 수집 · 대시보드 대상 법인 = 설정된 모든 법인 (COUNTRY_CODES 와 같은 배열) */
export const ACTIVE_COUNTRY_CODES: CountryCode[] = COUNTRY_CODES
export const COUNTRY_BY_CODE: Record<CountryCode, Country> = {}

export function isCountryCode(v: unknown): v is CountryCode {
  return typeof v === 'string' && COUNTRY_CODES.includes(v)
}

export function emptyByCountry<T>(make: () => T): Record<CountryCode, T> {
  return Object.fromEntries(COUNTRIES.map((c) => [c.code, make()])) as Record<CountryCode, T>
}

const tokens = (s: string) => s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)

/** 지출 정책 이름 → 법인: 이름의 단어 중 처음 나오는 법인 코드 ("ENT1-RND-POWER" → ENT1). 사용자가 없는 정책 행을 둘 법인을 정할 때 쓴다. */
export function countryFromPolicyName(name: string | null | undefined): CountryCode | undefined {
  return name ? tokens(name).find(isCountryCode) : undefined
}

// ── 메일 도메인 → 법인 ──────────────────────────────────────────────────────
export interface CorpDomains {
  /** 메일 도메인 (`@` 뒤 부분) 또는 개별 메일 주소 (`@` 가 있는 값). 대소문자는 무시한다 */
  domains: readonly string[]
  /** false 면 판정에 쓰지 않는다 (워크플로 입력 tables.domainTable 로만 줄 수 있다). 기본 true */
  confirmed?: boolean
  /** 법인을 아직 모를 때 쓰는 임시 이름 */
  name?: string
}

export type CorpDomainTable = Partial<Record<CountryCode, CorpDomains>>

/** 설정된 법인 → 메일 도메인 · 개별 주소 (FinOps_Entities.EmailDomains). setEntities 가 채운다 */
export const CORP_DOMAINS: CorpDomainTable = {}

const isConfirmed = (entry: CorpDomains | undefined) => entry !== undefined && entry.confirmed !== false

/** 수집 · 대시보드 대상 법인 = 표에서 판정에 쓰는 법인 (표의 순서 — 설정된 법인이면 설정 순서) */
export function activeCountries(table: CorpDomainTable = CORP_DOMAINS): CountryCode[] {
  const known = COUNTRY_CODES.filter((c) => isConfirmed(table[c]))
  const extra = Object.keys(table).filter((c) => !COUNTRY_CODES.includes(c) && isConfirmed(table[c]))
  return [...known, ...extra]
}

export function isActiveCountry(v: unknown, table: CorpDomainTable = CORP_DOMAINS): v is CountryCode {
  return typeof v === 'string' && isConfirmed(table[v])
}

// ── 화면 표시 이름 ──────────────────────────────────────────────────────────
// 화면에는 법인 코드 대신 이름을 보여 준다: 입력 리스트의 EntityName → FinOps_Entities 의 EntityName → 기본 "Entity N" (N = 설정 순서).
let entityNumbers: Map<CountryCode, number> | undefined
/** 법인의 화면 번호 (Entity N 의 N) — 표 정렬에도 쓴다 ("Entity 10" 이 "Entity 2" 앞에 오지 않게) */
export function entityNumber(code: CountryCode): number {
  entityNumbers ??= new Map(COUNTRY_CODES.map((c, i) => [c, i + 1]))
  return entityNumbers.get(code) ?? 0
}

/** 기본 화면 이름 "Entity N" */
export function defaultEntityName(code: CountryCode): string {
  return `Entity ${entityNumber(code)}`
}

/** 법인 이름의 최대 글자 수 (입력칸 · SharePoint 열 · 읽을 때 모두 같은 한도) */
export const ENTITY_NAME_MAX = 40

/** "Entity 3" 꼴 — 기본 이름 모양. 입력 리스트에 이 꼴이 저장돼 있으면 "이름 없음"(기본 이름)으로 읽는다 (이름을 지우면 기본 이름을 저장해 이전 달 값을 덮는다) */
export const isDefaultEntityLabel = (text: string): boolean => /^Entity \d+$/i.test(text.trim())

/** 입력한 이름을 정리한다: 앞뒤 · 중복 공백 · 제어 문자 제거, 40자까지. 비어 있으면 '' */
export function normalizeEntityName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ENTITY_NAME_MAX).trim()
}

// 관리자가 정한 법인 이름 (FinOps_Inputs_<법인>.EntityName). 입력 값을 읽거나 바꿀 때 inputsStore 가 채운다.
let customNames: Partial<Record<CountryCode, string>> = {}
// FinOps_Entities 의 EntityName (setEntities 가 채운다)
let configNames: Partial<Record<CountryCode, string>> = {}
export function setEntityNames(names: Partial<Record<CountryCode, string>>): void {
  customNames = Object.fromEntries(Object.entries(names).filter(([, v]) => typeof v === 'string' && v !== '')) as Partial<Record<CountryCode, string>>
}
/** 화면이 이름이 바뀐 것을 알아채도록 쓰는 키 (이름 표가 같으면 같은 문자열) */
export const entityNamesKey = (): string => JSON.stringify([customNames, configNames, COUNTRY_CODES])

export function entityName(code: CountryCode): string {
  return customNames[code] ?? configNames[code] ?? defaultEntityName(code)
}

/** 법인 여러 개를 화면 이름으로: "Entity 1, Entity 3 +2" (max 개까지만) */
export function entityList(codes: readonly CountryCode[], max = Infinity): string {
  const names = codes.map(entityName)
  return names.length > max ? `${names.slice(0, max).join(', ')} +${names.length - max}` : names.join(', ')
}

// ── 메일 → 법인 ─────────────────────────────────────────────────────────────
export type TestUserTable = Readonly<Record<string, CountryCode>>

/** 메일 주소: 메일, 비어 있으면 UPN. 소문자 */
const mailAddress = (mail: string | null | undefined, upn?: string | null) => (mail?.trim() || upn?.trim() || '').toLowerCase()

/** 메일 주소의 도메인: 마지막 `@` 뒤, 소문자. 메일이 비어 있으면 UPN 을 쓴다. */
export function mailDomain(mail: string | null | undefined, upn?: string | null): string | undefined {
  const address = mailAddress(mail, upn)
  const at = address.lastIndexOf('@')
  return (at >= 0 && address.slice(at + 1).trim()) || undefined
}

const isAddress = (value: string) => value.includes('@')

/** 표의 개별 메일 주소(소문자) → 법인. 도메인보다 먼저 맞춘다 (예: 공용 도메인을 쓰는 사용자를 법인에 하나씩 정할 때) */
export function addressTable(table: CorpDomainTable = CORP_DOMAINS): TestUserTable {
  const out: Record<string, CountryCode> = {}
  for (const code of Object.keys(table)) {
    const entry = table[code]
    if (!isConfirmed(entry)) continue
    for (const raw of entry?.domains ?? []) {
      const a = raw.trim().toLowerCase()
      if (!a || !isAddress(a)) continue
      const other = out[a]
      if (other && other !== code) throw new Error(`Email address "${a}" is set for both ${other} and ${code} — one address must belong to one entity (FinOps_Entities.EmailDomains)`)
      out[a] = code
    }
  }
  return out
}

export interface DomainIndex {
  /** 도메인 → 법인 (판정에 쓴다) */
  confirmed: ReadonlyMap<string, CountryCode>
  /** 판정에 쓰지 않는 법인(confirmed: false)의 도메인 → 후보 법인 (따로 센다). 판정에 쓰는 도메인과 겹치면 그쪽만 남는다 */
  provisional: ReadonlyMap<string, readonly CountryCode[]>
}

let domainIndexes = new WeakMap<CorpDomainTable, DomainIndex>()

/** 도메인 → 법인 역색인. 두 법인이 같은 도메인을 쓰면 오류다 (판정에 쓰지 않는 항목끼리 겹치는 것은 허용). 개별 주소는 addressTable 이 다룬다. */
export function domainIndex(table: CorpDomainTable = CORP_DOMAINS): DomainIndex {
  const cached = domainIndexes.get(table)
  if (cached) return cached
  const confirmed = new Map<string, CountryCode>()
  const provisional = new Map<string, CountryCode[]>()
  for (const code of Object.keys(table)) {
    const entry = table[code]
    for (const raw of entry?.domains ?? []) {
      const d = raw.trim().toLowerCase().replace(/^@/, '')
      if (!d || isAddress(d)) continue
      if (!isConfirmed(entry)) {
        if (!provisional.get(d)?.includes(code)) provisional.set(d, [...(provisional.get(d) ?? []), code])
        continue
      }
      const other = confirmed.get(d)
      if (other && other !== code) throw new Error(`Mail domain "${d}" is set for both ${other} and ${code} — one domain must belong to one entity (FinOps_Entities.EmailDomains)`)
      confirmed.set(d, code)
    }
  }
  for (const d of confirmed.keys()) provisional.delete(d)
  const index: DomainIndex = { confirmed, provisional }
  domainIndexes.set(table, index)
  return index
}

export interface MailClass {
  /** 메일(없으면 UPN) 도메인, 소문자 */
  domain?: string
  /** 정해진 법인 */
  corp?: CountryCode
  /** 판정에 쓰지 않는 법인 후보 — 따로 센다 */
  unconfirmed?: readonly CountryCode[]
  /** 개별 주소 표로 정했다 */
  testUser?: boolean
}

/**
 * 메일(비어 있으면 UPN) → 법인. 개별 주소가 표에 있으면 그 법인, 아니면 도메인이 정확히 같을 때 그 법인 (대소문자 무시, 하위 도메인은 다른 도메인).
 * 판정에 쓰지 않는 도메인이면 unconfirmed 에 후보 법인을 둔다.
 */
export function classifyMail(mail: string | null | undefined, upn?: string | null, table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): MailClass {
  const domain = mailDomain(mail, upn)
  if (!domain) return {}
  const byAddress = testUsers[mailAddress(mail, upn)]
  if (byAddress) return isActiveCountry(byAddress, table) ? { domain, corp: byAddress, testUser: true } : { domain, unconfirmed: [byAddress], testUser: true }
  const index = domainIndex(table)
  const corp = index.confirmed.get(domain)
  return corp ? { domain, corp } : { domain, unconfirmed: index.provisional.get(domain) }
}

/** 메일(비어 있으면 UPN) → 법인 (classifyMail 의 corp) */
export function countryFromMail(mail: string | null | undefined, upn?: string | null, table: CorpDomainTable = CORP_DOMAINS, testUsers: TestUserTable = addressTable(table)): CountryCode | undefined {
  return classifyMail(mail, upn, table, testUsers).corp
}

// ── Azure 구독 ID → 법인 ────────────────────────────────────────────────────
export interface CorpSubscriptionEntry {
  /** Azure 구독 ID 하나 (GUID, 대소문자 무시) — 워크플로 입력의 이전 모양 */
  id?: string
  /** Azure 구독 ID 여러 개 */
  ids?: readonly string[]
  /** 자리표시 ID — 실제 ID 를 받기 전까지 이 법인의 비용 · P3 값은 비어 있다 */
  placeholder?: boolean
}

export type CorpSubscriptionTable = Partial<Record<CountryCode, CorpSubscriptionEntry>>

/** 표 항목의 구독 ID 들 (소문자, 빈 값 제외) */
export function subscriptionIdsOf(entry: CorpSubscriptionEntry | undefined): string[] {
  if (!entry) return []
  return [...(entry.ids ?? []), ...(entry.id === undefined ? [] : [entry.id])].map((s) => String(s).trim().toLowerCase()).filter(Boolean)
}

/** 설정된 법인 → Azure 구독 ID (FinOps_Entities.SubscriptionIds). setEntities 가 채운다. 표에 없는 구독은 수집기가 건너뛴다 */
export const CORP_SUBSCRIPTIONS: CorpSubscriptionTable = {}

/** 구독 표 둘을 합친다 (뒤의 표가 같은 법인을 덮어쓴다) — 워크플로 입력의 tables.testSubscriptions 용 */
export function withTestSubscriptions(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS, test: CorpSubscriptionTable = {}): CorpSubscriptionTable {
  return Object.keys(test).length ? { ...table, ...test } : table
}

let subscriptionIndexes = new WeakMap<CorpSubscriptionTable, ReadonlyMap<string, CountryCode>>()

/** 구독 ID(소문자) → 법인. 같은 구독 ID 가 두 법인에 있으면 오류다. */
export function subscriptionIndex(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): ReadonlyMap<string, CountryCode> {
  const cached = subscriptionIndexes.get(table)
  if (cached) return cached
  const index = new Map<string, CountryCode>()
  for (const code of Object.keys(table)) {
    for (const id of subscriptionIdsOf(table[code])) {
      const other = index.get(id)
      if (other && other !== code) throw new Error(`Azure subscription ${id} is set for both ${other} and ${code} — one subscription must belong to one entity (FinOps_Entities.SubscriptionIds)`)
      index.set(id, code)
    }
  }
  subscriptionIndexes.set(table, index)
  return index
}

/** Azure 구독 ID → 법인 (GUID 대소문자 무시). 표에 없으면 undefined */
export function countryFromSubscriptionId(id: string | null | undefined, table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): CountryCode | undefined {
  const key = id?.trim().toLowerCase()
  return key ? subscriptionIndex(table).get(key) : undefined
}

/** 구독 표에서 아직 자리표시 ID(placeholder) 인 법인 */
export function placeholderSubscriptions(table: CorpSubscriptionTable = CORP_SUBSCRIPTIONS): CountryCode[] {
  return Object.keys(table).filter((c) => table[c]?.placeholder === true)
}

// ── 법인 표 설정 ────────────────────────────────────────────────────────────
/** 세미콜론 · 쉼표 · 공백 · 줄바꿈으로 나눈 값 목록 (빈 값 · 중복 제외, 소문자) */
export function splitList(text: unknown): string[] {
  if (Array.isArray(text)) return [...new Set(text.flatMap((t: unknown) => splitList(t)))]
  if (typeof text !== 'string') return []
  return [...new Set(text.split(/[;,\s]+/).map((s) => s.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))]
}

const listeners: (() => void)[] = []
/** 법인 표가 바뀔 때 부를 함수 (예: 리스트 이름 목록). 등록할 때 한 번 부른다 */
export function onEntitiesChanged(fn: () => void): void {
  listeners.push(fn)
  fn()
}

let configured: EntityConfig[] = []
/** 마지막으로 설정한 법인 표 (setEntities 에 준 순서 · 정리한 값) */
export function configuredEntities(): readonly EntityConfig[] {
  return configured
}

/**
 * 법인 표를 바꾼다 (앱: FinOps_Entities 를 읽은 뒤 · 수집기: 실행 처음 · 테스트: 준비 단계).
 * 코드가 잘못됐거나 겹치면 그 항목은 건너뛴다 (invalid 로 돌려준다). 도메인 · 구독이 두 법인에 겹치면 domainIndex · subscriptionIndex 가 던진다.
 */
export function setEntities(list: readonly EntityConfig[]): { invalid: string[] } {
  const invalid: string[] = []
  const seen = new Set<string>()
  const next: EntityConfig[] = []
  for (const raw of list) {
    const code = String(raw.code ?? '').trim().toUpperCase()
    const problem = entityCodeProblem(code)
    if (problem || seen.has(code)) {
      invalid.push(problem ?? `"${code}" appears twice`)
      continue
    }
    seen.add(code)
    const name = normalizeEntityName(raw.name)
    next.push({ code, ...(name ? { name } : {}), domains: splitList(raw.domains ?? []), subscriptionIds: splitList(raw.subscriptionIds ?? []) })
  }
  configured = next
  COUNTRIES.splice(0, COUNTRIES.length)
  COUNTRY_CODES.splice(0, COUNTRY_CODES.length)
  for (const k of Object.keys(COUNTRY_BY_CODE)) delete COUNTRY_BY_CODE[k]
  for (const k of Object.keys(CORP_DOMAINS)) delete CORP_DOMAINS[k]
  for (const k of Object.keys(CORP_SUBSCRIPTIONS)) delete CORP_SUBSCRIPTIONS[k]
  configNames = {}
  next.forEach((e, i) => {
    const country: Country = {
      code: e.code,
      get name() {
        return entityName(e.code)
      },
      color: PALETTE[i % PALETTE.length],
    }
    COUNTRIES.push(country)
    COUNTRY_CODES.push(e.code)
    COUNTRY_BY_CODE[e.code] = country
    CORP_DOMAINS[e.code] = { domains: e.domains ?? [] }
    if (e.subscriptionIds?.length) CORP_SUBSCRIPTIONS[e.code] = { ids: e.subscriptionIds }
    if (e.name) configNames[e.code] = e.name
  })
  entityNumbers = undefined
  domainIndexes = new WeakMap()
  subscriptionIndexes = new WeakMap()
  for (const fn of listeners) fn()
  return { invalid }
}

/** 예전 입력 표(domainTable · subscriptionTable) → 법인 표 (워크플로 입력에 표를 직접 준 경우) */
export function entitiesFromTables(domains: CorpDomainTable, subscriptions: CorpSubscriptionTable = {}): EntityConfig[] {
  return Object.keys(domains).map((code) => ({
    code,
    ...(domains[code]?.name ? { name: domains[code]?.name } : {}),
    domains: domains[code]?.domains ?? [],
    subscriptionIds: subscriptionIdsOf(subscriptions[code]),
  }))
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i

/** 법인 표 검사 (Setup 에서 저장하기 전). 문제마다 영어 문구 하나 — 없으면 빈 배열 */
export function validateEntities(list: readonly EntityConfig[]): string[] {
  const problems: string[] = []
  const codes = new Set<string>()
  const owner = new Map<string, string>()
  for (const e of list) {
    const code = String(e.code ?? '').trim().toUpperCase()
    const problem = entityCodeProblem(code)
    if (problem) problems.push(problem)
    else if (codes.has(code)) problems.push(`"${code}" appears twice — each entity needs its own code`)
    codes.add(code)
    for (const d of splitList(e.domains ?? [])) {
      if (isAddress(d) ? !DOMAIN.test(d.slice(d.indexOf('@') + 1)) : !DOMAIN.test(d)) problems.push(`${code}: "${d}" is not an email domain or address`)
      const other = owner.get(`m:${d}`)
      if (other && other !== code) problems.push(`"${d}" is set for both ${other} and ${code} — one domain or address belongs to one entity`)
      owner.set(`m:${d}`, code)
    }
    for (const s of splitList(e.subscriptionIds ?? [])) {
      if (!GUID.test(s)) problems.push(`${code}: "${s}" is not an Azure subscription ID (GUID)`)
      const other = owner.get(`s:${s}`)
      if (other && other !== code) problems.push(`Azure subscription ${s} is set for both ${other} and ${code}`)
      owner.set(`s:${s}`, code)
    }
  }
  return [...new Set(problems)]
}
