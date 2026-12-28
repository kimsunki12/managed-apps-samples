import { useMemo, useState, type ReactNode } from 'react'
import { SHOW_BLOCK_NUMBERS, SHOW_DATA_SOURCES, blockNumbers } from '../config/apiMap.ts'
import { COUNTRY_BY_CODE, ENTITY_NAME_MAX, defaultEntityName, entityList, entityName, type CountryCode } from '../config/countries.ts'
import { P3_TIERS } from '../config/p3Tiers.ts'
import { saveDiscount, saveEntityName, savePlanTier, saveYearlyBudget, useCustomerInputs, useInputsState, useRegionInputs, yearlyBudgetOf } from '../data/inputsStore.ts'
import { checkEntityName } from '../domain/entityNames.ts'
import { buildPlans, loadBudgetData, type CountryPlan, type PlanStatus } from '../domain/budgets.ts'
import { discountFromUnitPrice, paceState, ratio } from '../domain/calc.ts'
import { getClock, monthLabel } from '../domain/dates.ts'
import { buildPeriods } from '../domain/periods.ts'
import { getAllOrgMonth } from '../domain/services.ts'
import { budgetBasisNote, comparisonBanner, recommendationBasisNote, recommendedCard, simulate, switchPoint, budgetMatches, type SimResult, type SimScenario } from '../domain/simulator.ts'
import type { Volume } from '../domain/volumes.ts'
import { currencyCode, currencyRate, currencySymbol, fmtCredits, fmtPct, fmtRate, fmtUnitExact, fmtUsd } from '../domain/format.ts'
import { useAsync } from '../hooks/useAsync.ts'
import { useFlash } from '../hooks/useFlash.ts'
import { useRefreshKey, useViewer } from '../hooks/viewerContext.ts'
import { ProgressBar } from '../components/ProgressBar.tsx'
import { IconMap } from '../components/icons.tsx'
import { CurrencyPicker } from '../components/CurrencyPicker.tsx'
import { Badge, Dot, EmptyState, KpiCard, LoadingState, Notice, NumberField, Panel, Segmented, TextField } from '../components/ui.tsx'

const STATUS: Record<PlanStatus, { label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  'on-plan': { label: 'On plan', tone: 'good' },
  'plan-differs': { label: 'Differs from plan', tone: 'warn' },
  'planned-only': { label: 'Planned, not purchased', tone: 'warn' },
  none: { label: 'No P3', tone: 'neutral' },
}

const tierLabel = (t: number) => (t > 0 ? `Tier ${t}` : 'No P3')
const optionLabel = (t: number) => (t > 0 ? `P3 Tier ${t}` : 'PAYG')
const REC_TIP = 'Cheapest option for this basis'

/** Tier 표의 짧은 크레딧 표기: 300K · 1.5M · 300M */
function shortCredits(n: number): string {
  if (n >= 1e6) return `${Number((n / 1e6).toFixed(2))}M`
  if (n >= 1e3) return `${Number((n / 1e3).toFixed(1))}K`
  return fmtCredits(n)
}

/**
 * 본사: 조직 전체 이번 달 사용량(FinOps_AllOrg 의 ALL 합계 행 — 없으면 법인 행 합) vs 조직 예산의 월 몫(FinOps_Inputs_AllOrg 의 MonthlyBudget = 연 예산 ÷ 12).
 * 두 칸(사용량 · 예산 소진)만 반반으로 보여 준다. 연 예산 입력 칸은 이 패널에서 없앴다 — 예산이 비어 있으면 위의 "Enter missing values" 에서 넣는다.
 */
function AllOrgPanel(props: { block?: number }) {
  const viewer = useViewer()
  const region = useRegionInputs()
  const inputsState = useInputsState()
  const refreshKey = useRefreshKey()
  const clock = getClock()
  const periods = buildPeriods(clock.currentMonth, 'monthly', clock)
  const { data, error } = useAsync(
    () => (viewer.regionReadable ? getAllOrgMonth(periods.month, periods.mtd) : Promise.resolve(null)),
    `allorg-${periods.month}-${periods.mtd.end}-${viewer.regionReadable}-${refreshKey}`,
  )
  const budget = region.monthlyBudget
  const used = data?.credits ?? 0
  const usedPct = ratio(used, budget)
  const pace = budget > 0 ? paceState(usedPct, periods.elapsedPct) : null
  const sourceText =
    data?.source === 'region-total'
      ? 'All Org total row (ALL) of FinOps_AllOrg'
      : data?.source === 'corp-sum'
        ? 'sum of the entity rows of FinOps_AllOrg (no All Org total row yet)'
        : 'FinOps_AllOrg has no rows for this month yet'

  return (
    <Panel
      block={props.block}
      title={`All Org · ${monthLabel(periods.month)}`}
      sub="Consumption (month to date) comes from FinOps_AllOrg; the budget is the monthly share (yearly ÷ 12) of the All Org yearly budget in FinOps_Inputs_AllOrg. PAYGO unit prices stay per entity."
    >
      {!viewer.regionReadable && <Notice kind="warn">No access to FinOps_AllOrg — All Org totals are not shown. Ask the site owner for Read permission on FinOps_AllOrg.</Notice>}
      {inputsState.regionError && <Notice kind="warn">Could not read FinOps_Inputs_AllOrg: {inputsState.regionError}</Notice>}
      {error && <Notice kind="bad">Could not load FinOps_AllOrg: {error}</Notice>}
      <div className="kpi-grid kpi-grid-2">
        <KpiCard label="All Org consumed (month to date)" color="var(--p3)">
          <div className="kpi-value num">{viewer.regionReadable && data ? fmtCredits(used) : '—'}</div>
          <span className="kpi-unit">Credits</span>
          {viewer.regionReadable && data && (
            <div className="kpi-sub">
              {data.activeUsers} active users · {sourceText}
            </div>
          )}
        </KpiCard>
        <KpiCard label="Budget consumed (this month’s share)" color={pace === 'over' || pace === 'ahead' ? 'var(--bad)' : 'var(--good)'}>
          <div className="kpi-value num">{viewer.regionReadable && data && budget > 0 ? fmtPct(usedPct) : '—'}</div>
          {budget > 0 && (
            <ProgressBar segments={[{ value: used, color: 'var(--accent)', label: 'Consumed' }]} max={budget} marker={periods.elapsedPct} ariaLabel="All Org budget consumed" />
          )}
          <div className="kpi-sub">
            {budget > 0
              ? `${fmtPct(periods.elapsedPct)} of the month elapsed · vs yearly budget ÷ 12 (≈ ${fmtCredits(budget)} credits / mo)`
              : viewer.regionEditable
                ? 'No All Org budget set — enter it under “Enter missing values” at the top'
                : 'No All Org budget set — needs the central team (Edit on FinOps_Inputs_AllOrg)'}
          </div>
        </KpiCard>
      </div>
    </Panel>
  )
}


export function BudgetsTab(props: { onOpenMap: () => void }) {
  const viewer = useViewer()
  const no = blockNumbers('budgets', viewer.isAll)
  const inputs = useCustomerInputs()
  const refreshKey = useRefreshKey()
  // All Org 칩은 없앴다 (11/18 피드백) — 이 탭은 늘 법인 하나를 보여 주고, 처음에는 첫 법인이다.
  // 위의 칩 줄과 시뮬레이터의 Entity 선택은 같은 상태를 쓴다
  const [picked, setPicked] = useState<CountryCode | null>(null)

  const { data, error, loading, reload } = useAsync(() => loadBudgetData(), `budgets-${refreshKey}`)

  const allowed = viewer.countries
  // 예산 · P3 계획 · 단가는 그 법인의 Inputs 리스트(FinOps_Inputs_<법인>)에 쓰기 권한이 있을 때만 저장할 수 있다
  const canEdit = (c: CountryCode) => viewer.editable.includes(c)
  const active: CountryCode | undefined = picked && allowed.includes(picked) ? picked : allowed[0]

  const plans = useMemo(
    () =>
      data
        ? buildPlans(data, { budgets: inputs.monthlyBudgetCredits, plannedTier: inputs.p3PlanTier, discountRate: inputs.discountRate }, 'usage')
        : undefined,
    [data, inputs.monthlyBudgetCredits, inputs.p3PlanTier, inputs.discountRate],
  )

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">
            Budget Planning <Badge tone="dark">Distributed · P3 per entity</Badge>
          </h1>
          <p className="page-sub sentences">
            <span>Each entity buys its own P3 on its own subscription and plans its own budget.</span>
            <span>Pick an entity to compare pay as you go with the P3 tiers.</span>
          </p>
        </div>
        <div className="head-actions">
          <div className="price-box" title="Resolved from GET /v1.0/me and the entity lists you can read">
            {SHOW_BLOCK_NUMBERS && <span className="block-no">{no.viewing}</span>}
            <span>
              Viewing as <b>{viewer.name}</b> · {viewer.role}
              {!viewer.isAll && allowed.length > 0 ? ` (${allowed.length <= 3 ? entityList(allowed) : `${allowed.length} entities`})` : ''}
            </span>
          </div>
          <CurrencyPicker />
          {SHOW_DATA_SOURCES && (
            <button type="button" className="btn" onClick={props.onOpenMap}>
              <IconMap /> Data sources
            </button>
          )}
        </div>
      </div>

      {allowed.length === 0 && <EmptyState title="No entity access">None of the entity lists is shared with your account.</EmptyState>}

      {viewer.isAll && <AllOrgPanel block={no.allOrg} />}

      {allowed.length > 1 && (
        <div className="pill-tabs" role="tablist" aria-label="Entity">
          {allowed.map((c) => (
            <button key={c} type="button" role="tab" aria-selected={active === c} className={`pill-tab ${active === c ? 'active' : ''}`} onClick={() => setPicked(c)}>
              <Dot color={COUNTRY_BY_CODE[c].color} /> {COUNTRY_BY_CODE[c].name}
            </button>
          ))}
        </div>
      )}

      {error && (
        <Notice kind="bad">
          Could not load budget data: {error}{' '}
          <button className="btn ghost" type="button" onClick={reload}>
            Retry
          </button>
        </Notice>
      )}
      {!data && !error && allowed.length > 0 && <LoadingState />}

      {data && plans && active && (
        <div className={loading ? 'stale' : undefined}>
          <Simulator
            key={active}
            block={no.plans}
            plan={plans[active]}
            volume={data.volumes[active]}
            listPrice={data.price.listPrice}
            unitSet={inputs.discountSet[active]}
            canEdit={canEdit(active)}
            allowed={allowed}
            onPick={setPicked}
          />
        </div>
      )}
    </main>
  )
}

/** 시뮬레이터에서 아직 저장하지 않은 값 (what-if). 비어 있으면 저장된 값을 쓴다 */
interface Draft {
  budgetYr?: number
  tier?: number
  unit?: number
}

/**
 * PAYG vs P3 simulator (11/18 피드백 4번 섹션 — 샘플 UI 기준). 한 법인의 3개월 평균 사용량에서
 * PAYG 만 쓸 때와 P3 Tier + 넘는 분량 PAYG 의 연 비용을 비교한다.
 * 연 예산 · P3 계획 Tier · PAYGO 단가는 저장된 값에서 시작하고, 바꿔도 Save 를 누르기 전에는 화면에서만 계산한다 (what-if).
 * 저장 위치는 이전 표와 같다: FinOps_Inputs_<법인>의 MonthlyBudget(연 ÷ 12) · P3PlanTier · DiscountRate(단가 → 할인율) · EntityName.
 */
function Simulator(props: {
  block?: number
  plan: CountryPlan
  volume: Volume
  listPrice: number
  unitSet: boolean
  canEdit: boolean
  allowed: readonly CountryCode[]
  onPick: (c: CountryCode) => void
}) {
  const { plan: p, listPrice, canEdit } = props
  const c = p.country
  const inputs = useCustomerInputs()
  const [draft, setDraft] = useState<Draft>({})
  const [budgetIn, setBudgetIn] = useState<'credits' | 'usd'>('usd')
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useFlash()

  const saved = { budgetYr: yearlyBudgetOf(p.budget), tier: p.plannedTier, unit: p.unit }
  const budgetYr = draft.budgetYr ?? saved.budgetYr
  const tier = draft.tier ?? saved.tier
  const unit = draft.unit ?? saved.unit
  const changed = {
    budgetYr: budgetYr !== saved.budgetYr,
    tier: tier !== saved.tier,
    // 단가는 할인율(소수 6자리)로 저장되므로 아주 작은 차이는 같은 값으로 본다
    unit: Math.abs(unit - saved.unit) > 1e-6,
  }
  const dirty = changed.budgetYr || changed.tier || changed.unit

  const avg = props.volume.avg
  // 추천은 두 가지 기준으로 따로 계산한다 (같은 simulate): 위쪽 반 = 최근 3개월 평균 사용량, 아래쪽 반 = 입력한 연 예산 ÷ 12 (월 사용량으로 본다)
  const simAvg = avg > 0 ? simulate({ expected: avg, tier, unit }) : null
  const simBudget = budgetYr > 0 ? simulate({ expected: budgetYr / 12, tier, unit }) : null
  // P3 Tier 표의 RECOMMENDED 줄은 3개월 평균 기준 (사용 기록이 없을 때만 예산 기준)
  const simTable = simAvg ?? simBudget
  const tableBasis = simAvg ? '3-mo avg usage' : 'the yearly budget'
  const matches = budgetMatches(budgetYr, avg)
  const budgetGap = avg > 0 && budgetYr > 0 ? budgetYr / (12 * avg) - 1 : 0

  const set = (patch: Draft) => setDraft((d) => ({ ...d, ...patch }))
  const reset = () => setDraft({})
  const save = async () => {
    if (!canEdit || !dirty) return
    setSaving(true)
    // 바뀐 칸만 차례로 저장한다 (실패 시 되돌리기가 서로 섞이지 않게)
    let ok = true
    if (changed.budgetYr) ok = (await saveYearlyBudget(c, budgetYr)) && ok
    if (changed.tier) ok = (await savePlanTier(c, tier)) && ok
    if (changed.unit) ok = (await saveDiscount(c, discountFromUnitPrice(listPrice, unit))) && ok
    setSaving(false)
    if (ok) {
      setDraft({})
      setNote({ tone: 'good', text: `Saved to FinOps_Inputs_${c}` })
    } else setNote({ tone: 'bad', text: 'Not saved — check your access to the Inputs list and try again' })
  }

  // 법인 이름은 담당자가 정한다 (FinOps_Inputs_<법인>.EntityName) — 규칙 검사 후 바로 저장. 지우면 기본 이름 "Entity N" 으로 돌아간다.
  // 본사는 앱을 열거나 Refresh 할 때 읽을 수 있는 모든 법인의 이름을 같이 읽는다 (읽는 행에 이미 들어 있어 SharePoint 호출은 늘지 않는다).
  const renameEntity = async (text: string): Promise<boolean> => {
    const others = props.allowed.filter((o) => o !== c).map((o) => ({ code: o, name: entityName(o) }))
    const check = checkEntityName(c, text, others)
    if (!check.ok) {
      setNote({ tone: 'bad', text: check.error })
      return false
    }
    // 바뀐 게 없으면 저장하지 않는다 (이름이 없는데 지우기, 같은 이름 다시 넣기)
    if ((check.custom ? check.stored : '') === inputs.entityName[c]) return true
    const ok = await saveEntityName(c, check.stored)
    if (!ok) setNote({ tone: 'bad', text: `Not saved · ${defaultEntityName(c)} name` })
    else if (check.warning) setNote({ tone: 'warn', text: `Saved · ${check.warning}` })
    else setNote({ tone: 'good', text: check.custom ? `Saved · name “${check.stored}”` : `Saved · back to “${defaultEntityName(c)}”` })
    return ok
  }

  const purchasedTier = p.purchase?.tier
  // 전환점은 고른 Tier · 단가만으로 정해져 기준과 무관하다 — 한 번만 (위쪽 반이 있으면 거기, 없으면 아래쪽 반) 보여 준다
  const switchAt = switchPoint(tier, unit)
  const switchHint = switchAt && (
    <div className="sim-info">
      <span className="sim-info-icon" aria-hidden="true">i</span>
      <span>
        Switch to P3 Tier {switchAt.tier} above {fmtCredits(switchAt.credits * 12)} credits / yr <small>(≈ {fmtCredits(switchAt.credits)} / mo)</small>
      </span>
    </div>
  )
  const readOnlyWhy = `What-if only — saving needs Edit on FinOps_Inputs_${c} (the ${entityName(c)} manager).`
  const row = (s: SimScenario, definition: string) => ({ s, definition })

  return (
    <Panel
      block={props.block}
      title="PAYG vs P3 simulator"
      sub="Compare the annual cost for the selected entity. Changes are a what-if until you save them."
      right={
        <div className="head-actions">
          {note && (
            <span className={`field-note ${note.tone}`} role="status">
              {note.text}
            </span>
          )}
          {dirty && !note && <span className="field-note warn">Unsaved changes</span>}
          <button type="button" className="btn ghost" disabled={!dirty || saving} onClick={reset} title="Go back to the saved values">
            Reset
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canEdit || !dirty || saving}
            onClick={() => void save()}
            title={canEdit ? `Save the yearly budget, P3 plan and PAYGO unit price to FinOps_Inputs_${c}` : readOnlyWhy}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      }
    >
      <div className="sim">
        <div className="sim-left">
          <label className="field">
            <span>Entity</span>
            <select className="select" value={c} aria-label="Entity" onChange={(e) => props.onPick(e.target.value as CountryCode)} disabled={props.allowed.length <= 1}>
              {props.allowed.map((o) => (
                <option key={o} value={o}>
                  {entityName(o)}
                </option>
              ))}
            </select>
            {p.subscriptionName && p.subscriptionName !== '—' && <small className="mono muted">Subscription: {p.subscriptionName}</small>}
          </label>
          {canEdit && (
            <label className="field">
              <span>Entity name</span>
              <TextField
                className="input"
                value={entityName(c)}
                maxLength={ENTITY_NAME_MAX}
                ariaLabel={`Name of ${defaultEntityName(c)}`}
                title={`Rename this entity — press Enter or click away to save; clear it to go back to “${defaultEntityName(c)}”. Saved to FinOps_Inputs_${c}; the central team sees the new name after opening or refreshing the app.`}
                onCommit={(text) => renameEntity(text)}
              />
            </label>
          )}

          <div className="sim-avg" title="Average credits consumed per month over the last 3 completed months (months without consumption are skipped). The yearly value below is × 12. Without completed months: this month’s pace.">
            <div className="sim-eyebrow">3-mo avg usage</div>
            {avg > 0 ? (
              <>
                <div className="sim-avg-value">
                  <span className="num">{fmtCredits(avg)}</span> <small>credits / mo</small>
                </div>
                <small className="muted">
                  {fmtCredits(avg * 12)} credits / yr (× 12) · {fmtUsd(avg * 12 * unit)} / yr · {props.volume.months === 0 ? 'this month’s pace' : 'reference point'}
                </small>
              </>
            ) : (
              <small className="muted">No usage in the last 3 months.</small>
            )}
          </div>

          <div className="sim-step">
            <h3 className="sim-step-title">Budget</h3>
            <Segmented
              ariaLabel="Budget in"
              value={budgetIn}
              onChange={setBudgetIn}
              options={[
                { value: 'usd', label: currencyCode() },
                { value: 'credits', label: 'Credits' },
              ]}
            />
            <div className="sim-budget-row">
              <div className="field sim-budget-field">
                <span>Yearly budget · {budgetIn === 'credits' ? 'credits / yr' : `${currencyCode()} / yr`}</span>
                {budgetIn === 'credits' ? (
                  <NumberField
                    className="input"
                    ariaLabel={`Yearly budget for ${entityName(c)} (credits)`}
                    value={budgetYr}
                    empty={budgetYr <= 0}
                    placeholder="Not set"
                    onReject={() => setNote({ tone: 'bad', text: 'Enter a number, e.g. 1,200,000' })}
                    onCommit={(v) => set({ budgetYr: Math.round(v) })}
                  />
                ) : (
                  <NumberField
                    className="input"
                    ariaLabel={`Yearly budget for ${entityName(c)} (${currencyCode()})`}
                    value={Math.round(budgetYr * unit)}
                    empty={budgetYr <= 0}
                    placeholder="Not set"
                    prefix={currencySymbol()}
                    scale={currencyRate()}
                    disabled={!(unit > 0)}
                    onReject={() => setNote({ tone: 'bad', text: 'Enter a number, e.g. 12,000' })}
                    onCommit={(v) => set({ budgetYr: unit > 0 ? Math.round(v / unit) : 0 })}
                  />
                )}
              </div>
              <label className="field sim-unit-field" title={`Stored as the PAYG discount: 1 − unit price ÷ list price ${fmtRate(listPrice)}. P3 tier prices are not discounted. Also converts the budget between ${currencyCode()} and credits.`}>
                <span>PAYGO unit price</span>
                <NumberField
                  className="input"
                  value={unit}
                  empty={!props.unitSet && !changed.unit}
                  placeholder={fmtRate(listPrice)}
                  decimals={4}
                  prefix={currencySymbol()}
                  scale={currencyRate()}
                  max={listPrice}
                  ariaLabel={`PAYGO unit price per credit (${currencyCode()})`}
                  onReject={(why) => setNote({ tone: 'bad', text: why === 'max' ? `Can’t be above the list price (${fmtUnitExact(listPrice)} / credit)` : 'Enter a number, e.g. 0.009' })}
                  onCommit={(v) => set({ unit: v })}
                />
              </label>
            </div>
            {budgetYr > 0 && (
              <small className="muted">
                {budgetIn === 'credits' ? `≈ ${fmtUsd(budgetYr * unit)} / yr` : `= ${fmtCredits(budgetYr)} credits / yr`} · ≈ {fmtCredits(budgetYr / 12)} credits / mo
              </small>
            )}
            {matches ? (
              <span className="sim-check good">✓ Budget matches 3-mo avg</span>
            ) : avg > 0 ? (
              <span className="sim-check warn">
                {budgetYr > 0 ? `Budget is ${fmtPct(Math.abs(budgetGap))} ${budgetGap > 0 ? 'above' : 'below'} the 3-mo avg` : 'No budget set'}
                <button type="button" className="btn ghost small" onClick={() => set({ budgetYr: Math.round(12 * avg) })}>
                  Use 3-mo avg
                </button>
              </span>
            ) : null}
          </div>

          <div className="sim-step">
            <h3 className="sim-step-title">P3 tier</h3>
            <table className="sim-tiers" aria-label="P3 tier">
              <thead>
                <tr>
                  <th>Tier</th>
                  <th className="r">Credits / yr</th>
                  <th className="r">Price / yr</th>
                </tr>
              </thead>
              <tbody>
                {[0, ...P3_TIERS.map((t) => t.tier)].map((t) => {
                  const info = P3_TIERS.find((x) => x.tier === t)
                  // 표에는 Tier 만 표시한다 — PAYG 가 가장 싸면 No P3 줄에는 붙이지 않고 오른쪽 PAY-AS-YOU-GO 카드만 RECOMMENDED
                  const rec = simTable !== null && t > 0 && t === simTable.recommended.tier
                  const recTip = `Cheapest at the ${tableBasis} — click to select`
                  return (
                    <tr key={t} className={t === tier ? 'selected' : undefined} onClick={() => set({ tier: t })} title={rec ? recTip : undefined}>
                      <td>
                        <label className="sim-radio">
                          <input type="radio" name={`tier-${c}`} checked={t === tier} onChange={() => set({ tier: t })} />
                          {tierLabel(t)}
                          {rec && <span className="sim-rec sm" title={recTip}>Recommended</span>}
                          {purchasedTier !== undefined && purchasedTier === t && t > 0 && <Badge tone="info">Purchased</Badge>}
                        </label>
                      </td>
                      <td className="r num">{info ? shortCredits(info.creditsPerMonth * 12) : '—'}</td>
                      <td className="r num">{info ? fmtUsd(info.pricePerMonth * 12) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <small className="muted">
              Purchased:{' '}
              {p.purchase
                ? `${p.purchase.tier > 0 ? `Tier ${p.purchase.tier}` : 'tier not recognised'} · expires ${p.purchase.expiryDate ?? '—'}${p.utilizationPct !== undefined ? ` · ${fmtPct(p.utilizationPct / 100)} consumed` : ''}`
                : 'no active P3'}{' '}
              <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
            </small>
          </div>

          {!canEdit && <Notice kind="info">{readOnlyWhy}</Notice>}
        </div>

        <div className="sim-right">
          {!simAvg && !simBudget ? (
            <EmptyState title="Nothing to compare yet">No usage in the last 3 months and no budget — enter a yearly budget to simulate.</EmptyState>
          ) : (
            <>
              <section className="sim-half" aria-label="Recommendation based on 3-month average usage">
                <h3 className="sim-half-title">Based on 3-mo avg usage</h3>
                {simAvg ? (
                  <SimHalf
                    sim={simAvg}
                    tier={tier}
                    unit={unit}
                    usage="expected usage"
                    note={recommendationBasisNote({ avg, months: props.volume.months })}
                    hint={switchHint}
                    rows={simAvg.scenarios.map((s) => row(s, s.pct === 1 ? '= 3-mo avg × 12' : `${fmtPct(s.pct)} of 3-mo avg × 12`))}
                  />
                ) : (
                  <Notice kind="info">No usage in the last 3 months yet — nothing to base this recommendation on. See the budget below.</Notice>
                )}
              </section>

              <section className="sim-half" aria-label="Recommendation based on the yearly budget">
                <h3 className="sim-half-title">Based on budget</h3>
                {simBudget ? (
                  <SimHalf
                    sim={simBudget}
                    tier={tier}
                    unit={unit}
                    usage="the budget"
                    note={budgetBasisNote(budgetYr)}
                    hint={simAvg ? null : switchHint}
                    rows={[row(simBudget.scenarios[1], '= yearly budget')]}
                  />
                ) : (
                  <Notice kind="info">Enter a yearly budget (left) to see the recommendation based on it.</Notice>
                )}
              </section>

              <small className="muted">
                Annual cost = P3 annual price (MS tier price list) + credits above the P3 prepaid credits × PAYGO unit price. P3 prices are not discounted. Best option = the cheapest of pay as you go and Tiers 1–9 at that usage.
              </small>
            </>
          )}
        </div>
      </div>
    </Panel>
  )
}

/**
 * 시뮬레이터 결과 한 반쪽 — PAYG vs P3 카드 · 비교 배너 · 기준 한 줄 · (전환점 안내) · 시나리오 표.
 * RECOMMENDED 는 이 반쪽의 기준에서 가장 싼 하나뿐 (카드는 recommendedCard 규칙 그대로).
 */
function SimHalf(props: { sim: SimResult; tier: number; unit: number; usage: string; note: string | null; hint: ReactNode; rows: { s: SimScenario; definition: string }[] }) {
  const { sim, tier, unit } = props
  const recCard = recommendedCard(sim)
  return (
    <>
      <div className="sim-cards">
        <div className="sim-card payg">
          <div className="sim-card-head">
            <span className="sim-card-title">Pay-as-you-go</span>
            {recCard === 'payg' && <span className="sim-rec" title={REC_TIP}>Recommended</span>}
          </div>
          <div className="sim-card-value num">{fmtUsd(sim.payg)}</div>
          <div>per year at {props.usage}</div>
          <small className="muted">No commitment · billed on usage at {fmtUnitExact(unit)} / credit</small>
        </div>
        <div className="sim-card p3">
          <div className="sim-card-head">
            <span className="sim-card-title">P3 Tier {sim.p3Tier} + PAYG overflow</span>
            {recCard === 'p3' && <span className="sim-rec" title={REC_TIP}>Recommended</span>}
          </div>
          <div className="sim-card-value num">{fmtUsd(sim.p3)}</div>
          <div>per year at {props.usage}{tier === 0 ? ' · tier not picked, cheapest shown' : ''}</div>
          <small className="muted">
            {fmtCredits(sim.prepaidYr)} credits / yr prepaid · {fmtCredits(sim.overflowYr)} overflow at PAYG rate
          </small>
        </div>
      </div>

      <div className="sim-banner good">
        <span aria-hidden="true">✓</span> {comparisonBanner(sim)}
      </div>
      {props.note && <div className="sim-basis">{props.note}</div>}

      {props.hint}

      <div className="table-wrap">
        <table className="table sim-table">
          <thead>
            <tr>
              <th>Scenario</th>
              <th>Definition</th>
              <th className="r">Credits / yr</th>
              <th className="r">PAYG / yr</th>
              <th className="r">P3 Tier {sim.p3Tier} / yr</th>
              <th>Best option</th>
            </tr>
          </thead>
          <tbody>
            {props.rows.map(({ s, definition }) => (
              <tr key={s.key} className={s.key === 'expected' ? 'sim-expected' : undefined}>
                <td>
                  <b>{s.label}</b>
                </td>
                <td>{definition}</td>
                <td className="r num">{fmtCredits(s.credits * 12)}</td>
                <td className="r num">{fmtUsd(s.payg)}</td>
                <td className="r num">{fmtUsd(s.tierAnnual)}</td>
                <td>
                  <span className={`sim-pill ${s.best.tier > 0 ? 'p3' : 'payg'}`}>
                    {optionLabel(s.best.tier)}
                    {s.best.tier > 0 && s.best.tier !== sim.p3Tier ? ` · ${fmtUsd(s.best.annual)}` : ''}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
