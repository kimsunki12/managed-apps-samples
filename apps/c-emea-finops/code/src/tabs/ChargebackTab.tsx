import { useState } from 'react'
import { SHOW_DATA_SOURCES, blockNumbers } from '../config/apiMap.ts'
import { COUNTRY_BY_CODE, entityList, entityName, type CountryCode } from '../config/countries.ts'
import { useCustomerInputs } from '../data/inputsStore.ts'
import { costKnown, type MonthCharge } from '../domain/billing.ts'
import { buildChargeback, chargebackCsv, type HistoryRow } from '../domain/chargeback.ts'
import { getClock, dayLabel, monthLabel, monthsBack } from '../domain/dates.ts'
import { currencyCode, displayCurrency, fmtCredits, fmtPct, fmtRate, fmtUsd } from '../domain/format.ts'
import { ratio } from '../domain/calc.ts'
import { useAsync } from '../hooks/useAsync.ts'
import { useRefreshKey, useViewer } from '../hooks/viewerContext.ts'
import { DataTable, type Column } from '../components/DataTable.tsx'
import { ProgressBar } from '../components/ProgressBar.tsx'
import { IconDownload, IconMap } from '../components/icons.tsx'
import { CurrencyPicker } from '../components/CurrencyPicker.tsx'
import { Badge, Dot, EmptyState, KpiCard, LoadingState, Notice, Panel, SelectField } from '../components/ui.tsx'

const P3 = 'var(--p3)'
const PAYG = 'var(--payg)'
const UNUSED = 'var(--unused)'
const PENDING = 'var(--muted)'
const UNBILLED = 'var(--warn)'

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** null = 모름 ("—") — 0 과 구분한다 */
const usdOrDash = (v: number | null) => (v === null ? '—' : fmtUsd(v))

function Duo(props: { credits: number | null; usd: number | null; creditLabel?: string }) {
  return (
    <div className="kpi-duo">
      <div>
        <div className="kpi-value num">{props.credits === null ? '—' : fmtCredits(props.credits)}</div>
        <span className="kpi-unit">{props.creditLabel ?? 'Credits'}</span>
      </div>
      <div>
        <div className="kpi-value num">{usdOrDash(props.usd)}</div>
        <span className="kpi-unit">{currencyCode()}</span>
      </div>
    </div>
  )
}

function CountryCard({ r }: { r: MonthCharge }) {
  const country = COUNTRY_BY_CODE[r.country]
  const known = costKnown(r)
  const pending = r.pendingCredits > 0.005
  const unbilled = r.unbilledCredits > 0.005
  const capacity = r.coveredCredits + r.unusedCredits + r.paygCredits + r.pendingCredits + r.unbilledCredits
  const util = r.purchase?.utilization.find((u) => u.month === r.month)?.pct
  const dash = (v: string) => (known ? v : '—')
  // 0 으로 보이면 "안 썼다"로 읽히므로, 아직 청구 전이거나 이 구독 청구서에 없는 사용분은 그렇게 쓴다
  const paygCreditsText = !known ? '—' : r.paygCredits > 0 || (!pending && !unbilled) ? fmtCredits(r.paygCredits) : unbilled ? 'Not on this bill' : 'Pending billing'
  const paygCostText = !known ? '—' : r.paygCost > 0.005 || (!pending && !unbilled) ? fmtUsd(r.paygCost) : unbilled ? 'Not on this bill' : 'Pending billing'
  const paygCreditsSub = !known
    ? 'unknown'
    : r.paygCredits > 0
      ? `@ ${fmtRate(r.paygRate)}${pending ? ` · +${fmtCredits(r.pendingCredits)} pending` : ''}`
      : unbilled
        ? `${fmtCredits(r.unbilledCredits)} credits, no charge here`
        : pending
          ? `${fmtCredits(r.pendingCredits)} credits not billed yet`
          : 'none'
  const throughNote = known && pending ? `actual (Azure) · usage to ${dayLabel(r.billedThrough)}` : 'actual (Azure)'
  // 크레딧(이 법인 사용자가 쓴 양)과 금액(이 구독이 청구한 양)이 다른 이유: 다른 법인 구독으로 청구된 정책 ①, 다른 법인 사용자가 쓴 이 구독 정책 ②
  const elsewhereCorps = [...new Set(r.billedElsewhere.filter((e) => (e.credits ?? 0) > 0.005).flatMap((e) => e.corps))]
  const forOthersCorps = [...new Set(r.billedForOthers.flatMap((e) => Object.entries(e.byCorp ?? {}).filter(([, v]) => (v ?? 0) > 0.005).map(([c]) => c as CountryCode)))]
  const unknownCorps = [...new Set([...r.billedElsewhere, ...r.billedForOthers].filter((e) => e.credits === undefined).flatMap((e) => e.corps))]
  return (
    <article className="country-card">
      <div className="cc-head">
        <div style={{ display: 'grid', gap: 4 }}>
          <div className="cc-name">
            <Dot color={country.color} /> {country.name}
          </div>
          <div className="cc-sub">
            <span className="mono">{r.subscriptionName}</span>
            {r.tier > 0 ? <Badge tone="dark">Tier {r.tier}</Badge> : <Badge>No P3</Badge>}
          </div>
        </div>
        <div className="cc-total num">
          {known ? fmtUsd(r.total) : '—'}
          <small>
            {fmtCredits(r.creditsUsed)} credits consumed{known && r.effRate > 0 ? ` · effective ${fmtRate(r.effRate)}` : ''}
          </small>
          {r.billedElsewhereCredits > 0.005 && (
            <small>
              {fmtCredits(r.billedElsewhereCredits)} billed to {entityList(elsewhereCorps)} — not in this cost
            </small>
          )}
          {r.billedForOthersCredits > 0.005 && (
            <small>
              incl. {fmtCredits(r.billedForOthersCredits)} consumed by {entityList(forOthersCorps)}
            </small>
          )}
          {known && unknownCorps.length > 0 && <small>credits shared with {entityList(unknownCorps)} unknown — no effective rate</small>}
        </div>
      </div>

      {!known && <Notice kind="warn">Azure cost data for this month hasn’t been collected yet — cost and the P3 / pay-as-you-go split are unknown.</Notice>}
      {r.billedElsewhere.map((e) => (
        <Notice key={`to-${e.policy}`} kind="warn">
          Policy “{e.policy}” used by {entityName(r.country)} is billed to {entityList(e.corps)}’s subscription
          {e.credits !== undefined && e.credits > 0 ? ` (${fmtCredits(e.credits)} credits)` : ''} — not in this cost.
        </Notice>
      ))}
      {r.billedForOthers.map((e) => (
        <Notice key={`for-${e.policy}`} kind="warn">
          Policy “{e.policy}” is billed here but also used by {entityList(e.corps)} —{' '}
          {e.credits !== undefined ? `their ${fmtCredits(e.credits)} credits are in this cost.` : 'their usage is in this cost (credit amount not available).'}
        </Notice>
      ))}

      {known && (
        <div style={{ display: 'grid', gap: 8 }}>
          <ProgressBar
            tall
            segments={[
              { value: r.coveredCredits, color: P3, label: 'Covered by P3' },
              { value: r.unusedCredits, color: UNUSED, label: 'Unused P3' },
              { value: r.paygCredits, color: PAYG, label: 'Pay as you go' },
              { value: r.unbilledCredits, color: UNBILLED, label: 'Not on this subscription’s bill' },
              { value: r.pendingCredits, color: PENDING, label: 'Pending billing' },
            ]}
            max={capacity}
            ariaLabel="Coverage"
          />
          <div className="legend">
            <span>
              <Dot color={P3} /> P3 covered <b className="num">{fmtPct(r.coveragePct)}</b>
            </span>
            <span>
              <Dot color={UNUSED} /> Unused <b className="num">{fmtCredits(r.unusedCredits)}</b>
            </span>
            <span>
              <Dot color={PAYG} /> PAYG <b className="num">{fmtCredits(r.paygCredits)}</b>
            </span>
            {unbilled && (
              <span>
                <Dot color={UNBILLED} /> Not on this bill <b className="num">{fmtCredits(r.unbilledCredits)}</b>
              </span>
            )}
            {pending && (
              <span title={`Usage after ${dayLabel(r.billedThrough)} — Azure bills Copilot usage one day later, so it isn’t in the cost yet.`}>
                <Dot color={PENDING} /> Pending billing <b className="num">{fmtCredits(r.pendingCredits)}</b>
              </span>
            )}
          </div>
        </div>
      )}

      <div className="metric-grid">
        <div className="metric">
          <span>P3 credits</span>
          <b>{dash(fmtCredits(r.coveredCredits + r.unusedCredits))}</b>
          <small>{r.p3CreditsPerMonth ? `${fmtCredits(r.p3CreditsPerMonth)} / month` : 'none purchased'}</small>
        </div>
        <div className="metric">
          <span>Unused P3</span>
          <b>{known && r.unusedCredits > 0 ? `${fmtCredits(r.unusedCredits)} · ${fmtUsd(r.unusedCost)}` : '—'}</b>
          <small>paid, not used</small>
        </div>
        <div className="metric">
          <span>P3 utilization</span>
          <b>{util !== undefined ? fmtPct(util / 100) : '—'}</b>
          <small>reservation summary</small>
        </div>
        <div className="metric">
          <span>PAYG credits</span>
          <b>{paygCreditsText}</b>
          <small>{paygCreditsSub}</small>
        </div>
        <div className="metric">
          <span>P3 cost</span>
          <b>{dash(fmtUsd(r.p3Cost))}</b>
          <small>incl. unused</small>
        </div>
        <div className="metric">
          <span>PAYG cost</span>
          <b>{paygCostText}</b>
          <small>{throughNote}</small>
        </div>
      </div>
    </article>
  )
}

export function ChargebackTab(props: { onOpenMap: () => void }) {
  const viewer = useViewer()
  const no = blockNumbers('chargeback', viewer.isAll)
  const inputs = useCustomerInputs()
  const refreshKey = useRefreshKey()
  const clock = getClock()
  const [month, setMonth] = useState(clock.currentMonth)
  const allowed = viewer.countries

  const key = JSON.stringify([month, allowed, inputs.discountRate, refreshKey])
  const { data, error, loading, reload } = useAsync(
    () => buildChargeback({ month, countries: allowed, discountRate: inputs.discountRate }),
    key,
  )

  const monthOptions = monthsBack(clock.currentMonth, 6)
    .map((m) => ({ value: m, label: m === clock.currentMonth ? `${monthLabel(m)} (to date)` : monthLabel(m) }))
    .reverse()

  const historyColumns: Column<HistoryRow>[] = [
    {
      key: 'month',
      header: 'Month',
      render: (r) => (
        <span>
          <b>{r.label}</b> {r.partial && <Badge>MTD</Badge>}
        </span>
      ),
    },
    ...allowed.map(
      (c): Column<HistoryRow> => ({
        key: c,
        header: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Dot color={COUNTRY_BY_CODE[c].color} />
            {COUNTRY_BY_CODE[c].name}
          </span>
        ),
        align: 'r',
        render: (r) => <span className="num">{usdOrDash(r.perCountry[c])}</span>,
      }),
    ),
    { key: 'p3', header: 'P3 cost', align: 'r', render: (r) => <span className="num">{fmtUsd(r.p3Cost)}</span> },
    { key: 'payg', header: 'PAYG cost', align: 'r', render: (r) => <span className="num">{fmtUsd(r.paygCost)}</span> },
    { key: 'total', header: 'Total', align: 'r', render: (r) => <b className="num">{fmtUsd(r.total)}</b> },
  ]

  const noneKnown = data !== undefined && !data.hasCost
  const excludedNote = data && data.costExcluded.length > 0 && !noneKnown ? ` · excludes ${entityList(data.costExcluded)} (no Azure cost data)` : ''
  const shareOfTotal = (v: number) => (noneKnown ? 'Needs Azure cost data' : `${fmtPct(ratio(v, data?.totals.total ?? 0))} of total cost`)

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">
            Chargeback ({currencyCode()}) <Badge tone="dark">Distributed · P3 per entity</Badge>
          </h1>
          <p className="page-sub">Actual monthly cost per entity subscription, with the entity’s own P3 used first and the rest pay-as-you-go.</p>
        </div>
        <div className="head-actions">
          <SelectField label="Month" value={month} onChange={setMonth} options={monthOptions} />
          <CurrencyPicker />
          <button
            type="button"
            className="btn primary"
            style={{ alignSelf: 'flex-end' }}
            disabled={!data}
            onClick={() => data && download(chargebackCsv(data, displayCurrency()), `cowork-chargeback-${month}.csv`)}
          >
            <IconDownload /> Export CSV
          </button>
          {SHOW_DATA_SOURCES && (
            <button type="button" className="btn" style={{ alignSelf: 'flex-end' }} onClick={props.onOpenMap}>
              <IconMap /> Data sources
            </button>
          )}
        </div>
      </div>

      <div className="info-strip">
        Each entity is billed on its own subscription: its P3 provides 1/12 of the annual credits and price each month. Credits are covered by that entity’s P3 first;
        anything beyond is pay-as-you-go. Unused P3 can’t be shared with other entities and is still paid.
        <br />
        <b>Not real-time.</b> The collector runs once a day and reads usage through yesterday (UTC). Azure bills Copilot usage one day after it happens, so cost covers usage
        {data?.billedThrough ? ` through ${dayLabel(data.billedThrough)}` : ' up to the day before yesterday'}; later usage shows as <b>Pending billing</b> until the next run.
        {data?.lastUpdated ? ` Data last updated ${data.lastUpdated.slice(0, 16).replace('T', ' ')} UTC.` : ''}
      </div>

      {allowed.length === 0 && <EmptyState title="No entity access">Your account can’t read any FinOps_&lt;code&gt; list.</EmptyState>}
      {error && (
        <Notice kind="bad">
          Could not load chargeback data: {error}{' '}
          <button className="btn ghost" type="button" onClick={reload}>
            Retry
          </button>
        </Notice>
      )}
      {!data && !error && allowed.length > 0 && <LoadingState />}

      {data && allowed.length > 0 && (
        <div className={loading ? 'stale' : undefined} style={{ display: 'grid', gap: 18 }}>
          {data.notices.map((n) => (
            <Notice key={n.text} kind={n.kind === 'warn' ? 'warn' : 'info'}>
              {n.text}
            </Notice>
          ))}

          <div className="kpi-grid">
            <KpiCard block={no.total} label={`Total chargeback · ${data.label}`} color="var(--accent)">
              <Duo
                credits={noneKnown ? data.rows.reduce((s, r) => s + r.creditsUsed, 0) : data.totals.creditsUsed}
                usd={data.usedCost}
              />
              <div className="kpi-sub">
                {noneKnown ? 'Credits consumed so far · cost needs Azure cost data' : `Average ${fmtRate(data.totals.effRate)} per billed credit${excludedNote}`}
                {!noneKnown && data.totals.pendingCredits > 0.005 ? ` · ${fmtCredits(data.totals.pendingCredits)} credits pending billing` : ''}
                {!noneKnown && data.totals.billedOutsideCredits > 0.005
                  ? ` · ${fmtCredits(data.totals.billedOutsideCredits)} credits billed to ${entityList(data.totals.billedOutsideCorps)} (not in this cost)`
                  : ''}
                {!noneKnown && data.totals.usedByOutsideCredits > 0.005
                  ? ` · incl. ${fmtCredits(data.totals.usedByOutsideCredits)} credits consumed by ${entityList(data.totals.usedByOutsideCorps)}`
                  : ''}
              </div>
            </KpiCard>
            <KpiCard block={no.p3} label="P3 · credits covered and cost" color={P3}>
              <Duo credits={noneKnown ? null : data.totals.coveredCredits} usd={noneKnown ? null : data.totals.p3Cost} />
              <div className="kpi-sub">{shareOfTotal(data.totals.p3Cost)}</div>
            </KpiCard>
            <KpiCard block={no.payg} label="Pay-as-you-go · credits and cost" color={PAYG}>
              <Duo credits={noneKnown ? null : data.totals.paygCredits} usd={noneKnown ? null : data.totals.paygCost} />
              <div className="kpi-sub">{shareOfTotal(data.totals.paygCost)}</div>
            </KpiCard>
            <KpiCard block={no.unused} label="Unused P3 (paid, not used)" color="var(--bad)">
              <Duo credits={noneKnown ? null : data.totals.unusedCredits} usd={noneKnown ? null : data.totals.unusedCost} />
              <div className="kpi-sub">{shareOfTotal(data.totals.unusedCost)}</div>
            </KpiCard>
          </div>

          <Panel block={no.entities} title="Entities" sub="One card per entity subscription — P3 tier, coverage, unused P3 and pay-as-you-go.">
            <div className="cards-grid">
              {data.rows.map((r) => (
                <CountryCard key={r.country} r={r} />
              ))}
            </div>
          </Panel>

          <Panel block={no.history} title="Monthly history" sub="Chargeback per entity using each entity’s P3 and rates.">
            <DataTable
              rows={data.history}
              columns={historyColumns}
              rowKey={(r) => r.month}
              minWidth={980}
              noScrollLimit
              empty="No month has Azure cost data yet"
              footer={
                data.history.length === 0 ? undefined : (
                  <tr>
                    <td>Total</td>
                    {allowed.map((c) => {
                      const vals = data.history.map((h) => h.perCountry[c])
                      return (
                        <td key={c} className="r num">
                          {vals.some((v) => v === null) ? '—' : fmtUsd(vals.reduce<number>((s, v) => s + (v ?? 0), 0))}
                        </td>
                      )
                    })}
                    <td className="r num">{fmtUsd(data.historyTotals.p3Cost)}</td>
                    <td className="r num">{fmtUsd(data.historyTotals.paygCost)}</td>
                    <td className="r num">{fmtUsd(data.historyTotals.total)}</td>
                  </tr>
                )
              }
            />
          </Panel>
        </div>
      )}
    </main>
  )
}
