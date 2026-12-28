// 적재(sink): 수집 결과를 법인 리스트 FinOps_<법인> 에 합쳐 쓰고, 그 결과로 조직 전체 요약 FinOps_AllOrg 를 갱신한다(region.ts). 실제 SharePoint(Graph) · 메모리(테스트) · JSON 파일(dry-run) 세 가지.
// 규칙(ERD 2): 수집한 날의 값만 덮어쓰고 다른 날은 기존 행 값을 유지한다. 정책이 바뀐 사용자는 새 RowKey 행이 생기고 옛 행은 그대로 둔다.
import { COUNTRY_CODES, type CountryCode, type EntityConfig } from '../src/config/countries.ts'
import { minDate, monthEnd, monthOf, monthStart } from '../src/domain/dates.ts'
import { mergePolicyBilling, type PolicyBillingEntry } from '../src/data/policyBilling.ts'
import {
  ALL_LIST_TITLES,
  ENTITIES_LIST_TITLE,
  ORG_LIST_TITLE,
  entitiesFromItems,
  USAGE_COLUMNS,
  corpRowKey,
  dataListTitle,
  itemToRegion,
  itemToUsage,
  latestModified,
  parseRowKey,
  policyIdOf,
  sumDaily,
  usageToFields,
  userRowKey,
  type RegionRow,
  type UsageRow,
} from '../src/data/schema.ts'
import { pmap, type CollectResult } from './collect.ts'
import { applyOps, writeRegion } from './region.ts'
import { MONTHLY_FIELDS, createdOn, dayKey, dayOfKey, existedOn, policyFields, policyOnDay, policyWarnings, withUsedBy, type PolicyInfo } from './transform.ts'

/** 한 항목 쓰기: id 가 있으면 PATCH(바뀐 열만), 없으면 POST(새 행) */
export interface WriteOp {
  id?: number
  /** RowKey — 로그용 */
  key: string
  fields: Record<string, unknown>
}

export interface WriteCounts {
  created: number
  updated: number
  failed: number
  errors: string[]
}

export interface ListWriteReport extends WriteCounts {
  list: string
  unchanged: number
  /** 실패로 세지 않는 경고 (예: FinOps_AllOrg 에서 건너뛴 법인, 법인마다 다른 UnitPrice) */
  notes?: string[]
}

export interface Sink {
  describe(): string
  /** 법인 리스트의 그 달 행. 리스트가 없으면 "Setup 을 먼저 실행" 오류를 던진다 */
  readUsage(corp: CountryCode, month: string): Promise<UsageRow[]>
  /** FinOps_AllOrg 의 그 달 행. 리스트가 없으면 "Setup 을 먼저 실행" 오류를 던진다 */
  readRegion(month: string): Promise<RegionRow[]>
  write(list: string, ops: WriteOp[]): Promise<WriteCounts>
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const missingList = (title: string, where: string) => `List ${title} does not exist on ${where} — run Setup first (npm run collect -- --setup).`

// ── 쓰기 계획 (순수 함수) ────────────────────────────────────────────────────
function same(a: unknown, b: unknown): boolean {
  const na = a === undefined || a === null || a === ''
  const nb = b === undefined || b === null || b === ''
  if (na || nb) return na && nb
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) < 1e-9
  return String(a) === String(b)
}

const USAGE_NAMES = ['Title', ...USAGE_COLUMNS.map((c) => c.name)]

/** 바뀐 열만 담은 패치. 새 값이 비면 null 로 지운다(예: 한도가 무제한으로 바뀜). 같으면 null. */
export function diffFields(next: Record<string, unknown>, existing: Record<string, unknown>, names: readonly string[] = USAGE_NAMES): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}
  for (const n of names) if (!same(next[n], existing[n])) patch[n] = next[n] ?? null
  return Object.keys(patch).length ? patch : null
}

export interface ExistingRows {
  /** 법인 → 윈도 월의 기존 행. 읽지 못한 리스트는 키가 없다 (그 리스트에는 쓰지 않는다) */
  usage: Map<CountryCode, UsageRow[]>
}

export interface WritePlan {
  /** 리스트 제목 → 쓰기 */
  ops: Map<string, WriteOp[]>
  unchanged: Map<string, number>
  /** 쓰기 뒤 상태로 본 경고: 다른 법인 구독으로 청구된 정책(policyWarnings) · 정책을 만든 날의 사용분 — writeResult 가 result.warnings 에 더한다 */
  warnings: string[]
}

interface Slot {
  corp: CountryCode
  original?: UsageRow
  row: UsageRow
  touched: boolean
}

const cloneRow = (r: UsageRow): UsageRow => ({ ...r, dailyCredits: { ...r.dailyCredits } })
const NO_POLICY_FIELDS = { policyName: undefined, policyStatus: undefined, policyLimit: undefined, policyPerUserLimit: undefined, memberCount: undefined }
const policyStale = (row: UsageRow, p: PolicyInfo) => {
  const f = policyFields(p)
  return (
    !same(row.policyName, f.policyName) ||
    !same(row.policyStatus, f.policyStatus) ||
    !same(row.policyLimit, f.policyLimit) ||
    !same(row.policyPerUserLimit, f.policyPerUserLimit) ||
    !same(row.memberCount, f.memberCount)
  )
}

/**
 * 수집 결과 + 기존 행 → 쓰기 목록.
 * - 사용자 행: 수집한 날(collected.userDays)만 덮어쓴다. 그 날 값을 이미 가진 행이 있으면 그 행에서 고친다(한 번 기록한 날은 그 정책에 남는다 — 정책이 바뀐 뒤 다시 수집해도 같은 날이 두 행에 생기지 않는다). 새 날은 그날의 정책 행(RowKey)에 넣고, 없으면 만든다.
 * - 예외: 기존 행의 날 중 그 행의 정책이 그날 아직 없던(그날 뒤에 만든) 날은 그날의 정책(policyOnDay) 행으로 옮긴다 — 수집 창 밖의 날도.
 * - 정책 열: 행이 속한 정책의 현재 값. 이번 달 정책 값이 바뀌었는데 쓸 행이 없으면 그 정책의 최신 행을 갱신한다(앱은 최신 Modified 행에서 읽는다).
 * - 월 값: 쓰는 모든 행 + 법인 요약 행에 같은 값. 이번 실행에서 모르는 열(실패 · 건너뜀)은 그 법인 · 월의 최신 행 값을 유지한다.
 * - PolicyBilling: 사용 법인(usedBy)을 쓰기 뒤의 행(수집한 날 · 옮긴 날)으로 다시 세고 기존 값과 합친다. 경고도 그 값으로 낸다.
 *   청구 법인 행에는 다른 법인 사용자가 그 정책으로 쓴, 청구된 크레딧(credits)도 적는다.
 */
export function planWrites(result: CollectResult, existing: ExistingRows): WritePlan {
  const ops = new Map<string, WriteOp[]>()
  const unchanged = new Map<string, number>()
  const warnings: string[] = []
  const push = (list: string, op: WriteOp) => ops.set(list, [...(ops.get(list) ?? []), op])
  const keep = (list: string) => unchanged.set(list, (unchanged.get(list) ?? 0) + 1)
  const classified = new Set(result.classifiedUsers)
  const policyById = new Map(result.policies.map((p) => [p.id, p]))
  const monthlyOf = new Map(result.monthly.map((m) => [`${m.corp}|${m.month}`, m]))
  const currentMonth = result.window.months.at(-1)

  for (const month of result.window.months) {
    const slots = new Map<string, Slot>()
    const slotKey = (corp: CountryCode, rowKey: string) => `${corp}|${rowKey}`
    for (const [corp, rows] of existing.usage) {
      for (const r of rows) {
        if (r.month !== month) continue
        const prev = slots.get(slotKey(corp, r.rowKey))
        if (!prev?.original || latestModified([prev.original, r]) === r) slots.set(slotKey(corp, r.rowKey), { corp, original: r, row: cloneRow(r), touched: false })
      }
    }
    const create = (corp: CountryCode, row: UsageRow): Slot => {
      const s: Slot = { corp, row: { ...row, dailyCredits: {} }, touched: true }
      slots.set(slotKey(corp, row.rowKey), s)
      return s
    }
    const writable = (corp: CountryCode) => existing.usage.has(corp)

    // 사용자 행
    const keys = result.collected.userDays.filter((d) => monthOf(d) === month).map(dayKey)
    // 이번 실행의 사용자 행: 사용자 × 그날의 정책마다 한 행
    const runUser = new Map<string, { corp: CountryCode; row: UsageRow }[]>()
    for (const u of result.usage) if (u.row.month === month && u.row.userId) runUser.set(u.row.userId.toLowerCase(), [...(runUser.get(u.row.userId.toLowerCase()) ?? []), u])
    const userSlots = new Map<string, Slot[]>()
    for (const s of slots.values()) {
      const k = parseRowKey(s.row.rowKey)
      if (k?.kind === 'user' && k.userId) userSlots.set(k.userId.toLowerCase(), [...(userSlots.get(k.userId.toLowerCase()) ?? []), s])
    }

    // 그 정책이 아직 없던 날 → 그날의 정책 행으로 옮긴다 (예: 11-12 사용분이 11-13 에 만든 정책 행에 들어 있음)
    const moved = new Set<string>()
    for (const [id, mine] of userSlots) {
      const candidates = result.candidates.get(id)
      if (!classified.has(id) || !candidates) continue
      for (const s of [...mine]) {
        const p = policyById.get(policyIdOf(s.row) ?? '')
        const userId = parseRowKey(s.row.rowKey)?.userId
        if (!p || !userId) continue
        for (const k of Object.keys(s.row.dailyCredits)) {
          const day = dayOfKey(month, k)
          if (existedOn(p, day)) continue
          const v = s.row.dailyCredits[k]
          delete s.row.dailyCredits[k]
          s.touched = true
          if (!(v > 0)) continue
          const key = userRowKey(month, userId, policyOnDay(candidates, day)?.id)
          let t = slots.get(slotKey(s.corp, key))
          if (!t) {
            t = create(s.corp, { ...s.row, id: undefined, modified: undefined, rowKey: key })
            mine.push(t)
          }
          t.touched = true
          if (t.row.dailyCredits[k] === undefined) t.row.dailyCredits[k] = v
          moved.add(`${slotKey(s.corp, key)}|${k}`)
        }
      }
    }

    for (const id of new Set([...runUser.keys(), ...userSlots.keys()])) {
      if (!classified.has(id)) continue
      const runs = runUser.get(id) ?? []
      const mine = userSlots.get(id) ?? []
      const ownOf = (run: { corp: CountryCode; row: UsageRow }) => (writable(run.corp) ? slots.get(slotKey(run.corp, run.row.rowKey)) : undefined)
      for (const run of runs) {
        const own = ownOf(run)
        if (own) own.touched = true
      }
      for (const k of keys) {
        const run = runs.find((r) => r.row.dailyCredits[k] !== undefined)
        const v = run?.row.dailyCredits[k] ?? 0
        const holders = mine.filter((s) => s.row.dailyCredits[k] !== undefined)
        if (holders.length) {
          const own = run ? ownOf(run) : undefined
          const primary = v > 0 ? (holders.find((s) => s === own) ?? holders[0]) : undefined
          for (const h of holders) {
            if (h === primary) {
              if (!same(h.row.dailyCredits[k], v)) {
                h.row.dailyCredits[k] = v
                h.touched = true
              }
            } else {
              delete h.row.dailyCredits[k]
              h.touched = true
            }
          }
        } else if (v > 0 && run && writable(run.corp)) {
          let own = ownOf(run)
          if (!own) mine.push((own = create(run.corp, run.row)))
          own.row.dailyCredits[k] = v
        }
      }
    }

    // 정책 행 (그 법인 · 월에 그 정책의 사용자 행이 없을 때만) · 법인 요약 행
    for (const u of result.usage) {
      if (u.row.month !== month || !writable(u.corp)) continue
      const k = parseRowKey(u.row.rowKey)
      if (k?.kind === 'policy') {
        const hasUsers = [...slots.values()].some((s) => s.corp === u.corp && parseRowKey(s.row.rowKey)?.kind === 'user' && policyIdOf(s.row) === k.policyId)
        if (hasUsers) continue
      } else if (k?.kind !== 'corp') continue
      const s = slots.get(slotKey(u.corp, u.row.rowKey)) ?? create(u.corp, u.row)
      s.touched = true
    }

    // 이번 달: 정책 값이 바뀌었는데 이번에 쓰는 행이 없으면 그 정책의 최신 행을 갱신
    if (month === currentMonth) {
      for (const p of result.policies) {
        for (const corp of existing.usage.keys()) {
          const group = [...slots.values()].filter((s) => s.corp === corp && s.original && policyIdOf(s.row) === p.id)
          if (!group.length || group.some((s) => s.touched)) continue
          const latest = latestModified(group.map((s) => s.original as UsageRow))
          const s = group.find((g) => g.original === latest)
          if (s && policyStale(s.row, p)) s.touched = true
        }
      }
    }

    // PolicyBilling: 쓰기 뒤의 사용자 행으로 사용 법인을 다시 센다 — 수집한 날(크레딧 > 0) + 옮긴 날. 읽지 못한 리스트는 이번 실행의 행
    const collectedKeys = new Set(keys)
    const finalDays: { day: string; policyId: string; corp: CountryCode; userId: string }[] = []
    for (const s of slots.values()) {
      const k = parseRowKey(s.row.rowKey)
      const pid = policyIdOf(s.row)
      if (k?.kind !== 'user' || !pid || !classified.has((k.userId ?? '').toLowerCase())) continue
      for (const [d, v] of Object.entries(s.row.dailyCredits))
        if (v > 0 && (collectedKeys.has(d) || moved.has(`${slotKey(s.corp, s.row.rowKey)}|${d}`))) finalDays.push({ day: dayOfKey(month, d), policyId: pid, corp: s.corp, userId: (k.userId ?? '').toLowerCase() })
    }
    for (const runs of runUser.values()) {
      for (const r of runs) {
        const pid = policyIdOf(r.row)
        if (writable(r.corp) || !pid) continue
        for (const [d, v] of Object.entries(r.row.dailyCredits)) if (v > 0) finalDays.push({ day: dayOfKey(month, d), policyId: pid, corp: r.corp, userId: (r.row.userId ?? '').toLowerCase() })
      }
    }
    /**
     * 청구 법인 요약 행에 적을 다른 법인 사용분: 쓰기 뒤의 그 법인 사용자 행 중 그 정책 행의 크레딧 (그 달 1일 ~ 그 법인 BilledThrough, 앱과 같은 기준).
     * 청구 법인 리스트만 읽을 수 있는 사용자도 그 구독 비용에 든 다른 법인 사용분을 알 수 있게 한다. 읽지 못한 리스트 · 청구 상태를 모르는 법인 · 청구 법인이 둘 이상인 정책은 적지 않는다.
     */
    const withOtherCorpCredits = (e: PolicyBillingEntry): PolicyBillingEntry => {
      const id = e.id?.toLowerCase()
      if (!id || e.to.length !== 1) return e
      const credits: Partial<Record<CountryCode, number>> = {}
      for (const corp of existing.usage.keys()) {
        if (e.to.includes(corp)) continue
        const cutoff = monthlyOf.get(`${corp}|${month}`)?.billing.billedThrough ?? slots.get(slotKey(corp, corpRowKey(month)))?.original?.billedThrough
        if (!cutoff) continue
        const rows = [...slots.values()].filter((s) => s.corp === corp && parseRowKey(s.row.rowKey)?.kind === 'user' && policyIdOf(s.row)?.toLowerCase() === id)
        if (!rows.length) continue
        credits[corp] = rows.reduce((sum, s) => sum + sumDaily(month, s.row.dailyCredits, monthStart(month), minDate(cutoff, monthEnd(month))), 0)
      }
      return Object.keys(credits).length ? { ...e, credits } : e
    }
    const billingEntries = result.policyBilling?.get(month)
    const finalBilling = billingEntries ? withUsedBy(billingEntries, finalDays).map((e) => withOtherCorpCredits(e)) : undefined
    if (finalBilling) warnings.push(...policyWarnings(month, finalBilling))

    // 정책을 만든 날의 사용분: 사용량은 하루 단위라 생성 전후로 나눌 수 없다 → 확인 필요 (그날의 정책 규칙대로 새 정책에 둔다)
    const createdDay = new Map<string, { day: string; policy: PolicyInfo; users: Set<string>; corps: Set<CountryCode> }>()
    for (const f of finalDays) {
      const p = policyById.get(f.policyId)
      if (!p || !createdOn(p, f.day)) continue
      const g = createdDay.get(`${f.day}|${p.id}`) ?? { day: f.day, policy: p, users: new Set<string>(), corps: new Set<CountryCode>() }
      g.users.add(f.userId)
      g.corps.add(f.corp)
      createdDay.set(`${f.day}|${p.id}`, g)
    }
    for (const g of [...createdDay.values()].sort((a, b) => a.day.localeCompare(b.day) || a.policy.name.localeCompare(b.policy.name)))
      warnings.push(
        `${g.day}: ${g.users.size} user(s) (${[...g.corps].sort().join(', ')}) used credits on the day policy '${g.policy.name}' was created (${g.policy.created}) — usage is daily and cannot be split at that time, so the whole day is shown under '${g.policy.name}'; part of it may have been billed to the previous policy (check the bill)`,
      )

    // 쓰는 행의 열 채우기 → 기존 행과 비교
    const latestOfCorp = new Map<CountryCode, UsageRow | undefined>()
    for (const corp of existing.usage.keys()) latestOfCorp.set(corp, latestModified([...slots.values()].filter((s) => s.corp === corp && s.original).map((s) => s.original as UsageRow)))
    for (const s of [...slots.values()].sort((a, b) => a.corp.localeCompare(b.corp) || a.row.rowKey.localeCompare(b.row.rowKey))) {
      const list = dataListTitle(s.corp)
      if (!s.touched) continue
      const target = s.row
      const k = parseRowKey(target.rowKey)
      const pid = policyIdOf(target)
      if (!pid) Object.assign(target, NO_POLICY_FIELDS)
      else {
        const p = policyById.get(pid)
        // 삭제된 정책은 기존 값을 유지한다
        if (p) Object.assign(target, NO_POLICY_FIELDS, policyFields(p))
      }
      if (k?.kind === 'user') {
        const run = runUser.get((k.userId ?? '').toLowerCase())?.[0]?.row
        target.userName = run?.userName ?? target.userName
        // 부서: 이번에 디렉터리에서 읽은 사용자면 지금 값 (비었으면 지운다), 아니면 기존 값 유지
        if (run) target.department = run.department
      } else {
        target.userId = undefined
        target.userName = undefined
        target.department = undefined
      }
      const m = monthlyOf.get(`${s.corp}|${month}`)
      if (m) {
        const latest = latestOfCorp.get(s.corp)
        const t = target as unknown as Record<string, unknown>
        for (const f of MONTHLY_FIELDS) t[f] = m.unknown.includes(f) ? latest?.[f] : m.values[f]
        // 청구 상태는 법인 요약 행에만. 모르면 기존 값 유지, 정책 목록은 기존 값과 합친다(한 달 동안 본 사용 법인을 모두 남긴다)
        if (k?.kind === 'corp') {
          if (m.billing.billedThrough) target.billedThrough = m.billing.billedThrough
          if (m.billing.configuredUsers !== undefined) target.configuredUsers = m.billing.configuredUsers
          // USD 청구면 쓰지 않는다 — 앱은 USD 를 '환율 없음' 으로 본다. 그리고 Setup 을 다시 실행하기 전 리스트(열 없음)에서 USD 테넌트의 요약 행 쓰기가 실패하지 않게 한다
          if (m.billing.billingFx && m.billing.billingFx.currency !== 'USD') {
            target.billingCurrency = m.billing.billingFx.currency
            target.billingEurPerUsd = m.billing.billingFx.eurPerUsd
          }
          if (m.billing.policyBilling) {
            // 다른 법인 사용분 크레딧은 청구 법인 행에만 (그 비용에 들어 있는 양이다)
            const mine = finalBilling
              ? finalBilling.filter((e) => e.to.includes(s.corp) || e.usedBy.includes(s.corp)).map((e) => (e.to.includes(s.corp) ? e : { ...e, credits: undefined }))
              : m.billing.policyBilling
            target.policyBilling = mergePolicyBilling(s.original?.policyBilling, mine)
          }
        }
      }
      const next = usageToFields(target)
      if (!s.original) push(list, { key: target.rowKey, fields: next })
      else {
        const patch = diffFields(next, usageToFields(s.original), USAGE_NAMES)
        if (patch) push(list, { id: s.original.id, key: target.rowKey, fields: patch })
        else keep(list)
      }
    }
  }
  return { ops, unchanged, warnings }
}

/**
 * 기존 행 읽기 → 계획 → 리스트별 쓰기. 읽지 못한 리스트(없음 · 권한 없음)는 쓰지 않고 실패로 알린다.
 * 마지막에 FinOps_AllOrg: 읽기 · 쓰기가 모두 성공한 법인은 쓰기 뒤의 리스트 상태로 다시 계산하고, 나머지 법인은 이전 행을 둔다.
 */
export async function writeResult(sink: Sink, result: CollectResult): Promise<ListWriteReport[]> {
  const usage = new Map<CountryCode, UsageRow[]>()
  const readErrors = new Map<string, string>()
  await pmap(COUNTRY_CODES, 4, async (corp) => {
    try {
      const rows: UsageRow[] = []
      for (const m of result.window.months) rows.push(...(await sink.readUsage(corp, m)))
      usage.set(corp, rows)
    } catch (e) {
      readErrors.set(dataListTitle(corp), message(e))
    }
  })
  const plan = planWrites(result, { usage })
  for (const w of plan.warnings) if (!result.warnings.includes(w)) result.warnings.push(w)
  const reports: ListWriteReport[] = []
  /** 쓰기 뒤의 법인 리스트 상태 (읽기 · 쓰기 성공) · 건너뛴 법인과 이유 → FinOps_AllOrg */
  const settled = new Map<CountryCode, UsageRow[]>()
  const skipped = new Map<CountryCode, string>()
  for (const corp of COUNTRY_CODES) {
    const list = dataListTitle(corp)
    const readError = readErrors.get(list)
    if (readError) {
      // 루프 변수를 잡는 콜백을 두지 않는다 — TypeScript 4.0 의 ES5 변환(Office Scripts)이 await 가 있는 루프 몸통을 함수로 빼면서 ?? 임시 변수와 이름이 겹친다
      let wanted = 0
      for (const u of result.usage) if (u.corp === corp) wanted++
      reports.push({ list, created: 0, updated: 0, unchanged: 0, failed: wanted, errors: [readError] })
      skipped.set(corp, 'could not be read')
      continue
    }
    const ops = plan.ops.get(list) ?? []
    const unchangedCount = plan.unchanged.get(list) ?? 0
    if (!ops.length && !unchangedCount) {
      settled.set(corp, usage.get(corp) ?? [])
      continue
    }
    let counts: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
    if (ops.length) {
      try {
        counts = await sink.write(list, ops)
      } catch (e) {
        counts = { created: 0, updated: 0, failed: ops.length, errors: [message(e)] }
      }
    }
    reports.push({ list, ...counts, unchanged: unchangedCount })
    if (counts.failed > 0) skipped.set(corp, `had ${counts.failed} failed write(s)`)
    else settled.set(corp, applyOps(usage.get(corp) ?? [], ops))
  }
  const region = await writeRegion(sink, result.window.months, settled, skipped)
  if (region) reports.push(region)
  return reports
}

// ── 메모리 (테스트) ─────────────────────────────────────────────────────────
export class MemorySink implements Sink {
  /** 리스트 제목 → 항목 ID → 필드 (Modified 포함) */
  readonly lists = new Map<string, Map<number, Record<string, unknown>>>()
  private nextId = 1
  private tick = 0
  private readonly base: number

  /** @param lists 있는 리스트 (기본: 38개 전부) · @param base Modified 시작 시각 (쓰기마다 1초씩 늘어난다) */
  constructor(options: { lists?: readonly string[]; base?: string } = {}) {
    for (const t of options.lists ?? ALL_LIST_TITLES) this.lists.set(t, new Map())
    this.base = Date.parse(options.base ?? '2026-01-01T00:00:00Z')
  }

  describe() {
    return 'memory'
  }

  private list(title: string) {
    const l = this.lists.get(title)
    if (!l) throw new Error(missingList(title, 'memory'))
    return l
  }

  private stamp() {
    return new Date(this.base + 1000 * this.tick++).toISOString().replace(/\.\d+Z$/, 'Z')
  }

  /** 리스트의 행 (사용량 형태) */
  usage(corp: CountryCode): UsageRow[] {
    return [...this.list(dataListTitle(corp)).entries()].map(([id, f]) => itemToUsage({ ...f, ID: id })).filter((r): r is UsageRow => r !== null)
  }

  async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
    return this.usage(corp).filter((r) => r.month === month)
  }

  /** FinOps_AllOrg 의 행 */
  region(): RegionRow[] {
    return [...this.list(ORG_LIST_TITLE).entries()].map(([id, f]) => itemToRegion({ ...f, ID: id })).filter((r): r is RegionRow => r !== null)
  }

  async readRegion(month: string): Promise<RegionRow[]> {
    return this.region().filter((r) => r.month === month)
  }

  async write(title: string, ops: WriteOp[]): Promise<WriteCounts> {
    const list = this.list(title)
    const out: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
    for (const op of ops) {
      const prev = op.id !== undefined ? list.get(op.id) : undefined
      if (op.id !== undefined && !prev) {
        out.failed++
        out.errors.push(`404 item ${op.id} not found`)
        continue
      }
      const fields: Record<string, unknown> = { ...prev }
      for (const [k, v] of Object.entries(op.fields)) {
        if (v === null) delete fields[k]
        else fields[k] = v
      }
      fields.Modified = this.stamp()
      if (prev) {
        list.set(op.id as number, fields)
        out.updated++
      } else {
        list.set(this.nextId++, fields)
        out.created++
      }
    }
    return out
  }
}

// ── SharePoint (Microsoft Graph) ────────────────────────────────────────────
export interface GraphSinkOptions {
  /** Sites.ReadWrite.All (또는 Sites.Selected + 사이트 권한) 이 있는 Graph 위임 토큰 */
  token: string
  siteUrl: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** 401(토큰 만료) 때 새 토큰을 받아 온다 (저장된 로그인의 refresh) */
  refreshToken?: () => Promise<string | undefined>
}

interface GraphItem {
  id: string
  lastModifiedDateTime?: string
  fields: Record<string, unknown>
}

interface GraphPage {
  value?: GraphItem[]
  '@odata.nextLink'?: string
  error?: { message?: string }
}

export class GraphListSink implements Sink {
  private readonly options: GraphSinkOptions
  private readonly doFetch: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private token: string
  private siteId?: string
  private listIds = new Map<string, string>()

  constructor(options: GraphSinkOptions) {
    this.options = options
    this.token = options.token
    this.doFetch = options.fetchImpl ?? fetch
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  }

  describe() {
    return `SharePoint ${this.options.siteUrl} (Microsoft Graph)`
  }

  private async graph<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; headers: Headers }> {
    const url = path.startsWith('http') ? path : `https://graph.microsoft.com/v1.0${path}`
    let refreshed = false
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.doFetch(url, {
          method,
          headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch (e) {
        if (attempt >= 5) throw e
        await this.sleep(1000 * 2 ** attempt)
        continue
      }
      if (res.status === 401 && this.options.refreshToken && !refreshed) {
        refreshed = true
        const fresh = await this.options.refreshToken()
        if (fresh) this.token = fresh
        continue
      }
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 8) {
        await this.sleep(Math.min(60_000, Number(res.headers.get('Retry-After') ?? 2 ** attempt) * 1000))
        continue
      }
      const text = await res.text()
      let parsed: unknown
      try {
        parsed = text ? JSON.parse(text) : {}
      } catch {
        parsed = { error: { message: text.slice(0, 200) } }
      }
      return { status: res.status, body: parsed as T, headers: res.headers }
    }
  }

  private async init(): Promise<string> {
    if (this.siteId) return this.siteId
    const url = new URL(this.options.siteUrl)
    const site = await this.graph<{ id?: string; error?: { message?: string } }>('GET', `/sites/${url.host}:${url.pathname.replace(/\/+$/, '')}`)
    if (site.status !== 200 || !site.body.id) throw new Error(`Cannot open the site ${this.options.siteUrl} (${site.status}): ${site.body.error?.message ?? 'not found or no access'}. Run the app's Setup first and make sure this account can write to the lists.`)
    const lists = await this.graph<GraphPage & { value?: { id: string; displayName: string }[] }>('GET', `/sites/${site.body.id}/lists?$select=id,displayName&$top=200`)
    if (lists.status !== 200) throw new Error(`Cannot list the lists of ${this.options.siteUrl} (${lists.status}): ${lists.body.error?.message ?? ''}`)
    for (const l of lists.body.value ?? []) this.listIds.set(l.displayName, l.id)
    this.siteId = site.body.id
    return this.siteId
  }

  private async listId(title: string): Promise<string> {
    await this.init()
    const id = this.listIds.get(title)
    if (!id) throw new Error(missingList(title, this.options.siteUrl))
    return id
  }

  private async readItems(title: string, filter?: string): Promise<GraphItem[]> {
    const listId = await this.listId(title)
    const out: GraphItem[] = []
    let next: string | undefined = `/sites/${this.siteId}/lists/${listId}/items?$expand=fields&$top=999${filter ? `&$filter=${encodeURIComponent(filter)}` : ''}`
    while (next) {
      const page: { status: number; body: GraphPage } = await this.graph<GraphPage>('GET', next, undefined, { Prefer: 'HonorNonIndexedQueriesWarningMayFailRandomly' })
      if (page.status !== 200) throw new Error(`Could not read ${title} (${page.status}): ${page.body.error?.message ?? ''}`.trim())
      out.push(...(page.body.value ?? []))
      next = page.body['@odata.nextLink']
    }
    return out
  }

  private static flat(item: GraphItem): Record<string, unknown> {
    return { ...item.fields, ID: item.id, Modified: item.fields.Modified ?? item.lastModifiedDateTime }
  }

  async readUsage(corp: CountryCode, month: string): Promise<UsageRow[]> {
    // Month 열은 인덱스 → 그 달 행만 읽는다
    const items = await this.readItems(dataListTitle(corp), `fields/Month eq '${month}'`)
    return items.map((i) => itemToUsage(GraphListSink.flat(i))).filter((r): r is UsageRow => r !== null && r.month === month)
  }

  /** 법인 표 FinOps_Entities (항목 ID 순) */
  async readEntities(): Promise<EntityConfig[]> {
    const items = await this.readItems(ENTITIES_LIST_TITLE)
    return entitiesFromItems(items.map((i) => GraphListSink.flat(i)))
  }

  async readRegion(month: string): Promise<RegionRow[]> {
    const items = await this.readItems(ORG_LIST_TITLE, `fields/Month eq '${month}'`)
    return items.map((i) => itemToRegion(GraphListSink.flat(i))).filter((r): r is RegionRow => r !== null && r.month === month)
  }

  async write(title: string, ops: WriteOp[]): Promise<WriteCounts> {
    const result: WriteCounts = { created: 0, updated: 0, failed: 0, errors: [] }
    const fail = (n: number, msg: string) => {
      result.failed += n
      if (result.errors.length < 5) result.errors.push(msg)
    }
    const listId = await this.listId(title)
    const requests = ops.map((op) =>
      op.id === undefined
        ? { method: 'POST', url: `/sites/${this.siteId}/lists/${listId}/items`, body: { fields: op.fields } as unknown }
        : { method: 'PATCH', url: `/sites/${this.siteId}/lists/${listId}/items/${op.id}/fields`, body: op.fields as unknown },
    )
    for (let i = 0; i < requests.length; i += 20) {
      let pending = requests.slice(i, i + 20).map((r, k) => ({ id: String(k), ...r, headers: { 'Content-Type': 'application/json' } }))
      for (let attempt = 0; pending.length > 0 && attempt < 6; attempt++) {
        const res = await this.graph<{ responses?: { id: string; status: number; body?: { error?: { message?: string } } }[]; error?: { message?: string } }>('POST', '/$batch', { requests: pending })
        if (res.status !== 200) {
          // 배치 전체 실패 → 남은 요청 모두 실패
          fail(pending.length, `batch ${res.status} ${res.body.error?.message ?? ''}`.trim())
          pending = []
          break
        }
        const retry: typeof pending = []
        const answered = new Set<string>()
        for (const r of res.body.responses ?? []) {
          const req = pending.find((p) => p.id === r.id)
          if (!req) continue
          answered.add(r.id)
          if (r.status >= 200 && r.status < 300) {
            if (req.method === 'POST') result.created++
            else result.updated++
          } else if (r.status === 429 || r.status === 503 || r.status === 504) retry.push(req)
          else fail(1, `${r.status} ${r.body?.error?.message ?? ''}`.trim())
        }
        const lost = pending.filter((p) => !answered.has(p.id))
        if (lost.length) fail(lost.length, `batch returned no response for ${lost.length} request(s)`)
        pending = retry
        if (pending.length > 0) await this.sleep(3000 * (attempt + 1))
      }
      if (pending.length) fail(pending.length, `still throttled after retries (${pending.length})`)
    }
    return result
  }
}
