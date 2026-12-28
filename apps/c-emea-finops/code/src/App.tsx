import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { COUNTRY_BY_CODE } from './config/countries.ts'
import { resolveViewer } from './config/viewers.ts'
import { getSource, resetSource } from './data/index.ts'
import { dismissSaveError, loadBillingFx, loadInputs, loadRegionInputs, useEurPerUsd, useInputsState } from './data/inputsStore.ts'
import { dataListTitle } from './data/schema.ts'
import { getSiteUrl } from './data/siteConfig.ts'
import { getUsageRows, resetCache } from './domain/services.ts'
import { formatUpdatedAt, latestDataUpdate, type DataUpdate } from './domain/lastUpdated.ts'
import { resolveCurrency, setBlankNumbers, setDisplayCurrency } from './domain/format.ts'
import { useCurrencyChoice } from './hooks/currency.ts'
import { useSetupRun } from './hooks/setupRun.ts'
import { useAsync } from './hooks/useAsync.ts'
import { InputsPromptContext, RefreshContext, ViewerContext } from './hooks/viewerContext.ts'
import { ApiMapPanel } from './components/ApiMapPanel.tsx'
import { DataStatusPage, NoDataBanner } from './components/DataStatus.tsx'
import { MissingInputsBanner, MissingInputsDialog } from './components/InputsPrompt.tsx'
import { IconBudget, IconChargeback, IconConsumption, IconLogo, IconSetup } from './components/icons.tsx'
import { LoadingState, Notice } from './components/ui.tsx'
import { BudgetsTab } from './tabs/BudgetsTab.tsx'
import { ChargebackTab } from './tabs/ChargebackTab.tsx'
import { ConsumptionTab } from './tabs/ConsumptionTab.tsx'
import { SetupTab } from './tabs/SetupTab.tsx'

type TabKey = 'consumption' | 'budgets' | 'chargeback' | 'setup'

/** Chargeback 탭은 고객 요청으로 숨겼다 (코드 · 데이터 모델은 그대로). true 로 바꾸면 탭 · 화면 · 데이터 원천 패널이 다시 나온다 */
const SHOW_CHARGEBACK = false

/**
 * 헤더의 "SharePoint · <사이트 이름>" 칩은 고객 요청으로 숨겼다 (연결된 사이트 이름만 보여 주는 칩). true 로 바꾸면 다시 나온다.
 * 연결에 실패했을 때의 "SharePoint not connected" 칩과 전체 화면 오류 안내는 그대로이고, 사이트 주소는 Data sources 패널에서 볼 수 있다.
 */
const SHOW_SOURCE_CHIP = false

const ALL_TABS: { key: TabKey; label: string; icon: ReactNode }[] = [
  { key: 'consumption', label: 'Consumption', icon: <IconConsumption /> },
  { key: 'budgets', label: 'Budget Planning', icon: <IconBudget /> },
  { key: 'chargeback', label: 'Chargeback', icon: <IconChargeback /> },
  { key: 'setup', label: 'Setup', icon: <IconSetup /> },
]

/** 주소(#/탭)로 열 수 있는 탭. 숨긴 Chargeback 의 주소는 기본 탭(Consumption)으로 간다 */
const ROUTABLE_TABS = ALL_TABS.filter((t) => SHOW_CHARGEBACK || t.key !== 'chargeback')

/** 탭 줄에 보이는 탭 — Setup 은 모든 사용자에게 보인다 (읽기 전용 점검은 누구나, 리스트 · 법인 표 바꾸기는 사이트 소유자 권한이 필요하다) */
const TABS = ROUTABLE_TABS

/** 사이트가 아직 정해지지 않았으면 Setup 부터 연다 */
function tabFromHash(): TabKey {
  const h = window.location.hash.replace(/^#\/?/, '')
  return ROUTABLE_TABS.find((t) => t.key === h)?.key ?? (getSiteUrl() ? 'consumption' : 'setup')
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .map((p) => p[0])
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  )
}

function siteName(url: string): string {
  return url.replace(/\/+$/, '').split('/').pop() ?? url
}

/** 머리글 오른쪽 "마지막 갱신" 문구 — 값이 없을 때도 이유를 말한다 ("—" 만 두지 않는다). prefix 는 좁은 화면에서 접는다 */
function lastUpdated(
  boot: { state: 'missing' | 'empty' | 'ready'; updated?: DataUpdate } | undefined,
  refreshing: boolean,
): { prefix?: string; text: string; title: string } | undefined {
  if (!boot || boot.state === 'missing') return undefined
  if (refreshing) return { text: 'Refreshing…', title: 'Reloading the lists from SharePoint' }
  if (boot.state === 'empty') return { text: 'No data collected yet', title: 'The data lists you can read have no rows yet — the collector has not loaded any data.' }
  if (!boot.updated) return { text: 'Last update time not available', title: 'SharePoint did not report when the data lists last changed.' }
  const utc = `${boot.updated.at.slice(0, 16).replace('T', ' ')} UTC`
  return { prefix: 'Last updated ', text: formatUpdatedAt(boot.updated.at), title: `Most recent change to the data lists you can read (${boot.updated.title}): ${utc}` }
}

/** 호스트 밖에서 열면 커넥터가 응답하지 않으므로, 무한 대기 대신 "연결 안 됨" 으로 보여 준다. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export default function App() {
  const [tab, setTab] = useState<TabKey>(tabFromHash)
  const [mapOpen, setMapOpen] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const openPrompt = useCallback(() => setPromptOpen(true), [])
  const closePrompt = useCallback(() => setPromptOpen(false), [])
  const [refreshKey, setRefreshKey] = useState(0)
  const inputsState = useInputsState()
  const currencyChoice = useCurrencyChoice()
  const eurPerUsd = useEurPerUsd()
  const setupBusy = useSetupRun().busy !== null

  // 부팅: SharePoint 연결 → 법인 표(FinOps_Entities) → 리스트 N × 2 + 3 개의 항목 수 · 권한 → 로그인 사용자 → 볼 수 있는 법인(읽을 수 있는 법인 리스트) → 그 법인들의 입력값 (+ 본사: 조직 입력값)
  const boot = useAsync(async () => {
    if (!getSiteUrl()) throw new Error('No SharePoint site is set yet. Open the Setup tab, enter the site URL and run Setup.')
    const source = await getSource()
    const noResponse = 'SharePoint did not respond (the connection is not set up, or the app was not opened from its published link).'
    if (source.readEntities) await withTimeout(source.readEntities(), 25_000, noResponse)
    const status = await withTimeout(source.readStatus(), 25_000, noResponse)
    const [identity, organization] = await Promise.all([source.getIdentity(), source.readOrganization()])
    const viewer = resolveViewer(identity, status)
    // 읽을 수 있는 법인 리스트가 하나도 없으면: 아직 Setup 전이거나, 이 사용자에게 권한이 없다 (SharePoint 는 둘 다 404 로 돌려줄 수 있다)
    if (viewer.countries.length === 0) return { info: source.info, status, state: 'missing' as const, viewer: null, organization, updated: undefined }
    await loadInputs(viewer.countries)
    // 본사만 FinOps_Inputs_AllOrg 를 읽는다. 403 이어도 앱은 계속 (regionError)
    if (viewer.isAll) await loadRegionInputs()
    // Azure 청구 환율 (법인 요약 행). 읽은 행은 탭이 다시 쓴다 (캐시). 실패해도 본사 입력 환율로 계속
    await loadBillingFx(viewer.countries, getUsageRows)
    // 탭이 보여 주는 숫자(사용량 · 비용 · P3)는 모두 법인 리스트의 행에서 온다.
    const byTitle = new Map(status.map((s) => [s.title, s]))
    const dataItems = viewer.countries.reduce((n, c) => n + (byTitle.get(dataListTitle(c))?.items ?? 0), 0)
    const state = dataItems > 0 ? ('ready' as const) : ('empty' as const)
    return { info: source.info, status, state, viewer, organization, updated: latestDataUpdate(status, viewer.countries, viewer.regionReadable) }
  }, `boot-${refreshKey}`)
  const info = boot.data?.info ?? null
  const viewer = boot.data?.viewer ?? null
  const state = boot.data?.state
  const organization = boot.data?.organization
  const updatedInfo = lastUpdated(boot.data, boot.loading)
  // 리스트가 비어 있으면 모든 계산 숫자를 "—" 로 (0 이 측정값처럼 읽히지 않게). 입력 칸은 영향 없음.
  setBlankNumbers(state === 'empty')
  // 화면 통화: 고른 통화 + 환율 (Azure 청구 환율, 없으면 본사 입력). EUR 를 골랐어도 환율이 없으면 USD 로 보여 준다 (선택기가 환율 입력 · 요청을 안내)
  setDisplayCurrency(resolveCurrency(currencyChoice, eurPerUsd))

  useEffect(() => {
    const onHash = () => setTab(tabFromHash())
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onHash)
    }
  }, [])

  useEffect(() => {
    if (!mapOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMapOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mapOpen])

  const go = (key: TabKey) => {
    window.history.pushState(null, '', `#/${key}`)
    setTab(key)
  }

  // 단축키 Alt+Shift+S 로도 Setup 을 연다 (운영 호스트는 주소의 #/setup 을 앱 안으로 넘겨 주지 않는다).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyS') {
        e.preventDefault()
        window.history.pushState(null, '', '#/setup')
        setTab('setup')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const refresh = () => {
    resetSource()
    resetCache()
    setRefreshKey((k) => k + 1)
  }

  // Setup 이 법인 표를 바꾸면(코드 변경 · 법인 삭제) 지금 화면의 법인 목록이 낡는다 — 탭을 내리고 한 번 다시 불러온다
  const entitiesStale = !!viewer && viewer.countries.some((c) => !COUNTRY_BY_CODE[c])
  const staleRefreshed = useRef(-1)
  useEffect(() => {
    if (!entitiesStale || setupBusy || boot.loading || staleRefreshed.current === refreshKey) return
    staleRefreshed.current = refreshKey
    refresh()
  })

  return (
    <>
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <IconLogo />
          </div>
          <div>
            <div className="brand-title">Consumption Central</div>
            {organization && <div className="brand-sub">{organization}</div>}
          </div>
        </div>
        <nav className="nav" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.key} type="button" className={`nav-item ${tab === t.key ? 'active' : ''}`} onClick={() => go(t.key)} aria-current={tab === t.key ? 'page' : undefined}>
              {t.icon}
              {t.label}
              {t.key === 'setup' && setupBusy && <span className="nav-dot" title="Setup is running" aria-label="Setup is running" />}
            </button>
          ))}
        </nav>
        <div className="header-right">
          {info ? (
            SHOW_SOURCE_CHIP && (
              <span className="mode-pill" title={`Data source: ${info.label}\n${info.detail}`}>
                SharePoint · {siteName(info.detail)}
              </span>
            )
          ) : (
            boot.error && <span className="mode-pill warn">SharePoint not connected</span>
          )}
          {updatedInfo && (
            <span className="updated-at" title={updatedInfo.title}>
              {updatedInfo.prefix && <span className="updated-prefix">{updatedInfo.prefix}</span>}
              {updatedInfo.text}
            </span>
          )}
          <button type="button" className="header-btn" onClick={refresh} title="Reload the lists from SharePoint">
            Refresh
          </button>
          {viewer && (
            <div className="viewer-chip" title={`${viewer.name}\n${viewer.role}`}>
              <div className="avatar">{initials(viewer.name)}</div>
              <div className="viewer-text">
                {viewer.name}
                <small>{viewer.role}</small>
              </div>
            </div>
          )}
        </div>
      </header>

      {tab === 'setup' && <SetupTab onChanged={refresh} />}

      {tab !== 'setup' && boot.error && (
        <DataStatusPage info={null} status={[]} connectionError={`Could not connect: ${boot.error}`} onRefresh={refresh} onSetup={() => go('setup')} />
      )}
      {tab !== 'setup' && (!boot.data || entitiesStale) && !boot.error && (
        <main className="page">
          <LoadingState text="Connecting to SharePoint lists…" />
        </main>
      )}
      {tab !== 'setup' && boot.data && state === 'missing' && <DataStatusPage info={boot.data.info} status={boot.data.status} onRefresh={refresh} onSetup={() => go('setup')} />}

      {viewer && info && !entitiesStale && (state === 'ready' || state === 'empty') && (
        <ViewerContext.Provider value={viewer}>
          <RefreshContext.Provider value={refreshKey}>
            <InputsPromptContext.Provider value={openPrompt}>
              <div hidden={tab === 'setup'}>
                {state === 'empty' && (
                  <div className="page" style={{ paddingBottom: 0 }}>
                    <NoDataBanner status={boot.data?.status ?? []} countries={viewer.countries} onRefresh={refresh} />
                  </div>
                )}
                <MissingInputsBanner onOpen={openPrompt} />
                {inputsState.saveError && (
                  <div className="page" style={{ paddingBottom: 0 }}>
                    <Notice kind="bad">
                      Could not save to the Inputs list (FinOps_Inputs_&lt;code&gt; or FinOps_Inputs_AllOrg): {inputsState.saveError}{' '}
                      <button className="btn ghost" type="button" onClick={dismissSaveError}>
                        Dismiss
                      </button>
                    </Notice>
                  </div>
                )}
              </div>
              <div hidden={tab !== 'consumption'}>
                <ConsumptionTab onOpenMap={() => setMapOpen(true)} />
              </div>
              <div hidden={tab !== 'budgets'}>
                <BudgetsTab onOpenMap={() => setMapOpen(true)} />
              </div>
              {SHOW_CHARGEBACK && (
                <div hidden={tab !== 'chargeback'}>
                  <ChargebackTab onOpenMap={() => setMapOpen(true)} />
                </div>
              )}
              {mapOpen && tab !== 'setup' && <ApiMapPanel tab={tab} isHq={viewer.isAll} source={info} onClose={() => setMapOpen(false)} />}
              {promptOpen && tab !== 'setup' && <MissingInputsDialog onClose={closePrompt} />}
            </InputsPromptContext.Provider>
          </RefreshContext.Provider>
        </ViewerContext.Provider>
      )}
    </>
  )
}
