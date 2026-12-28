// 검수 · 메일 발송 화면이 함께 쓰는 왼쪽 응시자 목록. 목록 · 필터 · 선택 상태는 AppModel이 가진다.
import { BulkPdfPanel } from "../components/BulkPdfPanel";
import { formatElapsed } from "../data/bulkPdf";
import { GroupSummary } from "../components/GroupSummary";
import { isRoundPerson } from "../domain/roundGroups";
import { rowKeyOf } from "../domain/roundView";
import { ROSTER_PAGE, GRADES } from "./useAppModel";
import type { ScreenProps } from "./contract";

// 검수 화면(variant="review")에서만 쓰는 쉬운 상태 이름. 메일 화면은 기존 이름 그대로
const REVIEW_TAB_LABEL: Record<string, string> = { ALL: "전체", 검수대상: "남은 검수", 검수완료: "끝남", 자동통과: "자동 통과", 미저장: "저장 안 함" };

/** variant를 주지 않으면 예전과 똑같이 그린다(메일 화면). "review"면 내부 식별 번호를 숨기고 상태 이름을 쉬운 말로 */
export function RosterSidebar({ m, variant }: ScreenProps & { variant?: "review" }) {
  const review = variant === "review";
  const { batchId, snaps, busy, saving, bulk, setBulk, bulkStopping, bulkClock, bulkRunning, search, setSearch, trackFilter, setTrackFilter, gradeFilter, setGradeFilter, statusFilter, setStatusFilter, mailTabEntry, sortKey, setSortKey, setPage, preview, group, grouped, groupFailures, candidates, activePeople, activeLabel, fieldTag, viewOf, currentRunId, canReview, listBlock, mailTab, tracks, hasDraft, filtered, statusOf, shown, statusCounts, reviewTargets, bulkPlan, pageCount, safePage, pageItems, selectedKey, moveSelection, chooseRow, requestFocus, handleBulkPdf, stopBulkPdf, askConfirmAll, bulkAll, bulkAllPlan, bulkAllTargets, canBulkAll, handleBulkPdfAll } = m;
  const allRunning = !!bulkAll?.running;
  const allPeople = bulkAllTargets.reduce((sum, item) => sum + item.targets.length, 0);
  const allSkips = bulkAllPlan.filter(item => item.kind === "skip");
  const runningLabel = allRunning && bulk ? group?.members.find(member => member.key === bulk.batchKey)?.label : undefined;
  return (
      <aside className="roster-sidebar no-print"><div className="roster-top"><div className="roster-title-row"><div><h2>{mailTab ? "메일 미리보기 · 응시자 목록" : "응시자 · 검수"}</h2><p>{preview ? "읽기 전용 예시 인물" : grouped ? "선택한 연·차수의 모든 분야를 표시" : "현재 처리 중인 회차의 결과만 표시"}</p></div><span className="count-chip">{filtered.length}명</span></div>
              {grouped && group && !preview && <GroupSummary group={group} snaps={snaps} failures={groupFailures} activeKey={batchId} onSelect={requestFocus} disabled={busy} />}
              {grouped && mailTab && <p className="group-mail-note">메일 미리보기 · 발송 목록은 지금 고른 {activeLabel} 분야 {activePeople.length}명만 대상입니다. 다른 분야는 위 줄에서 분야를 바꾸세요.</p>}
              <input type="search" className="search-input" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} placeholder="성명, 이메일, 소속, 기술분야 검색" />
        <div className="status-tabs" role="tablist">{([["ALL", "전체", filtered.length], ["검수대상", "검수 대상", statusCounts.검수대상], ["검수완료", "검수완료", statusCounts.검수완료], ["자동통과", "자동 통과", statusCounts.자동통과], ["미저장", "미저장", statusCounts.미저장]] as const).map(([k, label, n]) =>
          <button key={k} role="tab" aria-selected={statusFilter === k} className={statusFilter === k ? "on" : ""} onClick={() => { mailTabEntry.current.picked = true; setStatusFilter(k); setPage(0); }}>{review ? REVIEW_TAB_LABEL[k] : label}<b>{n}</b></button>)}</div>
        <div className="filter-row-3"><select value={trackFilter} onChange={e => { setTrackFilter(e.target.value); setPage(0); }}><option value="ALL">기술분야: 전체</option>{tracks.map(t => <option key={t}>{t}</option>)}</select><select value={gradeFilter} onChange={e => { setGradeFilter(e.target.value); setPage(0); }}><option value="ALL">등급: 전체</option>{GRADES.map(g => <option key={g} value={g}>{g} ({candidates.filter(c => viewOf(c).score.grade === g).length})</option>)}</select><select value={sortKey} onChange={e => { setSortKey(e.target.value); setPage(0); }} aria-label="정렬"><option value="name">이름순</option><option value="scoreDesc">점수 높은순</option><option value="scoreAsc">점수 낮은순</option></select></div>
      </div><div className="roster-items compact" tabIndex={0} aria-label="응시자 목록 (↑↓ 이동)" onKeyDown={e => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); moveSelection(e.key === "ArrowDown" ? 1 : -1); } }}>
        {!shown.length && <p className="roster-empty">조건에 맞는 응시자가 없습니다.</p>}
        {pageItems.map(c => <button key={rowKeyOf(c)} className={`roster-row ${selectedKey === rowKeyOf(c) ? "active" : ""}`} onClick={() => { chooseRow(c); }}>
          <span className="rr-main"><strong>{c.name}{grouped && isRoundPerson(c) && <span className="field-tag">{c.ownerLabel}</span>}{hasDraft(c) && <span className="draft-tag" title="저장하지 않은 편집이 있습니다. 초안 저장 또는 확정을 누르세요.">미저장</span>}</strong><em>{!review && <>{c.id} · </>}{c.track} · {c.dept}</em></span>
          <span className="rr-score">{viewOf(c).shown.finalScore}</span><span className={`grade-tag g-${viewOf(c).score.grade}`}>{viewOf(c).score.grade}</span><span className={`review-dot ${["검수완료", "자동통과"].includes(statusOf(c)) ? "ok" : "draft"}`} title={statusOf(c)} />
        </button>)}</div>
      <div className="roster-pager"><button disabled={safePage === 0} onClick={() => setPage(safePage - 1)} aria-label="이전 페이지">‹</button><span>{shown.length ? `${safePage * ROSTER_PAGE + 1}–${Math.min(shown.length, (safePage + 1) * ROSTER_PAGE)} / ${shown.length}명` : "0명"} · {safePage + 1}/{pageCount}쪽</span><button disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)} aria-label="다음 페이지">›</button><span className="pager-prev-next"><button disabled={!shown.length} onClick={() => moveSelection(-1)}>이전 응시자</button><button disabled={!shown.length} onClick={() => moveSelection(1)}>다음 응시자</button></span></div>
      <div className="roster-bottom">
        {allRunning && bulkAll && <section className="bp-all-progress no-print" aria-label="모든 분야 PDF 일괄 생성 진행" role="status">
          <div className="bp-head"><strong>모든 분야 PDF 일괄 생성</strong><span className="bp-time" title="경과 시간">{formatElapsed(Math.max(0, (bulkClock || bulkAll.startedAt) - bulkAll.startedAt))}</span></div>
          <progress className="bp-bar" max={Math.max(bulkAll.peopleTotal, 1)} value={bulkAll.peopleDone} aria-label="모든 분야에서 처리한 인원" />
          <p>분야 {bulkAll.position}/{bulkAll.runnable}{bulkAll.current ? ` · ${bulkAll.current}` : ""} · 사람 {bulkAll.peopleDone}/{bulkAll.peopleTotal}명</p>
          <p className="bp-hint">분야를 하나씩 차례로 만듭니다. 모두 끝나면 알림음과 완료 창이 뜹니다.</p>
        </section>}
        {bulk && (allRunning || (bulk.batchKey === batchId && (bulk.running || bulk.runId === currentRunId || bulk.end === "run-changed"))) && <BulkPdfPanel view={bulk} stopping={bulkStopping}
          title={runningLabel ? `${runningLabel} 분야 PDF 일괄 생성` : undefined}
          elapsedMs={Math.max(0, (bulk.running ? bulkClock || bulk.startedAt : bulk.endedAt ?? bulk.startedAt) - bulk.startedAt)}
          canRetry={canReview} onStop={stopBulkPdf} onRetry={() => void handleBulkPdf(true)} onClose={() => setBulk(null)} />}
        <button className="btn-primary full-width" disabled={!canReview || !activePeople.length} onClick={askConfirmAll}
          title={grouped ? `${activeLabel} 분야 사람만 한꺼번에 확정합니다. 다른 분야는 해당 분야를 고른 뒤 따로 확정하세요.` : undefined}>{saving === "bulk" ? "확정 중…" : reviewTargets.length ? `${fieldTag}검수 대상 ${reviewTargets.length}명 저장 후 확정` : `${fieldTag}검수 대상 없음 · 검수 완료 처리`}</button>
        <button className="btn-secondary bp-start" disabled={!canReview || !bulkPlan.targets.length} onClick={() => void handleBulkPdf()}
          title="검수완료·자동 통과 인원의 PDF를 한 명씩 차례로 만들어 저장합니다. 이미 저장된 PDF는 다시 만들지 않고, 검수 대상은 건너뜁니다.">{bulkRunning ? "PDF 일괄 생성 중…" : `${fieldTag}전체 PDF 일괄 생성 (${bulkPlan.targets.length}명)`}</button>
        {grouped && !preview && !mailTab && bulkAllPlan.length > 1 && <>
          <button className="btn-secondary bp-start-all" disabled={!canBulkAll} onClick={() => void handleBulkPdfAll()}
            title="검수가 끝난 분야를 하나씩 차례로 일괄 생성합니다(동시에 돌리지 않습니다). 모두 끝나면 알림음과 완료 창이 뜹니다.">{allRunning ? "모든 분야 PDF 일괄 생성 중…" : `모든 분야 PDF 일괄 생성 (${bulkAllTargets.length}개 분야 · ${allPeople}명)`}</button>
          {!allRunning && allSkips.length > 0 && <p className="bp-hint bp-all-skips">건너뛸 분야: {allSkips.map(item => `${item.label}(${item.reason})`).join(", ")}</p>}
        </>}
        {!canReview && listBlock && listBlock.kind !== "preview" && <p className="disabled-reason" role="status">{listBlock.text}</p>}</div></aside>
  );
}
