// ① 끌어다 놓는 칸 하나. 파일을 놓으면 올리기 전에 「어느 회차 · 분야로 알아봤는지」를 회차별 카드로 크게 보여 준다.
// 판정 · 같은 이름 확인 · 올리기 · 자동 정리는 기존 domain/uploadScreen · domain/sortScreen이 그대로 한다(SourceIntakePanel과 같은 연결). 여기서는 모양만 바꾼다.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SortInboxPanel } from "../../components/SortInboxPanel";
import { Badge, Card, MessageBar } from "../../components/fluent";
import { createUploadScreen, type CommonCheck, type CommonItem, type UploadResultRow, type UploadScreen, type UploadScreenStore, type UploadSource } from "../../domain/uploadScreen";
import { createSortScreen } from "../../domain/sortScreen";
import { throttleSignal } from "../../domain/throttleSignal";
import { appRunner } from "../../pipeline/appProcessing";
import { recognitionSummary, recognizeRows, roundTitle, type OtherFile } from "./recognize";
import { uploadedRounds } from "./roundScope";

const toSource = (file: File): UploadSource => ({
  name: file.name, size: file.size,
  read: async () => new Uint8Array(await file.arrayBuffer()),
  head: async bytes => new Uint8Array(await file.slice(0, bytes).arrayBuffer()),
});

const COMMON_MARK: Record<CommonItem["status"], { text: string; tone: "success" | "danger" | "warning" }> = {
  selected: { text: "이번에 올림", tone: "success" },
  existing: { text: "이미 있음", tone: "success" },
  missing: { text: "빠짐", tone: "danger" },
  unknown: { text: "확인 못 함", tone: "warning" },
};

const OUTCOME: Record<UploadResultRow["outcome"], { text: string; tone: "success" | "danger" | "warning" }> = {
  written: { text: "올림", tone: "success" },
  reused: { text: "이미 같은 파일 있음", tone: "success" },
  refused: { text: "올리지 않음(같은 이름)", tone: "danger" },
  failed: { text: "실패", tone: "danger" },
  skipped: { text: "올리지 않음(중단)", tone: "warning" },
};

function CommonLine({ check }: { check: CommonCheck | undefined }) {
  if (!check) return null;
  return <p className="up-common">회차 공통 파일:{" "}
    {[...check.items, ...check.later].map(item => {
      const mark = item.status === "missing" && item.need === "optional" ? { text: "없음(선택)", tone: "warning" as const } : COMMON_MARK[item.status];
      return <span key={item.key} className="up-common-item" title={item.message}>{item.label} <Badge tone={mark.tone}>{mark.text}</Badge></span>;
    })}
  </p>;
}

function OtherList({ files, onRemove }: { files: OtherFile[]; onRemove?: (index: number) => void }) {
  return <table className="up-table"><tbody>
    {files.map(file => <tr key={`${file.index}/${file.name}`}>
      <td className="up-name">{file.name}</td>
      <td className="up-reason">{file.reason}</td>
      {onRemove && <td className="up-x-cell"><button type="button" className="up-x" aria-label={`${file.name} 빼기`} onClick={() => onRemove(file.index)}>✕</button></td>}
    </tr>)}
  </tbody></table>;
}

function DropBody({ screen, disabledReason }: { screen: UploadScreen; disabledReason?: string | null }) {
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
  const found = useMemo(() => recognizeRows(state.rows), [state.rows]);
  const remove = canEdit ? (index: number) => void screen.remove(index) : undefined;
  const results = state.results;
  const retryable = results?.some(row => row.outcome === "failed" || row.outcome === "skipped") ?? false;
  const percent = state.progress && state.progress.total ? Math.round(state.progress.done / state.progress.total * 100) : 0;
  const hasRows = state.rows.length > 0;

  return <>
    <div
      className={`up-drop${drag ? " up-drop-on" : ""}${hasRows ? " up-drop-small" : ""}`}
      onDragOver={event => { if (canEdit) { event.preventDefault(); setDrag(true); } }}
      onDragLeave={() => setDrag(false)}
      onDrop={event => { event.preventDefault(); setDrag(false); pick(event.dataTransfer.files); }}
    >
      <b>{canEdit ? "여기에 파일을 끌어다 놓기" : "지금은 파일을 더할 수 없습니다"}</b>
      <span className="up-muted">Monito 결과 Excel · 문항 Word · 인사기본사항 · 문항-핵심스킬 매핑 · 기준 정보 통합파일 · 파일마다 10MB 미만</span>
      <input ref={input} type="file" multiple accept=".xlsx,.docx" hidden onChange={event => { pick(event.target.files); event.target.value = ""; }} />
      <button type="button" className="btn-secondary" disabled={!canEdit} onClick={() => input.current?.click()}>파일 고르기</button>
    </div>
    {disabledReason && <MessageBar intent="warning">{disabledReason}</MessageBar>}
    {state.error && <MessageBar intent="error" action={<button type="button" className="btn-secondary" disabled={reviewing || locked} onClick={() => void screen.review()}>다시 확인</button>}>{state.error}</MessageBar>}
    {state.blockers.length > 0 && <MessageBar intent="error" title="꼭 필요한 공통 파일이 없어 아직 올리지 않습니다.">
      {state.blockers.map(blocker => <div key={blocker}>{blocker}</div>)}
      <div>빠진 공통 파일을 더 놓으면 자동으로 다시 확인합니다.</div>
    </MessageBar>}
    {state.warnings.map(warning => <MessageBar key={warning} intent="warning">{warning}</MessageBar>)}
    {reviewing && <MessageBar intent="info">파일 이름을 보고 회차 · 분야를 알아보는 중입니다…</MessageBar>}

    {hasRows && <>
      <div className="up-summary"><MessageBar intent="info">{recognitionSummary(found)}</MessageBar></div>
      {found.rounds.map(round => <Card key={round.key} className="up-round" title={<>{round.title}<span className="up-round-sub">{round.fields.length ? `${round.fields.join(" · ")} 분야로 인식` : "회차 공통 파일"}</span></>}
        actions={<Badge tone="brand">파일 {round.files.length}개</Badge>}>
        <table className="up-table">
          <thead><tr><th>파일</th><th>분야</th><th>상태</th>{remove && <th><span className="up-sr">빼기</span></th>}</tr></thead>
          <tbody>{round.files.map(file => <tr key={`${file.index}/${file.name}`}>
            <td className="up-name">{file.name}{file.notes.map(note => <div key={note} className="up-muted">{note}</div>)}</td>
            <td>{file.field ?? "회차 공통"}</td>
            <td><Badge tone="success">올릴 준비됨</Badge></td>
            {remove && <td className="up-x-cell"><button type="button" className="up-x" aria-label={`${file.name} 빼기`} onClick={() => remove(file.index)}>✕</button></td>}
          </tr>)}</tbody>
        </table>
        <CommonLine check={state.common.find(check => check.round === round.key)} />
      </Card>)}
      {found.unknown.length > 0 && <Card className="up-round up-unknown" title={<>회차를 알 수 없음</>} actions={<Badge>{found.unknown.length}개</Badge>}>
        <OtherList files={found.unknown} onRemove={remove} />
        <p className="up-muted">파일 이름에 「2026_1차」처럼 연도 · 차수를 넣어 다시 올리는 것이 가장 확실합니다. 그대로 올리면 일단 맨 위 폴더에 두고 자동 정리가 다시 알아봅니다.</p>
      </Card>}
      {found.refused.length > 0 && <Card className="up-round up-refused" title="올리지 않는 파일" actions={<Badge tone="danger">{found.refused.length}개</Badge>}>
        <OtherList files={found.refused} onRemove={remove} />
      </Card>}
      <div className="up-foot">
        <span className="up-muted">올릴 파일 {state.uploadable}개{state.excluded > 0 && <> · 올리지 않는 파일 {state.excluded}개</>}</span>
        <span className="up-actions">
          <button type="button" className="btn-secondary" disabled={!canEdit} onClick={() => screen.clear()}>선택 비우기</button>
          <button type="button" className="btn-primary" disabled={!canEdit || reviewing || state.uploadable === 0 || !!state.error || state.blockers.length > 0} onClick={() => void screen.start()}>
            {state.uploadable}개 올리기
          </button>
        </span>
      </div>
    </>}

    {uploading && state.progress && <div className="up-progress" role="status" aria-live="polite">
      <div className="up-bar" aria-hidden="true"><div className="up-bar-fill" style={{ width: `${percent}%` }} /></div>
      <div className="up-foot">
        <span className="up-muted">{state.stopping ? "중단하는 중입니다. 올라가던 파일까지만 끝냅니다." : `${state.progress.done}/${state.progress.total}개 올림${state.progress.name ? ` · ${state.progress.name}` : ""}`}</span>
        <button type="button" className="btn-secondary" disabled={state.stopping} onClick={() => screen.cancel()}>중단</button>
      </div>
      <p className="up-muted">올리는 동안에는 이 창을 닫지 마세요.</p>
    </div>}

    {state.phase === "done" && state.summary && <div className="up-result">
      <MessageBar intent={results?.some(row => row.outcome === "failed" || row.outcome === "refused") ? "warning" : "success"}
        action={<span className="up-actions">
          {retryable && <button type="button" className="btn-secondary" disabled={locked} onClick={() => void screen.retryFailed()}>실패한 파일 다시 올리기</button>}
          <button type="button" className="btn-secondary" onClick={() => screen.clear()}>새로 올리기</button>
        </span>}>
        {state.summary} 아래 「회차별 준비 상태」에서 확인하고 처리를 시작하세요.
      </MessageBar>
      {results && results.length > 0 && <details className="up-details"><summary>올린 파일 {results.length}개 자세히</summary>
        <table className="up-table"><thead><tr><th>파일</th><th>회차</th><th>결과</th></tr></thead>
          <tbody>{results.map(row => {
            const mark = OUTCOME[row.outcome];
            const round = row.folder.split("/")[1];
            return <tr key={`${row.folder}/${row.name}`}>
              <td className="up-name">{row.name}</td>
              <td>{round ? roundTitle(round) : "회차 미정(정리 대기)"}</td>
              <td><Badge tone={mark.tone}>{mark.text}</Badge>{row.guidance && <div className="up-muted">{row.guidance}</div>}{row.outcome === "failed" && row.detail && <div className="up-muted">{row.detail}</div>}</td>
            </tr>;
          })}</tbody>
        </table>
      </details>}
      {state.left.length > 0 && <Card className="up-round up-refused" title="올리지 않은 파일" actions={<Badge tone="danger">{state.left.length}개</Badge>}>
        <OtherList files={state.left.map(row => ({ index: row.index, name: row.name, reason: row.reason }))} />
        <p className="up-muted">이유를 확인해 고친 뒤 다시 놓으세요.</p>
      </Card>}
    </div>}
  </>;
}

export interface UploadDropProps {
  store: UploadScreenStore | null;
  readOnlyReason?: string | null;
  /** 원천 폴더가 바뀌었을 때. 올리기 뒤에는 파일이 들어간 회차(최근 회차가 앞)를 넘기고, 정리 뒤에는 넘기지 않는다(J99) */
  onChanged?(rounds?: string[]): void;
}

export function UploadDrop({ store, readOnlyReason, onChanged }: UploadDropProps) {
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; }, [onChanged]);
  const screens = useMemo(() => {
    if (!store) return null;
    // 자동 정리 차례는 이 탭이 처리 중이거나 탭이 안 보이거나 429로 멈춘 동안 건너뛴다(J94)
    const sort = createSortScreen({ store, onMoved: () => changed.current?.(), canAutoRun: () => !appRunner.busy() && throttleSignal.canAutoPoll() });
    const upload = createUploadScreen({
      store,
      onUploaded: async (report, { rootCount }) => { await sort.afterUpload(rootCount); changed.current?.(uploadedRounds(report.items)); },
    });
    return { sort, upload };
  }, [store]);

  if (!screens) return <Card className="up-card"><p className="up-muted">저장소 연결을 준비하는 중입니다. 연결되면 파일을 놓을 수 있습니다.</p></Card>;
  return <section className="f-card up-card" aria-label="파일 올리기">
    <DropBody screen={screens.upload} disabledReason={readOnlyReason} />
    <div className="up-sort"><SortInboxPanel screen={screens.sort} disabledReason={readOnlyReason} /></div>
  </section>;
}
