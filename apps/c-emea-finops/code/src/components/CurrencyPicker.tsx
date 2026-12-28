import { saveEurPerUsd, useFxRate, fxSourceLabel } from '../data/inputsStore.ts'
import { monthLabel } from '../domain/dates.ts'
import { fmtFxRate, type CurrencyCode } from '../domain/format.ts'
import { setCurrencyChoice, useCurrencyChoice } from '../hooks/currency.ts'
import { useFlash } from '../hooks/useFlash.ts'
import { useViewer } from '../hooks/viewerContext.ts'
import { NumberField } from './ui.tsx'

/** 1 USD 가 이보다 크게 적힌 환율은 오타로 보고 받지 않는다 */
const MAX_EUR_PER_USD = 10

/**
 * 화면 통화 선택 (USD · EUR) — 모든 탭의 금액 · 단가 표기와 입력 칸이 이 통화로 바뀐다 (저장 값은 USD 그대로).
 * EUR 환율은 기본이 Azure 청구 환율(수집기가 법인 요약 행 BillingEurPerUsd 에 쓴 값, EUR 청구일 때만)이다.
 * 중앙 팀(고칠 수 있는 법인이 있는 전사 사용자)은 여기서 환율을 직접 넣어 Azure 값을 덮어쓸 수 있고, "Use Azure billing rate" 로 되돌린다 —
 * 고칠 수 있는 모든 법인의 FinOps_Inputs_<code> 이번 달 행 EurPerUsd(0 = 되돌림) · EurPerUsdSetBy 에 저장된다. 환율이 없으면 금액은 USD 로 둔다.
 */
export function CurrencyPicker() {
  const viewer = useViewer()
  const choice = useCurrencyChoice()
  const fx = useFxRate()
  const rate = fx.rate
  const [note, setNote] = useFlash()
  const canSetRate = viewer.isAll && viewer.editable.length > 0
  const sourceLabel = fxSourceLabel(fx)
  const azureNote = fx.azureRate
    ? `Azure billing rate for ${monthLabel(fx.azureMonth ?? '')}: ${fmtFxRate(fx.azureRate)}.`
    : `No Azure EUR billing rate${fx.billingCurrency ? ` (Azure bills this tenant in ${fx.billingCurrency})` : ''}.`
  const sourceTitle =
    fx.source === 'azure'
      ? 'Exchange rate Azure billed this month’s cost with (Cost Management: cost in EUR ÷ cost in USD), read by the collector. Used for every amount on screen.'
      : fx.source === 'manual'
        ? `Rate set by hand — it overrides the Azure billing rate. ${azureNote}`
        : `${azureNote} Set a rate by hand to show amounts in EUR.`
  const save = async (v: number, done: string) => {
    const failed = await saveEurPerUsd(viewer.editable, v, viewer.name || viewer.mail)
    setNote(failed.length === 0 ? { tone: 'good', text: done } : { tone: 'bad', text: `Not saved for ${failed.length} of ${viewer.editable.length} entities` })
  }
  const saveRate = (v: number) => {
    if (!(v > 0)) {
      setNote({ tone: 'bad', text: 'Enter a rate above 0' })
      return
    }
    void save(v, 'Saved')
  }
  const showRateRow = choice === 'EUR' && (canSetRate || rate !== undefined)
  const showWarn = choice === 'EUR' && rate === undefined
  return (
    <>
    <div className="field currency-field">
      <span>Currency</span>
      <div className="currency-box">
        <select
          className="select"
          aria-label="Currency"
          value={choice}
          title="Show every amount in US dollars or euros. Stored values stay in USD; euros use the Azure billing exchange rate by default, or a rate the central team sets by hand. Your choice is remembered in this browser."
          onChange={(e) => setCurrencyChoice(e.target.value as CurrencyCode)}
        >
          <option value="USD">USD ($)</option>
          <option value="EUR">EUR (€)</option>
        </select>
      </div>
    </div>
    {/* Own line below the select row (see .currency-notes) so a rate, note or warning never moves the select. */}
    {(showRateRow || note || showWarn) && (
      <div className="currency-notes">
        {choice === 'EUR' &&
          (canSetRate ? (
            <span className="fx-rate" title={`${sourceTitle} Type a rate and press Enter to override it — it is saved to FinOps_Inputs_<code> of the ${viewer.editable.length} entities you can edit, so everyone sees the same rate.`}>
              1 USD =
              <NumberField
                className="input price-input"
                value={rate ?? 0}
                empty={rate === undefined}
                decimals={6}
                max={MAX_EUR_PER_USD}
                ariaLabel="Exchange rate: EUR per 1 USD"
                onReject={(why) => setNote({ tone: 'bad', text: why === 'max' ? `Can’t be above ${MAX_EUR_PER_USD}` : 'Enter a number' })}
                onCommit={saveRate}
              />
              EUR
              {sourceLabel && <span className="muted"> · {sourceLabel}</span>}
              {fx.source === 'manual' && (
                <button
                  type="button"
                  className="btn"
                  title={
                    fx.azureRate
                      ? `Stop overriding and use the Azure billing rate (${fmtFxRate(fx.azureRate)}).`
                      : 'Stop overriding. Azure has no EUR billing rate yet, so amounts stay in USD until it has one or a rate is set again.'
                  }
                  onClick={() => void save(0, 'Back to the Azure billing rate')}
                >
                  Use Azure billing rate
                </button>
              )}
            </span>
          ) : (
            rate !== undefined && (
              <span className="field-note muted" title={sourceTitle}>
                {fmtFxRate(rate)}
                {sourceLabel && ` · ${sourceLabel}`}
              </span>
            )
          ))}
        {note && (
          <span className={`field-note ${note.tone}`} role="status">
            {note.text}
          </span>
        )}
        {showWarn && (
          <span className="field-note warn" role="status">
            {canSetRate ? 'No Azure EUR billing rate — enter a rate. Amounts stay in USD until then.' : 'No EUR rate from the Azure invoice yet. Amounts stay in USD.'}
          </span>
        )}
      </div>
    )}
    </>
  )
}
