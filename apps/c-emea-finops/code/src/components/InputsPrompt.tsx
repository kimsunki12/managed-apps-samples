import { useEffect, useRef, useState } from 'react'
import { COUNTRY_BY_CODE, entityName } from '../config/countries.ts'
import { saveDiscount, saveRegionYearlyBudget, saveYearlyBudget, useCustomerInputs, useInputsState, useRegionInputs, yearlyBudgetOf } from '../data/inputsStore.ts'
import { getClock, monthLabel } from '../domain/dates.ts'
import { discountFromUnitPrice, unitPrice } from '../domain/calc.ts'
import { currencyCode, currencyRate, currencySymbol, fmtCredits, fmtRate, fmtUnitExact } from '../domain/format.ts'
import { corpList } from '../domain/missingInputs.ts'
import { FALLBACK_LIST_PRICE, getPriceInfo } from '../domain/services.ts'
import { useAsync } from '../hooks/useAsync.ts'
import { useFlash } from '../hooks/useFlash.ts'
import { useMissingInputs } from '../hooks/useMissingInputs.ts'
import { useViewer } from '../hooks/viewerContext.ts'
import { IconClose } from './icons.tsx'
import { Badge, Dot, Notice, NumberField } from './ui.tsx'

/** 예산 · PAYGO 단가(할인율로 저장)가 비어 있으면 탭 위에 띄우는 안내. 직접 넣을 수 있는 값이 있으면 이 브라우저 세션에서 한 번 입력 창을 자동으로 연다. */
export function MissingInputsBanner(props: { onOpen: () => void }) {
  const viewer = useViewer()
  const missing = useMissingInputs()
  const { onOpen } = props
  const autoOpened = useRef(false)

  useEffect(() => {
    if (autoOpened.current || missing.editableCount === 0) return
    autoOpened.current = true
    const key = `finops.inputsPrompt.${viewer.mail.toLowerCase()}`
    try {
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(key, '1')
    } catch {
      // 저장소가 막혀 있으면 화면을 열 때마다 한 번
    }
    onOpen()
  }, [missing.editableCount, viewer.mail, onOpen])

  if (missing.total === 0) return null
  const budgetCorps = missing.corps.filter((c) => c.budget).map((c) => c.corp)
  const discountCorps = missing.corps.filter((c) => c.discount).map((c) => c.corp)
  const blocked = missing.corps.filter((c) => !c.editable).map((c) => c.corp)
  const month = monthLabel(getClock().currentMonth)

  return (
    <div className="page" style={{ paddingBottom: 0 }}>
      <div className="notice warn missing-banner" role="status">
        <div className="notice-body">
          <b>
            {missing.total} input value{missing.total === 1 ? '' : 's'} not entered for {month}
          </b>{' '}
          — budgets and PAYGO unit prices come from your team, not from Azure.
          <ul>
            {budgetCorps.length > 0 && (
              <li>
                Yearly budget: <b>{corpList(budgetCorps, 6)}</b> → “Budget consumed” shows “—”
              </li>
            )}
            {discountCorps.length > 0 && (
              <li>
                PAYGO unit price: <b>{corpList(discountCorps, 6)}</b> → pay-as-you-go costs use the list price
              </li>
            )}
            {missing.regionBudget && <li>All Org yearly budget (FinOps_Inputs_AllOrg) → All Org “Budget consumed” shows “—”</li>}
          </ul>
          {blocked.length > 0 && (
            <div>
              {corpList(blocked, 6)}: needs the entity’s manager (Edit on FinOps_Inputs_{blocked.length === 1 ? blocked[0] : '<code>'}).
            </div>
          )}
          {missing.regionBudget && !missing.regionEditable && <div>All Org budget: needs the central team with Edit on FinOps_Inputs_AllOrg.</div>}
        </div>
        {missing.editableCount > 0 && (
          <button className="btn primary" type="button" onClick={onOpen}>
            Enter missing values
          </button>
        )}
      </div>
    </div>
  )
}

/** 비어 있는 예산 · PAYGO 단가를 한곳에서 넣는 창. 연 시점의 목록을 고정해, 값을 넣어도 줄이 사라지지 않고 "Set" 으로 바뀐다. */
export function MissingInputsDialog(props: { onClose: () => void }) {
  const viewer = useViewer()
  const inputs = useCustomerInputs()
  const region = useRegionInputs()
  const state = useInputsState()
  const missing = useMissingInputs()
  const [corps] = useState(() => missing.corps.map((c) => c.corp))
  const [showRegion] = useState(() => missing.regionBudget)
  const { onClose } = props
  const month = monthLabel(getClock().currentMonth)
  const done = missing.editableCount === 0
  // 단가는 할인율(DiscountRate = 1 − 단가 ÷ 정가)로 저장한다 — 리스트 컬럼은 그대로
  const listPrice = useAsync(getPriceInfo, 'price').data?.listPrice ?? FALLBACK_LIST_PRICE
  const [priceNote, setPriceNote] = useFlash()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const setCell = (text: string) => (
    <span className="set-value">
      <span className="num">{text}</span> <Badge tone="good">Set</Badge>
    </span>
  )
  const needs = (who: string) => <span className="muted">Needs {who}</span>

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="slide-over" role="dialog" aria-label="Enter missing values">
        <div className="slide-head">
          <div>
            <h2>Enter missing values</h2>
            <p className="panel-sub">
              Budgets and PAYGO unit prices are agreed by your team, so the app cannot collect them from Azure. The PAYGO unit price is what each entity pays per pay-as-you-go credit (list price {fmtRate(listPrice)} without a discount); P3 tier prices are not affected. Until they are entered, “Budget consumed” shows “—” and pay-as-you-go costs use the list price.
            </p>
          </div>
          <button className="btn" type="button" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <div className="slide-body">
          {state.saveError && <Notice kind="bad">Could not save: {state.saveError}</Notice>}
          {priceNote && <Notice kind="warn">{priceNote.text}</Notice>}
          {corps.length === 0 && !showRegion ? (
            <p className="muted">Nothing is missing.</p>
          ) : (
            <table className="table input-table">
              <thead>
                <tr>
                  <th>Entity</th>
                  <th className="r" title="Yearly budget in credits. The monthly budget is calculated (÷ 12).">Yearly budget (credits)</th>
                  <th className="r" title={`${currencyCode()} per pay-as-you-go credit after the entity’s discount. Saved as the PAYG discount (1 − unit price ÷ list price). P3 tier prices are not affected.`}>
                    PAYGO unit price ({currencySymbol()} / credit)
                  </th>
                </tr>
              </thead>
              <tbody>
                {corps.map((c) => {
                  const editable = viewer.editable.includes(c)
                  const budget = inputs.monthlyBudgetCredits[c]
                  return (
                    <tr key={c}>
                      <td>
                        <div className="cell-stack">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                            <Dot color={COUNTRY_BY_CODE[c].color} />
                            <b>{COUNTRY_BY_CODE[c].name}</b>
                          </span>
                          <small className="mono">FinOps_Inputs_{c}</small>
                        </div>
                      </td>
                      <td className="r">
                        {budget > 0 ? (
                          setCell(fmtCredits(yearlyBudgetOf(budget)))
                        ) : editable ? (
                          <NumberField empty className="input cell" placeholder="e.g. 240,000" ariaLabel={`Yearly budget for ${entityName(c)} (credits)`} value={0} min={0} onCommit={(v) => void saveYearlyBudget(c, v)} />
                        ) : (
                          needs(`the ${entityName(c)} manager`)
                        )}
                      </td>
                      <td className="r">
                        {inputs.discountSet[c] ? (
                          setCell(fmtRate(unitPrice(listPrice, inputs.discountRate[c])))
                        ) : editable ? (
                          <span className="inline-input">
                            <span>{currencySymbol()}</span>
                            <NumberField
                              empty
                              decimals={4}
                              scale={currencyRate()}
                              max={listPrice}
                              placeholder={fmtRate(listPrice).slice(currencySymbol().length)}
                              ariaLabel={`PAYGO unit price per credit for ${entityName(c)} (${currencyCode()})`}
                              value={0}
                              onReject={(why) => setPriceNote({ tone: 'bad', text: why === 'max' ? `The PAYGO unit price can’t be above the list price (${fmtUnitExact(listPrice)} / credit).` : 'Enter a number, e.g. 0.009' })}
                              onCommit={(v) => void saveDiscount(c, discountFromUnitPrice(listPrice, v))}
                            />
                            <button className="btn ghost small" type="button" onClick={() => void saveDiscount(c, 0)} title="Saves the list price — the entity has no pay-as-you-go discount">
                              List price
                            </button>
                          </span>
                        ) : (
                          needs(`the ${entityName(c)} manager`)
                        )}
                      </td>
                    </tr>
                  )
                })}
                {showRegion && (
                  <tr>
                    <td>
                      <div className="cell-stack">
                        <b>All Org</b>
                        <small className="mono">FinOps_Inputs_AllOrg</small>
                      </div>
                    </td>
                    <td className="r">
                      {region.monthlyBudget > 0 ? (
                        setCell(fmtCredits(yearlyBudgetOf(region.monthlyBudget)))
                      ) : viewer.regionEditable ? (
                        <NumberField empty className="input cell" placeholder="e.g. 2,400,000" ariaLabel="All Org yearly budget (credits)" value={0} min={0} onCommit={(v) => void saveRegionYearlyBudget(v)} />
                      ) : (
                        needs('the central team (Edit on FinOps_Inputs_AllOrg)')
                      )}
                    </td>
                    <td className="r muted">Per entity</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          <p className="panel-sub">
            Saved to each entity’s FinOps_Inputs_&lt;code&gt; list from {month} onward. Change them later in Budget Planning (budget, PAYGO unit price) or in Consumption after picking one entity (PAYGO unit price).
          </p>
          <div className="slide-foot">
            <span className="muted">{state.saving ? 'Saving…' : done ? 'All values you can enter are set.' : ''}</span>
            <button className="btn primary" type="button" onClick={onClose}>
              {done ? 'Done' : 'Later'}
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
