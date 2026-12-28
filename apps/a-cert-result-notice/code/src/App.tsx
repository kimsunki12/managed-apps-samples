// 앱의 틀: 위쪽 띠(테스트 모드 · 회사 · 회차 · 탭), 알림, 확인 창, 그리고 탭마다 화면 하나를 연결한다.
// 상태와 동작은 screens/useAppModel.tsx, 화면 내용은 screens/*Screen.tsx에 있다. 계약은 screens/contract.ts.
import { REVIEW_LIMIT } from "./data/reviewPolicy";
import { roundOptionLabel } from "./domain/roundGroups";
import { defaultMemberKey, duplicateNotice } from "./domain/roundView";
import { explainReadFailure } from "./domain/readFailure";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { BulkPdfDoneDialog } from "./components/BulkPdfDoneDialog";
import contosoSymbol from "./assets/brand/Contoso_Symbol.png?inline";
import { TestModeBanner } from "./components/TestModeBanner";
import { ThrottleBanner } from "./components/ThrottleBanner";
import { useJudgingSettings } from "./data/useJudgingSettings";
import { useAppModel } from "./screens/useAppModel";
import { NO_ROUND_MESSAGE, showEmptyRounds } from "./domain/uploadSteps";
import { WORK_TABS, ADMIN_TAB } from "./screens/contract";
import { Badge } from "./components/fluent";
import { UploadScreen } from "./screens/UploadScreen";
import { StatusScreen } from "./screens/StatusScreen";
import { ReviewScreen } from "./screens/ReviewScreen";
import { MailScreen } from "./screens/MailScreen";
import { DashboardScreen } from "./screens/DashboardScreen";
import { AdminScreen } from "./screens/AdminScreen";


export default function App() {
  const m = useAppModel();
  // Case 판정 예외(직무변경) 설정을 읽어 두고, 읽은 뒤 검수 · 결과지 화면이 다시 그려지게 한다
  useJudgingSettings();
  const { batchId, batches, nav, setNav, error, readError, catalogError, catalogLoaded, notice, busy, deleting, pdfProgress, bulk, setRefreshTick, drafts, focusAsk, setFocusAsk, ask, setAsk, noRound, groups, activeRoundKey, group, grouped, merged, mergeError, groupFailures, activeLabel, previousWarnings, staleVibeCount, run, held, confirmFocus, openBatch, showProgressOf, pinnedProgressPanel, processingAlert, navBadges, bulkAll, bulkDone, setBulkDone } = m;
  // 회차가 없으면(샘플 회차는 고를 수 없다) 처리 현황 · 검수 · 메일 · 통계 자리에 안내 한 줄만 보인다. 자료 올리기 · 관리는 그대로 쓴다
  const emptyRounds = noRound && nav !== "upload" && nav !== "admin";
  return <div className="app-shell">
    <TestModeBanner />
    <header className="top-bar no-print">
      <div className="brand-group"><div className="contoso-mark" aria-hidden="true"><img src={contosoSymbol} alt="" /></div>
        <div><div className="brand-sub">Contoso · 인재육성팀</div><div className="brand-title">기술인증제 운영</div></div></div>
      {nav === "upload" ? <div className="batch-switcher upload-round-note" role="note">회차 · 분야는 올린 파일 이름으로 자동으로 정해집니다</div>
        : nav === "dashboard" ? <div className="batch-switcher" role="note"><span className="upload-round-note">결과 대시보드는 연도 단위입니다 · 아래 「기준 회차」에서 연도를 고르세요</span>
          <button className="btn-ghost-sm" disabled={busy} onClick={() => setRefreshTick(t => t + 1)}>새로고침</button></div>
        : <div className="batch-switcher"><label htmlFor="batch-select" className="batch-label">회차</label>
        <select id="batch-select" className="batch-select" value={noRound ? "" : activeRoundKey ?? batchId} disabled={busy || deleting || !groups.length} onChange={e => {
          const value = e.target.value;
          const picked = groups.find(g => g.roundKey === value);
          openBatch(picked ? defaultMemberKey(picked) : value);
        }}>
          {noRound && <option value="" disabled>{groups.length ? "회차를 고르세요" : catalogLoaded ? "회차 없음" : "불러오는 중…"}</option>}
          {groups.map(g => <option key={g.roundKey} value={g.roundKey}>{roundOptionLabel(g)}</option>)}
        </select>
        <button className="btn-ghost-sm" disabled={busy} onClick={() => setRefreshTick(t => t + 1)}>새로고침</button>
      </div>}
    </header>
    <nav className="main-nav no-print" aria-label="주요 메뉴">
      {WORK_TABS.map(({ key, label }, index) =>
        <button key={key} className={`nav-item ${nav === key ? "on" : ""}`} aria-current={nav === key ? "page" : undefined} onClick={() => setNav(key)}><span className="step-num">{index + 1}</span>{label}
          {!!navBadges[key] && <Badge tone="brand" label={`남은 일 ${navBadges[key]}건`}>{navBadges[key]}</Badge>}</button>)}
      <button key={ADMIN_TAB.key} className={`nav-item nav-admin ${nav === ADMIN_TAB.key ? "on" : ""}`} aria-current={nav === ADMIN_TAB.key ? "page" : undefined} onClick={() => setNav(ADMIN_TAB.key)}><span aria-hidden="true">⚙</span> {ADMIN_TAB.label}</button>
    </nav>
    <section className="runtime-notice no-print" aria-live="polite">
      <ThrottleBanner onRefresh={() => { setRefreshTick(t => t + 1); m.reloadInbox(); }} />
      {catalogError && <p role="alert" className="runtime-error">SharePoint 회차 조회 실패: {catalogError} · 실제 데이터를 불러오지 못했습니다. 샘플로 대체하거나 조회 성공으로 처리하지 않습니다.</p>}
      {error && <p role="alert" className="runtime-error">{error} · 작업이 끝나지 않았습니다. 이전에 읽은 결과는 아래에 그대로 둡니다.</p>}
      {readError && <p role="alert" className="runtime-error">실제 데이터 조회 실패: {readError} · 이전 조회 결과를 유지하며 쓰기는 차단됩니다. 샘플로 대체하지 않습니다.</p>}
      {previousWarnings.map(message => <p key={message} role="alert" className="runtime-error">{message} · 이 회차의 결과지에 직전년도 점수·등급이 빠질 수 있어 결과지 PDF 만들기를 막았습니다. 원인을 고치면 다음 조회에서 다시 읽습니다.</p>)}
      {staleVibeCount > 0 && <p role="alert" className="runtime-error"><b>바이브코딩 미반영 이전 처리 결과 {staleVibeCount}명</b> · 2026년은 바이브코딩을 반영하지 않는데(결정기록 J73) 이 회차에 바이브 가중 점수로 저장된 옛 처리 결과가 있습니다. 화면 점수 · 결과지 · 메일 미리보기는 본진단 100%로 다시 계산해 보이며, 회차를 지금 빌드로 다시 처리하기 전에는 결과지 PDF 만들기와 발송 목록 쓰기를 막았습니다 (J83).</p>}
      {grouped && group?.members.filter(m => groupFailures[m.key] && m.key !== batchId).map(m => <p key={m.key} role="alert" className="runtime-error"><span title={explainReadFailure(groupFailures[m.key]).technical}>{m.label} 분야: {explainReadFailure(groupFailures[m.key]).text}</span> 이전에 읽은 값이 있으면 그대로 보이고, 없으면 그 분야 사람은 목록에서 빠져 있습니다. 지금 분야의 검수·저장에는 영향이 없습니다.</p>)}
      {mergeError && <p role="alert" className="runtime-error">분야별 결과를 한 목록으로 합치지 못했습니다: {mergeError} · 저장·확정·PDF를 막았습니다.</p>}
      {grouped && merged && duplicateNotice(merged.duplicates) && <p role="alert" className="runtime-error">{duplicateNotice(merged.duplicates)}</p>}
      {held && <p role="alert" className="runtime-error"><b>검수 건수 초과로 처리를 보류했습니다.</b> {run?.error.replace("[REVIEW_LIMIT_EXCEEDED]", "").trim()} · 검수 대상이 {REVIEW_LIMIT}건을 넘으면 데이터·원본 오류 여부를 먼저 확인한 뒤 다시 업로드하세요. 처리 실패와는 구분되는 보류입니다.</p>}
      {notice && <p role="status">{notice}</p>}
      {!!Object.keys(drafts).length && <p>저장하지 않은 편집 {Object.keys(drafts).length}명 · 편집은 자동 저장되지 않으며 회차 · 분야 전환 시 폐기됩니다.</p>}
      {pdfProgress && <p role="status">{pdfProgress} · 고해상도 이미지 기반 PDF는 글자 검색·선택을 지원하지 않습니다.</p>}
      {bulkAll?.running && <p role="status">모든 분야 PDF 일괄 생성 중 · 분야 {bulkAll.position}/{bulkAll.runnable}{bulkAll.current ? ` (${bulkAll.current})` : ""} · {bulkAll.peopleDone}/{bulkAll.peopleTotal}명 · 끝날 때까지 이 화면과 탭을 닫지 마세요.</p>}
      {bulk?.running && !bulkAll?.running && <p role="status">PDF 일괄 생성 중 · {bulk.done}/{bulk.total}명{bulk.current ? ` · ${bulk.current.name}` : ""} · 끝날 때까지 이 화면과 탭을 닫지 마세요.</p>}
    </section>
    {processingAlert && <button type="button" className="processing-alert no-print" onClick={() => showProgressOf(processingAlert.target)}>
      <span className="spinner" aria-hidden="true" />{processingAlert.text}<span className="processing-alert-go">진행 보기 →</span></button>}
    {nav !== "upload" && nav !== "status" && pinnedProgressPanel}
    {focusAsk && <ConfirmDialog title="저장하지 않은 편집이 있습니다" cancelLabel="계속 편집" confirmLabel="폐기하고 이동" danger onCancel={() => setFocusAsk(null)} onConfirm={confirmFocus}>
      <p>{focusAsk.batch
        ? `지금 회차에 저장하지 않은 편집 ${Object.keys(drafts).length}명이 있습니다. 다른 회차로 넘어가면 이 편집은 사라집니다.`
        : `지금 분야(${activeLabel})에 저장하지 않은 편집 ${Object.keys(drafts).length}명이 있습니다. 다른 분야로 넘어가면 이 편집은 사라집니다.`}</p>
    </ConfirmDialog>}
    {bulkDone && <BulkPdfDoneDialog done={bulkDone} onClose={() => setBulkDone(null)} />}
    {ask && <ConfirmDialog title={ask.title} confirmLabel={ask.confirmLabel} onCancel={() => setAsk(null)} onConfirm={() => { const go = ask.run; setAsk(null); go(); }}>{ask.body}</ConfirmDialog>}
    {nav === "upload" && <UploadScreen m={m} />}
    {emptyRounds && <main className="page-wrap no-print"><p className="empty-rounds" role="status">{
      catalogError ? "회차 목록을 읽지 못했습니다. 위의 오류를 확인한 뒤 「새로고침」을 누르세요."
        : catalogLoaded && showEmptyRounds(batches.length, catalogError) ? NO_ROUND_MESSAGE : "회차 목록을 불러오는 중입니다."}</p></main>}
    {!emptyRounds && <>
    {nav === "status" && <StatusScreen m={m} />}
    {nav === "review" && <ReviewScreen m={m} />}
    {nav === "mail" && <MailScreen m={m} />}
    {nav === "dashboard" && <DashboardScreen m={m} />}
    </>}
    {nav === "admin" && <AdminScreen m={m} />}
  </div>;
}
