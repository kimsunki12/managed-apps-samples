// 원천 파일 현황판 (02 C15). 앱으로 올린 변환 묶음(지금 보는 실행의 폴더)과 SharePoint 원천 폴더의 파일을 역할·기술분야별로 맞춰 본다. 읽기만 한다
import { useEffect, useRef, useState } from "react";
import { SITE, errorMessage, loadSourceFolder, sourceFolder } from "../data/sharepoint";
import { buildSourceBoard, bundleStatus, bundleSummary, slotStatus, type BundleSlot, type FieldStatus, type SourceBoard, type SourceFileInfo } from "../domain/sourceBoard";
import { ExternalLink } from "./ExternalLink";
import "./sourceBoard.css";

const ORDER: FieldStatus[] = ["오류", "일부", "완료", "미업로드", "파일명 미정"];
const TONE: Record<string, string> = { 완료: "ok", 일부: "part", 오류: "err", 중복: "err", 미업로드: "none", 없음: "none", "파일명 미정": "none" };
/** 필수 칸이 비어 있으면 눈에 띄게, 선택 칸이 비어 있는 것은 문제가 아니다 */
const bundleTone = (slot: BundleSlot) => { const status = bundleStatus(slot); return status === "미업로드" ? "part" : TONE[status]; };

function FileLine({ file, errors }: { file: SourceFileInfo; errors: string[] }) {
  const unchecked = /\.xlsx$/i.test(file.name) && !file.headers && !file.readError;
  return <li><span className="sb-file">{file.name}</span>
    {errors.map(e => <span key={e} className="sb-error">{e}</span>)}
    {unchecked && <span className="sb-muted">열 이름 확인 안 함 (10MB 이상)</span>}</li>;
}

/** runId: 지금 보는 실행(앱 업로드 폴더). undefined는 아직 모른다는 뜻이라 알 때까지 읽지 않고, null은 실행이 없다는 뜻이다 */
export function SourceBoardPanel({ batchKey, year, runId }: { batchKey: string; year: number; runId?: string | null }) {
  const [state, setState] = useState<{ board: SourceBoard; folderMissing: boolean; checkedAt: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [onlyOpen, setOnlyOpen] = useState(true);
  // 읽는 도중에 회차·실행이 바뀌면 먼저 시작한 읽기의 결과는 버린다
  const latest = useRef(0);
  async function refresh() {
    const request = ++latest.current;
    if (runId === undefined) { setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const { files, folderMissing } = await loadSourceFolder(batchKey, runId);
      if (request === latest.current) setState({ board: buildSourceBoard(files, year), folderMissing, checkedAt: new Date().toLocaleTimeString("ko-KR") });
    } catch (e) { if (request === latest.current) setError(errorMessage(e)); }
    finally { if (request === latest.current) setLoading(false); }
  }
  // 회차가 바뀌면 이전 화면을 비운다. 실행이 바뀌면(방금 올린 원본) 화면은 둔 채 다시 읽는다
  useEffect(() => { setState(null); }, [batchKey]);
  useEffect(() => { void refresh(); }, [batchKey, runId]); // eslint-disable-line react-hooks/exhaustive-deps
  const folder = sourceFolder(batchKey);
  const rows = state ? [...state.board.fields].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)) : [];
  const shown = onlyOpen ? rows.filter(r => r.status !== "파일명 미정") : rows;
  const summary = state ? bundleSummary(state.board.bundle) : null;
  const contosoFound = !!state && [...state.board.fields.flatMap(row => row.slots), ...state.board.common].some(slot => slot.files.length > 0);
  return (
    <section className="panel-card sb-wrap" aria-label="원천 파일 현황">
      <div className="panel-head"><div><h2>원천 파일 현황</h2>
        <p>앱으로 올린 원본(지금 보는 실행)과 SharePoint <ExternalLink href={new URL(folder, SITE).href} align="left"><code>{folder.replace(new URL(SITE).pathname, "")}</code></ExternalLink> 폴더의 파일을 함께 봅니다. 변환 묶음은 파일 이름이나 Excel의 열·시트로 역할을 알아보고, Contoso 원본은 Contoso 파일명 그대로 올리면 기술분야별로 맞춰 봅니다. Excel은 첫 행의 열 이름까지 확인합니다.</p></div>
        <button className="btn-secondary" disabled={loading || runId === undefined} onClick={() => void refresh()}>{loading ? "확인 중…" : "다시 확인"}</button></div>
      {error && <p role="alert" className="runtime-error">원천 폴더를 읽지 못했습니다. {error}</p>}
      {!state && !error && <p className="sb-muted">불러오는 중…</p>}
      {state?.folderMissing && <p className="sb-muted">아직 올라온 파일이 없습니다. 원본을 업로드하거나 위 원천 폴더에 파일을 올리면 여기에 표시됩니다.</p>}
      {state && summary && <>
        <div className="sb-common"><h3>앱으로 올린 원본 (변환 묶음)</h3>
          <div className="sb-counts"><span className={`sb-pill ${summary.ready ? "ok" : "part"}`}>필수 {summary.requiredDone}/{summary.requiredTotal} 완료</span>
            <span className="sb-muted">파일 {summary.found}개 · 확인 {state.checkedAt}</span></div>
          <table className="sb-table"><thead><tr><th>역할</th><th>구분</th><th>상태</th><th>파일</th></tr></thead>
            <tbody>{state.board.bundle.map(slot => <tr key={slot.kind}><td>{slot.label}</td><td>{slot.required ? "필수" : "선택"}</td>
              <td><span className={`sb-pill ${bundleTone(slot)}`}>{bundleStatus(slot)}</span></td>
              <td>{slot.files.length > 0 && <ul className="sb-slots">{slot.files.map(f => <FileLine key={f.file.name} file={f.file} errors={f.errors} />)}</ul>}</td></tr>)}</tbody></table>
          <p className="sb-muted">처리에는 Excel 7종과 해설지 Word 1개 이상이 필요합니다. 대조 전용 results(09)는 선택이며, 올리면 응시자 목록과 맞는지만 봅니다.</p></div>
        <details className="sb-common" open={!summary.found || contosoFound}><summary>Contoso 원본 파일 (기술분야별)</summary>
          <div className="sb-counts">{ORDER.map(s => <span key={s} className={`sb-pill ${TONE[s]}`}>{s} {state.board.counts[s]}</span>)}
            <label className="sb-toggle"><input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} /> 파일명 미정 분야 숨기기</label></div>
          <table className="sb-table"><thead><tr><th>기술분야</th><th>상태</th><th>Monito 결과</th><th>문항 Word</th><th>파일</th></tr></thead>
            <tbody>{shown.map(row => {
              const monito = row.slots.filter(s => s.kind !== "word");
              const word = row.slots.find(s => s.kind === "word");
              return <tr key={row.field}><td>{row.field}</td><td><span className={`sb-pill ${TONE[row.status]}`}>{row.status}</span></td>
                <td>{monito.length ? `${monito.filter(s => slotStatus(s) === "완료").length} / ${monito.length}` : row.note}</td>
                <td>{word ? slotStatus(word) : "—"}</td>
                <td>{row.slots.length ? <details><summary>{row.slots.filter(s => s.files.length).length}칸 올라옴</summary><ul className="sb-slots">
                  {row.slots.map(slot => <li key={slot.label}><span className={`sb-pill ${TONE[slotStatus(slot)]}`}>{slotStatus(slot)}</span> {slot.label}
                    {slot.files.length > 0 && <ul>{slot.files.map(f => <FileLine key={f.file.name} file={f.file} errors={f.errors} />)}</ul>}</li>)}</ul></details> : null}</td></tr>;
            })}</tbody></table>
          <div className="sb-common"><h3>회차 공통</h3><ul className="sb-slots">{state.board.common.map(slot => <li key={slot.label}>
            <span className={`sb-pill ${TONE[slotStatus(slot)]}`}>{slotStatus(slot)}</span> {slot.label}
            {slot.files.length > 0 && <ul>{slot.files.map(f => <FileLine key={f.file.name} file={f.file} errors={f.errors} />)}</ul>}</li>)}</ul></div>
        </details>
        {state.board.unclassified.length > 0 && <div className="sb-common"><h3>분류하지 못한 파일 {state.board.unclassified.length}개</h3>
          <p className="sb-muted">변환 묶음 파일명(01_응시자 … 09_results_대조전용)·Contoso 결과 파일명 목록(261026)·문항 Word(CONTOSO_코드_Set…)·인사기본사항·핵심스킬매핑 어디에도 맞지 않습니다. 파일마다 적힌 이유를 보고 파일명을 고쳐 올립니다. 앱은 이름만 보고 분야를 짐작해 넣지 않습니다.</p>
          <ul className="sb-slots">{state.board.unclassified.map(({ file, reason }) => <li key={file.name}><span className="sb-file">{file.name}</span><div className="sb-muted">{reason}</div></li>)}</ul></div>}
      </>}
    </section>
  );
}
