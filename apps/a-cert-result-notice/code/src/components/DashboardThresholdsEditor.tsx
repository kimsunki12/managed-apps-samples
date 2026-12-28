// 「관리」 탭: 대시보드 기준값. 직급 Target · 점수 분포 구간은 여기서 고치고, 등급 하한 · 바이브 반영 비율은 「점수 규칙」 값을 읽기 전용으로 보여 준다
// (domain/dashboard/dashboardThresholds.ts). 화면 · 카드 다운로드 · 전체 구성원 다운로드가 같은 값을 읽는다. 결과지 Target과 처리 값은 바뀌지 않는다
import { useEffect, useState } from "react";
import { errorMessage, loadDashboardThresholdsHistory, loadRulesHistory, saveDashboardThresholds } from "../data/sharepoint";
import { RANK_TIERS, type RankTier, type TargetGrade } from "../domain/dashboard/contract";
import {
  DASHBOARD_THRESHOLDS_SECTION, DEFAULT_DASHBOARD_THRESHOLDS, TARGET_GRADES, dashboardThresholdsLabel, dashboardThresholdsOf, dashboardThresholdsSaveRefusal,
  describeThresholdChanges, parseScoreBinEdges, processingThresholdsLabel, processingThresholdsOf, processingThresholdsOnError, scoreBinEdgesText,
  thresholdProblems, vibeShownInYear, type DashboardThresholdsRecord, type ProcessingThresholds,
} from "../domain/dashboard/dashboardThresholds";
import { ConfirmDialog } from "./ConfirmDialog";

/** year: 기준 연도(바이브 미적용 연도면 반영 비율 대신 「바이브 미적용(본진단 100%)」을 보인다) */
export function DashboardThresholdsEditor({ disabled, year }: { disabled?: boolean; year?: number }) {
  const [history, setHistory] = useState<DashboardThresholdsRecord[] | null>(null);
  const [processing, setProcessing] = useState<ProcessingThresholds | null>(null);
  const [targets, setTargets] = useState<Record<RankTier, TargetGrade>>({ ...DEFAULT_DASHBOARD_THRESHOLDS.tierTargets });
  const [edgesText, setEdgesText] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const latest = history?.[0] ?? null;
  const applied = dashboardThresholdsOf(latest);
  const reset = (rec: DashboardThresholdsRecord | null) => {
    const a = dashboardThresholdsOf(rec);
    setTargets({ ...a.tierTargets }); setEdgesText(scoreBinEdgesText(a.scoreBinEdges));
  };
  useEffect(() => {
    let cancelled = false;
    loadDashboardThresholdsHistory().then(rows => {
      if (cancelled) return;
      setHistory(rows); reset(rows[0] ?? null); setError("");
    }).catch(e => { if (!cancelled) setError(`대시보드 기준값 조회 실패: ${errorMessage(e)} 대시보드는 코드 기본값을 씁니다.`); });
    loadRulesHistory().then(rows => { if (!cancelled) setProcessing(processingThresholdsOf(rows[0]?.rules ?? null)); })
      .catch(e => { if (!cancelled) setProcessing(processingThresholdsOnError(errorMessage(e))); });
    return () => { cancelled = true; };
  }, [tick]);
  const parsed = parseScoreBinEdges(edgesText);
  const values = { tierTargets: targets, scoreBinEdges: parsed.edges };
  const problems = parsed.problems.length ? parsed.problems : thresholdProblems(values);
  const changes = problems.length ? [] : describeThresholdChanges(applied, values);
  const refusal = dashboardThresholdsSaveRefusal(!!latest, changes, note, problems);
  const saveLabel = latest ? "새 버전으로 저장" : "v1로 저장";
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const record = await saveDashboardThresholds(values, note, latest?.version ?? 0);
      setNote(""); setNotice(`대시보드 기준값 v${record.version}을 저장했습니다. 결과 대시보드를 다시 열면 적용됩니다.`);
      setTick(t => t + 1);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const locked = disabled || busy || history === null;
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · 결과 대시보드</div><h2>{DASHBOARD_THRESHOLDS_SECTION}</h2>
      <p>결과 대시보드 산식의 기준값입니다. 직급 Target과 점수 분포 구간은 여기서 고치고, 화면 · 카드 데이터 다운로드 · 전체 구성원 다운로드가 같은 값을 씁니다. 결과지의 Target과 처리 결과는 바뀌지 않습니다. 저장한 적이 없으면 코드 기본값을 씁니다.</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : dashboardThresholdsLabel(applied)}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>기준값 정하기</h2></div>
        <div className="modal-form">
          {RANK_TIERS.map(tier => <label key={tier}>{tier} Target
            <select value={targets[tier]} disabled={locked} onChange={e => setTargets(t => ({ ...t, [tier]: e.target.value as TargetGrade }))}>
              {TARGET_GRADES.map(g => <option key={g} value={g}>{g}</option>)}
            </select></label>)}
          <p className="rules-weights-help">리더(경력경로 Manager)는 Professional로 셉니다. 코드 기본값: Jr.Specialist · Specialist Basic, Professional Advanced.</p>
          <label>점수 분포 구간 경계<input value={edgesText} disabled={locked} onChange={e => setEdgesText(e.target.value)} placeholder="예: 0, 20, 40, 60, 80, 100" /></label>
          <p className="rules-weights-help">0에서 시작해 100에서 끝나는 정수를 작은 값부터 쉼표로 적습니다. 구간은 [앞, 뒤)이고 마지막 구간만 100을 포함합니다. ② 점수 분포의 「등급 구간」 보기는 아래 등급 하한을 씁니다. 코드 기본값: 20점 단위(0 · 20 · 40 · 60 · 80 · 100).</p>
          <label>변경 사유<input value={note} onChange={e => setNote(e.target.value)} placeholder="예: Contoso 인재육성팀 요청(날짜)" /></label>
        </div>
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions"><button className="btn-secondary" disabled={busy} onClick={() => reset(latest)}>되돌리기</button>
          <button className="btn-primary" disabled={locked || !!refusal} title={refusal ?? undefined} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title="대시보드 기준값을 저장할까요?" confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void save(); }}>
          {changes.length ? <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul> : <p>코드 기본값과 같은 값을 v1로 확정합니다.</p>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
        <div className="panel-head"><h2>처리 기준표 값(읽기 전용)</h2></div>
        <p className="rules-weights-help">등급 하한과 바이브코딩 반영 비율은 결과지 · 처리와 같아야 하므로 여기서 고치지 않습니다. 「점수 규칙」 최신 저장본을 그대로 씁니다.</p>
        {processing === null ? <p>조회 중</p> : <>
          {processing.error && <p role="alert" className="runtime-error">점수 규칙을 읽지 못해 기본값을 보여 줍니다. 원인: {processing.error}</p>}
          <p>{processingThresholdsLabel(processing, year)}</p>
          {vibeShownInYear(year) && processing.vibeWeights.length > 0 && <p className="rules-weights-help">바이브 대상: {processing.vibeWeights.map(v => `${v.field} ${Math.round(v.weight * 1000) / 10}%`).join(", ")}</p>}
        </>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const diff = describeThresholdChanges(history[i + 1] ?? DEFAULT_DASHBOARD_THRESHOLDS, r);
          return <details key={r.version} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.version}</span><span className="agent-time">{r.savedAt}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "바뀐 값 없이 저장"}<br />변경자 {r.savedBy}</div></details>;
        })}</div> : <p>저장된 이력이 없습니다. 지금은 코드 기본값을 씁니다.</p>}
      </section>
    </div>
  </>;
}
