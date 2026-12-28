import type { AppRunControls } from "./useAppRun";
import type { AppRunNotice, AppRunState, ChunkProgress } from "../data/appRunProgress";
import { ConfirmDialog } from "./ConfirmDialog";

const STATE_LABEL: Record<AppRunState, string> = {
  here: "이 화면에서 처리 중",
  queued: "이 화면에서 대기 중",
  paused: "잠시 멈춤",
  elsewhere: "이 화면은 처리하지 않음",
  "other-live": "다른 화면이 처리 중",
  ended: "처리 기록",
};
const STATE_PILL: Record<AppRunState, string> = { here: "working", queued: "neutral", paused: "warn", elsewhere: "warn", "other-live": "working", ended: "neutral" };

/** 이 탭에서 동시 처리 차례를 기다리는 분야. 아직 회차가 없을 수 있어 회차 화면과 따로 보인다 */
function QueuedList({ controls }: { controls: AppRunControls }) {
  if (controls.queued.length === 0) return null;
  return <section className="app-run app-run-queued" aria-label="이 화면에서 대기 중인 분야">
    <div className="app-run-head">
      <strong>대기 중인 분야 {controls.queued.length}개</strong>
      <span className="status-pill neutral">이 화면에서 대기 중</span>
    </div>
    <p className="app-run-hint">앞 분야가 끝나면 자동으로 시작합니다. 이 탭을 닫으면 시작되지 않고, 서버에는 아무것도 남지 않습니다.</p>
    <ol className="app-run-queue">
      {controls.queued.map(field => <li key={field.batchKey}>
        <span>{field.position}. {field.batchKey}</span>
        <button type="button" className="btn-ghost-sm" onClick={() => controls.unqueue(field.batchKey)}>대기에서 빼기</button>
      </li>)}
    </ol>
  </section>;
}

function ChunkBar({ chunk }: { chunk: ChunkProgress }) {
  const percent = Math.round((chunk.done / chunk.total) * 100);
  return <div className="app-run-chunks">
    <strong>구간 {chunk.done}/{chunk.total} 완료</strong>
    {chunk.finished
      ? <ol className="app-run-segments" aria-label="구간별 저장·확인 완료 여부">
        {Array.from({ length: chunk.total }, (_, index) => index + 1).map(no => {
          const finished = chunk.finished!.includes(no);
          return <li key={no} className={finished ? "segment-done" : "segment-waiting"} title={`구간 ${no} ${finished ? "저장·확인 완료" : "대기"}`}>
            <span className="sr-only">구간 {no} {finished ? "저장·확인 완료" : "대기"}</span>
          </li>;
        })}
      </ol>
      : <div className="app-run-bar" role="progressbar" aria-valuemin={0} aria-valuemax={chunk.total} aria-valuenow={chunk.done} aria-label="구간 진행">
        <span style={{ width: `${percent}%` }} />
      </div>}
    <small>구간은 저장하고 다시 읽어 확인한 것만 완료로 셉니다.</small>
  </div>;
}

function Notice({ notice, onDismiss }: { notice: AppRunNotice; onDismiss: () => void }) {
  return <div className={`app-run-notice app-run-notice-${notice.tone}`} role={notice.tone === "error" || notice.tone === "warn" ? "alert" : "status"}>
    <strong>{notice.title}</strong>
    <p>{notice.reason}</p>
    <p className="app-run-todo"><b>지금 할 일</b> {notice.todo}</p>
    {notice.code && <p className="app-run-code">{notice.tone === "error" ? "오류 코드" : "상태 코드"}: {notice.code}</p>}
    {notice.detail && <details><summary>상세 내용</summary><p className="runtime-error">{notice.detail}</p></details>}
    {notice.dismissible && <button className="btn-ghost-sm" onClick={onDismiss}>확인</button>}
  </div>;
}

export function AppRunPanel({ controls }: { controls: AppRunControls }) {
  const { model } = controls;
  const queuedList = <QueuedList controls={controls} />;
  if (!model.visible) return queuedList;
  if (model.state === "ended" && !model.chunk && !model.notice && !controls.actionError) return queuedList;
  const canResume = model.canResume;
  return <><section className={`app-run app-run-${model.state}`} aria-label="앱 처리 진행">
    <div className="app-run-head">
      <strong>앱 처리</strong>
      <span className={`status-pill ${STATE_PILL[model.state]}`}>{STATE_LABEL[model.state]}</span>
    </div>
    {model.activity && <p className="app-run-activity" role="status">{model.activity}</p>}
    {model.diagnosisText && <p className="app-run-diagnosis">{model.diagnosisText}</p>}
    {model.chunk && <ChunkBar chunk={model.chunk} />}
    {model.notice && <Notice notice={model.notice} onDismiss={controls.dismiss} />}
    {model.closeHint && <p className="app-run-hint">{model.closeHint}</p>}
    {controls.actionError && <p className="runtime-error" role="alert">{controls.actionError}</p>}
    {(canResume || model.canCancel || model.canUnqueue) && <div className="app-run-actions">
      {model.canUnqueue && <button type="button" className="btn-secondary" onClick={() => controls.unqueue()}>대기에서 빼기</button>}
      {canResume && <button className="btn-primary" disabled={controls.resuming || !!model.resumeBlockedReason} onClick={controls.resume}>
        {controls.resuming ? "이어서 처리 준비 중…" : "이어서 처리"}</button>}
      {model.canCancel && <button className="btn-cancel-processing" disabled={controls.cancelling || controls.confirmingCancel} onClick={controls.askCancel}>
        {controls.cancelling ? "취소하는 중…" : "현재 처리 취소"}</button>}
      {model.canCancel && controls.confirmingCancel && <ConfirmDialog title="현재 처리를 취소할까요?" cancelLabel="계속 처리" confirmLabel="이 요청 취소" danger
        onCancel={controls.keepRunning} onConfirm={controls.confirmCancel}>
        <p>이 요청을 취소하면 이어서 처리할 수 없고, 다시 처리하려면 원본을 새로 올려야 합니다. 원본과 이전 정상 성적표는 그대로입니다.</p>
      </ConfirmDialog>}
      {canResume && model.resumeBlockedReason && <span className="app-run-blocked">{model.resumeBlockedReason}</span>}
    </div>}
  </section>{queuedList}</>;
}
