// 「관리」 탭: 판정 예외(직무변경) 사번 목록. 이 사번은 Case 판정 ③-0에서 Case E(25년 · 26년 응시 분야 등급 중 높은 등급 반영)로 본다 (domain/caseJudging.ts)
// 판단은 domain/judgingExceptions.ts, 읽기 · 저장은 data/sharepoint.ts. 저장하면 CONTOSO/_settings에 새 버전 파일이 생기고 모든 사용자에게 같은 값이 쓰인다
import { useEffect, useState } from "react";
import { errorMessage, loadJudgingExceptionsHistory, saveJudgingExceptions } from "../data/sharepoint";
import { JUDGING_SECTION, describeExceptionChanges, employeeNoListText, judgingSaveRefusal, parseEmployeeNoList, type JudgingExceptionsRecord } from "../domain/judgingExceptions";
import { ConfirmDialog } from "./ConfirmDialog";

export function JudgingExceptionsEditor({ disabled }: { disabled?: boolean }) {
  const [history, setHistory] = useState<JudgingExceptionsRecord[] | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const latest = history?.[0] ?? null;
  const saved = latest?.jobChangeEmployeeNos ?? [];
  useEffect(() => {
    let cancelled = false;
    loadJudgingExceptionsHistory().then(rows => {
      if (cancelled) return;
      setHistory(rows); setDraft(employeeNoListText(rows[0]?.jobChangeEmployeeNos ?? [])); setError("");
    }).catch(e => { if (!cancelled) setError(`판정 예외 조회 실패: ${errorMessage(e)}`); });
    return () => { cancelled = true; };
  }, [tick]);
  const { list, problems } = parseEmployeeNoList(draft);
  const changes = describeExceptionChanges(saved, list);
  const refusal = judgingSaveRefusal(!!latest, changes, note, problems);
  const saveLabel = latest ? "새 버전으로 저장" : "v1로 저장";
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const record = await saveJudgingExceptions(draft, note, latest?.version ?? 0);
      setNote(""); setNotice(`판정 예외 v${record.version}을 저장했습니다 (${record.jobChangeEmployeeNos.length}명). 지금부터 여는 결과지 · 검수 화면에 적용됩니다. 이미 저장한 결과지 PDF는 다시 만들어야 바뀝니다.`);
      setTick(t => t + 1);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · Case 판정</div><h2>{JUDGING_SECTION}</h2>
      <p>평가 대상자인 26년 응시자 중 직무가 바뀌었지만 이전 직무 분야로 응시해 응시 분야와 주 기술분야가 다른 사람의 사번을 적습니다. 이 사람은 주 직무 신청여부와 관계없이 Case E가 되고, 26년 응시 분야 등급을 인정해 25년 등급과 비교한 뒤 둘 중 높은 등급을 반영합니다(같으면 26년). 저장한 적이 없으면 예외 없이 판정합니다.</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : latest ? `저장된 설정 v${latest.version} · ${saved.length}명` : "예외 없음 (저장 이력 없음)"}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>사번 정하기</h2></div>
        <div className="modal-form">
          <label>직무변경 예외 사번<textarea rows={8} value={draft} disabled={disabled || busy || history === null}
            placeholder="한 줄에 하나씩, 또는 쉼표로 구분" onChange={e => setDraft(e.target.value)} /></label>
          <p className="rules-weights-help">인사기본사항의 사번 그대로 적습니다. 앞의 0과 공백은 무시하고 같은 사번은 한 번만 셉니다. 평가 대상이 아니거나 26년에 응시하지 않은 사람은 적어도 Case E가 되지 않습니다.</p>
          <label>변경 사유<input value={note} onChange={e => setNote(e.target.value)} placeholder="예: Contoso 인재육성팀 직무변경자 통보(날짜)" /></label>
        </div>
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions"><button className="btn-secondary" disabled={busy} onClick={() => setDraft(employeeNoListText(saved))}>되돌리기</button>
          <button className="btn-primary" disabled={disabled || busy || history === null || !!refusal} title={refusal ?? undefined} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title="판정 예외를 저장할까요?" confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void save(); }}>
          <p>저장 후 예외 사번 {list.length}명. 지금부터 여는 결과지 · 검수 화면의 Case 판정에 쓰입니다.</p>
          {changes.length ? <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul> : <p>예외 없음으로 v1을 저장합니다.</p>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const diff = describeExceptionChanges(history[i + 1]?.jobChangeEmployeeNos ?? [], r.jobChangeEmployeeNos);
          return <details key={r.version} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.version}</span><span className="agent-time">{r.savedAt}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "예외 없음으로 저장"}<br />변경자 {r.savedBy}</div></details>;
        })}</div> : <p>저장된 이력이 없습니다. 지금은 예외 없이 판정합니다.</p>}
      </section>
    </div>
  </>;
}
