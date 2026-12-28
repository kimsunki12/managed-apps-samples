// 원본 파일 자동 정리 화면. SharePoint 원천 폴더 바로 아래에 직접 올라온 파일을 앱이 감지해 회차 · 분야 폴더로 옮기는 흐름(domain/sortScreen)을 보여 준다. 평소에는 한 줄 상태만 보이고 「자세히」를 열면 전체가 나온다.
// 옮기기 전에는 읽기만 한다. 「지금 정리」는 확인을 거쳐야 하고, 앱은 파일을 지우거나 덮어쓰지 않는다.
import { useEffect, useSyncExternalStore } from "react";
import "./sourceIntake.css";
import { formatBytes, formatSeconds } from "../domain/screenKit";
import type { PendingRow, SortResultRow, SortScreen } from "../domain/sortScreen";
import { sortOneLine } from "../domain/uploadSteps";
import { ConfirmDialog } from "./ConfirmDialog";

const timeText = (at: Date | null) => (at ? at.toLocaleTimeString("ko-KR", { hour12: false }) : "—");

const resultTone = (row: SortResultRow): "ok" | "bad" | "warn" | "muted" => {
  switch (row.outcome) {
    case "moved": return "ok";
    case "refused":
    case "failed": return "bad";
    case "skipped": return "warn";
    default: return "muted";
  }
};

function PendingTable({ rows }: { rows: PendingRow[] }) {
  return (
    <div className="si-scroll">
      <table className="si-table">
        <thead><tr><th>파일</th><th>크기</th><th>가는 곳</th></tr></thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.name}>
              <td className="si-name">{row.name}</td>
              <td className="si-num">{formatBytes(row.size)}</td>
              <td>
                {row.action === "wait" ? <span className="si-muted">기다림</span> : <span className="si-ok">{row.to}</span>}
                <div className="si-note">{row.reason}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SortInboxPanel({ screen, disabledReason }: { screen: SortScreen; disabledReason?: string | null }) {
  const state = useSyncExternalStore(screen.subscribe, screen.getState);
  const locked = !!disabledReason;

  useEffect(() => {
    if (locked) return;
    screen.start();
    return () => screen.stop();
  }, [screen, locked]);

  const preview = state.preview;
  const confirm = state.confirm;
  const result = state.result;
  const line = sortOneLine(state, disabledReason);

  return (
    <section className="panel-card si-wrap si-sort" aria-label="원본 파일 자동 정리">
      <p className={`si-oneline${line.attention ? " si-warn" : ""}`} role="status" aria-live="polite"><b>원본 파일 자동 정리</b> · {line.text}</p>
      <details className="si-details" open={line.attention}>
      <summary>자세히</summary>
      <div className="si-head">
        <div>
          <h3>자동 정리 상세</h3>
          <p className="si-help">SharePoint 원천 폴더 바로 아래에 직접 올린 파일을 앱이 찾아 회차 · 분야 폴더로 옮깁니다. 앱이 꺼져 있는 동안 올라온 파일은 앱을 열 때 정리됩니다. 이름이 같은 파일이 이미 있으면 옮기지 않고 알려 드립니다. 파일을 덮어쓰거나 지우지 않습니다.</p>
        </div>
        <label className="si-check">
          <input type="checkbox" checked={state.auto} disabled={locked} onChange={event => screen.setAuto(event.target.checked)} />
          자동 정리(열려 있는 동안 1분마다)
        </label>
      </div>
      {disabledReason && <div className="si-box si-box-warn" role="status">{disabledReason}</div>}

      <div className="si-foot">
        <span className="si-note" role="status" aria-live="polite">
          {state.busy ? "정리 중입니다…" : `마지막 확인 ${timeText(state.checkedAt)}`}
          {!state.auto && " · 자동 정리 꺼짐"}
        </span>
        <span className="si-actions">
          <button type="button" className="btn-secondary" disabled={locked || state.busy} onClick={() => void screen.refresh()}>새로 고침</button>
          <button type="button" className="btn-primary" disabled={locked || state.busy || !state.started || !!confirm} onClick={() => void screen.request()}>지금 정리</button>
        </span>
      </div>

      {state.error && (
        <div className="si-box si-box-bad" role="alert">
          {state.error}
          <div><button type="button" className="btn-secondary" disabled={state.busy} onClick={() => void screen.retry()}>다시 시도</button></div>
        </div>
      )}
      {state.previewError && !state.error && <div className="si-box si-box-bad" role="alert">{state.previewError}</div>}

      {confirm && (
        <ConfirmDialog title={`${confirm.moves}개를 회차 · 분야 폴더로 옮길까요?`} confirmLabel="정리 시작" busy={state.busy}
          onCancel={() => screen.dismiss()} onConfirm={() => void screen.confirm()}>
          <ul className="si-list">
            <li>파일을 덮어쓰거나 지우지 않습니다. 같은 이름이 이미 있으면 그 파일만 옮기지 않고 알려 드립니다.</li>
            {confirm.waits > 0 && <li>회차를 정할 수 없는 파일 {confirm.waits}개는 원천 폴더 바로 아래에 그대로 둡니다.</li>}
            {confirm.settleMs !== null && <li className="si-warn">방금 올라온 파일이 있습니다. 아직 올리는 중이면 모두 도착한 뒤({formatSeconds(confirm.settleMs)} 정도 뒤) 정리하는 편이 안전합니다. 그래도 지금 옮길 수 있습니다.</li>}
          </ul>
        </ConfirmDialog>
      )}

      {preview && (preview.rows.length > 0
        ? (
          <>
            <p className="si-note">정리를 기다리는 파일 {preview.rows.length}개{preview.settleMs !== null && state.auto && <> · 방금 올라온 파일이 있어 약 {formatSeconds(preview.settleMs)} 뒤부터 자동으로 옮깁니다</>}</p>
            <PendingTable rows={preview.rows} />
          </>
        )
        : <p className="si-note">원천 폴더 바로 아래에 정리할 파일이 없습니다.</p>
      )}
      {preview && preview.temps > 0 && <p className="si-note">올리는 중일 수 있는 임시 파일 {preview.temps}개는 건드리지 않습니다.</p>}

      {result && (
        <div className="si-result" role="status" aria-live="polite">
          <div className={`si-box ${result.attention > 0 ? "si-box-warn" : "si-box-ok"}`}>
            {result.summary} <span className="si-note">({timeText(result.at)})</span>
          </div>
          {result.notices.map(notice => <div key={notice} className="si-box si-box-warn">{notice}</div>)}
          {result.rows.length > 0 && (
            <div className="si-scroll">
              <table className="si-table">
                <thead><tr><th>파일</th><th>결과</th><th>설명</th></tr></thead>
                <tbody>
                  {result.rows.map(row => (
                    <tr key={row.name}>
                      <td className="si-name">{row.name}</td>
                      <td><span className={`si-${resultTone(row)}`}>{row.label}</span></td>
                      <td>
                        {row.text}
                        {row.mtimeKept === false && <div className="si-note si-warn">옮긴 뒤 수정 시각이 바뀌었습니다.</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      </details>
    </section>
  );
}
