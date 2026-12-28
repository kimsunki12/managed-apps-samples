// 원본 직접 업로드의 「확인 화면」: 분야별 표를 보고 처리할 분야를 체크한 뒤 「확정」한다.
// 규칙은 모두 src/domain/intake.ts에 있고, 이 파일은 보여 주고 누른 것을 넘기기만 한다. 「확정」 전에는 회차 키를 만들지 않는다.
import { useEffect, useMemo, useState } from "react";
import {
  checkAllVisible, blockReasons, confirmIntake, confirmProblems, criteriaProblems, effectiveExamDate, emptySelection, excludedTotal,
  fixedPlanSource, setExamDate, summarize, toggleRow, uncheckAll, visibleRows,
  type BatchRequest, type ConfirmOutcome, type IntakePlan, type IntakeSource,
} from "../domain/intake";
import "./intakeConfirm.css";
import { IntakeInboxTable } from "./IntakeInboxTable";
import type { InboxSource } from "../domain/intakeInbox";
import { convertedPlanSource, type ConversionInput, type ConversionRunner } from "../domain/intakeConvert";

interface Props {
  appCriteria: string;
  existingKeys: ReadonlySet<string>;
  /** 확정이 실제로 회차를 만들 수 있는지. 읽기 전용 화면이면 false(이유를 writeBlockedReason에 적는다) */
  create: ((request: BatchRequest) => Promise<unknown>) | null;
  writeBlockedReason?: string;
  onCreated?: (keys: string[]) => void;
  /** 시험 · 화면 확인용으로 확인표를 미리 넣을 때 */
  initialSource?: IntakeSource;
  /** 접수 폴더(문서함) 입구. 있으면 확인표 위에 「업로드 현황」 표를 보인다 */
  inbox?: InboxSource;
  /** 「변환 시작」에 쓸 변환 실행기. undefined면 단추를 아예 숨기고, null이면 단추는 보이되 눌 수 없다(실행 위치를 아직 연결하지 않음) */
  converter?: ConversionRunner | null;
}

export function IntakeConfirmPanel({ appCriteria, existingKeys, create, writeBlockedReason, onCreated, initialSource, inbox, converter }: Props) {
  const [plan, setPlan] = useState<IntakePlan | null>(null);
  const [sourceLabel, setSourceLabel] = useState("");
  const [loadError, setLoadError] = useState("");
  const [selection, setSelection] = useState(emptySelection());
  const [query, setQuery] = useState("");
  const [readyOnly, setReadyOnly] = useState(false);
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState<ConfirmOutcome | null>(null);
  const [converting, setConverting] = useState(false);

  async function startConversion(input: ConversionInput) {
    if (!converter || converting) return;
    setConverting(true);
    try { await open(convertedPlanSource(converter, input)); } finally { setConverting(false); }
  }

  async function open(source: IntakeSource) {
    setLoadError(""); setOutcome(null); setSelection(emptySelection());
    try {
      setPlan(await source.readPlan());
      setSourceLabel(source.label);
    } catch (error) {
      setPlan(null);
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    let raw: unknown;
    try { raw = JSON.parse(await file.text()); } catch { setPlan(null); setLoadError("확인표 파일을 읽을 수 없습니다. 변환기가 만든 확인표(.json)를 고르세요."); return; }
    await open(fixedPlanSource(raw, file.name));
  }

  useEffect(() => { if (initialSource) void open(initialSource); }, [initialSource]);
  const rows = useMemo(() => plan ? visibleRows(plan, { query, readyOnly }, existingKeys) : [], [plan, query, readyOnly, existingKeys]);

  const summary = plan ? summarize(plan, selection) : null;
  const criteria = plan ? criteriaProblems(plan, appCriteria) : [];
  const problems = plan ? confirmProblems(plan, selection, existingKeys) : [];
  const stop = criteria.length ? criteria[0] : !create ? writeBlockedReason ?? "지금은 회차를 만들 수 없습니다." : "";
  const canConfirm = !!plan && !working && !stop && !problems.length;

  async function confirm() {
    if (!plan || !create || !canConfirm) return;
    setWorking(true); setOutcome(null);
    try {
      const result = await confirmIntake(plan, selection, existingKeys, create);
      setOutcome(result);
      if (result.status === "done") {
        setSelection(emptySelection());
        if (result.created.length) onCreated?.(result.created);
      }
    } finally { setWorking(false); }
  }

  return (
    <section className="panel-card ix-wrap" aria-label="원본 확인">
      <div className="ix-head">
        <div>
          <h2>원본 확인 · 처리할 분야 고르기</h2>
          <p className="ix-help">원본에서 읽은 분야별 현황입니다. 처리할 분야를 체크하고 「확정」을 누르면 그 분야만 회차가 만들어집니다. 확정 전에는 아무것도 만들어지지 않습니다.</p>
        </div>
        <label className="btn-secondary ix-file">확인표 파일 열기<input type="file" accept=".json" hidden onChange={event => { void chooseFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
      </div>
      {inbox && <IntakeInboxTable source={inbox} plan={plan} convert={converter === undefined ? undefined : { runner: converter, busy: converting, start: input => void startConversion(input) }} />}
      {loadError && <p role="alert" className="ix-error">{loadError}</p>}
      {!plan && !loadError && <p className="ix-empty">아직 불러온 원본이 없습니다. 변환기가 만든 확인표 파일을 열면 분야별 현황이 표로 나옵니다.</p>}
      {plan && <>
        <p className="ix-source">{sourceLabel} · {plan.year}년 · 기준표 버전 {plan.criteriaVersion}</p>
        {criteria.length > 0 && <div role="alert" className="ix-error">{criteria.map(item => <div key={item}>{item}</div>)}<div>버전이 다르면 처리 결과를 앱이 받지 않으므로 확정할 수 없습니다.</div></div>}
        <div className="ix-tools">
          <input type="search" placeholder="분야 검색 (예: sw web)" value={query} onChange={event => setQuery(event.target.value)} aria-label="분야 검색" />
          <label className="ix-check"><input type="checkbox" checked={readyOnly} onChange={event => setReadyOnly(event.target.checked)} />처리 가능만 보기</label>
          <button className="btn-secondary" onClick={() => setSelection(checkAllVisible(plan, selection, rows, existingKeys))}>보이는 처리 가능 분야 모두 체크</button>
          <button className="btn-secondary" onClick={() => setSelection(uncheckAll(selection))} disabled={!selection.checked.length}>체크 모두 해제</button>
        </div>
        <div className="ix-scroll">
          <table className="ix-table">
            <thead><tr><th></th><th>분야</th><th>처리 인원</th><th>신청 제외</th><th>파일 상태</th><th>기준표</th><th>시험일</th></tr></thead>
            <tbody>
              {rows.map(row => {
                const reasons = blockReasons(plan, row, existingKeys);
                const blocked = reasons.length > 0;
                const checked = selection.checked.includes(row.key);
                const excluded = excludedTotal(row);
                return (
                  <tr key={row.key} className={blocked ? "blocked" : checked ? "on" : ""}>
                    <td><input type="checkbox" checked={checked} disabled={blocked} aria-label={`${row.label} 처리`} onChange={() => setSelection(toggleRow(plan, selection, row.key, existingKeys))} /></td>
                    <td><b>{row.label}</b><div className="ix-key">{row.key}</div></td>
                    <td>{row.headcount}명</td>
                    <td>{excluded ? <>{excluded}명{row.excluded.took ? <span className="ix-warn"> · 응시 {row.excluded.took}명 포함</span> : null}</> : "-"}</td>
                    <td>{blocked ? <span className="ix-bad">{reasons.map(reason => <div key={reason}>{reason}</div>)}</span> : <span className="ix-ok">준비됨</span>}{row.notes.length ? <div className="ix-note">{row.notes.join(" · ")}</div> : null}</td>
                    <td className="ix-mono">{row.criteriaVersion ?? "-"}</td>
                    <td><input type="date" value={effectiveExamDate(row, selection)} disabled={blocked} aria-label={`${row.label} 시험일`} onChange={event => setSelection(setExamDate(selection, row.key, event.target.value))} /></td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={7} className="ix-empty">조건에 맞는 분야가 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="ix-foot">
          <div>
            <b>{summary?.checked ?? 0}개 분야 선택 · 처리 인원 {summary?.headcount ?? 0}명</b>
            {summary && summary.excluded > 0 && <span> · 신청 제외 {summary.excluded}명{summary.excludedTook ? ` (이 중 응시 ${summary.excludedTook}명)` : ""}</span>}
            {selection.checked.length > 0 && problems.length > 0 && <ul className="ix-problems">{problems.map(item => <li key={item}>{item}</li>)}</ul>}
            {stop && <div className="ix-bad">{stop}</div>}
          </div>
          <button className="btn-primary" disabled={!canConfirm} onClick={() => void confirm()}>{working ? "회차 만드는 중…" : "확정 · 선택한 분야 회차 만들기"}</button>
        </div>
        {outcome?.status === "refused" && <ul role="alert" className="ix-error">{outcome.problems.map(item => <li key={item}>{item}</li>)}</ul>}
        {outcome?.status === "done" && <div className="ix-done" role="status">
          {outcome.created.length > 0 && <div>회차 {outcome.created.length}개를 만들었습니다: {outcome.created.join(" · ")}</div>}
          {outcome.failed.map(item => <div key={item.key} className="ix-bad">{item.key}: {item.message}</div>)}
        </div>}
      </>}
    </section>
  );
}
