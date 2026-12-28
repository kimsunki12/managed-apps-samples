// 회차 삭제 화면 (J33 · J87): 지울 회차를 체크 목록에서 여러 개(다른 차수도 함께) 고르고, 「삭제 전 확인」으로 회차마다 하나씩 읽기만 해서
// 회차별 요약(지울 항목 합계 · 발송 이력 · 경고 · 막는 이유)을 보여 준다. 막힌 회차는 자동으로 빠지고, 확인 문구를 그대로 입력해야 「영구 삭제」가 켜진다.
// 판단은 domain/roundDelete.ts, 읽기와 지우기는 data/roundDelete.ts(회차 하나 단위). 이 파일은 함수를 props로 받아 보여 주기만 한다
import { useEffect, useMemo, useState } from "react";
import {
  batchConfirmMatches, checkBlocks, confirmPrompt, countTotal, deletableKeys, deleteRounds, roundDeleteGroups, surveyRounds,
  type BatchDeleteResult, type DeleteOutcome, type RoundCheck,
} from "../domain/roundDelete";
import { batchKeyLabel } from "../domain/roundGroups";
import type { RoundSurvey } from "../data/roundDelete";
import type { BatchRound } from "../data/store";
import "./roundDelete.css";

interface Props {
  /** 체크 목록에 올릴 회차 (형식이 아닌 키 = 샘플 · 시연 회차는 목록에서 빠진다) */
  rounds: readonly Pick<BatchRound, "id" | "year" | "round">[];
  /** 처음에 체크해 둘 회차(지금 보고 있는 회차). 샘플(읽기 전용) 화면이면 null */
  batchKey: string | null;
  /** 다른 작업이 진행 중이거나 읽기 오류가 있어 지금은 시작할 수 없는 이유 */
  blockedReason?: string;
  survey: (key: string, onProgress: (message: string) => void) => Promise<RoundSurvey>;
  remove: (key: string, typedKey: string, onProgress: (message: string) => void) => Promise<DeleteOutcome>;
  /** 삭제가 진행되는 동안 true (바깥 화면의 자동 새로고침을 멈춘다) */
  onWorking?: (working: boolean) => void;
  /** 회차 하나를 다 지울 때마다 부른다 (목록에서 뺀다) */
  onDeleted: (key: string, deleted: Record<string, number>) => void;
}

const sentText = (s: RoundSurvey["sent"]) => !s.sent ? "발송 없음" : `발송 ${s.sent}건 ${s.other === 0 && !s.truncated ? "(테스트)" : "(실제일 수 있음)"}`;

export function RoundDeletePanel({ rounds, batchKey, blockedReason, survey, remove, onWorking, onDeleted }: Props) {
  const groups = useMemo(() => roundDeleteGroups(rounds), [rounds]);
  const allKeys = useMemo(() => groups.flatMap(g => g.keys), [groups]);
  const [selected, setSelected] = useState<string[]>(() => (batchKey && allKeys.includes(batchKey) ? [batchKey] : []));
  const [checks, setChecks] = useState<RoundCheck<RoundSurvey>[] | null>(null);
  const [typed, setTyped] = useState("");
  const [progress, setProgress] = useState("");
  const [working, setWorking] = useState<"" | "survey" | "delete">("");
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<BatchDeleteResult | null>(null);

  // 목록에서 사라진 회차(지운 회차 · 다른 곳에서 사라진 회차)는 체크에서도 뺀다
  useEffect(() => { setSelected(keys => keys.filter(k => allKeys.includes(k))); }, [allKeys]);

  const stop = blockedReason ?? "";
  const picked = allKeys.filter(k => selected.includes(k));
  const toDelete = checks ? deletableKeys(checks) : [];
  const blocked = checks ? checks.filter(c => checkBlocks(c).length) : [];
  const canDelete = !!checks && toDelete.length > 0 && !working && !stop && batchConfirmMatches(typed, toDelete);

  // 조사한 뒤 체크를 바꾸면 조사 결과를 버리고 다시 확인하게 한다
  function pick(keys: string[], on: boolean) {
    if (working) return;
    setSelected(cur => on ? [...new Set([...cur, ...keys])] : cur.filter(k => !keys.includes(k)));
    setChecks(null); setTyped(""); setError("");
  }

  async function check() {
    if (working || stop || !picked.length) return;
    setWorking("survey"); setError(""); setOutcome(null); setTyped(""); setChecks(null);
    try {
      setChecks(await surveyRounds(picked, survey, (n, total, key, message) => setProgress(`확인 중 ${n}/${total} · ${batchKeyLabel(key)}${message ? ` · ${message}` : ""}`)));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWorking(""); setProgress(""); }
  }

  async function destroy() {
    if (!canDelete) return;
    const keys = toDelete;
    setWorking("delete"); setError(""); setOutcome(null); onWorking?.(true);
    try {
      setOutcome(await deleteRounds(keys, remove, {
        onStep: (n, total, key, message) => setProgress(`지우는 중 ${n}/${total} · ${batchKeyLabel(key)}${message ? ` · ${message}` : ""}`),
        onDeleted,
      }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWorking(""); setProgress(""); setChecks(null); setTyped(""); onWorking?.(false); }
  }

  return <section className="panel-card rd-wrap" aria-label="회차 삭제">
    <div className="rd-head">
      <div><h2>회차 삭제</h2>
        <p className="rd-help">고른 회차의 처리 자료를 모두 지워 같은 회차 번호를 다시 쓸 수 있게 합니다. 여러 회차 · 여러 차수를 함께 고를 수 있습니다. 해설지 링크와 고르지 않은 회차의 자료는 지우지 않습니다.</p></div>
      <button className="btn-secondary" disabled={!!working || !!stop || !picked.length} onClick={() => void check()}>{working === "survey" ? "확인 중…" : `삭제 전 확인${picked.length ? ` (${picked.length}개)` : ""}`}</button>
    </div>
    {stop && <p className="rd-note">{stop}</p>}
    {!groups.length ? <p className="rd-note">지울 수 있는 실제 회차가 없습니다. 읽기 전용 샘플 회차는 목록에 나오지 않습니다.</p>
      : <div className="rd-pick" role="group" aria-label="지울 회차 고르기">{groups.map(g => {
        const on = g.keys.filter(k => selected.includes(k)).length;
        return <fieldset key={g.roundKey} className="rd-group" disabled={!!working}>
          <legend><label className="rd-all"><input type="checkbox" checked={on === g.keys.length} ref={el => { if (el) el.indeterminate = on > 0 && on < g.keys.length; }}
            onChange={e => pick(g.keys, e.target.checked)} /> {g.label} <span className="rd-sub">차수 전체 선택 ({on}/{g.keys.length})</span></label></legend>
          {g.keys.map(k => <label key={k} className="rd-item"><input type="checkbox" checked={selected.includes(k)} onChange={e => pick([k], e.target.checked)} /> {batchKeyLabel(k)} <code className="rd-key">{k}</code></label>)}
        </fieldset>;
      })}</div>}
    {progress && <p className="rd-note" role="status">{progress}</p>}
    {error && <div className="rd-error" role="alert">{error}</div>}
    {outcome && <div className={outcome.failed ? "rd-error" : "rd-done"} role={outcome.failed ? "alert" : "status"}>
      <b>{outcome.failed ? "지우다가 멈췄습니다" : `${outcome.deleted.length}개 회차를 지웠습니다`}</b>
      <ul>
        <li>지운 회차: {outcome.deleted.length ? outcome.deleted.map(d => batchKeyLabel(d.key)).join(", ") : "없음"}</li>
        {outcome.failed && <li>실패한 회차: {batchKeyLabel(outcome.failed.key)} · {outcome.failed.message}</li>}
        {outcome.failed && <li>남은 회차(손대지 않음): {outcome.remaining.length ? outcome.remaining.map(batchKeyLabel).join(", ") : "없음"}</li>}
      </ul>
      <p className="rd-sub">남은 자료가 없는지 「삭제 전 확인」을 다시 눌러 확인하세요.</p>
    </div>}
    {checks && <>
      <div className="rd-rounds">{checks.map(c => {
        const reasons = checkBlocks(c);
        return <details key={c.key} className={`rd-round${reasons.length ? " is-blocked" : ""}`}>
          <summary>
            <span className="rd-round-name">{batchKeyLabel(c.key)}</span>
            <span className="rd-num">{c.survey ? `지울 항목 ${countTotal(c.survey.counts)}건` : "건수 모름"}</span>
            <span>{c.survey ? sentText(c.survey.sent) : ""}</span>
            <span>{c.survey?.warnings.length ? `경고 ${c.survey.warnings.length}건` : ""}</span>
            <span className={reasons.length ? "rd-tag-block" : "rd-tag-ok"}>{reasons.length ? `막힘: ${reasons.join(" / ")}` : "지울 대상"}</span>
          </summary>
          {c.survey && <div className="rd-scroll"><table className="rd-table"><thead><tr><th>지울 항목</th><th className="rd-num">건수</th><th>참고</th></tr></thead>
            <tbody>{c.survey.counts.map(line => <tr key={line.label}><td>{line.label}</td><td className="rd-num">{line.count ?? "확인 불가"}</td><td className="rd-sub">{line.note ?? ""}</td></tr>)}</tbody></table></div>}
          {c.survey?.warnings.length ? <div className="rd-warn"><b>진행 중인 상태가 남아 있습니다</b><ul>{c.survey.warnings.map(w => <li key={w}>{w}</li>)}</ul>
            <p className="rd-sub">처리 흐름이 아직 실행 중이면 지운 뒤에도 잠시 행을 다시 쓸 수 있습니다. 먼저 처리 취소를 요청하고 잠시 기다린 뒤 지우면 안전합니다.</p></div> : null}
        </details>;
      })}</div>
      {blocked.length > 0 && <p className="rd-note">막는 이유가 있는 회차 {blocked.length}개({blocked.map(c => batchKeyLabel(c.key)).join(", ")})는 지우지 않습니다.</p>}
      {!toDelete.length
        ? <div className="rd-error" role="alert"><b>지금은 지울 수 있는 회차가 없습니다</b></div>
        : <div className="rd-confirm">
          <label htmlFor="rd-typed">{toDelete.length === 1
            ? <>되돌릴 수 없습니다. 지우려면 회차 키 <b className="rd-key">{toDelete[0]}</b> 를 그대로 입력하세요.</>
            : <>되돌릴 수 없습니다. {toDelete.map(batchKeyLabel).join(", ")}를 지우려면 <b className="rd-key">{confirmPrompt(toDelete)}</b> 를 그대로 입력하세요.</>}</label>
          <div className="rd-row">
            <input id="rd-typed" value={typed} autoComplete="off" spellCheck={false} disabled={!!working} onChange={e => setTyped(e.target.value)} placeholder={confirmPrompt(toDelete)} />
            <button className="rd-danger" disabled={!canDelete} onClick={() => void destroy()}>{working === "delete" ? "지우는 중…" : "영구 삭제"}</button>
          </div>
          <p className="rd-sub">회차를 하나씩 순서대로 지우고, 하나라도 실패하면 거기서 멈춥니다. 지운 자료는 SharePoint 휴지통으로 가며, 앱에서는 되돌릴 수 없습니다.</p>
        </div>}
    </>}
  </section>;
}
