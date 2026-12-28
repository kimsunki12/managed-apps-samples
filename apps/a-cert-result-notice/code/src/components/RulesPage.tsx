import { useEffect, useState } from "react";
import { DEFAULT_RULES, defaultsFor, describeRuleChanges, fromRulesDraft, missingStandardFields, nonVibeWeightProblems, rulesSaveRefusal, toRulesDraft, validateRules, vibeWeightProblems, weightNamesInOrder, type RulesDraft, type RulesRecord } from "../data/rules";
import { errorMessage, loadRulesHistory, saveRules } from "../data/sharepoint";
import { VIBE_FIELDS, VIBE_OFF_YEARS } from "../domain/vibeFields";
import { ConfirmDialog } from "./ConfirmDialog";
import "./rulesPage.css";

/** 「관리」 탭의 「점수 규칙」: 규칙 편집 · 변경 이력. 관리 기능 코드로 연 뒤에만 그려진다(잠금 · 목록은 screens/AdminScreen.tsx, J44 · J49). 스타일은 바깥 .rules-page 아래에서 적용된다 */
export function RulesEditor({ onChanged, disabled }: { onChanged?: () => void; disabled?: boolean }) {
  const [history, setHistory] = useState<RulesRecord[] | null>(null);
  const [draft, setDraft] = useState<RulesDraft>(toRulesDraft(DEFAULT_RULES));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const current = history?.[0]?.rules ?? DEFAULT_RULES;
  // 저장된 규칙에 가중치가 없는 표준 분야명. 저장 이력이 없으면 규칙 파일이 붙지 않아 처리가 멈추지 않으므로 비워 둔다
  const missing = history?.length ? missingStandardFields(current) : [];
  const filled = new Set(missing);
  const names = weightNamesInOrder(draft.weights);
  useEffect(() => {
    let cancelled = false;
    loadRulesHistory().then(rows => { if (!cancelled) { setHistory(rows); setDraft(toRulesDraft(rows[0]?.rules ?? DEFAULT_RULES)); setError(""); } })
      .catch(e => { if (!cancelled) setError(`규칙 조회 실패: ${errorMessage(e)}`); });
    return () => { cancelled = true; };
  }, [tick]);
  const next = fromRulesDraft(draft, current.rulesVersion);
  const fullVibeDraft = vibeWeightProblems(next);
  const reducedNonVibeDraft = nonVibeWeightProblems(next);
  const problems = [...validateRules(next),
    ...(fullVibeDraft.length ? [`바이브 대상 직무(${fullVibeDraft.join(", ")})의 본진단 가중치는 1(100%)로 둘 수 없습니다. 본진단 80%에 바이브 점수를 더하므로 0.8로 적으세요.`] : []),
    ...(reducedNonVibeDraft.length ? [`바이브 대상이 아닌 직무(${reducedNonVibeDraft.join(", ")})의 본진단 가중치는 1(100%)이어야 합니다. 바이브 점수가 없어 본진단만으로 점수를 내므로 1로 적으세요.`] : [])];
  // 이미 저장된 규칙에 바이브 대상 100%가 남아 있으면 그 분야 처리가 VIBE_WEIGHT_NOT_REDUCED로 멈춘다
  const fullVibeSaved = history?.length ? vibeWeightProblems(current) : [];
  // 반대로 바이브 대상이 아닌 직무가 100%가 아니면(J66 때 저장한 SW(BA) 0.8 등, 결정기록 J69) NON_VIBE_WEIGHT_REDUCED로 멈춘다
  const reducedNonVibeSaved = history?.length ? nonVibeWeightProblems(current) : [];
  // 결정기록 J73: 바이브코딩을 반영하지 않는 연도(2026)의 처리는 규칙의 바이브 가중치를 쓰지 않고 모든 직무를 본진단 100%로 계산하므로 위 두 경우에도 멈추지 않는다
  const offYears = VIBE_OFF_YEARS.map(year => `${year}년`).join("·");
  const offYearsNote = VIBE_OFF_YEARS.length ? ` 단 ${offYears} 자료는 바이브를 반영하지 않아 멈추지 않고 본진단 100%로 계산합니다.` : "";
  const changes = describeRuleChanges(current, next);
  // 저장 이력이 없으면 처리를 시작할 수 없다(고정된 규칙이 필요). 값을 바꾸지 않아도 기본값을 v1로 저장할 수 있게 한다
  const firstSave = history !== null && history.length === 0;
  const saveLabel = firstSave ? (changes.length ? "v1로 저장" : "기본값으로 v1 저장") : "새 버전으로 저장";
  const set = (key: keyof Omit<RulesDraft, "weights">, value: string) => setDraft(d => ({ ...d, [key]: value }));
  const weightInput = (track: string) => <label key={track} className="rules-weight">
    <span className="rules-weight-name">{track} 본진단 가중치{filled.has(track) && <em className="rules-filled-tag">기본값으로 채움</em>}</span>
    <input type="number" step="0.05" value={draft.weights[track]}
      onChange={e => setDraft(d => ({ ...d, weights: { ...d.weights, [track]: e.target.value } }))} /></label>;
  async function save() {
    setBusy(true); setError(""); setNotice("");
    try {
      const { rulesVersion: ignored, ...values } = next; void ignored;
      const saved = await saveRules(values, note, current.rulesVersion);
      setNote(""); setNotice(`규칙 v${saved.rules.rulesVersion}을 저장했습니다. 다음 업로드부터 적용되며 이미 처리된 회차는 바뀌지 않습니다.`);
      setTick(t => t + 1); onChanged?.();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <>
    <div className="page-header"><div><div className="eyebrow">운영자 전용 · 결정론적 계산 규칙</div><h2>규칙 편집 · 변경 이력</h2>
      <p>점수·등급·가점·등급 유지는 이 규칙대로 계산되며 사람이 검수하지 않습니다. 변경은 이력으로 남고, 업로드 시점의 버전이 해당 처리에 고정됩니다.</p></div>
      <span className="status-pill neutral">{history === null ? "조회 중" : current.rulesVersion ? `현재 규칙 v${current.rulesVersion}` : "기본값(저장 이력 없음)"}</span></div>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {VIBE_OFF_YEARS.map(year => <section key={year} className="rules-year-notice" role="note">
      <strong>{year}년 바이브 미적용</strong>
      <p>Contoso 결정에 따라 {year}년 처리는 바이브코딩을 반영하지 않습니다. 바이브 대상({VIBE_FIELDS.join("·")})도 다른 직무와 같이 본진단 100%로 계산하며, 아래 바이브 대상 가중치(0.8)는 {year}년 처리에 쓰지 않습니다. {year}년 결과를 위해 규칙을 다시 저장할 필요는 없습니다. 바이브를 반영하는 다른 연도에는 아래 규칙이 그대로 적용됩니다.</p>
    </section>)}
    {firstSave && <section className="rules-missing-alert" role="alert">
      <strong>아직 저장된 규칙이 없어 처리를 시작할 수 없습니다</strong>
      <p>처리는 시작할 때 저장된 규칙 버전을 고정해 씁니다. 아래 기본값을 확인하고 변경 사유를 적어 「{saveLabel}」을 누르세요. 저장한 뒤 처리를 다시 시작하면 됩니다.</p>
    </section>}
    {missing.length > 0 && <section className="rules-missing-alert" role="alert">
      <strong>저장된 규칙 v{current.rulesVersion}에 표준 분야명 {missing.length}개의 가중치가 없습니다</strong>
      <p>처리는 규칙이 붙으면 기준표의 모든 직무 이름이 규칙에 있어야 하고, 없으면 「{missing[0]}: 규칙에 가중치가 없습니다」(INVALID_RULES)로 멈춥니다. 이대로 두면 아래 분야의 자료는 업로드해도 처리가 끝나지 않습니다.</p>
      <p className="rules-missing-names">{missing.join(" · ")}</p>
      <p>규칙 편집에 빠진 이름이 기본값(바이브 대상 {VIBE_FIELDS.join("·")} 0.8 · 그 밖 1)으로 채워져 있습니다. 값을 확인하고 변경 사유를 적어 「새 버전으로 저장」하세요. 저장하면 다음 업로드부터 적용됩니다.</p>
    </section>}
    {fullVibeSaved.length > 0 && <section className="rules-missing-alert" role="alert">
      <strong>저장된 규칙 v{current.rulesVersion}에서 바이브 대상 {fullVibeSaved.join(" · ")}의 본진단 가중치가 1(100%)입니다</strong>
      <p>바이브 대상 직무는 본진단 80%에 바이브 점수를 더합니다. 100%로 두면 점수가 부풀려지므로, 이 분야 자료는 처리가 멈춥니다.{offYearsNote} 아래 편집에서 0.8로 고치고 변경 사유를 적어 「새 버전으로 저장」하세요.</p>
    </section>}
    {reducedNonVibeSaved.length > 0 && <section className="rules-missing-alert" role="alert">
      <strong>저장된 규칙 v{current.rulesVersion}에서 바이브 대상이 아닌 {reducedNonVibeSaved.join(" · ")}의 본진단 가중치가 1(100%)이 아닙니다</strong>
      <p>바이브 대상({VIBE_FIELDS.join("·")})이 아닌 직무는 바이브 점수 없이 본진단 100%로 점수를 냅니다. 그대로 두면 점수가 깎이므로, 이 분야 자료는 처리가 멈춥니다.{offYearsNote} 아래 편집에서 1로 고치고 변경 사유를 적어 「새 버전으로 저장」하세요.</p>
    </section>}
    <div className="split-grid">
      <section className="panel-card"><div className="panel-head"><h2>규칙 편집</h2></div>
        <div className="modal-form">
          {(["Expert", "Advanced", "Basic"] as const).map(g => <label key={g}>{g} 등급 하한 점수<input type="number" value={draft[g]} onChange={e => set(g, e.target.value)} /></label>)}
          <h3 className="rules-weights-head">표준 기술분야명별 본진단 가중치 ({names.standard.length}개)</h3>
          <p className="rules-weights-help">바이브 대상({VIBE_FIELDS.join("·")})은 0.8, 그 밖은 1이 기본값입니다. 저장된 규칙에 없던 이름은 기본값으로 채워 보여 주며 「기본값으로 채움」이 붙습니다.</p>
          {names.standard.map(weightInput)}
          {names.other.length > 0 && <>
            <h3 className="rules-weights-head">그 밖의 이름 ({names.other.length}개)</h3>
            <p className="rules-weights-help">표준 분야명이 아닌 옛 표기 등입니다. 지우지 않고 그대로 둡니다.</p>
            {names.other.map(weightInput)}</>}
          <h3 className="rules-weights-head">가산점 · 점수 상한 · 등급 유지 기간</h3>
          <label>자격증 가산점<input type="number" value={draft.certificateBonus} onChange={e => set("certificateBonus", e.target.value)} /></label>
          <label>최고 점수(상한)<input type="number" value={draft.scoreCap} onChange={e => set("scoreCap", e.target.value)} /></label>
          <label>등급 유지 기간(년)<input type="number" value={draft.retentionYears} onChange={e => set("retentionYears", e.target.value)} /></label>
          <label>변경 사유<input value={note} onChange={e => setNote(e.target.value)} placeholder="예: 고객 확정 기준 반영" /></label>
        </div>
        {problems.map(p => <p key={p} className="runtime-error">{p}</p>)}
        {changes.length > 0 && <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul>}
        <div className="header-actions"><button className="btn-secondary" disabled={busy} onClick={() => setDraft(toRulesDraft(current))}>되돌리기</button>
          <button className="btn-primary" disabled={disabled || busy || history === null || !!problems.length || !!rulesSaveRefusal(!firstSave, changes) || !note.trim()} onClick={() => setAsking(true)}>
            {busy ? "저장 중…" : saveLabel}</button></div>
        {asking && <ConfirmDialog title={firstSave ? "규칙을 v1로 저장할까요?" : "규칙을 새 버전으로 저장할까요?"} confirmLabel={saveLabel} onCancel={() => setAsking(false)}
          onConfirm={() => { setAsking(false); void save(); }}>
          <p>다음 업로드부터 이 규칙으로 점수와 등급을 계산합니다. 이미 처리된 회차는 바뀌지 않습니다.</p>
          {changes.length ? <ul>{changes.map(c => <li key={c}>{c}</li>)}</ul> : <p>바꾼 값 없이 기본값 그대로 v1로 저장합니다.</p>}
          <p>변경 사유: {note.trim()}</p>
        </ConfirmDialog>}
      </section>
      <section className="panel-card"><div className="panel-head"><h2>변경 이력</h2></div>
        {history?.length ? <div className="agent-log-list">{history.map((r, i) => {
          const before = history[i + 1]?.rules ?? defaultsFor(r.rules);
          const diff = describeRuleChanges(before, r.rules);
          return <details key={r.rules.rulesVersion} className="agent-log-item"><summary><div className="agent-log-top"><span className="agent-badge">v{r.rules.rulesVersion}</span><span className="agent-time">{r.savedAt}</span></div><div className="agent-action">{r.note || "사유 없음"}</div></summary>
            <div className="agent-detail">{diff.length ? diff.map(d => <div key={d}>{d}</div>) : "변경 없음"}<br />변경자 {r.savedBy}</div></details>;
        })}</div> : <p>저장된 규칙 변경 이력이 없습니다. 규칙을 v1로 저장해야 처리를 시작할 수 있습니다.</p>}
      </section>
    </div>
  </>;
}
