import { useRef, useState } from 'react'
import { demoMode } from '../config/demo.ts'
import { ORG_LIST_TITLE } from '../data/schema.ts'
import { resetSource } from '../data/index.ts'
import type { ClearSampleReport, LoadSampleReport } from '../data/sharepoint/sampleData.ts'
import { getSiteUrl } from '../data/siteConfig.ts'
import { Notice, Panel } from './ui.tsx'

type Action = 'load' | 'clear'

/** 수집기 · 픽스처 코드는 버튼을 누를 때만 불러온다 (운영 사용자의 번들에 넣지 않는다) */
const sampleData = () => import('../data/sharepoint/sampleData.ts')

const CONFIRM: Record<Action, string> = {
  load: `Load sample data into the FinOps_<code> lists and ${ORG_LIST_TITLE} on this site? Existing sample rows are updated, other rows are left as they are.`,
  clear: `Delete the sample rows (sample users, sample policies and every <month>|corp summary row) from every FinOps_<code> list, then rebuild ${ORG_LIST_TITLE} from the rows that are left? <month>|corp rows written by the real collector are deleted too — run the collector again afterwards.`,
}

const errorsOf = (r: { errors: string[] }) => r.errors.join(' · ') || '—'

/** 데모 전용: 예시 데이터 넣기 · 지우기. 주소에 `?demo=1` 이 있을 때만 보인다. */
export function SampleDataPanel(props: { onChanged: () => void }) {
  const [confirm, setConfirm] = useState<Action | null>(null)
  const [busy, setBusy] = useState<Action | null>(null)
  const [progress, setProgress] = useState('')
  const [loaded, setLoaded] = useState<LoadSampleReport | null>(null)
  const [cleared, setCleared] = useState<ClearSampleReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)

  if (!demoMode()) return null

  async function run(action: Action) {
    if (running.current) return
    running.current = true
    setConfirm(null)
    setBusy(action)
    setError(null)
    setLoaded(null)
    setCleared(null)
    setProgress('')
    try {
      const m = await sampleData()
      if (action === 'load') setLoaded(await m.loadSampleData({ onProgress: setProgress }))
      else setCleared(await m.clearSampleData({ onProgress: setProgress }))
      resetSource()
      props.onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      running.current = false
      setBusy(null)
      setProgress('')
    }
  }

  const reports = loaded?.lists ?? cleared?.lists ?? []
  const needsSetup = [...reports.flatMap((r) => r.errors), error ?? ''].some((e) => /run Setup/i.test(e))
  const failed = reports.some((r) => r.failed > 0 || r.errors.length > 0) || (cleared?.region?.failed ?? 0) > 0
  const span = loaded?.window

  return (
    <Panel title="Sample data (demo only)" sub={<>Site: {getSiteUrl()}</>}>
      <Notice kind="warn">
        <b>Demo only</b> — fills the lists with generated sample users and policies for a demo or screen check on a test site. Never use this on a production site.
      </Notice>
      <ul style={{ margin: '10px 0', paddingLeft: 18, display: 'grid', gap: 4 }}>
        <li>
          <b>Load sample data</b> runs the real collector on built-in sample data for the sample entities (set them with <b>Use sample entities</b> in the entity table above, then Run setup) for every day from the 1st of last month to yesterday, merges the rows into the{' '}
          <code>FinOps_&lt;code&gt;</code> lists and updates the organization list <code>{ORG_LIST_TITLE}</code> (entity rows + ALL total). Running it again changes nothing.
        </li>
        <li>
          <b>Clear sample data</b> deletes only sample rows from the <code>FinOps_&lt;code&gt;</code> lists: rows of the sample users, rows of the sample policies and the per-entity summary rows <code>&lt;month&gt;|corp</code>{' '}
          (also the ones the real collector wrote — run it again afterwards). Then <code>{ORG_LIST_TITLE}</code> is emptied and rebuilt from the rows that are left. <code>FinOps_Inputs_*</code> lists are never touched.
        </li>
      </ul>
      <div className="head-actions">
        <button type="button" className="btn primary" onClick={() => setConfirm('load')} disabled={busy !== null}>
          {busy === 'load' ? 'Loading…' : 'Load sample data'}
        </button>
        <button type="button" className="btn" onClick={() => setConfirm('clear')} disabled={busy !== null}>
          {busy === 'clear' ? 'Clearing…' : 'Clear sample data'}
        </button>
      </div>

      {confirm && (
        <Notice kind="warn">
          {CONFIRM[confirm]}{' '}
          <button type="button" className="btn primary" onClick={() => run(confirm)}>
            {confirm === 'load' ? 'Yes, load' : 'Yes, delete'}
          </button>{' '}
          <button type="button" className="btn ghost" onClick={() => setConfirm(null)}>
            Cancel
          </button>
        </Notice>
      )}
      {busy && <p style={{ color: 'var(--muted)', margin: '10px 0 0' }}>Working… do not close this tab. {progress}</p>}
      {error && <Notice kind="bad">{error}</Notice>}
      {needsSetup && <Notice kind="warn">Run Setup first — some lists or columns are missing on this site (Run setup above adds them).</Notice>}

      {(loaded || cleared) && (
        <>
          <p style={{ margin: '10px 0 0' }}>
            {loaded ? 'Sample data loaded' : 'Sample data cleared'}
            {failed ? ' with problems — see below.' : '.'}
            {span && span.days.length > 0 && (
              <span style={{ color: 'var(--muted)' }}>
                {' '}
                Days {span.days[0]} – {span.days[span.days.length - 1]}, months {span.months.join(', ')}.
              </span>
            )}
          </p>
          {loaded && loaded.stepErrors.length > 0 && <Notice kind="warn">{loaded.stepErrors.join(' · ')}</Notice>}
          {cleared?.region && (
            <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
              {cleared.region.list} rebuilt from the remaining rows: {cleared.region.created} written{cleared.region.failed ? `, ${cleared.region.failed} failed (${errorsOf(cleared.region)})` : ''}.
            </p>
          )}
          {cleared?.region?.notes && cleared.region.notes.length > 0 && <Notice kind="warn">{cleared.region.notes.join(' · ')}</Notice>}
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead>
                {loaded ? (
                  <tr>
                    <th>List</th>
                    <th className="r">Created</th>
                    <th className="r">Updated</th>
                    <th className="r">Unchanged</th>
                    <th className="r">Failed</th>
                    <th>Errors</th>
                  </tr>
                ) : (
                  <tr>
                    <th>List</th>
                    <th className="r">Deleted</th>
                    <th className="r">Failed</th>
                    <th>Errors</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {loaded?.lists.map((l) => (
                  <tr key={l.list}>
                    <td>{l.list}</td>
                    <td className="r">{l.created}</td>
                    <td className="r">{l.updated}</td>
                    <td className="r">{l.unchanged}</td>
                    <td className="r">{l.failed}</td>
                    <td style={{ color: l.errors.length ? 'var(--bad)' : 'var(--muted)', fontSize: 13, wordBreak: 'break-word' }}>{errorsOf(l)}</td>
                  </tr>
                ))}
                {cleared?.lists.map((l) => (
                  <tr key={l.list}>
                    <td>{l.list}</td>
                    <td className="r">{l.deleted}</td>
                    <td className="r">{l.failed}</td>
                    <td style={{ color: l.errors.length ? 'var(--bad)' : 'var(--muted)', fontSize: 13, wordBreak: 'break-word' }}>{errorsOf(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  )
}
