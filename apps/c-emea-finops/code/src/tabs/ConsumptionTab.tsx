import { useMemo, useState } from 'react'
import { SHOW_BUDGET_BURN, SHOW_DATA_SOURCES, blockNumbers } from '../config/apiMap.ts'
import { COUNTRY_BY_CODE, entityList, entityName, entityNamesKey, entityNumber, type CountryCode } from '../config/countries.ts'
import { deriveInputs, saveDiscount, saveShowNames, useInputsState } from '../data/inputsStore.ts'
import { corpUnit, discountFromUnitPrice, unitPrice } from '../domain/calc.ts'
import { buildConsumption, departmentCount, departmentTotals, perUserLimitOf, topUsers, userCoverageText, type CountryRow, type PolicyRow, type UserRow } from '../domain/consumption.ts'
import { dayLabel, getClock, monthLabel, monthOf, monthStart, monthsBack, type Range } from '../domain/dates.ts'
import { currencyCode, currencyRate, currencySymbol, fmtCredits, fmtDelta, fmtInt, fmtLimit, fmtPct, fmtRate, fmtUnitExact, fmtUsd, maskMail, maskName } from '../domain/format.ts'
import { ALL, NO_FILTERS, departmentsByPolicy, filterCountries, filterPolicies, filterUsers, hasFilters, validFilter, type FilterData, type UsageFilters } from '../domain/usageFilters.ts'
import { buildPeriods, type Grain } from '../domain/periods.ts'
import { useAsync } from '../hooks/useAsync.ts'
import { useFlash } from '../hooks/useFlash.ts'
import { useRefreshKey, useOpenInputsPrompt, useViewer } from '../hooks/viewerContext.ts'
import { corpList } from '../domain/missingInputs.ts'
import { DataTable, type Column } from '../components/DataTable.tsx'
import { ProgressBar } from '../components/ProgressBar.tsx'
import { StackedBarChart } from '../components/StackedBarChart.tsx'
import { IconMap } from '../components/icons.tsx'
import { CurrencyPicker } from '../components/CurrencyPicker.tsx'
import { DateField } from '../components/DateField.tsx'
import { Badge, Delta, Dot, EmptyState, KpiCard, LoadingState, Notice, NumberField, Panel, Segmented, SelectField, Switch } from '../components/ui.tsx'

type ViewBy = 'policy' | 'country' | 'user'

/** Month 칸의 "Custom range" 값 (달력 From / To 로 고른 기간) */
const CUSTOM = 'custom'

const P3_COLOR = 'var(--p3)'
const PAYG_COLOR = 'var(--payg)'
const OTHER_SUB_COLOR = 'var(--muted)'
const UNSPLIT_COLOR = '#d5dbe8'

/** 월별 · 주별 막대의 쌓는 순서(아래 → 위) · 범례 (두 보기가 같은 범례). P3 · PAYG 는 늘 범례에 보인다 (0 이어도) */
const SPLIT_PARTS = [
  { key: 'p3', label: 'P3', color: P3_COLOR, always: true, title: 'Credits covered by the entity’s P3 plan' },
  { key: 'payg', label: 'Pay as you go', color: PAYG_COLOR, always: true, title: 'Credits billed pay-as-you-go to the entity’s own Azure subscription' },
  {
    key: 'other',
    label: 'Wrong subscription',
    color: OTHER_SUB_COLOR,
    always: false,
    title: 'Credits consumed by this entity’s users but billed to another entity’s Azure subscription (the spending policy points at the wrong subscription — check its group membership)',
  },
  { key: 'unsplit', label: 'P3 or PAYG unknown', color: UNSPLIT_COLOR, always: false, title: 'Credits were used, but no Azure billing amount was found for this entity and month, so the app cannot tell whether P3 or pay as you go paid for them.' },
] as const

function barColor(pct: number, elapsed?: number): string {
  if (pct > 1) return 'var(--bad)'
  if (elapsed !== undefined ? pct > elapsed + 0.1 : pct > 0.85) return 'var(--payg)'
  return 'var(--accent)'
}

function CountryCell({ code }: { code: CountryCode | undefined }) {
  if (!code) return <span className="muted">Several entities</span>
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
      <Dot color={COUNTRY_BY_CODE[code].color} />
      {COUNTRY_BY_CODE[code].name}
    </span>
  )
}

function PctBar({ pct, elapsed, none = 'No limit' }: { pct: number | null; elapsed?: number; none?: string }) {
  if (pct === null) return <span className="muted">{none}</span>
  return (
    <div className="cell-stack" style={{ minWidth: 110 }}>
      <span className="num">{fmtPct(pct)}</span>
      <ProgressBar segments={[{ value: Math.min(pct, 1), color: barColor(pct, elapsed) }]} max={1} />
    </div>
  )
}

export function ConsumptionTab(props: { onOpenMap: () => void }) {
  const viewer = useViewer()
  const no = blockNumbers('consumption', viewer.isAll)
  const refreshKey = useRefreshKey()
  const inputsState = useInputsState()
  const clock = getClock()
  const months = monthsBack(clock.currentMonth, 6)

  const [month, setMonth] = useState(clock.currentMonth)
  // 달력 From / To 로 고른 기간 (null = 고른 달의 1일 ~ 마지막 데이터 날). 카드 · 표 · 부서 · Top 10 이 이 기간 기준이다
  const [range, setRange] = useState<Range | null>(null)
  const [grain, setGrain] = useState<Grain>('monthly')
  const [country, setCountry] = useState<'ALL' | CountryCode>('ALL')
  const [view, setView] = useState<ViewBy>('policy')
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState<UsageFilters>(NO_FILTERS)

  const inputs = useMemo(() => deriveInputs(inputsState.rows, month), [inputsState.rows, month])
  const allowed = viewer.countries
  const active = country !== 'ALL' && allowed.includes(country) ? country : 'ALL'
  const selected = active === 'ALL' ? allowed : [active]
  // 할인율 · 이름 표시는 법인별 입력값 — 법인 하나를 고른 상태에서만 바꿀 수 있다 (그 법인의 Inputs 리스트에 쓰기 권한이 있을 때)
  const focus = selected.length === 1 ? selected[0] : undefined
  const canEditFocus = focus !== undefined && viewer.editable.includes(focus)
  const openPrompt = useOpenInputsPrompt()
  // 할인율을 아직 넣지 않은 법인 — 0% 가 아니라 "모름" 이라 정가로 계산 중임을 표시한다
  const noDiscount = selected.filter((c) => !inputs.discountSet[c])
  const isCurrentMonth = month === clock.currentMonth
  const canEnterBudget = selected.some((c) => viewer.editable.includes(c) && !(inputs.monthlyBudgetCredits[c] > 0))

  // 법인 이름이 바뀌면 이름이 들어 있는 안내 문구(notices 등)도 다시 만든다
  const key = JSON.stringify([month, grain, range, selected, inputs.discountRate, inputs.monthlyBudgetCredits, entityNamesKey(), refreshKey])
  const { data, error, loading, reload } = useAsync(
    () =>
      buildConsumption({
        month,
        grain,
        range: range ?? undefined,
        countries: selected,
        discountRate: inputs.discountRate,
        budgets: inputs.monthlyBudgetCredits,
      }),
    key,
  )
  const listPrice = data?.listPrice ?? 0.01
  // 보이는 법인의 PAYG 단가가 모두 같으면 (입력 없는 법인 = 정가) "(blended)" 없이 그 단가만 보인다
  const sameUnit = selected.length > 0 && selected.every((c) => Math.abs(corpUnit(listPrice, inputs.discountRate, c) - corpUnit(listPrice, inputs.discountRate, selected[0])) < 1e-9)
  // PAYGO 단가 입력 결과 문구 — 저장됨 / 거부 이유 (정가보다 높은 값은 저장하지 않는다)
  const [priceNote, setPriceNote] = useFlash()
  const rejectPrice = (why: 'invalid' | 'max') =>
    setPriceNote({ tone: 'bad', text: why === 'max' ? `Can’t be above the list price (${fmtUnitExact(listPrice)} / credit)` : 'Enter a number, e.g. 0.009' })
  const savePrice = async (corp: CountryCode, price: number) => {
    const ok = await saveDiscount(corp, discountFromUnitPrice(listPrice, price))
    setPriceNote(ok ? { tone: 'good', text: 'Saved' } : { tone: 'bad', text: 'Not saved' })
  }
  // 달력 From / To: 고를 수 있는 날 = 월 선택지의 첫날 ~ 마지막 데이터 날. 달을 고르면 그 달의 1일 ~ 마지막 데이터 날이 기간이 된다.
  // From 이나 To 를 바꾸면 그 기간 (Month 칸은 "Custom range"), 기간이 다시 그 달 전체와 같아지면 월 보기로 돌아간다.
  const firstDay = monthStart(months[0])
  const lastDay = clock.dataThrough
  const monthRange = buildPeriods(month, 'monthly', clock).mtd
  const shown = range ?? monthRange
  const clampDay = (d: string) => (d < firstDay ? firstDay : d > lastDay ? lastDay : d)
  const applyRange = (r: Range) => {
    const m = monthOf(r.end)
    const whole = buildPeriods(m, 'monthly', clock).mtd
    setMonth(m)
    setRange(r.start === whole.start && r.end === whole.end ? null : r)
  }
  const pickFrom = (value: string) => {
    if (!value) return
    const start = clampDay(value)
    applyRange({ start, end: shown.end < start ? start : shown.end })
  }
  const pickTo = (value: string) => {
    if (!value) return
    const end = clampDay(value)
    applyRange({ start: shown.start > end ? end : shown.start, end })
  }
  const pickMonth = (m: string) => {
    if (m === CUSTOM) return
    setMonth(m)
    setRange(null)
  }
  const custom = range !== null
  // 비용에 실제로 정가가 쓰인 법인 = 단가(할인율)가 비어 있고 이 기간에 사용량이 있는 법인
  const listPriced = noDiscount.filter((c) => data?.countryRows.some((r) => r.country === c && r.credits > 0))
  // 카드에는 큰 숫자만 두고, 설명이 필요한 것은 마우스를 올리면 보이게 한다
  const creditsHint = data
    ? data.budgetPct === null
      ? `${data.periods.windowLabel} · No monthly budget set${selected.length > 1 ? ' for these entities' : ''}${
          !isCurrentMonth ? ' for this month' : canEnterBudget ? '' : ` — needs the ${corpList(selected)} manager (Edit on FinOps_Inputs_<code>)`
        }`
      : `${data.periods.windowLabel} · ${fmtCredits(data.budgetUsed)} of ${fmtCredits(data.budget)} credits ${
          data.periods.custom ? 'budget for these dates (monthly budget × days picked ÷ days in the month)' : `monthly budget · ${fmtPct(data.elapsedPct)} of the month elapsed (tick)`
        }${data.unbudgeted.length > 0 ? ` · excludes ${entityList(data.unbudgeted, 3)} with no budget set` : ''}`
    : undefined
  const costHint = data
    ? data.actualCost !== null
      ? `Actual Azure cost (P3 incl. unused + pay as you go) · effective ${fmtRate(data.effRate)} per credit`
      : `Credits × PAYGO unit price${listPriced.length > 0 ? ` · list price for ${corpList(listPriced)} (no PAYGO unit price entered)` : ''}${
          data.periods.custom ? ' · Azure cost is only known per month, so the actual cost shows only when the dates cover whole closed months' : ''
        }`
    : undefined
  // Estimated cost 카드의 회색 수식 = 금액을 계산한 그대로: 선택한 법인들의 크레딧 합 × 단가(data.unit = estCost ÷ credits).
  // 법인마다 단가가 다르면 평균 단가 — 이 경우 법인별 단가는 위의 단가 칸 · 표에서 본다. 단가를 입력하지 않은 법인은 정가로 계산된다.
  const usedEntities = selected.filter((c) => data?.countryRows.some((r) => r.country === c && r.credits > 0))
  const allListPriced = usedEntities.length > 0 && listPriced.length === usedEntities.length
  const costFormula =
    data && data.actualCost !== null
      ? 'Azure bill: P3 incl. unused + pay as you go'
      : data && fmtCredits(data.credits) !== '—'
        ? `${fmtCredits(data.credits)} credits × ${fmtUnitExact(data.unit)} / credit${data.unitMixed ? ' (average)' : allListPriced ? ' (list price)' : ''}`
        : undefined
  // 게이지 막대에 마우스를 올리면: 게이지가 채운 크레딧 out of 전체 크레딧(Monthly budget). 예산이 없는 법인은 게이지 계산에서 빠진다
  const gaugeText = data
    ? `${fmtCredits(data.budgetUsed)} out of ${fmtCredits(data.budget)} credits${data.unbudgeted.length > 0 ? ' (entities without a budget excluded)' : ''}`
    : ''
  // Active users 게이지에 마우스를 올리면: 법인의 활성 사용자 / 지출 정책 대상 인원 (여러 법인이면 합계 + 법인별 줄)
  const usersText = data ? userCoverageText(data.userCoverage, data.configuredUsers, data.activeUsers) : ''
  const p3Hint = data
    ? data.p3.kind === 'ok'
      ? `${
          data.periods.custom
            ? 'Credits covered by P3 in these dates (estimated from each month’s Azure cost by credit share), of the P3 credits for these dates (monthly P3 credits × days picked ÷ days in the month)'
            : 'Credits covered by P3 so far this month, of the monthly P3 credits (the tier’s annual credits ÷ 12)'
        }${data.p3.excluded.length > 0 ? ` · excludes ${corpList(data.p3.excluded)} (no Azure cost data yet)` : ''}`
      : data.p3.kind === 'none'
        ? 'No P3 is purchased for this selection.'
        : `P3 is purchased, but there is no Azure cost data yet for ${corpList(data.p3.excluded)}.`
    : undefined
  // 법인 하나 = Azure 구독 하나 — 구독은 Usage details 의 필터로 고르고, 법인 표에서는 법인 이름 아래에 보여 준다
  const countryOptions = [
    { value: 'ALL' as const, label: allowed.length > 1 ? 'All Org' : COUNTRY_BY_CODE[allowed[0]]?.name ?? '—' },
    ...(allowed.length > 1 ? allowed.map((c) => ({ value: c, label: COUNTRY_BY_CODE[c].name })) : []),
  ]

  const needle = search.trim().toLowerCase()
  const showNamesOf = (c: CountryCode) => inputs.showUserNames[c]
  const anyMasked = selected.some((c) => !showNamesOf(c))
  // 부서별 · Top 10 패널: 위의 법인 선택과 기간(달 또는 From / To)을 따른다 (아래 Usage details 필터와는 따로)
  const deptRows = data ? departmentTotals(data.userRows) : []
  const deptTotal = data ? departmentCount(data.userRows) : 0
  // 막대 기준은 가장 큰 부서
  const deptMax = Math.max(0, ...deptRows.map((r) => r.credits))
  const top = data ? topUsers(data.userRows) : []

  // 그래프: 월별 · 주별 모두 P3 / PAYG 로 나눈다. 주별은 Azure 비용이 월 값뿐이라 그 달의 비율로 안분한 추정이다 (estimated)
  const weeklyChart = data?.chart[0]?.estimated === true
  const monthlyChart = !weeklyChart

  // Usage details 필터: 선택지는 지금 보이는 데이터(위의 법인 선택 · 읽을 수 있는 법인)에서만 나온다
  const subscriptionOf = (c: CountryCode) => data?.countryRows.find((r) => r.country === c)?.subscription ?? '—'
  const filterData: FilterData = { policies: data?.policies ?? [], users: data?.userRows ?? [], subscriptionOf }
  const subscriptionOptions = [...new Set((data?.countryRows ?? []).map((r) => r.subscription).filter((s) => s !== '—'))].sort()
  // 부서 선택지 = 지금 보이는 사용자 행의 Department 값 (Entra ID 에 부서가 없으면 비어 있다)
  const departmentOptions = [...new Set(filterData.users.map((u) => u.department).filter((d): d is string => Boolean(d)))].sort()
  const departmentsOf = departmentsByPolicy(filterData.users)
  const f: UsageFilters = {
    country: validFilter(filters.country, selected),
    policy: validFilter(filters.policy, filterData.policies.map((p) => p.id)),
    subscription: validFilter(filters.subscription, subscriptionOptions),
    department: validFilter(filters.department, departmentOptions),
    user: validFilter(filters.user, filterData.users.map((u) => u.id)),
  }
  const setFilter = (name: keyof UsageFilters) => (value: string) => setFilters({ ...f, [name]: value })
  const clearFilters = () => {
    setFilters(NO_FILTERS)
    setSearch('')
  }
  // 이름은 "Show names" 승인 전에는 선택지에서도 가린다
  const userLabel = (u: UserRow) => `${showNamesOf(u.country) ? u.name : maskName(u.name)} · ${entityName(u.country)}`
  const shownPolicies = filterPolicies(filterData.policies, f, filterData).filter((r) => !needle || `${r.name} ${r.country ? COUNTRY_BY_CODE[r.country].name : ''}`.toLowerCase().includes(needle))
  const shownCountries = filterCountries(data?.countryRows ?? [], f, filterData).filter((r) => !needle || `${COUNTRY_BY_CODE[r.country].name} ${r.subscription}`.toLowerCase().includes(needle))
  const shownUsers = filterUsers(filterData.users, f, filterData).filter(
    (r) => !needle || (showNamesOf(r.country) ? `${r.name} ${r.mail}` : `${maskName(r.name)} ${maskMail(r.mail)}`).toLowerCase().includes(needle),
  )
  const detailCount = {
    policy: { noun: 'spending policy', total: filterData.policies.length, shown: shownPolicies.length },
    country: { noun: 'entity', total: data?.countryRows.length ?? 0, shown: shownCountries.length },
    user: { noun: 'user', total: filterData.users.length, shown: shownUsers.length },
  }[view]

  const policyColumns: Column<PolicyRow>[] = [
    { key: 'name', header: 'Spending policy', sort: (r) => r.name, render: (r) => <b>{r.name}</b> },
    { key: 'country', header: 'Entity', sort: (r) => (r.country ? entityNumber(r.country) : 0), render: (r) => <CountryCell code={r.country} /> },
    {
      key: 'department',
      header: 'Department',
      title: 'Departments (Microsoft Entra ID) of the users who consumed credits under this policy — the Department filter picks policies the same way',
      sort: (r) => (departmentsOf.get(r.id) ?? []).join(', '),
      render: (r) => {
        const list = departmentsOf.get(r.id) ?? []
        if (list.length === 0) return <span className="muted" title="No department set in Microsoft Entra ID for the users of this policy">—</span>
        return <span title={list.join(', ')}>{list.length <= 2 ? list.join(', ') : `${list.slice(0, 2).join(', ')} +${list.length - 2}`}</span>
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <Badge tone={r.status === 'enabled' ? 'good' : 'neutral'}>{r.status === 'enabled' ? 'Active' : r.status}</Badge>,
    },
    { key: 'users', header: 'Users', align: 'r', sort: (r) => r.users, render: (r) => <span className="num">{fmtInt(r.users)}</span> },
    { key: 'credits', header: 'Credits consumed', align: 'r', sort: (r) => r.credits, render: (r) => <span className="num">{fmtCredits(r.credits)}</span> },
    {
      key: 'limit',
      header: 'Policy limit',
      title: 'Total monthly credit limit of the policy (all its users together). “Unlimited” = no total limit. K = thousand, M = million — hover for the exact number.',
      align: 'r',
      sort: (r) => r.limit ?? Infinity,
      render: (r) => <span className="num nowrap" title={r.limit ? `${fmtCredits(r.limit)} credits` : undefined}>{r.limit ? `${fmtLimit(r.limit)} credits` : 'Unlimited'}</span>,
    },
    {
      key: 'perUser',
      header: 'Per-user limit',
      title: 'Monthly credit limit of each user under the policy (PolicyPerUserLimit). “Unlimited” = no per-user limit set (or the month was collected before this value existed). K = thousand, M = million — hover for the exact number.',
      align: 'r',
      sort: (r) => r.perUserLimit ?? Infinity,
      render: (r) => <span className="num nowrap" title={r.perUserLimit ? `${fmtCredits(r.perUserLimit)} credits/user` : undefined}>{r.perUserLimit ? `${fmtLimit(r.perUserLimit)} credits/user` : 'Unlimited'}</span>,
    },
    { key: 'used', header: 'Limit consumed', title: 'Credits consumed ÷ Policy limit (the total limit, not the per-user limit)', sort: (r) => r.limitUsedPct ?? -1, render: (r) => <PctBar pct={r.limitUsedPct} /> },
    { key: 'cost', header: `Est. cost (${currencyCode()})`, align: 'r', sort: (r) => r.estCost, render: (r) => <span className="num">{fmtUsd(r.estCost)}</span> },
  ]

  const countryColumns: Column<CountryRow>[] = [
    {
      key: 'country',
      header: 'Entity · subscription',
      sort: (r) => entityNumber(r.country),
      render: (r) => (
        <div className="cell-stack">
          <CountryCell code={r.country} />
          <small className="mono">{r.subscription}</small>
        </div>
      ),
    },
    { key: 'users', header: 'Active users', align: 'r', sort: (r) => r.activeUsers, render: (r) => <span className="num">{fmtInt(r.activeUsers)}</span> },
    { key: 'credits', header: 'Credits consumed', align: 'r', sort: (r) => r.credits, render: (r) => <span className="num">{fmtCredits(r.credits)}</span> },
    {
      key: 'budget',
      header: custom ? 'Budget · dates' : 'Budget / month',
      title: custom ? 'Monthly budget × days picked ÷ days in the month' : undefined,
      align: 'r',
      sort: (r) => r.budget,
      render: (r) => (r.budget > 0 ? <span className="num">{fmtCredits(r.budget)}</span> : <span className="muted">Not set</span>),
    },
    { key: 'used', header: 'Budget consumed', sort: (r) => r.budgetPct ?? -1, render: (r) => <PctBar pct={r.budgetPct} elapsed={data?.elapsedPct} none="—" /> },
    { key: 'per', header: 'Credits / user', align: 'r', sort: (r) => r.perUserCredits, render: (r) => <span className="num">{fmtCredits(r.perUserCredits)}</span> },
    { key: 'cost', header: `Est. cost (${currencyCode()})`, align: 'r', sort: (r) => r.estCost, render: (r) => <span className="num">{fmtUsd(r.estCost)}</span> },
  ]

  // 사용자 보기의 1인당 한도 = 그 사용자가 크레딧을 쓴 정책들의 PolicyPerUserLimit
  const limitOfUser = (u: UserRow) => perUserLimitOf(u.policyIds, data?.policies ?? [])

  const userColumns: Column<UserRow>[] = [
    {
      key: 'user',
      header: 'User',
      sort: (r) => r.name,
      render: (r) => (
        <div className="cell-stack">
          <b>{showNamesOf(r.country) ? r.name : maskName(r.name)}</b>
          {r.mail && <small>{showNamesOf(r.country) ? r.mail : maskMail(r.mail)}</small>}
        </div>
      ),
    },
    { key: 'country', header: 'Entity', sort: (r) => entityNumber(r.country), render: (r) => <CountryCell code={r.country} /> },
    {
      key: 'department',
      header: 'Department',
      sort: (r) => r.department ?? '',
      render: (r) => (r.department ? r.department : <span className="muted" title="No department set in Microsoft Entra ID">—</span>),
    },
    {
      key: 'limit',
      header: 'Per-user limit',
      title: 'Monthly credit limit per user of the spending policy the user consumed under (PolicyPerUserLimit). With several policies: the lowest – highest (hover the value for each policy). K = thousand, M = million.',
      align: 'r',
      sort: (r) => limitOfUser(r)?.sortKey ?? -1,
      render: (r) => {
        const l = limitOfUser(r)
        return l ? <span className="num nowrap" title={l.title}>{l.text}</span> : <span className="muted" title="Consumed outside a spending policy — no per-user limit applies">—</span>
      },
    },
    { key: 'credits', header: 'Credits consumed', align: 'r', sort: (r) => r.credits, render: (r) => <span className="num">{fmtCredits(r.credits)}</span> },
    { key: 'share', header: 'Share of entity', align: 'r', sort: (r) => r.shareOfCountry, render: (r) => <span className="num">{fmtPct(r.shareOfCountry)}</span> },
    { key: 'cost', header: `Est. cost (${currencyCode()})`, align: 'r', sort: (r) => r.estCost, render: (r) => <span className="num">{fmtUsd(r.estCost)}</span> },
  ]

  const monthOptions = [
    ...(custom ? [{ value: CUSTOM, label: 'Custom range' }] : []),
    ...months.map((m) => ({ value: m, label: m === clock.currentMonth ? `${monthLabel(m)} (to date)` : monthLabel(m) })).reverse(),
  ]

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Cowork credit consumption</h1>
          <p className="page-sub sentences">
            <span>How many Copilot Cowork credits each entity is using, what it costs, and how fast each budget is burning.</span>
            <span>Not real-time: data is collected once a day (usage through yesterday, UTC), and Azure cost lags usage by one more day.</span>
          </p>
        </div>
        {SHOW_DATA_SOURCES && (
          <div className="head-actions">
            <button type="button" className="btn" onClick={props.onOpenMap}>
              <IconMap /> Data sources
            </button>
          </div>
        )}
      </div>

      <div className="filters">
        <SelectField label="Entity" value={country} onChange={setCountry} options={countryOptions} disabled={allowed.length <= 1} />
        <SelectField label="Month" value={custom ? CUSTOM : month} onChange={pickMonth} options={monthOptions} />
        <div className="field">
          <span>Dates</span>
          <div className="date-range" title="Pick From and To: the cards, tables and the department / top users panels show these dates. Picking a month resets the dates to that month.">
            <DateField value={shown.start} min={firstDay} max={lastDay} ariaLabel="From date" onChange={pickFrom} />
            <span aria-hidden="true">–</span>
            <DateField value={shown.end} min={firstDay} max={lastDay} ariaLabel="To date" onChange={pickTo} />
          </div>
        </div>
        <div className="field">
          <span>PAYGO unit price{focus ? ` (${entityName(focus)})` : ''}</span>
          <div className="price-box">
            {focus ? (
              <>
                <NumberField
                  className="input cell"
                  value={unitPrice(listPrice, inputs.discountRate[focus])}
                  empty={!inputs.discountSet[focus]}
                  placeholder={fmtRate(listPrice)}
                  decimals={4}
                  prefix={currencySymbol()}
                  scale={currencyRate()}
                  max={listPrice}
                  ariaLabel={`PAYGO unit price per credit for ${entityName(focus)} (${currencyCode()})`}
                  title={
                    canEditFocus
                      ? `Type the unit price and press Enter (or click away) — it is applied here and saved to FinOps_Inputs_${focus}. It can’t be above the list price (${fmtUnitExact(listPrice)}).`
                      : `Read-only — changing it needs the ${entityName(focus)} manager (Edit on FinOps_Inputs_${focus}).`
                  }
                  disabled={!canEditFocus}
                  onReject={rejectPrice}
                  onCommit={(v) => void savePrice(focus, v)}
                />
                <span>/ credit</span>
                {priceNote && (
                  <span className={`field-note ${priceNote.tone}`} role="status">
                    {priceNote.text}
                  </span>
                )}
                {!inputs.discountSet[focus] && (
                  <Badge
                    tone="warn"
                    title={
                      canEditFocus
                        ? `Enter the PAYGO unit price (${fmtRate(listPrice)} if there is no discount). Until then costs use the list price.`
                        : `Needs the ${entityName(focus)} manager (Edit on FinOps_Inputs_<code>). Until then costs use the list price.`
                    }
                  >
                    Not entered · list price
                  </Badge>
                )}
              </>
            ) : (
              <>
                {sameUnit ? (
                  <span>{fmtRate(corpUnit(listPrice, inputs.discountRate, selected[0]))} / credit</span>
                ) : (
                  <span title="Each entity has its own PAYGO unit price. Pick one entity to see or change it.">{fmtRate(data?.unit ?? listPrice)} / credit (blended)</span>
                )}
                {noDiscount.length > 0 && (
                  <Badge tone="warn" title="No PAYGO unit price entered for these entities — their costs use the list price.">
                    No PAYGO unit price entered: {corpList(noDiscount)}
                  </Badge>
                )}
              </>
            )}
          </div>
        </div>
        <CurrencyPicker />
      </div>

      {allowed.length === 0 && (
        <EmptyState title="No entity access">None of the entity lists is shared with your account. Ask the site owner for access to your entity list.</EmptyState>
      )}
      {error && (
        <Notice kind="bad">
          Could not load consumption data: {error}{' '}
          <button className="btn ghost" type="button" onClick={reload}>
            Retry
          </button>
        </Notice>
      )}
      {!data && !error && allowed.length > 0 && <LoadingState />}

      {data && (
        <div className={loading ? 'stale' : undefined} style={{ display: 'grid', gap: 18 }}>
          {data.notices.map((n) => (
            <Notice key={n.text} kind={n.kind === 'warn' ? 'warn' : 'info'}>
              {n.text}
            </Notice>
          ))}

          <div className="kpi-grid kpi-grid-4">
            <KpiCard block={no.credits} label="Credits consumed" color={data.budgetPct === null ? 'var(--accent)' : barColor(data.budgetPct, data.elapsedPct)} title={creditsHint}>
              <div className="kpi-value num">
                {fmtCredits(data.credits)} <small>Credits</small>
                {data.deltaPct !== null && (
                  <span title={`Compared with ${data.periods.priorLabel}`}>
                    <Delta value={data.deltaPct} text={fmtDelta(data.deltaPct)} />
                  </span>
                )}
              </div>
              {data.budgetPct === null ? (
                <>
                  <div className="kpi-note">No budget set</div>
                  {isCurrentMonth && canEnterBudget && (
                    <button className="btn small kpi-action" type="button" onClick={openPrompt}>
                      Enter budget
                    </button>
                  )}
                </>
              ) : (
                <>
                  <ProgressBar
                    tall
                    max={1}
                    marker={data.periods.custom ? undefined : data.elapsedPct}
                    segments={[{ value: Math.min(data.budgetPct, 1), color: barColor(data.budgetPct, data.elapsedPct) }]}
                    ariaLabel={gaugeText}
                    title={gaugeText}
                  />
                  <div className="kpi-pct">
                    <b className="num">{fmtPct(data.budgetPct)}</b> of {data.periods.custom ? 'budget for these dates' : 'Monthly budget'} · {fmtCredits(data.budget)} credits
                  </div>
                </>
              )}
            </KpiCard>

            <KpiCard block={no.cost} label={data.actualCost !== null ? 'Actual cost' : 'Estimated cost'} color="var(--p3)" title={costHint}>
              <div className="kpi-value num">
                {fmtUsd(data.actualCost ?? data.estCost)} <small>{currencyCode()}</small>
              </div>
              {costFormula && <div className="kpi-sub num">{costFormula}</div>}
            </KpiCard>

            <KpiCard block={no.p3} label="P3 credits consumed" color={P3_COLOR} title={p3Hint}>
              {data.p3.kind === 'ok' ? (
                <>
                  <div className="kpi-value num">
                    {fmtCredits(data.p3.usedCredits)} <small>Credits</small>
                  </div>
                  <ProgressBar
                    tall
                    max={data.p3.totalCredits}
                    marker={data.periods.custom ? undefined : data.elapsedPct}
                    segments={[{ value: Math.min(data.p3.usedCredits, data.p3.totalCredits), color: P3_COLOR, label: 'P3 credits consumed' }]}
                    ariaLabel="P3 credits consumed"
                  />
                  <div className="kpi-pct">
                    <b className="num">{fmtPct(data.p3.pct ?? 0)}</b> of {fmtCredits(data.p3.totalCredits)} P3 credits
                  </div>
                </>
              ) : (
                <>
                  <div className="kpi-value">—</div>
                  <ProgressBar tall max={1} segments={[{ value: 0, color: P3_COLOR }]} ariaLabel="P3 credits consumed" />
                  <div className="kpi-note">{data.p3.kind === 'none' ? 'No P3 purchased' : 'Azure cost data not available'}</div>
                </>
              )}
            </KpiCard>

            <KpiCard block={no.users} label="Active users" color="var(--good)" title={`${fmtCredits(data.perUserCredits)} credits · ${fmtUsd(data.perUserCost)} per active user`}>
              <div className="kpi-value num">{fmtInt(data.activeUsers)}</div>
              {data.configuredUsers !== null && data.configuredUsers > 0 ? (
                <>
                  <ProgressBar
                    tall
                    max={1}
                    segments={[{ value: Math.min(data.activeUsers / data.configuredUsers, 1), color: 'var(--good)' }]}
                    ariaLabel={usersText}
                    title={usersText}
                  />
                  <div className="kpi-pct">
                    <b className="num">{fmtPct(data.activeUsers / data.configuredUsers)}</b> of {fmtInt(data.configuredUsers)} configured users
                  </div>
                </>
              ) : (
                <div className="kpi-note" title="Active / configured user % needs the number of users covered by a spending policy (ConfiguredUsers on the entity summary row). It is collected for the current month from now on; months collected earlier have no value.">
                  Configured users: not collected for this month
                </div>
              )}
            </KpiCard>
          </div>

          <div style={{ display: 'grid', gap: 18, gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))' }}>
            <Panel
              block={no.chart}
              className="panel-head-inline"
              title={monthlyChart ? 'Monthly credit usage' : 'Weekly credit usage'}
              sub={
                monthlyChart
                  ? 'Last 6 months · dashed line = total monthly budget · * month to date'
                  : `Last 8 weeks${custom ? ` to ${dayLabel(shown.end)}` : ''} · dashed line = weekly share of the monthly budget · Estimated: Azure cost is only known per month, so each week is split with its month’s P3 / pay-as-you-go ratio`
              }
              right={
                <Segmented
                  ariaLabel="Chart period"
                  value={grain}
                  onChange={setGrain}
                  options={[
                    { value: 'weekly', label: 'Weekly' },
                    { value: 'monthly', label: 'Monthly' },
                  ]}
                />
              }
            >
              <StackedBarChart
                ariaLabel={monthlyChart ? 'Monthly credit usage, P3 vs pay-as-you-go' : 'Weekly credit usage, estimated P3 vs pay-as-you-go'}
                format={fmtCredits}
                lineLabel={monthlyChart ? 'Monthly budget' : 'Weekly budget share'}
                bars={data.chart.map((b) => ({
                  label: b.label,
                  partial: b.partial,
                  line: b.budget,
                  note: b.estimated ? 'Estimated split' : undefined,
                  segments: SPLIT_PARTS.map((part) => ({ key: part.key, label: part.label, color: part.color, value: b.split?.[part.key] ?? 0 })),
                }))}
              />
              <div className="legend" style={{ marginTop: 10 }}>
                {SPLIT_PARTS.filter((part) => part.always || data.chart.some((b) => (b.split?.[part.key] ?? 0) > 0)).map((part) => (
                  <span key={part.key} title={part.title}>
                    <Dot color={part.color} /> {part.label}
                  </span>
                ))}
              </div>
            </Panel>

            {SHOW_BUDGET_BURN && (
              <Panel block={no.burn} title="Budget burn by entity" sub={`${monthLabel(month)} to date · tick = ${fmtPct(data.elapsedPct)} of month elapsed`}>
                <div className="burn-list">
                  {data.burn.map((r) =>
                    r.pct === null ? null : (
                      <div className="burn-row" key={r.country}>
                        <div className="burn-top">
                          <CountryCell code={r.country} />
                          <span className="num">{fmtPct(r.pct)}</span>
                        </div>
                        <ProgressBar tall max={1} marker={data.elapsedPct} segments={[{ value: Math.min(r.pct, 1), color: barColor(r.pct, data.elapsedPct) }]} />
                        <div className="burn-meta num">
                          <span>Consumed {fmtCredits(r.used)} credits</span>
                          <span>
                            Remaining {fmtCredits(r.remaining)} of {fmtCredits(r.budget)}
                          </span>
                        </div>
                      </div>
                    ),
                  )}
                  {data.burn.length > 0 && data.unbudgeted.length === data.burn.length ? (
                    <EmptyState title="No monthly budget set">Enter a monthly credit budget per entity in the Budget Planning tab to see how fast it is burning.</EmptyState>
                  ) : (
                    data.unbudgeted.length > 0 && (
                      <div className="muted">No budget set: {data.unbudgeted.map((c) => COUNTRY_BY_CODE[c].name).join(', ')}</div>
                    )
                  )}
                </div>
              </Panel>
            )}
          </div>

          <div className="pair-grid">
            <Panel
              block={no.departments}
              title="Top 10 departments by credit consumption"
              sub={`${data.periods.windowLabel} · department from Microsoft Entra ID${deptTotal > deptRows.length ? ` · top ${deptRows.length} of ${fmtInt(deptTotal)}` : ''}`}
            >
              {deptRows.length === 0 ? (
                <EmptyState title="No usage">No credits consumed in these dates.</EmptyState>
              ) : (
                <div className="hbar-list" role="list" aria-label="Top 10 departments by credit consumption">
                  {deptRows.map((r) => {
                    const label = r.department ?? 'No department'
                    return (
                      <div className="hbar-row" role="listitem" key={r.department ?? '__none'}>
                        <div className="hbar-top">
                          <span className={r.department ? 'hbar-label' : 'hbar-label muted'} title={r.department ? label : 'Users with no department set in Microsoft Entra ID'}>
                            {label}
                          </span>
                          <span className="num">
                            <b>{fmtCredits(r.credits)}</b> <small className="muted">· {fmtPct(r.share)} · {fmtInt(r.users)} {r.users === 1 ? 'user' : 'users'}</small>
                          </span>
                        </div>
                        <ProgressBar max={deptMax} segments={[{ value: r.credits, color: 'var(--accent)' }]} ariaLabel={`${label}: ${fmtCredits(r.credits)} credits`} />
                      </div>
                    )
                  })}
                </div>
              )}
            </Panel>

            <Panel block={no.topUsers} title="Top 10 users by credit consumption" sub={`${data.periods.windowLabel}${anyMasked ? ' · names masked until “Show names” is approved' : ''}`}>
              {top.length === 0 ? (
                <EmptyState title="No usage">No credits consumed in these dates.</EmptyState>
              ) : (
                <ol className="hbar-list rank-list" aria-label="Top 10 users by credit consumption">
                  {top.map((u, i) => (
                    <li className="hbar-row" key={u.id}>
                      <div className="hbar-top">
                        <span className="hbar-label">
                          <span className="rank-no num">{i + 1}</span>
                          <b>{showNamesOf(u.country) ? u.name : maskName(u.name)}</b>{' '}
                          <small className="muted">
                            · {entityName(u.country)}
                            {u.department ? ` · ${u.department}` : ''}
                          </small>
                        </span>
                        <span className="num">
                          <b>{fmtCredits(u.credits)}</b> <small className="muted">credits</small>
                        </span>
                      </div>
                      <ProgressBar max={top[0].credits} segments={[{ value: u.credits, color: COUNTRY_BY_CODE[u.country].color }]} />
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </div>

          <Panel
            block={no.details}
            title="Usage details"
            sub={data.periods.custom ? `Selected dates · ${data.periods.mtd.start} – ${data.periods.mtd.end}` : `Month to date · ${data.periods.mtd.start} – ${data.periods.mtd.end}`}
            right={
              <div className="head-actions">
                <input
                  className="input"
                  placeholder={view === 'user' ? 'Search name' : 'Search'}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search table"
                />
                {view === 'user' && focus && (
                  <Switch checked={showNamesOf(focus)} disabled={!canEditFocus} onChange={(v) => void saveShowNames(focus, v)} label={`Show names (${entityName(focus)})`} />
                )}
              </div>
            }
          >
            <div className="detail-filters">
              <SelectField
                label="View by"
                value={view}
                onChange={(v) => setView(v)}
                options={[
                  { value: 'policy' as ViewBy, label: 'Spending policy' },
                  { value: 'country' as ViewBy, label: 'Entity' },
                  { value: 'user' as ViewBy, label: 'User' },
                ]}
              />
              <SelectField
                label="Entity"
                value={f.country}
                onChange={setFilter('country')}
                options={[{ value: ALL, label: 'All entities' }, ...selected.map((c) => ({ value: c as string, label: COUNTRY_BY_CODE[c].name }))]}
              />
              <SelectField
                label="Spending policy"
                value={f.policy}
                onChange={setFilter('policy')}
                options={[{ value: ALL, label: 'All policies' }, ...data.policies.map((p) => ({ value: p.id, label: p.name }))]}
              />
              <SelectField
                label="Subscription"
                value={f.subscription}
                onChange={setFilter('subscription')}
                options={[{ value: ALL, label: 'All subscriptions' }, ...subscriptionOptions.map((s) => ({ value: s, label: s }))]}
              />
              <SelectField
                label="Department"
                value={f.department}
                onChange={setFilter('department')}
                options={[{ value: ALL, label: 'All departments' }, ...departmentOptions.map((d) => ({ value: d, label: d }))]}
                disabled={departmentOptions.length === 0}
                title={departmentOptions.length === 0 ? 'No department values in these rows (set in Microsoft Entra ID)' : undefined}
              />
              <SelectField
                label="User"
                value={f.user}
                onChange={setFilter('user')}
                options={[{ value: ALL, label: 'All users' }, ...data.userRows.map((u) => ({ value: u.id, label: userLabel(u) }))]}
              />
              <button type="button" className="btn ghost" onClick={clearFilters} disabled={!hasFilters(f) && !needle}>
                Clear filters
              </button>
            </div>
            <p className="detail-count">
              {detailCount.total} {detailCount.noun} rows · showing {detailCount.shown}
            </p>
            {view === 'user' && anyMasked && (
              <div style={{ marginBottom: 10 }}>
                <Notice kind="info">
                  Names are masked for entities that have not approved personal-data display.{' '}
                  {focus ? 'Turn on “Show names” once approved.' : 'Pick one entity to change its setting.'}
                </Notice>
              </div>
            )}
            {view === 'policy' && (
              <DataTable
                rows={shownPolicies}
                columns={policyColumns}
                rowKey={(r) => r.id}
                defaultSort={{ key: 'credits', dir: 'desc' }}
                empty="No spending policies for this selection"
                minWidth={980}
              />
            )}
            {view === 'country' && (
              <DataTable rows={shownCountries} columns={countryColumns} rowKey={(r) => r.country} defaultSort={{ key: 'credits', dir: 'desc' }} minWidth={900} />
            )}
            {view === 'user' && (
              <DataTable
                rows={shownUsers}
                columns={userColumns}
                rowKey={(r) => r.id}
                defaultSort={{ key: 'credits', dir: 'desc' }}
                pageSize={20}
                empty="No users with usage in this period"
                minWidth={820}
                noScrollLimit
              />
            )}
          </Panel>
        </div>
      )}
    </main>
  )
}
