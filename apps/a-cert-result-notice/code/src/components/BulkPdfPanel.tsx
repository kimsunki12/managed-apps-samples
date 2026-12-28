import { bulkPdfCounts, bulkPdfEndMessage, formatElapsed, type BulkPdfState } from "../data/bulkPdf";
import "./bulkPdf.css";

export interface BulkPdfView extends BulkPdfState {
  batchKey: string;
  runId: string;
  /** 검수 대상이거나 저장 안 한 수정이 있어 건너뛴 사람 수 */
  skipped: number;
}

interface Props {
  view: BulkPdfView;
  stopping: boolean;
  elapsedMs: number;
  canRetry: boolean;
  onStop: () => void;
  onRetry: () => void;
  onClose: () => void;
  /** 제목. 「모든 분야」 실행 중에는 지금 만드는 분야 이름을 붙인다 */
  title?: string;
}

export function BulkPdfPanel({ view, stopping, elapsedMs, canRetry, onStop, onRetry, onClose, title = "전체 PDF 일괄 생성" }: Props) {
  const { running, total, done, saved, existing, failed, current, stage, skipped } = view;
  return <section className="bp-panel no-print" aria-label="전체 PDF 일괄 생성 진행">
    <div className="bp-head"><strong>{title}</strong><span className="bp-time" title="경과 시간">{formatElapsed(elapsedMs)}</span></div>
    {running ? <>
      <progress className="bp-bar" max={Math.max(total, 1)} value={done} aria-label="처리한 인원" />
      <p>{done}/{total}명 처리 · 저장 {saved} · 이미 있음 {existing} · 실패 {failed.length}</p>
      <p className="bp-current">{current ? <><span className="spinner" aria-hidden="true" />{current.name}{stage ? ` · ${stage}` : ""}</> : "다음 사람 준비 중"}</p>
      <p className="bp-hint">{stopping ? "중지 요청함 · 지금 만드는 사람까지 끝낸 뒤 멈춥니다." : "한 명에 약 40초 걸립니다. 이 화면과 탭을 닫지 마세요."}</p>
      <div className="bp-actions"><button className="btn-secondary" disabled={stopping} onClick={onStop}>{stopping ? "중지하는 중…" : "중지"}</button></div>
    </> : <>
      <p className="bp-result">{bulkPdfCounts(view)}</p>
      {skipped > 0 && <p className="bp-hint">검수 대상 {skipped}명은 건너뛰었습니다.</p>}
      <p className={view.end === "done" ? "bp-end" : "bp-end warn"} role="status">{bulkPdfEndMessage(view)}</p>
      {failed.length > 0 && <ul className="bp-failures">{failed.map(item => <li key={item.id}><b>{item.name}</b> · {item.reason}</li>)}</ul>}
      <div className="bp-actions">
        {failed.length > 0 && <button className="btn-secondary" disabled={!canRetry} onClick={onRetry}>실패한 {failed.length}명만 다시 시도</button>}
        <button className="btn-secondary" onClick={onClose}>닫기</button>
      </div>
    </>}
  </section>;
}
