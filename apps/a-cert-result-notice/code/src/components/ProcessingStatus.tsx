import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "../data/sharepoint";
import { chunkRetryNotice, PROCESSING_STAGES, processingLogLabel, processingProgress } from "../data/processingProgress";
import { processingMetrics } from "../domain/processingMetrics";
import { explainFailure } from "../domain/failureReason";
import { FailureReason } from "./FailureReason";
import { processingStageActors, WORKFLOW_ACTOR_LABEL } from "../domain/workflowLegend";
import { useAutoProcess } from "./useAutoProcess";
import { AppRunPanel } from "./AppRunPanel";
import { useAppRun } from "./useAppRun";
import type { AppRunner } from "../pipeline/appRunner";
import { foldBlocker } from "../domain/processingCardFold";
import { setProcessingCardFolded, useProcessingCardFolded } from "./useProcessingCardFold";
import { RefreshStatus } from "./RefreshStatus";

interface Props {
  snapshot: Snapshot | null;
  uploadProgress: string | null;
  lastUpdatedAt: number | null;
  refreshing: boolean;
  readError: boolean;
  onResults: () => void;
  onProcessing: () => void;
  /** 앱이 직접 처리하는 회차의 진행·이어하기·취소를 맡는 처리기. 처리 취소는 이 처리기로만 한다(옛 흐름 실행 중단 경로는 J68로 걷어 냄) */
  appRunner?: AppRunner;
  /** 서버 상태를 지금 다시 읽는다 */
  onRefresh?: () => void;
  /** 다른 탭 맨 위에 붙는 카드라 접고 펼 수 있다(J86). 「처리 현황」 탭 안의 카드는 주지 않아 늘 펼쳐 보인다 */
  foldable?: boolean;
}

export function ProcessingStatus({ snapshot, uploadProgress, lastUpdatedAt, refreshing, readError, onResults, onProcessing, appRunner, onRefresh, foldable = false }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const autoSwitch = useAutoProcess();
  const appRun = useAppRun({ appRunner, snapshot, readError, onRefresh });
  const foldPicked = useProcessingCardFolded();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const run = snapshot?.run ?? null;
  const uploading = uploadProgress !== null;
  const progress = processingProgress(uploading ? null : run, uploading ? [] : snapshot?.logs ?? [], { restartFromInbox: appRunner?.available ?? false });
  const distinctResult = !!snapshot?.batch.activeRunId && (uploading || run?.runId !== snapshot.batch.activeRunId);
  const latestLog = [...snapshot?.logs ?? []].sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0))[0];
  const terminal = run?.status === "Failed" || run?.status === "Cancelled" || run?.status === "AwaitingReview" || run?.status === "Completed";
  const metrics = processingMetrics(snapshot, now);
  const tone = uploading ? "working" : progress.tone;
  const initialLoading = !snapshot && refreshing;
  const failure = !uploading && run ? explainFailure(run.status, { error: run.error, logs: snapshot?.logs }, snapshot?.batch.id) : null;
  const chunkWait = uploading ? null : chunkRetryNotice(run);
  const pill = uploading ? "파일 업로드 중" : readError ? "조회 연결 확인 필요" : terminal ? "처리 결과" : run ? "현재 요청" : "시작하기";
  const title = uploading ? "선택한 원본을 저장하고 있습니다" : readError ? "최신 처리 상태를 확인할 수 없습니다" : initialLoading ? "회차 상태를 확인하고 있습니다" : progress.title;
  // 조치가 필요한 상태는 접어 두지 않는다(J86): 업로드 중 · 조회 오류 · 구간 멈춤 · 처리 실패 · 앱 처리 이어하기/취소/경고
  const blocker = foldable ? foldBlocker({
    uploading, readError, tone, failure: !!failure, chunkWait: chunkWait !== null,
    appRun: { visible: !uploading && appRun.model.visible, canResume: appRun.model.canResume, canCancel: appRun.model.canCancel,
      noticeTone: appRun.model.notice?.tone ?? null, actionError: !!appRun.actionError, confirmingCancel: appRun.confirmingCancel },
  }) : null;
  const folded = foldable && blocker === null && foldPicked;
  // 접기 · 펼치기로 단추가 다시 그려져도 키보드 초점은 단추에 남긴다
  const toggleRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (refocus.current) { refocus.current = false; toggleRef.current?.focus(); }
  }, [folded]);
  const foldControl = !foldable ? null : blocker !== null
    ? <span className="processing-fold-locked">확인이 필요해 펼쳐 둡니다 · {blocker}</span>
    : <button ref={toggleRef} type="button" className="btn-secondary processing-fold-toggle" aria-expanded={!folded} aria-controls="processing-card"
      onClick={() => { refocus.current = true; setProcessingCardFolded(!folded); }}>{folded ? "펼치기" : "접기"}</button>;
  if (folded) return <section id="processing-card" className={`processing-card processing-${tone} processing-folded no-print`} aria-labelledby="processing-heading">
    <div className="processing-fold-row"><span className={`status-pill ${tone}`}>{pill}</span>
      <h2 id="processing-heading" role="status" title={title}>{title}</h2>
      {run && <span className="processing-fold-metrics">처리 인원 {metrics.people} · {metrics.durationLabel} {metrics.duration}</span>}
      {foldControl}</div>
  </section>;
  return <section id={foldable ? "processing-card" : undefined} className={`processing-card processing-${tone} no-print`} aria-labelledby="processing-heading">
    <div className="processing-topline"><span className={`status-pill ${tone}`}>{pill}</span>
      <span className="processing-topline-end"><RefreshStatus at={lastUpdatedAt} refreshing={refreshing} stale={readError} onRefresh={onRefresh} now={now} />{foldControl}</span></div>
    {chunkWait !== null && <div className="processing-chunk-wait" role="alert">
      <strong>일부 구간이 멈춰 있어 사람의 조치가 필요합니다</strong>
      <p>{chunkWait}</p>
    </div>}
    <div className="processing-summary">
      <div><h2 id="processing-heading" role="status">{title}</h2>
        <p>{uploading ? uploadProgress : readError ? "이전 조회 내용이 있다면 유지합니다. 조회 오류가 해결되기 전에는 새 처리를 요청하지 마세요." : initialLoading ? "실제 서버 상태를 조회한 뒤 진행 상황을 표시합니다." : progress.detail}</p>
        {!uploading && latestLog && <p className="latest-confirmation">최근 확인: {processingLogLabel(latestLog.action)} · {new Date(latestLog.time).toLocaleTimeString("ko-KR")}</p>}</div>
      {run && !uploading && <dl className="processing-metrics">
        <div><dt>처리 인원</dt><dd>{metrics.people}</dd></div>
        <div><dt>{metrics.durationLabel}</dt><dd>{metrics.duration}</dd></div>
      </dl>}
    </div>
    {failure && <FailureReason failure={failure} stored={run?.manifest} />}
    {!uploading && <AppRunPanel controls={appRun} />}
    <ol className="processing-stages" aria-label="실제 기록 기준 처리 단계 (직접은 담당자, 자동은 시스템이 하는 단계)">
      {PROCESSING_STAGES.map((label, index) => {
        const actors = processingStageActors(autoSwitch.enabled);
        const done = !uploading && progress.done[index];
        const cancelled = run?.status === "Cancelled" && !uploading;
        const current = (uploading ? index === 0 : !!run && !cancelled && index === progress.stage && !done);
        const state = done ? "done" : cancelled ? "cancelled" : current ? tone === "error" ? "failed" : "current" : "waiting";
        return <li key={label} className={`processing-stage stage-${state}`} aria-current={current ? "step" : undefined}>
          <span className="stage-marker" aria-hidden="true">{done ? "✓" : cancelled ? "−" : state === "failed" ? "!" : index + 1}</span>
          <span><strong>{label}</strong><span className={`wl-badge wl-${actors[index]}`}>{WORKFLOW_ACTOR_LABEL[actors[index]]}</span><small>{done ? "완료 확인" : cancelled ? "취소 · 미완료" : state === "failed" ? "중단 · 상세 확인" : current ? "진행 / 완료 확인 대기" : "대기"}</small></span>
        </li>;
      })}
    </ol>
    <div className="processing-next"><strong>지금 할 일</strong><span>{uploading ? "업로드가 끝날 때까지 기다려 주세요. 창을 새로고침하거나 파일을 다시 선택하지 마세요."
      : readError ? "조회 오류 상세를 확인하고 연결 복구 후 새로고침하세요. 재업로드하지 마세요."
        : initialLoading ? "첫 조회가 끝날 때까지 기다려 주세요." : progress.next}</span></div>
    {readError && <p className="processing-stale">최신 상태를 확인하지 못했습니다. 아래 표시는 마지막 조회 기준이며 완료나 현재 진행을 보장하지 않습니다.</p>}
    <div className="result-context">
      <div><strong>{snapshot?.batch.activeRunId ? distinctResult ? "성적표에는 이전 정상 결과를 표시합니다" : "성적표에서 이번 결과를 확인할 수 있습니다" : "아직 공개된 성적표가 없습니다"}</strong>
        <p>{snapshot?.batch.activeRunId ? `${snapshot.candidates.length}명 · ${distinctResult ? "새 요청이 실패해도 이 결과는 유지됩니다. 새 요청의 결과가 아닙니다." : "검증을 통과한 공개 결과입니다."}` : "원본 처리가 끝나고 저장 검증을 통과하면 표시됩니다."}</p></div>
      <div className="header-actions">
        <button className="btn-secondary" onClick={onProcessing}>파일·처리 이력 보기</button>
        {snapshot?.batch.activeRunId && <button className="btn-primary" onClick={onResults}>{distinctResult ? "이전 성적표 보기" : "검수로 이동"}</button>}
      </div>
    </div>
    <details className="processing-details"><summary>요청 ID · 서버 기록 · 오류 상세</summary>
      <dl>
        <div><dt>현재 요청 ID</dt><dd>{run?.runId ?? "아직 등록되지 않았습니다."}</dd></div>
        <div><dt>성적표 실행 ID</dt><dd>{snapshot?.batch.activeRunId || "없음"}</dd></div>
        <div><dt>서버 기록</dt><dd>{run ? `${run.status} · Step ${run.step}` : "실행 없음"}</dd></div>
        {run?.workflowRunId && <div><dt>Workflow 실행 ID</dt><dd>{run.workflowRunId}</dd></div>}
        <div><dt>최근 처리 이력</dt><dd>{latestLog ? `${latestLog.time} · ${latestLog.action} · ${latestLog.detail}` : "아직 이력이 없습니다. 세부 작업 완료로 간주하지 않습니다."}</dd></div>
        {run?.error && <div><dt>원본 오류</dt><dd className="runtime-error">{run.error}</dd></div>}
      </dl>
    </details>
    <p className="processing-footnote">단계는 실제 서버 상태·완료 이력으로만 갱신합니다. 예상 진행률이나 남은 시간은 표시하지 않습니다.</p>
  </section>;
}
