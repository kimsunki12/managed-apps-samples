import type { ReactNode } from 'react'
import type { CountryCode } from '../config/countries.ts'
import { ENTITIES_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, inputsListTitle } from '../data/schema.ts'
import type { ListStatus, SourceInfo } from '../data/source.ts'
import { Notice, Panel } from './ui.tsx'

/** 법인 리스트에 행이 아직 없을 때 — 탭 레이아웃은 그대로 두고, 위에 "어떤 리스트를 몇 건 읽었는지"를 보여 준다. 계산 숫자는 "—" 로 표시된다. */
export function NoDataBanner(props: { status: ListStatus[]; countries: CountryCode[]; onRefresh: () => void }) {
  const titles = new Set(props.countries.map(dataListTitle))
  const shown = props.status.filter((s) => titles.has(s.title))
  return (
    <Notice kind="info">
      <b>No data yet — waiting for collection.</b> The lists exist but hold no rows, so numbers show “—” and charts stay empty.{' '}
      Lists read:{' '}
      {shown.map((s, i) => (
        <span key={s.title}>
          {i > 0 && ' · '}
          <code>{s.title}</code> {s.items ?? '—'}
        </span>
      ))}
      . The daily collector workflow (FinOps Collector) fills them.{' '}
      <button type="button" className="btn ghost" onClick={props.onRefresh}>
        Refresh
      </button>
    </Notice>
  )
}

function stateText(s: ListStatus): ReactNode {
  if (s.state === 'missing') return <span style={{ color: 'var(--bad)' }}>Not found or no access</span>
  if (s.state === 'denied') return <span style={{ color: 'var(--bad)' }}>No access — {s.error ?? 'access denied'}</span>
  if (s.state === 'error') return <span style={{ color: 'var(--bad)' }}>Error — {s.error ?? 'unreadable'}</span>
  return s.items === 0 ? 'Empty — waiting for collection' : 'Has rows'
}

/** 데이터를 볼 수 없을 때 — 가짜 숫자 대신 "어떤 리스트를 몇 건 읽었는지"를 보여 준다. */
export function DataStatusPage(props: { info: SourceInfo | null; status: ListStatus[]; connectionError?: string; onRefresh: () => void; onSetup: () => void }) {
  const readable = props.status.filter((s) => s.state === 'ok')
  const disconnected = props.connectionError !== undefined
  // 이 화면은 연결 오류이거나 읽을 수 있는 법인 리스트가 없을 때만 뜬다 (리스트가 비어 있으면 탭 + NoDataBanner)
  let title: ReactNode
  let lead: ReactNode
  if (disconnected) {
    title = 'SharePoint is not connected'
    lead = 'The app could not reach SharePoint, so there is nothing to show. Open the app from its published link while signed in, and allow the SharePoint connection.'
  } else if (readable.length === 0) {
    title = 'SharePoint lists are not set up yet'
    lead = `None of the ${props.status.length} lists can be read. If the site has not been set up, open Setup to create it (structure only — no rows are added). If it has, ask the site owner to give you access to your entity lists.`
  } else {
    title = 'No entity list is shared with you'
    lead = `${readable.length} of ${props.status.length} lists can be read, but none of the entity data lists (FinOps_<code>). You see the entities whose lists you can read — ask the site owner for access to yours.`
  }

  const order = (s: ListStatus) => ([ORG_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ENTITIES_LIST_TITLE].includes(s.title) ? 2 : s.title.startsWith('FinOps_Inputs_') ? 1 : 0)
  const rows = [...props.status].sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title))

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-sub">{lead}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn primary" onClick={props.onRefresh}>
            Refresh
          </button>
          {(disconnected || readable.length === 0) && (
            <button type="button" className="btn" onClick={props.onSetup}>
              Open Setup
            </button>
          )}
        </div>
      </div>

      {disconnected && <Notice kind="bad">{props.connectionError}</Notice>}

      {props.info && (
        <Panel title="Lists read" sub={`Site: ${props.info.detail} · ${readable.length} / ${props.status.length} readable`}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>List</th>
                  <th className="r">Items read</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.title}>
                    <td>{s.title}</td>
                    <td className="r">{s.items ?? '—'}</td>
                    <td>{stateText(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Notice kind="info">
        Usage rows are written only by the daily collector workflow (FinOps Collector) into <code>{dataListTitle('ENT05')}</code>-style entity lists; budgets, P3 plan, PAYGO unit price and name display are typed into the app and saved in each entity&apos;s <code>{inputsListTitle('ENT05')}</code>-style list. The app never shows made-up numbers.
      </Notice>
    </main>
  )
}
