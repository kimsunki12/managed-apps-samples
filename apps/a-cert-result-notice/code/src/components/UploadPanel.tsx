// 원본 파일 올리기 화면(①). 판정 · 같은 이름 확인 · 올리기 · 안내 문구는 domain/uploadScreen이 정하고, 여기서는 상태를 그리고 버튼을 잇기만 한다.
// 올린 파일은 앱이 SharePoint에서 다시 읽어 크기 · sha256을 비교한 뒤에만 「확인됨」으로 보인다. 같은 이름은 덮어쓰지 않는다.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import "./sourceIntake.css";
import { APP_OFF_NOTICE } from "../pipeline/intakeUpload";
import { formatBytes } from "../domain/screenKit";
import { FOLDER_TERM_NOTE, UPLOAD_STEPS } from "../domain/uploadSteps";
import type { CommonCheck, CommonItem, UploadResultRow, UploadRow, UploadRowState, UploadScreen, UploadSource } from "../domain/uploadScreen";

const COMMON_STATUS: Record<CommonItem["status"], { text: string; tone: "ok" | "bad" | "warn" | "muted" }> = {
  selected: { text: "이번에 올림", tone: "ok" },
  existing: { text: "이미 있음", tone: "ok" },
  missing: { text: "없음", tone: "bad" },
  unknown: { text: "확인 못 함", tone: "warn" },
};

function CommonTable({ checks }: { checks: CommonCheck[] }) {
  return (
    <div className="si-scroll">
      <table className="si-table">
        <thead><tr><th>회차</th><th>공통 파일</th><th>상태</th></tr></thead>
        <tbody>
          {checks.flatMap(check => [...check.items, ...check.later].map(item => {
            const status = COMMON_STATUS[item.status];
            const tone = item.status === "missing" && item.need === "optional" ? "warn" : status.tone;
            return (
              <tr key={`${check.round}/${item.key}`}>
                <td>{check.round}<div className="si-note">{check.tracks.join(" · ")}</div></td>
                <td>{item.label}<div className="si-note">{item.note ?? (item.need === "required" ? "필수" : "있으면 좋음(PM은 필수)")}</div></td>
                <td>
                  <span className={`si-${tone}`}>{item.status === "missing" && item.need === "optional" ? "없음(알림)" : status.text}</span>
                  <div className="si-note">{item.message}</div>
                </td>
              </tr>
            );
          }))}
        </tbody>
      </table>
    </div>
  );
}

const ROW_LABEL: Record<UploadRowState, string> = {
  save: "올릴 예정",
  wait: "맨 위 폴더에 올림(정리 대기)",
  blocked: "올리지 않음",
  rejected: "올리지 않음",
};

const OUTCOME_LABEL: Record<UploadResultRow["outcome"], { text: string; tone: "ok" | "bad" | "warn" | "muted" }> = {
  written: { text: "올리고 확인함", tone: "ok" },
  reused: { text: "이미 같은 파일이 있음", tone: "ok" },
  refused: { text: "올리지 않음(같은 이름)", tone: "bad" },
  failed: { text: "실패", tone: "bad" },
  skipped: { text: "미처리", tone: "warn" },
};

const toSource = (file: File): UploadSource => ({
  name: file.name, size: file.size,
  read: async () => new Uint8Array(await file.arrayBuffer()),
  head: async bytes => new Uint8Array(await file.slice(0, bytes).arrayBuffer()),
});

function RowTable({ rows, onRemove }: { rows: UploadRow[]; onRemove?: (index: number) => void }) {
  return (
    <div className="si-scroll">
      <table className="si-table">
        <thead><tr><th>파일</th><th>크기</th><th>올릴 곳</th><th>상태</th>{onRemove && <th><span className="si-sr">빼기</span></th>}</tr></thead>
        <tbody>
          {rows.map(row => {
            const stop = row.state === "blocked" || row.state === "rejected";
            return (
              <tr key={`${row.index}/${row.folder}`} className={stop ? "si-row-stop" : undefined}>
                <td className="si-name">{row.name}</td>
                <td className="si-num">{formatBytes(row.size)}</td>
                <td>{stop ? "—" : row.folder}</td>
                <td>
                  <span className={stop ? "si-bad" : "si-ok"}>{ROW_LABEL[row.state]}</span>
                  <div className="si-note">{row.reason}</div>
                  {row.notes.map(note => <div key={note} className="si-note si-warn">{note}</div>)}
                </td>
                {onRemove && <td><button type="button" className="si-x" aria-label={`${row.name} 빼기`} onClick={() => onRemove(row.index)}>✕</button></td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function UploadPanel({ screen, disabledReason }: { screen: UploadScreen; disabledReason?: string | null }) {
  const state = useSyncExternalStore(screen.subscribe, screen.getState);
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const uploading = state.phase === "uploading";
  const reviewing = state.phase === "reviewing";
  const locked = !!disabledReason;
  const canEdit = !uploading && !locked;

  useEffect(() => () => screen.stop(), [screen]);
  useEffect(() => {
    if (!uploading) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [uploading]);

  const pick = (list: FileList | null) => {
    if (!list || !canEdit) return;
    void screen.add(Array.from(list).map(toSource));
  };

  const results = state.results;
  const retryable = results?.some(row => row.outcome === "failed" || row.outcome === "skipped") ?? false;
  const percent = state.progress && state.progress.total ? Math.round(state.progress.done / state.progress.total * 100) : 0;

  return (
    <section className="panel-card si-wrap" aria-label="원본 파일 올리기">
      <div className="si-head">
        <div>
          <h2 className="si-step-title">{UPLOAD_STEPS.upload.no} {UPLOAD_STEPS.upload.title}</h2>
          <p className="si-help">{UPLOAD_STEPS.upload.help}</p>
          <p className="si-help">올린 뒤에는 다시 읽어 확인하고, 같은 이름은 덮어쓰지 않습니다. 이미 그 회차 폴더에 있는 공용 파일은 다시 올리지 않아도 됩니다. 여러 회차를 한꺼번에 올리면 공용 파일은 각 회차 폴더에 한 번씩 올립니다.</p>
          <p className="si-note">{FOLDER_TERM_NOTE}</p>
        </div>
        <div>
          <input ref={input} type="file" multiple accept=".xlsx,.docx" hidden onChange={event => { pick(event.target.files); event.target.value = ""; }} />
          <button type="button" className="btn-secondary" disabled={!canEdit} onClick={() => input.current?.click()}>파일 선택</button>
        </div>
      </div>
      <p className="si-note">{APP_OFF_NOTICE}</p>
      {disabledReason && <div className="si-box si-box-warn" role="status">{disabledReason}</div>}

      <div
        className={`si-drop${drag ? " si-drop-on" : ""}`}
        onDragOver={event => { if (canEdit) { event.preventDefault(); setDrag(true); } }}
        onDragLeave={() => setDrag(false)}
        onDrop={event => { event.preventDefault(); setDrag(false); pick(event.dataTransfer.files); }}
      >
        {canEdit ? "여기에 파일을 끌어다 놓거나 「파일 선택」을 누르세요(.xlsx · .docx, 파일마다 10MB 미만)." : "지금은 파일을 더할 수 없습니다."}
      </div>

      {reviewing && <p className="si-note" role="status">올릴 곳을 확인하는 중입니다…</p>}
      {state.error && (
        <div className="si-box si-box-bad" role="alert">
          {state.error}
          <div><button type="button" className="btn-secondary" disabled={reviewing || locked} onClick={() => void screen.review()}>다시 확인</button></div>
        </div>
      )}
      {state.warnings.map(warning => <div key={warning} className="si-box si-box-warn" role="status">{warning}</div>)}

      {state.rows.length > 0 && (
        <>
          <RowTable rows={state.rows} onRemove={canEdit ? index => void screen.remove(index) : undefined} />
          {state.common.length > 0 && (
            <>
              <h4 className="si-sub">공통 파일 점검</h4>
              <p className="si-note">「기술인증제 및 기준 정보 통합파일」이 없으면 처리를 시작할 때 변환이 멈춥니다. PM은 「핵심스킬 정의」 파일도 있어야 운영 기준표(08)가 같게 나옵니다.</p>
              <CommonTable checks={state.common} />
            </>
          )}
          {state.blockers.length > 0 && (
            <div className="si-box si-box-bad" role="alert">
              <strong>필수 공통 파일이 없어 올리지 않았습니다.</strong>
              {state.blockers.map(blocker => <div key={blocker}>{blocker}</div>)}
              <div className="si-note">고른 파일에 공통 파일을 더하면 자동으로 다시 확인합니다.</div>
            </div>
          )}
          <div className="si-foot">
            <span className="si-note">
              올릴 파일 {state.uploadable}개{state.excluded > 0 && <> · 올리지 않는 파일 {state.excluded}개</>}
            </span>
            <span className="si-actions">
              <button type="button" className="btn-secondary" disabled={!canEdit} onClick={() => screen.clear()}>선택 비우기</button>
              <button type="button" className="btn-primary" disabled={!canEdit || reviewing || state.uploadable === 0 || !!state.error || state.blockers.length > 0} onClick={() => void screen.start()}>
                {state.uploadable}개 올리기
              </button>
            </span>
          </div>
        </>
      )}

      {uploading && state.progress && (
        <div className="si-progress" role="status" aria-live="polite">
          <div className="si-bar" aria-hidden="true"><div className="si-bar-fill" style={{ width: `${percent}%` }} /></div>
          <div className="si-foot">
            <span className="si-note">{state.stopping ? "중단하는 중입니다. 올라가던 파일까지만 끝냅니다." : `${state.progress.done}/${state.progress.total}개 확인됨${state.progress.name ? ` · ${state.progress.name}` : ""}`}</span>
            <button type="button" className="btn-secondary" disabled={state.stopping} onClick={() => screen.cancel()}>중단</button>
          </div>
          <p className="si-note">올리는 동안에는 이 창을 닫지 마세요.</p>
        </div>
      )}

      {state.phase === "done" && state.summary && (
        <div className="si-result" role="status" aria-live="polite">
          <div className={`si-box ${results?.some(row => row.outcome === "failed" || row.outcome === "refused") ? "si-box-warn" : "si-box-ok"}`}>{state.summary}</div>
          {results && results.length > 0 && (
            <div className="si-scroll">
              <table className="si-table">
                <thead><tr><th>파일</th><th>올린 곳</th><th>결과</th></tr></thead>
                <tbody>
                  {results.map(row => {
                    const label = OUTCOME_LABEL[row.outcome];
                    return (
                      <tr key={`${row.folder}/${row.name}`}>
                        <td className="si-name">{row.name}</td>
                        <td>{row.folder}</td>
                        <td>
                          <span className={`si-${label.tone}`}>{label.text}</span>
                          {row.guidance && <div className="si-note">{row.guidance}</div>}
                          {row.outcome === "failed" && row.detail && <div className="si-note si-mono">{row.detail}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {state.left.length > 0 && (
            <>
              <p className="si-note">올리지 않은 파일입니다. 이유를 확인해 고친 뒤 다시 고르세요.</p>
              <RowTable rows={state.left} />
            </>
          )}
          <div className="si-actions">
            {retryable && <button type="button" className="btn-secondary" disabled={locked} onClick={() => void screen.retryFailed()}>실패한 파일 다시 올리기</button>}
            <button type="button" className="btn-secondary" onClick={() => screen.clear()}>새로 올리기</button>
          </div>
        </div>
      )}
    </section>
  );
}
