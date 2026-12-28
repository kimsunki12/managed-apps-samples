// 「관리」 탭: 대시보드 제외(특수 직급) 사번 목록. 이 사번은 결과 대시보드의 대상자 · 응시자에서 빠진다 (domain/dashboard/excludedEmployees.ts)
// 결과지 · Case 판정 · 발송은 바꾸지 않는다. 저장하면 CONTOSO/_settings에 새 버전 파일이 생기고 모든 사용자에게 같은 값이 쓰인다 (data/sharepoint.ts)
import { useEffect, useState } from "react";
import { errorMessage, loadDashboardExcludedHistory, saveDashboardExcluded } from "../data/sharepoint";
import { describeExceptionChanges, employeeNoListText, parseEmployeeNoList } from "../domain/judgingExceptions";
import {
  DASHBOARD_EXCLUDED_SECTION, DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, dashboardExcludedSaveRefusal, dashboardExclusionsLabel, dashboardExclusionsOf,
  type DashboardExcludedRecord,
} from "../domain/dashboard/excludedEmployees";
import { ConfirmDialog } from "./ConfirmDialog";

export function DashboardExcludedEditor({ disabled }: { disabled?: boolean }) {
  const [history, setHistory] = useState<DashboardExcludedRecord[] | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const latest = history?.[0] ?? null;
  const applied = dashboardExclusionsOf(latest);
  useEffect(() => {
    let cancelled = false;
    loadDashboardExcludedHistory().then(rows => {
      if (cancelled) return;
      setHistory(rows); setDraft(employeeNoListText(dashboardExclusionsOf(rows[0] ?? null).employeeNos)); setError("");
    }).catch(e => { if (!cancelled) setError(`대시보드 제외 사번 조회 실패: ${errorMessage(e)} 대시보드는 코드 기본값 ${DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS.length}명을 뺍니다.`); });
    return () => { cancelled = true; };
  }, [tick]);
  const { list, problems } = parseEmployeeNoList(draft);
  const changes = describeExceptionChanges(applied.employeeNos, list);
  const refusal = dashboardExcludedSaveRefusal(!!latest, changes, note, problems);
  const saveLabel = latest ? "새 버전으로 저장" : "v1로 저장";
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const record = await saveDashboardExcluded(draft, note, latest?.version ?? 0);
      setNote(""); setNotice(`대시보드 제외 사번 v${record.version}을 저장했습니다 (${record.employeeNos.length}명). 결과 대시보드를 다시 열면 적용됩니다.`);
      setTick(t => t + 1);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · 결과 대시보드</div><h2>{DASHBOARD_EXCLUDED_SECTION}</h2>
      <p>결과 대시보드의 대상자 · 응시자에서 뺄 특수 직급(KGA · KGP · KGJ) 구성원의 사번을 적습니다. 결과지 · Case 판정 · 발송은 바뀌지 않고, 전체 구성원 다운로드에는 비고(특수 직급 제외)와 함께 남습니다. 저장한 적이 없으면 코드 기본값(Contoso 2026-11-09 전달 {DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS.length}명)을 쓰고, 빈 목록으로 저장하면 아무도 빼지 않습니다.</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : dashboardExclusionsLabel(applied)}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>사번 정하기</h2></div>
        <div className="modal-form">
          <label>대시보드 제외 사번<textarea rows={8} value={draft} disabled={disabled || busy || history === null}
            placeholder="한 줄에 하나씩, 또는 쉼표로 구분" onChange={e => setDraft(e.target.value)} /></label>
          <p className="rules-weights-help">인사기본사항의 사번 그대로 적습니다. 앞의 0과 공백은 무시하고 같은 사번은 한 번만 셉니다. 바뀐 점은 지금 적용 중인 목록과 비교합니다.</p>
          <label>변경 사유<input value={note} onChange={e => setNote(e.target.value)} placeholder="예: Contoso 인재육성팀 특수 직급 명단 통보(날짜)" /></label>
        </div>
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions"><button className="btn-secondary" disabled={busy} onClick={() => setDraft(employeeNoListText(applied.employeeNos))}>되돌리기</button>
          <button className="btn-primary" disabled={disabled || busy || history === null || !!refusal} title={refusal ?? undefined} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title="대시보드 제외 사번을 저장할까요?" confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void save(); }}>
          <p>저장 후 제외 사번 {list.length}명{list.length ? "" : "(제외 없음)"}. 결과 대시보드 집계에서 빠집니다.</p>
          {changes.length ? <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul> : <p>코드 기본값과 같은 목록을 v1로 확정합니다.</p>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const diff = describeExceptionChanges(history[i + 1]?.employeeNos ?? DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS, r.employeeNos);
          return <details key={r.version} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.version}</span><span className="agent-time">{r.savedAt}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "바뀐 사번 없이 저장"}<br />변경자 {r.savedBy}</div></details>;
        })}</div> : <p>저장된 이력이 없습니다. 지금은 코드 기본값 {DEFAULT_DASHBOARD_EXCLUDED_EMPLOYEE_NOS.length}명을 뺍니다.</p>}
      </section>
    </div>
  </>;
}
