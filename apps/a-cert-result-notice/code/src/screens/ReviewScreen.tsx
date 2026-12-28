// ③ 검수. 왼쪽 응시자 목록(RosterSidebar)과 오른쪽 진행 막대 · 결과지 · 검수 사유 · 확정 단추.
// 확정 · 초안 저장 · 재개 · PDF는 AppModel 함수를 그대로 부르고, 이 화면은 배치 · 말 · 「다음 사람으로 넘기기」만 맡는다.
import { useEffect, useRef, useState } from "react";
import { SITE } from "../data/sharepoint";
import { REVIEW_CRITERIA, REVIEW_LIMIT, scoreAdvisories } from "../data/reviewPolicy";
import { ResultReport } from "../components/ResultReport";
import { ExternalLink } from "../components/ExternalLink";
import { Badge, Card, MessageBar, Toast } from "../components/fluent";
import { buildReportModel } from "../domain/reportModel";
import { judgmentSummary } from "../domain/caseJudging";
import { reportInputFromCandidate } from "../domain/fromCandidate";
import { vibeEnabledInYear } from "../domain/vibeFields";
import { emptyStageMessage } from "../domain/mailFilterDefault";
import { ownerKeyOf, rowKeyOf } from "../domain/roundView";
import type { CandidateRecord } from "../data/store";
import type { ScreenProps } from "./contract";
import { RosterSidebar } from "./RosterSidebar";
import { ROSTER_PAGE } from "./useAppModel";
import { isRemaining, nextReviewTarget, reviewProgress, reviewTallyOf, statusBadge } from "./review/reviewFlow";
import { ROUND_CONFIRM_TODO, isRoundConfirmed, tallyText } from "../domain/reviewTally";
import "./review/review.css";

type PendingConfirm = { key: string; name: string; next: { row: CandidateRecord; page: number } | null; started: boolean };
type ConfirmToast = { key: string; name: string; last: boolean };

export function ReviewScreen({ m }: ScreenProps) {
  const { batchId, setNav, notice, saveResult, busy, saving, loading, pdfProgress, pdfElapsed, editing, setEditing, drafts, preview, activeBatch, candidates, activeLabel, statusOf, shown, selected, selectedKey, ownedActive, canReviewRow, savePausedByLoading, saveHintShown, rowBlockShown, selectedPlain, selectedBatch, selectedLabel, reasonsOfSelected, reopenedManually, visiblePdf, canEdit, editCandidate, askDiscard, persistReview, handlePdf, askResume, activePeople, chooseRow, canReview, currentRunId, bulkPlan, bulkRunning, handleBulkPdf, askConfirmAll } = m;
  const progress = reviewProgress(activePeople, statusOf);
  const sameField = (c: CandidateRecord) => { const owner = ownerKeyOf(c); return owner === null || owner === batchId; };
  const nextTarget = selected ? nextReviewTarget(shown, selectedKey, rowKeyOf, c => isRemaining(statusOf(c)), sameField) : null;
  const goTo = (next: { row: CandidateRecord; index: number }) => chooseRow(next.row, Math.floor(next.index / ROSTER_PAGE));

  // 「확정하고 다음 사람」: 확정(persistReview)이 성공으로 끝난 것을 본 뒤에만 토스트를 띄우고 다음 사람으로 넘긴다
  const pending = useRef<PendingConfirm | null>(null);
  const [toast, setToast] = useState<ConfirmToast | null>(null);
  function confirmAndNext() {
    if (!selected) return;
    pending.current = { key: selectedKey, name: selected.name, next: nextTarget && { row: nextTarget.row, page: Math.floor(nextTarget.index / ROSTER_PAGE) }, started: false };
    void persistReview([selected], true);
  }
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    if (saving === "confirm") { p.started = true; return; }
    if (saving || !p.started) return;
    pending.current = null;
    if (!saveResult?.ok) return;
    setToast({ key: p.key, name: p.name, last: !p.next });
    if (p.next) chooseRow(p.next.row, p.next.page);
  }, [saving, saveResult]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 15000);
    return () => clearTimeout(timer);
  }, [toast]);
  // 되돌리기 = 기존 「검수 재개」(확인 창을 거친다). 새 동작을 만들지 않는다
  const undoRow = toast ? candidates.find(c => rowKeyOf(c) === toast.key) : undefined;
  function undo() {
    if (!undoRow) return;
    setToast(null);
    askResume(undoRow);
  }

  const field = activeLabel ? `${activeLabel} 분야` : "이 회차";
  const tally = reviewTallyOf(activePeople, statusOf);
  const roundConfirmed = isRoundConfirmed(activeBatch?.status);
  const progressCard = activePeople.length > 0 && <Card className="rv-progress no-print">
    <div className="rv-progress-text"><b>{field} 검수</b><p>{tallyText(tally)}{roundConfirmed ? " · 회차 확정됨" : ""}</p></div>
    <div className="rv-bar" role="progressbar" aria-label={`${field} 검수 진행 (자동 통과 포함)`} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}><i style={{ width: `${progress.percent}%` }} /></div>
    {progress.remaining === 0 && !preview && !roundConfirmed && <MessageBar intent="warning" title="회차 확정 전입니다."
      action={<button className="btn-primary" disabled={!canReview} onClick={askConfirmAll}>검수 완료 처리</button>}>
      {ROUND_CONFIRM_TODO}</MessageBar>}
    {progress.remaining === 0 && !preview && roundConfirmed && <MessageBar intent="success" title={`${field} 회차를 확정했습니다.`}
      action={<><button className="btn-secondary" disabled={!canReview || !bulkPlan.targets.length || bulkRunning} onClick={() => void handleBulkPdf()}>{bulkRunning ? "PDF 만드는 중…" : `PDF 한꺼번에 만들기 (${bulkPlan.targets.length}명)`}</button>
        <button className="btn-primary" onClick={() => setNav("mail")}>메일 발송으로 →</button></>}>
      다음 순서: 결과지 PDF를 한꺼번에 만든 뒤 메일 발송으로 가세요.</MessageBar>}
  </Card>;

  const badge = selected ? statusBadge(statusOf(selected)) : null;
  const done = selected?.aiStatus === "검수완료";
  const reviewActions = selected && <>
    <button className="btn-secondary" disabled={!canEdit} onClick={() => setEditing(v => !v)}>{editing ? "편집 닫기" : preview ? "✎ 문장 고치기 (미리보기 · 저장 안 됨)" : "✎ 문장 고치기"}</button>
    <button className="btn-secondary" disabled={!canReviewRow || !drafts[selectedKey]} onClick={() => void persistReview([drafts[selectedKey] ?? selected], false)}>{saving === "save" ? "저장 중…" : "초안 저장"}</button>
    {!preview && drafts[selectedKey] && <button className="btn-secondary" disabled={busy} onClick={() => askDiscard(selected)}>편집 버리기</button>}
  </>;
  const mainAction = selected && <>
    <button className={done ? "btn-secondary" : "btn-primary rv-main"} disabled={!canReviewRow} onClick={() => selected.aiStatus === "검수완료" ? askResume(selected) : confirmAndNext()}>{saving === "confirm" ? "확정 중…" : saving === "reopen" ? "재개 중…" : done ? "검수 재개" : nextTarget ? "확정하고 다음 사람 →" : "확정하기"}</button>
    {done && nextTarget && <button className="btn-primary rv-main" onClick={() => goTo(nextTarget)}>다음 검수 대상 →</button>}
  </>;

  return <div className="workspace-split">
    <RosterSidebar m={m} variant="review" />
    <main className="stage-area">{progressCard}{selected && selectedPlain && activeBatch ? <>
      <div className="stage-toolbar no-print rv-toolbar">
        <div className="stage-context"><span className="batch-pill">{selectedBatch?.year ?? activeBatch.year}년 {selectedBatch?.round ?? activeBatch.round}차{selectedLabel ? ` · ${selectedLabel}` : ""} {preview ? "샘플" : ""}</span><strong>{selected.name} · {selected.track}</strong>{badge && <Badge tone={badge.tone}>{badge.text}</Badge>}</div>
        <div className="rv-actions">
          <div className="stage-actions rv-sub">{reviewActions}<button className="btn-secondary" onClick={() => setNav("mail")}>메일로 보기</button>
            <button className="btn-secondary" disabled={!canReviewRow || selected.aiStatus !== "검수완료" || !!drafts[selectedKey]} onClick={() => void handlePdf()} aria-busy={!!pdfProgress}
              title="저장된 검수 확정본을 고해상도 이미지 기반 PDF로 생성·저장합니다. 글자 검색·선택은 지원하지 않습니다.">{pdfProgress ? <><span className="spinner" aria-hidden="true" />PDF 만드는 중… {pdfElapsed}초</> : "PDF 만들기"}</button>
            {visiblePdf && <ExternalLink className="btn-secondary" href={new URL(visiblePdf.serverRelativePath, SITE).href}>저장 PDF 열기</ExternalLink>}
          </div>
          <div className="rv-main-wrap">{mainAction}</div>
        </div>
        <p className="rv-what">{done ? "확정된 사람입니다. 「검수 재개」를 누르면 확정을 풀고 다시 검수 대상으로 돌립니다(이 분야 메일 발송은 다시 확정할 때까지 멈춥니다)."
          : "확정하면 진단 문장이 지금 화면 그대로 저장되고, 결과지 PDF를 만들 수 있으며 메일 발송 대상에 들어갑니다. 확정한 뒤에도 되돌릴 수 있습니다."}</p>
        <details className="rv-more"><summary>자세히</summary><dl><dt>식별 번호</dt><dd>{selected.id}</dd><dt>회차 키</dt><dd>{ownerKeyOf(selected) ?? batchId}</dd>{currentRunId && <><dt>처리 실행</dt><dd>{currentRunId}</dd></>}</dl></details>
      </div>
      {saveHintShown && <p className={`save-hint no-print${savePausedByLoading ? "" : " is-idle"}`} role="status" aria-hidden={!savePausedByLoading}>조회 중이라 잠시 후 저장할 수 있습니다</p>}
      {rowBlockShown && <p className="disabled-reason no-print" role="status">{rowBlockShown.text}</p>}
      {saveResult && <p className={`save-feedback no-print ${saveResult.ok ? "ok" : "error"}`} role={saveResult.ok ? "status" : "alert"}>{saveResult.ok ? "✔ " : "✖ "}{saveResult.text}</p>}
      {!ownedActive && selectedLabel && <p className="group-owner-hint no-print" role="status">{selectedLabel} 분야 응시자입니다 · 저장하려면 목록에서 이 응시자를 눌러 분야를 바꾸세요. (지금 분야: {activeLabel})</p>}
      {(pdfProgress || visiblePdf) && <p role="status" className="pdf-inline-status no-print">{pdfProgress ? <><span className="spinner" aria-hidden="true" />{pdfProgress} · {pdfElapsed}초 경과 · 창을 닫지 마세요. 보통 10~30초 걸립니다.</> : `✔ ${notice || "검수 확정 PDF가 저장되었습니다."} 위의 "저장 PDF 열기"를 누르세요.`}</p>}
      <section className="rv-why no-print">
        {statusOf(selected) === "자동통과" ? <MessageBar intent="success" title="자동 통과">데이터 이상·판정 불가·문장 점검 실패가 없어 검수에서 제외되었습니다. 점수·등급은 처리가 규칙으로 계산한 값입니다.</MessageBar>
          : reasonsOfSelected.length ? <MessageBar intent="warning" title="왜 검수 대상인가요?"><ul>{reasonsOfSelected.map((r, i) => <li key={i}><b>{r.kind}</b> · {r.detail}</li>)}</ul><p>결과지를 확인하고, 필요하면 「✎ 문장 고치기」로 고친 뒤 확정하세요.</p></MessageBar>
            : <MessageBar intent="info">{preview ? "샘플 미리보기입니다." : reopenedManually ? "담당자가 검수를 다시 열었습니다(수동 수정)." : "검수 사유 정보가 없습니다."}</MessageBar>}
        {scoreAdvisories({ ...selected, isVibeTrack: selected.isVibeTrack && vibeEnabledInYear((selectedBatch ?? activeBatch).year) }).map((a, i) => <p key={i} className="assumption-note"><b>{a.kind}</b> · {a.detail} <small>(검수 대상이 아닙니다 · 결과지에는 표시하지 않음)</small></p>)}
        {(() => { const model = buildReportModel(reportInputFromCandidate(selectedPlain, selectedBatch ?? activeBatch));
          return <>{model.judgment ? <p className="assumption-note"><b>판정</b> · {judgmentSummary(model.judgment)} <small>(결과지에는 표시하지 않음)</small></p> : null}
            {model.assumptions.length ? <p className="assumption-note"><b>가정</b> · {model.assumptions.join(" · ")} <small>(결과지에는 표시하지 않음)</small></p> : null}
            {model.warnings.length ? <p className="assumption-note"><b>확인 필요</b> · {model.warnings.join(" · ")} <small>(결과지에는 표시하지 않음)</small></p> : null}</>; })()}
        <details><summary>검수 기준 안내</summary><ul>{REVIEW_CRITERIA.map(c => <li key={c}>{c}</li>)}</ul>
          <p>데이터 이상·판정 불가·문장 점검 실패 대상이 {REVIEW_LIMIT}건을 넘으면 처리를 보류하고 원인을 먼저 확인합니다. 바이브코딩 대상·자격증 가점은 「확인 권장」 안내일 뿐 검수 대상이 아니며 이 건수에 세지 않습니다. 자동 통과 인원은 왼쪽 "자동 통과" 탭에서 볼 수 있습니다.</p></details>
      </section>
      {/* 응시자가 바뀌면 다시 그려 입력란 로컬 상태(BulletsEditor)를 새 사람 값으로 시작한다. 동명이인이 있어 키는 회차와 식별 키(id) */}
      <ResultReport key={`${batchId}|${selectedKey}`} m={buildReportModel(reportInputFromCandidate(selectedPlain, selectedBatch ?? activeBatch))} edit={editing && canEdit ? {
        onSummary: value => editCandidate(c => ({ ...c, aiSummaryComment: value })),
        onStrengths: list => editCandidate(c => ({ ...c, strengthBullets: list })),
        onImprovements: list => editCandidate(c => ({ ...c, weaknessBullets: list })),
        onSkillComment: (code, value) => editCandidate(c => ({ ...c, skills: c.skills.map(s => s.code === code ? { ...s, aiComment: value } : s) })),
      } : undefined} />
    </> : <div className="empty-stage"><p>{shown.length && !loading ? `지금 분야${activeLabel ? `(${activeLabel})` : ""}에는 이 조건에 남은 응시자가 없습니다. 목록에서 다른 분야 사람을 누르면 그 분야로 바뀝니다.` : emptyStageMessage(loading, candidates.length)}</p>{!candidates.length && <button className="btn-primary" onClick={() => setNav("status")}>처리 현황 보기</button>}</div>}</main>
    {toast && <Toast onDismiss={() => setToast(null)}>✓ {toast.name} 확정했습니다.{toast.last ? " 이 목록의 검수 대상을 모두 마쳤습니다." : " 다음 사람으로 넘어갔습니다."}
      {undoRow && <button type="button" className="rv-toast-undo" disabled={!canReview} onClick={undo}>되돌리기</button>}</Toast>}
  </div>;
}
