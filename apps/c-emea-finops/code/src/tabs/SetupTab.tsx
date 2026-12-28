import { useState } from 'react'
import { ENTITY_NAME_MAX, configuredEntities, splitList, validateEntities, type EntityConfig } from '../config/countries.ts'
import { resetSource } from '../data/index.ts'
import { ENTITIES_LIST_TITLE, ORG_INPUTS_LIST_TITLE, ORG_LIST_TITLE, dataListTitle, entitiesFromItems, inputsListTitle, listCountFor } from '../data/schema.ts'
import { createConnectorSetupApi } from '../data/sharepoint/spApi.ts'
import { PERMISSION_GUIDE, collection, discoverSites, renameProblems, runSetup, setupLists, type EntityRename, type SetupEvent } from '../data/sharepoint/setup.ts'
import { entitiesFromListTitles } from '../data/sharepoint/sharepointSource.ts'
import { getSiteUrl, normalizeSiteUrl, rememberSiteUrl, siteFromBuild } from '../data/siteConfig.ts'
import { beginSetupRun, endSetupRun, updateSetupRun, useSetupRun, type SetupMode as Mode } from '../hooks/setupRun.ts'
import { Notice, Panel } from '../components/ui.tsx'
import { SampleDataPanel } from '../components/SampleDataPanel.tsx'
import { demoMode } from '../config/demo.ts'

const ICON: Record<SetupEvent['status'], string> = { running: '⏳', ok: '✅', warn: '⚠️', error: '❌', skipped: '—' }

/** 법인 표 편집 행 (입력 칸 그대로의 글자) */
interface EntityRow {
  key: number
  code: string
  name: string
  domains: string
  subscriptions: string
  /** 사이트에 저장된 코드 (사이트에서 읽은 행만). 코드를 바꾸면 Run setup 이 이 코드의 리스트 이름을 바꾼다 (데이터 그대로) */
  saved?: string
}

let nextKey = 1
const rowOf = (e?: EntityConfig, saved = false): EntityRow => ({
  key: nextKey++,
  ...(saved && e ? { saved: e.code } : {}),
  code: e?.code ?? '',
  name: e?.name ?? '',
  domains: (e?.domains ?? []).join('; '),
  subscriptions: (e?.subscriptionIds ?? []).join('; '),
})
const isBlank = (r: EntityRow) => !r.code.trim() && !r.name.trim() && !r.domains.trim() && !r.subscriptions.trim()
const configsOf = (rows: readonly EntityRow[]): EntityConfig[] =>
  rows
    .filter((r) => !isBlank(r))
    .map((r) => ({ code: r.code.trim().toUpperCase(), name: r.name.trim() || undefined, domains: splitList(r.domains), subscriptionIds: splitList(r.subscriptions) }))
/** 사이트에 저장된 코드를 바꾼 행 → 코드 바꾸기 */
const renamesOf = (rows: readonly EntityRow[]): EntityRename[] =>
  rows.filter((r) => !isBlank(r) && r.saved && r.code.trim() && r.code.trim().toUpperCase() !== r.saved).map((r) => ({ from: r.saved as string, to: r.code.trim().toUpperCase() }))

/** 쉼표 · 세미콜론 · 공백으로 나눈 메일 목록 */
const parseEmails = (text: string) =>
  text
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)

/** 앱 소유자(로그인한 사용자)의 SharePoint 연결로 사이트 · 리스트 · 열 · 인덱스를 만든다. 구조만 만들고 행(데이터)은 넣지 않는다. */
export function SetupTab(props: { onChanged: () => void }) {
  const [siteUrl, setSiteUrl] = useState(getSiteUrl)
  const [owners, setOwners] = useState('')
  const [rows, setRows] = useState<EntityRow[]>(() => configuredEntities().map((e) => rowOf(e, true)))
  /** 법인 표를 이 화면에서 바꿨는지 — 바꿨을 때만 Run setup 이 사이트의 법인 표를 이 목록으로 맞춘다 */
  const [edited, setEdited] = useState(false)
  const [entityNote, setEntityNote] = useState<{ kind: 'info' | 'warn' | 'bad'; text: string } | null>(null)
  const [loadingEntities, setLoadingEntities] = useState(false)
  const { busy, events, summary, found, error } = useSetupRun()
  const demo = demoMode()

  const configs = configsOf(rows)
  const renames = renamesOf(rows)
  const problems = [...validateEntities(configs), ...renameProblems(renames, configs)]
  const lists = setupLists(configs.map((e) => e.code))
  const listCount = listCountFor(configs.length)
  const columnCount = lists.reduce((n, l) => n + l.columns.length, 0)
  const locked = busy !== null || loadingEntities
  /** 열기 · 권한 링크는 완전한 SharePoint 사이트 주소일 때만 */
  const siteLink = /^https:\/\/[\w.-]+\.sharepoint\.com\/(sites|teams)\/[^/?#\s]+$/i.test(normalizeSiteUrl(siteUrl)) ? normalizeSiteUrl(siteUrl) : ''

  const changeRows = (next: EntityRow[]) => {
    setRows(next)
    setEdited(true)
    setEntityNote(null)
  }
  const updateRow = (key: number, patch: Partial<EntityRow>) => changeRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  /** 사이트의 법인 표를 읽는다. 법인 표가 없으면(이전 버전 사이트) 사이트의 FinOps_<code> · FinOps_Inputs_<code> 리스트 이름에서 코드를 찾는다 */
  async function loadFromSite() {
    const url = normalizeSiteUrl(siteUrl)
    if (!url) return setEntityNote({ kind: 'warn', text: 'Enter the site URL first.' })
    setLoadingEntities(true)
    setEntityNote(null)
    try {
      const api = await createConnectorSetupApi()
      const table = await api.http(url, {
        method: 'GET',
        uri: `_api/web/lists/getbytitle('${ENTITIES_LIST_TITLE}')/items?$orderby=Id&$top=5000`,
      })
      if (table.ok) {
        const entities = entitiesFromItems(collection(table.data))
        setRows(entities.map((e) => rowOf(e, true)))
        setEdited(false)
        setEntityNote({ kind: 'info', text: `Loaded ${entities.length} entit${entities.length === 1 ? 'y' : 'ies'} from ${ENTITIES_LIST_TITLE}.` })
        return
      }
      const catalog = await api.http(url, { method: 'GET', uri: `_api/web/lists?$select=Title&$filter=startswith(Title,'FinOps_')&$top=5000` })
      if (!catalog.ok) {
        setEntityNote({ kind: 'bad', text: `Could not read the site: ${catalog.message ?? catalog.status}` })
        return
      }
      const entities = entitiesFromListTitles(collection(catalog.data).map((l) => String(l.Title ?? '')))
      if (entities.length === 0) {
        setEntityNote({ kind: 'info', text: `${ENTITIES_LIST_TITLE} does not exist yet and no entity lists were found — add your entities below.` })
        return
      }
      changeRows(entities.map((e) => rowOf(e, true)))
      setEntityNote({
        kind: 'warn',
        text: `${ENTITIES_LIST_TITLE} does not exist yet — found ${entities.length} entities from the existing FinOps_<code> lists. Add their names, email domains and Azure subscriptions, then Run setup to save the table.`,
      })
    } catch (e) {
      setEntityNote({ kind: 'bad', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setLoadingEntities(false)
    }
  }

  async function useSampleEntities() {
    const { FIXTURE_ENTITIES } = await import('../../collector/fixtures.ts')
    changeRows(FIXTURE_ENTITIES.map((e) => rowOf(e)))
  }

  const emit = (e: SetupEvent) =>
    updateSetupRun(({ events: prev }) => {
      const i = prev.findIndex((p) => p.id === e.id)
      if (i < 0) return { events: [...prev, e] }
      const next = prev.slice()
      next[i] = e
      return { events: next }
    })

  async function start(mode: Mode) {
    // 같은 앱 안에서는 한 번에 하나만 (다른 탭에 갔다 와도 실행 중이면 시작하지 않는다)
    if (!beginSetupRun(mode)) return
    updateSetupRun(() => (mode === 'find' ? { error: null } : { error: null, summary: null, events: [] }))
    const url = normalizeSiteUrl(siteUrl)
    try {
      const api = await createConnectorSetupApi()
      if (mode === 'find') {
        const res = await discoverSites(api, new URL(url).origin)
        updateSetupRun(() => ({ found: res.sites, error: res.error ? `Could not list sites: ${res.error}` : null }))
        return
      }
      if (edited && problems.length > 0) {
        updateSetupRun(() => ({ error: `Fix the entity table first: ${problems.join(' · ')}` }))
        return
      }
      const result = await runSetup(api, { siteUrl: url, checkOnly: mode === 'check', extraOwners: parseEmails(owners), entities: edited ? configs : undefined, renames: edited ? renames : undefined }, emit)
      updateSetupRun(() => ({ summary: result }))
      if (mode === 'run' && result.entities.length > 0) {
        setRows(result.entities.map((e) => rowOf(e, true)))
        setEdited(false)
      }
      if (result.ok && mode === 'run') {
        rememberSiteUrl(url)
        resetSource()
        props.onChanged()
      }
    } catch (e) {
      updateSetupRun(() => ({ error: e instanceof Error ? e.message : String(e) }))
    } finally {
      endSetupRun()
    }
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Setup — SharePoint site, entities and lists</h1>
          <p className="page-sub">
            Enter your entities (subsidiaries, business units or countries) below, then <b>Run setup</b>. It creates <b>{listCount} lists</b> on the site (entities × 2 + 3): for each entity{' '}
            <b>FinOps_&lt;code&gt;</b> (collected usage, read-only) and <b>FinOps_Inputs_&lt;code&gt;</b> (budget, pay-as-you-go discount, P3 plan, show user names, entity name, EUR display rate), plus <b>{ORG_LIST_TITLE}</b> (one row per entity and an
            organization total per month, central team only), <b>{ORG_INPUTS_LIST_TITLE}</b> (organization budget and shared P3 plan) and <b>{ENTITIES_LIST_TITLE}</b> (this entity table — the app and the
            collector read it). <b>Structure only — no usage rows are added</b>; the lists stay empty until the collector loads real data. Existing lists and columns are left as they are (only missing ones are added) and
            no list is deleted. It runs with <b>your own</b> SharePoint connection (the account signed in to this app) — you need to be a <b>site owner</b> to create lists; anyone can use <b>Check only</b>. Every step can be
            repeated safely.
          </p>
        </div>
      </div>

      <Notice kind="info">
        First time: click <b>Allow</b> if you are asked to allow data access, then <b>Run setup</b> and keep this tab open until every step is green (several minutes: {listCount} lists, {columnCount} columns).
        Run Setup from one place at a time — not in two browser tabs or windows, and not by two people at once. Two runs at the same time can add the same column twice (for example <code>Month0</code>).
      </Notice>

      <section className="filters">
        <label className="field" style={{ flex: 1, minWidth: 320 }}>
          <span>Site URL</span>
          <input
            className="input"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            placeholder="https://<tenant>.sharepoint.com/sites/<site>"
            spellCheck={false}
            disabled={busy !== null || siteFromBuild()}
          />
          <small style={{ color: 'var(--muted)' }}>
            {siteFromBuild()
              ? 'Set for everyone by the app build setting VITE_FINOPS_SP_SITE.'
              : 'Remembered in this browser after a successful run. To set it for every user, put it in VITE_FINOPS_SP_SITE in the app’s .env file and publish the app again.'}
          </small>
          {siteLink && (
            <small>
              <a href={siteLink} target="_blank" rel="noreferrer">
                Open site ↗
              </a>
              {' · '}
              <a href={`${siteLink}/_layouts/15/user.aspx`} target="_blank" rel="noreferrer" title="Site permissions page: add people to the Owners or Members group, or open a list's settings to give it its own permissions">
                Site permissions ↗
              </a>
            </small>
          )}
        </label>
        <label className="field" style={{ flex: 1, minWidth: 280 }}>
          <span>Additional site owners (emails, comma-separated)</span>
          <input className="input" value={owners} onChange={(e) => setOwners(e.target.value)} placeholder="Optional — e.g. name@company.com" spellCheck={false} disabled={busy !== null} />
          <small style={{ color: 'var(--muted)' }}>Added to the site owners group after the site exists. A failure is reported but does not stop setup.</small>
        </label>
      </section>

      <Panel
        title={`Entities (${configs.length}) → ${listCount} lists`}
        sub={
          <>
            Saved in <code>{ENTITIES_LIST_TITLE}</code> on the site when you <b>Run setup</b>. The collector assigns each user to an entity by email domain (or exact address) and each Azure subscription (P3 / pay-as-you-go cost)
            to its entity. Separate several values with <code>;</code>.
          </>
        }
      >
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 110 }}>Code</th>
                <th style={{ width: 200 }}>Display name</th>
                <th>Email domains (or addresses)</th>
                <th>Azure subscription IDs</th>
                <th style={{ width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>
                    <input
                      className="input mono"
                      aria-label="Code"
                      value={r.code}
                      maxLength={10}
                      placeholder="ENT1"
                      onChange={(e) => updateRow(r.key, { code: e.target.value.toUpperCase() })}
                      disabled={locked}
                      spellCheck={false}
                    />
                    {r.saved && r.code.trim() && r.code.trim().toUpperCase() !== r.saved && (
                      <small style={{ display: 'block', color: 'var(--muted)' }} title={`Run setup renames ${dataListTitle(r.saved)} and ${inputsListTitle(r.saved)}; their rows are kept`}>
                        was {r.saved}
                      </small>
                    )}
                  </td>
                  <td>
                    <input
                      className="input"
                      aria-label="Display name"
                      value={r.name}
                      maxLength={ENTITY_NAME_MAX}
                      placeholder="Entity 1"
                      onChange={(e) => updateRow(r.key, { name: e.target.value })}
                      disabled={locked}
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      aria-label="Email domains"
                      value={r.domains}
                      placeholder="contoso.com; fabrikam.com"
                      onChange={(e) => updateRow(r.key, { domains: e.target.value })}
                      disabled={locked}
                      spellCheck={false}
                    />
                  </td>
                  <td>
                    <input
                      className="input mono"
                      aria-label="Azure subscription IDs"
                      value={r.subscriptions}
                      placeholder="Optional — subscription GUIDs"
                      onChange={(e) => updateRow(r.key, { subscriptions: e.target.value })}
                      disabled={locked}
                      spellCheck={false}
                    />
                  </td>
                  <td>
                    <button type="button" className="btn ghost" title="Remove this entity from the table (its lists and data are kept)" onClick={() => changeRows(rows.filter((x) => x.key !== r.key))} disabled={locked}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ color: 'var(--muted)' }}>
                    No entities yet — click <b>Add entity</b>, or <b>Load from site</b> if the site already has them.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="head-actions" style={{ marginTop: 10 }}>
          <button type="button" className="btn" onClick={() => changeRows([...rows, rowOf()])} disabled={locked}>
            Add entity
          </button>
          <button type="button" className="btn ghost" onClick={loadFromSite} disabled={locked} title={`Read ${ENTITIES_LIST_TITLE} from the site (or find the entities from existing FinOps_<code> lists)`}>
            {loadingEntities ? 'Loading…' : 'Load from site'}
          </button>
          {demo && (
            <button type="button" className="btn ghost" onClick={useSampleEntities} disabled={locked} title="Demo only: fill the table with the sample entities used by Load sample data">
              Use sample entities
            </button>
          )}
          {edited && <small style={{ color: 'var(--muted)', alignSelf: 'center' }}>Changed — Run setup saves this table to the site.</small>}
        </div>
        {entityNote && <Notice kind={entityNote.kind}>{entityNote.text}</Notice>}
        {edited && problems.length > 0 && (
          <Notice kind="warn">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Notice>
        )}
        <p style={{ margin: '10px 0 0', color: 'var(--muted)', fontSize: 13 }}>
          Code: 2–10 capital letters or digits, starting with a letter (used in list names, e.g. <code>FinOps_ENT1</code>; ALL, ALLORG, ENTITIES, INPUTS and a few other list words are reserved). An address with <code>@</code> (e.g.{' '}
          <code>ceo@contoso.com</code>) wins over a domain. Removing an entity here removes it from the table only — its two lists and their data stay on the site. Changing the code of a saved entity renames its two lists to the new code and keeps
          their rows (the list web address keeps the old code).
        </p>
      </Panel>

      <div className="head-actions" style={{ margin: '12px 0' }}>
        <button type="button" className="btn primary" onClick={() => start('run')} disabled={locked || (edited && problems.length > 0)}>
          {busy === 'run' ? 'Running…' : 'Run setup'}
        </button>
        <button type="button" className="btn" onClick={() => start('check')} disabled={locked}>
          {busy === 'check' ? 'Checking…' : 'Check only'}
        </button>
        <button type="button" className="btn ghost" onClick={() => start('find')} disabled={locked} title="List the SharePoint sites your account can see">
          {busy === 'find' ? 'Searching…' : 'Find my sites'}
        </button>
      </div>

      {error && <Notice kind="bad">{error}</Notice>}
      {error && /connection|connector|host|not connected/i.test(error) && (
        <Notice kind="warn">This screen only works when the app is opened from its published link while you are signed in, and the SharePoint connection is allowed.</Notice>
      )}

      {found && (
        <Panel title="Sites you can access" sub={found.length === 0 ? 'No sites were returned — create one in SharePoint and enter its URL above.' : 'Click a site to use it.'}>
          {found.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
              {found.map((s) => (
                <li key={s.url}>
                  <button type="button" className="btn ghost" onClick={() => setSiteUrl(s.url)}>
                    {s.title}
                  </button>{' '}
                  <small style={{ color: 'var(--muted)' }}>{s.url}</small>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {events.length > 0 && (
        <Panel
          title="Progress"
          sub={busy ? 'Working… keep this tab open, and don’t start Setup anywhere else until it finishes.' : summary ? (summary.ok ? 'Finished.' : 'Finished with problems — see below.') : undefined}
        >
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
            {events
              .filter((e) => e.id !== 'permissions')
              .map((e) => (
                <li key={e.id} style={{ display: 'grid', gridTemplateColumns: '26px 1fr', gap: 6, alignItems: 'start' }}>
                  <span aria-hidden>{ICON[e.status]}</span>
                  <div>
                    <b>{e.label}</b>
                    {e.detail && <div style={{ color: e.status === 'error' ? 'var(--bad)' : 'var(--muted)', fontSize: 13, wordBreak: 'break-word' }}>{e.detail}</div>}
                    {e.progress && e.progress.total > 0 && e.status === 'running' && (
                      <div style={{ height: 6, background: '#e6ebf5', borderRadius: 4, marginTop: 4, maxWidth: 420 }}>
                        <div style={{ height: 6, borderRadius: 4, background: 'var(--accent)', width: `${Math.round((e.progress.done / e.progress.total) * 100)}%` }} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </Panel>
      )}

      {summary && (
        <Panel title="Result" sub={summary.siteUrl}>
          {summary.ok ? (
            <Notice kind="info">
              {summary.lists.length} lists are ready ({summary.entities.length} entities × 2 + 3). Next: turn on the daily collector workflow (FinOps Collector) so it loads the data; the Consumption tab shows “No data yet —
              waiting for collection” until rows arrive. This browser remembers the site URL; to make it the default for everyone, put it in VITE_FINOPS_SP_SITE in the app’s .env file and publish the app again. Then grant
              per-entity access (below).
            </Notice>
          ) : (
            <Notice kind="warn">
              <b>Not finished.</b>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {summary.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Notice>
          )}
          {summary.renamed.length > 0 && <Notice kind="info">Renamed from the previous version: {summary.renamed.join(' · ')} (rows are kept).</Notice>}
          {summary.owners.length > 0 && (
            <ul style={{ margin: '12px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
              {summary.owners.map((o) => (
                <li key={o.email}>
                  {o.ok ? '✅' : '⚠️'} Site owner <b>{o.email}</b> — <span style={{ color: 'var(--muted)' }}>{o.detail}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead>
                <tr>
                  <th>List</th>
                  <th>Status</th>
                  <th className="r">Columns</th>
                  <th className="r">Items</th>
                  <th>Key column</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {summary.lists.map((l) => (
                  <tr key={l.title}>
                    <td>{l.title}</td>
                    <td>{l.created ? 'created' : l.exists ? 'existing' : 'missing'}</td>
                    <td className="r">
                      {l.columns}/{l.expectedColumns}
                    </td>
                    <td className="r">{l.items ?? '—'}</td>
                    <td>
                      {l.keyColumn}
                      {l.keyIndexed && l.keyUnique ? ' · indexed · unique' : l.exists ? ' · check index / unique' : ''}
                    </td>
                    <td style={{ color: 'var(--muted)', fontSize: 13 }}>
                      {[
                        ...(l.missingColumns.length ? [`missing: ${l.missingColumns.join(', ')}`] : []),
                        ...(l.duplicateColumns.length ? [`duplicate: ${l.duplicateColumns.join(', ')}`] : []),
                        ...l.warnings,
                      ].join('; ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <SampleDataPanel onChanged={props.onChanged} />

      <Panel title="Access — per-entity permissions" sub="Done by a site owner in SharePoint. The app shows each user only the entities whose lists they can read.">
        <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
          {PERMISSION_GUIDE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      </Panel>
    </main>
  )
}
