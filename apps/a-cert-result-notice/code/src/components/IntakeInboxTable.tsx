// 「업로드 현황」: Contoso가 SharePoint 원천 폴더(`원천/<회차>/<분야>`)에 올린 원본이 분야·차수마다 도착했는지, 언제 올렸는지를 보여 준다. 읽기만 하며 아무것도 만들지 않는다.
// 이 아래 확인표 · 확정(IntakeConfirmPanel)은 같은 화면에서 이어진다. 폴더를 읽는 일은 InboxSource가 하므로 여기서 SharePoint를 직접 부르지 않는다.
import { useEffect, useMemo, useRef, useState } from "react";
import type { IntakePlan } from "../domain/intake";
import { autoProcessKeys } from "../domain/intakeStart";
import {
  INBOX_ROLES, UNSORTED_FOLDER, formatUploadedAt, inboxRoundTable, inboxSummary, readInboxIndex, readInboxRound, unsortedReason, visibleInboxRows,
  type InboxCell, type InboxIndex, type InboxRound, type InboxSource, type InboxTable,
} from "../domain/intakeInbox";
  import { INBOX_ROLE_LABEL as ROLE_LABEL, buildConversionInput, conversionBlockReasons, conversionCommonReasons, processingCommonReasons, type ConversionInput, type ConversionRunner } from "../domain/intakeConvert";
import { autoStartPlan, detectChanges, parseSignatureBook, recordSignatures, signaturesOf, type SignatureBook } from "../domain/intakeAutoStart";
import { ACTIVE_RUN_LABEL, activeRunNote, sameActiveRuns, splitByActiveRun, type ActiveRuns } from "../domain/intakeActiveRuns";
import { useAutoProcess } from "./useAutoProcess";
import { UPLOAD_STEPS } from "../domain/uploadSteps";
import { gatedInterval, screenGate } from "../domain/pollPlan";

const BOOK_KEY = "contoso.intake.lastConversion";
function readBook(): SignatureBook {
  try { return parseSignatureBook(window.localStorage.getItem(BOOK_KEY)); } catch { return {}; }
}
function writeBook(book: SignatureBook) {
  try { window.localStorage.setItem(BOOK_KEY, JSON.stringify(book)); } catch { /* 저장이 막혀도 이 화면 안에서는 되풀이하지 않는다(메모리 장부) */ }
}

const STATE_CLASS: Record<string, string> = { 도착: "ok", 누락: "bad", 오류: "bad", 중복: "bad", "필요 시": "muted", "필요 없음": "muted" };

/** 「처리 시작」 한 번의 진행 · 결과(처리 모드). problems가 있으면 회차는 하나도 만들지 않은 것이다 */
export interface ProcessStatus {
  message: string;
  problems: string[];
  created: string[];
  failed: { key: string; message: string }[];
}

/**
 * 「변환 시작」(기본) 또는 「처리 시작」(mode "process") 연결.
 * 기본 모드: runner가 null이면 단추는 보이되 눌 수 없다(변환 실행 위치를 아직 연결하지 않은 상태).
 * 처리 모드: 변환 → 확인표 검사 → 회차 만들기 → 처리 요청을 process가 한 번에 한다. lockedReason이 있으면 단추를 잠그고 이유를 보인다
 */
export interface ConvertControl {
  runner: ConversionRunner | null;
  busy: boolean;
  start(input: ConversionInput): void;
  mode?: "convert" | "process";
  lockedReason?: string | null;
  process?(round: InboxRound, table: InboxTable, keys: string[]): void;
  /** 이미 있는 회차 키(자동 시작이 겹치는 키를 건드리지 않도록) */
  existingKeys?(): ReadonlySet<string>;
  /** 처리 중이거나 검수를 기다리는 실행이 있는 분야(앱 없이 흐름이 시작한 것 포함). 읽기만 한다. 읽지 못하면 던진다(표는 직전 상태를 두고 알림만 보인다) */
  activeRuns?(): Promise<ActiveRuns>;
  status?: ProcessStatus | null;
  /** 원본 그대로 방식(J55): 변환은 처리 Agent가 하고, 시험일(J60)도 Agent가 원본에서 정한다. 사람은 아무것도 적지 않는다. 기준 정보 통합파일은 필요 없다 */
  raw?: true;
  /** 앱 안 처리(appRunner)로 시작한다(raw와 함께 켜진다). 앱이 직접 변환·채점하므로 기준 정보 통합파일이 필요하고, 안내 문구도 다르다 */
  app?: true;
}

function Cell({ cell }: { cell: InboxCell }) {
  return (
    <td className="ix-inbox-cell" title={cell.files.join("\n")}>
      <span className={`ix-state ix-state-${STATE_CLASS[cell.state]}`}>{cell.state}</span>
      {cell.uploadedAt && <div className="ix-time">{formatUploadedAt(cell.uploadedAt)}</div>}
      {cell.problems.map(problem => <div key={problem} className="ix-note ix-bad">{problem}</div>)}
    </td>
  );
}

export function IntakeInboxTable({ source, plan, convert, autoRefreshSeconds, reloadSignal }: { source: InboxSource; plan: IntakePlan | null; convert?: ConvertControl; autoRefreshSeconds?: number; reloadSignal?: number }) {
  // 회차 이름 목록과 보고 있는 회차 하나만 읽는다(J99: 모든 회차 폴더를 읽으면 요청이 많아 429가 났다)
  const [reading, setReading] = useState<InboxIndex | null>(null);
  const [shown, setShown] = useState<InboxRound | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [readAt, setReadAt] = useState<string | null>(null);
  const [roundKey, setRoundKey] = useState("");
  const [query, setQuery] = useState("");
  const [arrivedOnly, setArrivedOnly] = useState(true);
  const [checked, setChecked] = useState<string[]>([]);
  const [convertProblems, setConvertProblems] = useState<string[]>([]);
  const [autoOn, setAutoOn] = useState(true);
  const [autoNote, setAutoNote] = useState("");
  const bookRef = useRef<SignatureBook>(readBook());
  const autoSwitch = useAutoProcess();
  const [bookVersion, setBookVersion] = useState(0);
  const inFlight = useRef(false);
  // 이미 실행이 있는 분야. 읽기에 실패하면 직전 값을 두고(없으면 비어 있음) 이유만 보인다. 시작할 때 InboxStatusPanel이 한 번 더 읽어 막는다
  const [active, setActive] = useState<ActiveRuns>(() => new Map());
  const [activeTried, setActiveTried] = useState(false);
  const [activeError, setActiveError] = useState(false);
  const activeReader = useRef(convert?.activeRuns);
  activeReader.current = convert?.activeRuns;
  async function loadActive() {
    const reader = activeReader.current;
    if (!reader) return;
    try { const next = await reader(); setActive(prev => (sameActiveRuns(prev, next) ? prev : next)); setActiveError(false); }
    catch { setActiveError(true); }
    finally { setActiveTried(true); }
  }
  // 자동 새로고침(quiet)은 표를 비우거나 단추를 깜빡이지 않는다. 읽기가 겹치지 않게 하고, 실패하면 직전 표를 그대로 두고 이유만 보인다.
  // 회차 이름(요청 3번)을 읽은 뒤 고른 회차(없으면 가장 최근 회차) 하나만 읽는다. 읽는 중에 회차를 바꾸거나 「다시 읽기」를 누르면 끝난 뒤 한 번 더 읽는다
  const wantedKey = useRef("");
  const readAgain = useRef(false);
  async function read(quiet = false) {
    if (inFlight.current) { if (!quiet) { readAgain.current = true; setLoading(true); } return; }
    inFlight.current = true;
    if (!quiet) setLoading(true);
    try {
      const [index] = await Promise.all([readInboxIndex(source), loadActive()]);
      const key = index.roundKeys.includes(wantedKey.current) ? wantedKey.current : index.roundKeys[0];
      const next = key ? await readInboxRound(source, key) : null;
      setReading(index); setShown(next); setReadAt(new Date().toISOString()); setError("");
    }
    catch (cause) { if (!quiet) { setReading(null); setShown(null); } setError(cause instanceof Error ? cause.message : String(cause)); }
    finally {
      inFlight.current = false;
      if (!quiet) setLoading(false);
      if (readAgain.current) { readAgain.current = false; void read(); }
    }
  }
  function chooseRound(key: string) {
    wantedKey.current = key;
    setRoundKey(key); setChecked([]); setConvertProblems([]);
    void read();
  }
  useEffect(() => { void read(); }, [source]);
  // 바깥(업로드 · 정리 화면)이 파일을 올리거나 옮긴 뒤 값을 올리면, 표를 비우지 않고 다시 읽는다
  useEffect(() => { if (reloadSignal) void read(true); }, [reloadSignal]);
  // 처리 요청이 끝나면(만든 실행이 곧바로 「진행 중」으로 보이도록) 실행 상태만 다시 읽는다
  const wasBusy = useRef(false);
  useEffect(() => {
    const now = !!convert?.busy;
    if (wasBusy.current && !now) void loadActive();
    wasBusy.current = now;
  }, [convert?.busy]);
  // 앱이 열려 있고 이 탭이 보이는 동안 주기적으로 다시 읽는다. 탭이 안 보이거나 429로 멈춘 동안 차례가 지났으면, 다시 보일 때(멈춤이 끝날 때) 바로 1번 읽는다(J94)
  useEffect(() => {
    if (!autoRefreshSeconds) return;
    return gatedInterval(() => void read(true), autoRefreshSeconds * 1000, screenGate);
  }, [source, autoRefreshSeconds]);

  const rounds = reading?.roundKeys ?? [];
  // 사용자가 고른 회차는 다시 읽어도 유지하고, 없어졌거나 아직 고르지 않았으면 맨 앞(가장 최근) 회차를 본다.
  // 고른 회차를 아직 읽는 중이면 앞서 보던 회차 표를 보이지 않는다(다른 회차의 분야를 처리하지 않도록)
  const roundChoice = rounds.includes(roundKey) ? roundKey : shown && rounds.includes(shown.key) ? shown.key : rounds[0] ?? "";
  const round = shown && shown.key === roundChoice ? shown : null;
  const table = useMemo(() => round ? inboxRoundTable(round, plan) : null, [round, plan]);
  const rows = table ? visibleInboxRows(table, { query, arrivedOnly }) : [];
  // 파일을 다시 읽어 상태가 바뀌었거나 회차를 바꾸면, 체크했던 줄 가운데 지금도 변환할 수 있는 것만 남긴다.
  // 이미 실행이 있는 분야(앱 없이 흐름이 시작한 것 포함)는 같은 회차가 겹치지 않도록 체크할 수 없다
  const activeReady = !convert?.activeRuns || activeTried;
  const checkable = new Set(table ? table.rows.filter(row => row.key !== null && !active.has(row.key) && !conversionBlockReasons(table, row).length).map(row => row.key!) : []);
  const activeRows = table ? table.rows.filter(row => row.key !== null && active.has(row.key)) : [];
  const chosen = checked.filter(key => checkable.has(key));
  const processMode = convert?.mode === "process";
  const usable = !!convert && (processMode ? !convert.lockedReason : !!convert.runner);
  const commonReasons = table ? (processMode ? (convert?.raw && !convert.app ? conversionCommonReasons(table) : processingCommonReasons(table)) : conversionCommonReasons(table)) : [];
  function toggle(key: string) { setChecked(chosen.includes(key) ? chosen.filter(item => item !== key) : [...chosen, key]); setConvertProblems([]); }
  function remember(keys: readonly string[]) {
    if (!round || !table) return;
    bookRef.current = recordSignatures(bookRef.current, round.key, signaturesOf(round, table, keys));
    writeBook(bookRef.current);
  }
  function start() {
    if (!usable || !round || !table) return;
    if (processMode) {
      setConvertProblems([]); setAutoNote("");
      remember(chosen);
      setBookVersion(version => version + 1);
      convert!.process!(round, table, chosen);
      return;
    }
    const prepared = buildConversionInput(round, table, chosen);
    if (!prepared.ok) { setConvertProblems(prepared.problems); return; }
    setConvertProblems([]); setAutoNote("");
    remember(chosen);
    convert.start(prepared.input);
  }

  // 새 파일 감지: 도착이 끝났고 마지막 변환 뒤 파일이 바뀐 분야가 있으면 변환을 자동으로 시작한다.
  // 확인표가 이미 열려 있으면(사람이 보고 있는 중) 덮어쓰지 않고 알림만 한다. 변환만 하고 회차 키는 쓰지 않는다.
  const changes = useMemo(() => round && table ? detectChanges(round, table, bookRef.current) : null, [round, table, bookVersion]);
  const canAuto = usable && !processMode && autoOn && !convert!.busy && !plan;
  // 처리 시작의 자동 시작(화면 스위치, 기본 꺼짐 J52). 꺼져 있으면 키가 비어 아무 일도 하지 않는다.
  // 켜져 있으면 켠 뒤에 새로 오거나 바뀐 분야만 시작하고(autoStartPlan), 시작할 때 지문을 기록해 같은 파일로 되풀이하지 않는다(J42).
  // 켜기 전에 와 있던 원본 · 이미 회차 키가 있는 분야는 시작하지 않고 지문만 기록한다
  useEffect(() => {
    if (!processMode || !usable || convert!.busy || !activeReady || !round || !table) return;
    const wanted = autoProcessKeys(detectChanges(round, table, bookRef.current), autoSwitch.enabled);
    if (!wanted.length) return;
    // 이미 실행이 있는 분야(흐름이 먼저 시작한 것 포함)는 시작하지 않고 지문만 기록한다
    const { free: keys, busy: running } = splitByActiveRun(wanted, active);
    const plan = autoStartPlan(round, table, keys, autoSwitch.since, convert!.existingKeys?.() ?? new Set());
    const touched = [...plan.start, ...plan.baseline, ...running];
    if (!touched.length) return;
    bookRef.current = recordSignatures(bookRef.current, round.key, signaturesOf(round, table, touched));
    writeBook(bookRef.current);
    setBookVersion(version => version + 1);
    if (!plan.start.length) return;
    setChecked(plan.start);
    convert!.process!(round, table, plan.start);
  }, [processMode, usable, activeReady, active, round, table, autoSwitch.enabled, autoSwitch.since]);
  useEffect(() => {
    if (!canAuto || !round || !table) return;
    const fresh = detectChanges(round, table, bookRef.current).changed;
    if (!fresh.length) return;
    const prepared = buildConversionInput(round, table, fresh);
    if (!prepared.ok) return;
    bookRef.current = recordSignatures(bookRef.current, round.key, signaturesOf(round, table, fresh));
    writeBook(bookRef.current);
    setBookVersion(version => version + 1);
    setChecked(fresh);
    setAutoNote(`새 파일을 감지해 ${fresh.length}개 분야 변환을 자동으로 시작했습니다. 아래 확인표를 확인하고 「확정」하세요.`);
    convert!.start(prepared.input);
  }, [canAuto, round, table]);
  const hint = changes && changes.changed.length > 0 && usable && !processMode && !canAuto && !convert!.busy
    ? `마지막 변환 뒤 파일이 새로 오거나 바뀐 분야가 ${changes.changed.length}개 있습니다. 체크하고 「변환 시작」을 누르세요.` : "";

  return (
    <section className="ix-inbox" aria-label="업로드 현황">
      <div className="ix-head">
        <div>
          <h3>도착 현황</h3>
          <p className="ix-help">SharePoint <b className="ix-mono">{source.location}</b> 의 회차 · 분야 폴더에 쌓인 원본 파일을 분야 · 차수별로 보여 줍니다. 요청을 줄이려고 고른 회차 폴더 하나만 읽습니다(처음에는 가장 최근 회차). 인사 · 매핑 · 핵심스킬 정의 · 기준 정보 파일은 회차마다 한 번씩 있어야 합니다. {autoRefreshSeconds ? `파일을 올리면 이 화면이 ${autoRefreshSeconds}초마다 자동으로 다시 읽습니다. 바로 확인하려면 「다시 읽기」를 누르세요.` : "파일을 올린 뒤 「다시 읽기」를 누르세요."}</p>
        </div>
        <button className="btn-secondary" disabled={loading} onClick={() => void read()}>{loading ? "읽는 중…" : "다시 읽기"}</button>
      </div>
      {error && <p role="alert" className="ix-error">원본 파일 폴더를 읽지 못했습니다: {error}</p>}
      {reading?.folderMissing && <p className="ix-empty">원본 파일 폴더(SharePoint 원천)가 아직 없습니다. ①에서 파일을 올리면 앱이 폴더를 만들고 여기에 나타납니다.</p>}
      {reading && !reading.folderMissing && !rounds.length && <p className="ix-empty">아직 도착한 원본 파일이 없습니다. ①에서 파일을 올리면 회차 · 분야별로 여기에 나타납니다.</p>}
      {reading && reading.ignoredFolders.length > 0 && <p className="ix-note">회차 이름(예: 2027-1)이 아니라서 읽지 않은 폴더: {reading.ignoredFolders.join(", ")}</p>}
      {reading?.unsorted?.some(item => item.place === "waiting") && <p className="ix-note">올렸지만 아직 회차 · 분야 폴더로 정리되지 않은 파일 {reading.unsorted.filter(item => item.place === "waiting").length}개: {reading.unsorted.filter(item => item.place === "waiting").map(item => item.name).join(", ")}</p>}
      {reading?.unsorted?.some(item => item.place === "unsorted") && <details className="ix-note ix-bad" open><summary>이름으로 회차 · 분야를 알아보지 못해 「{UNSORTED_FOLDER}」로 옮겨진 파일 {reading.unsorted.filter(item => item.place === "unsorted").length}개</summary>
        <ul>{reading.unsorted.filter(item => item.place === "unsorted").map(item => <li key={item.name}>{item.name} — {unsortedReason(item.name)} 이름을 확인해 ①에서 다시 올리세요.</li>)}</ul></details>}
      {rounds.length > 0 && <div className="ix-tools">
        <label className="ix-check">회차
          <select className="ix-round" value={roundChoice} onChange={event => chooseRound(event.target.value)} aria-label="회차 폴더">
            {rounds.map(key => <option key={key} value={key}>{key}</option>)}
          </select>
        </label>
        <input type="search" placeholder="분야 검색 (예: sw web)" value={query} onChange={event => setQuery(event.target.value)} aria-label="업로드 현황 검색" />
        <label className="ix-check"><input type="checkbox" checked={arrivedOnly} onChange={event => setArrivedOnly(event.target.checked)} />도착한 분야만 보기</label>
      </div>}
      {roundChoice && !round && <p className="ix-empty">{loading ? `${roundChoice} 회차 폴더를 읽는 중입니다…` : `${roundChoice} 회차 폴더에 아직 파일이 없습니다.`}</p>}
      {round && table && <>
        <p className="ix-source">{inboxSummary(table)}{table.lastUploadedAt ? ` · 마지막 업로드 ${formatUploadedAt(table.lastUploadedAt)}` : ""}{readAt ? ` · 읽은 시각 ${formatUploadedAt(readAt)}` : ""}</p>
        <div className="ix-common">
          {([["hr", "인사 Excel(공통)", table.common.hr], ["mapping", "매핑 Excel", table.common.mapping], ["criteria", "기준 정보 통합파일", table.shared.criteria], ["coreSkills", "핵심스킬 정의 Excel(선택)", table.shared.coreSkills]] as const).map(([id, label, cell]) => (
            <span key={id} className="ix-common-item">{label} <span className={`ix-state ix-state-${STATE_CLASS[cell.state]}`}>{cell.state}</span>{cell.uploadedAt ? <span className="ix-time"> {formatUploadedAt(cell.uploadedAt)}</span> : null}
              {cell.problems.map(problem => <span key={problem} className="ix-note ix-bad"> {problem}</span>)}</span>
          ))}
        </div>
        <div className="ix-scroll">
          <table className="ix-table">
            <thead><tr>{convert && <th>{processMode ? "처리" : "변환"}</th>}<th>분야 · 차수</th>{INBOX_ROLES.map(role => <th key={role}>{ROLE_LABEL[role]}</th>)}<th>도착 상태</th>{plan && <th>확인표</th>}</tr></thead>
            <tbody>
              {rows.map(row => {
                const reasons = table ? conversionBlockReasons(table, row) : [];
                return (
                <tr key={`${row.field}|${row.round}|${row.online}`} className={row.status === "확인 필요" ? "blocked" : row.status === "모두 도착" ? "on" : ""}>
                  {convert && <td>{row.key && active.has(row.key)
                    ? <span className="ix-note ix-warn" title={activeRunNote(active.get(row.key)!)}>{ACTIVE_RUN_LABEL[active.get(row.key)!]}</span>
                    : row.key && !reasons.length
                    ? <input type="checkbox" checked={chosen.includes(row.key)} disabled={convert.busy} aria-label={`${row.label} ${processMode ? "처리" : "변환"}`} onChange={() => toggle(row.key!)} />
                    : <span className="ix-note" title={reasons.join("\n")}>-</span>}</td>}
                  <td><b>{row.label}</b><div className="ix-key">{row.key ?? "-"}</div>{row.notes.map(note => <div key={note} className="ix-note ix-bad">{note}</div>)}</td>
                  {INBOX_ROLES.map(role => <Cell key={role} cell={row.cells[role]} />)}
                  <td><span className={row.status === "모두 도착" ? "ix-ok" : row.status === "확인 필요" ? "ix-bad" : "ix-warn"}>{row.status}</span></td>
                  {plan && <td>{row.plan ? <>{row.plan.headcount}명{row.plan.ready ? <span className="ix-ok"> · 처리 가능</span> : <span className="ix-bad"> · 확인 필요</span>}</> : <span className="ix-note">확인표에 없음</span>}</td>}
                </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={(plan ? 8 : 7) + (convert ? 1 : 0)} className="ix-empty">{arrivedOnly && table.rows.length ? "도착한 분야가 없습니다. 「도착한 분야만 보기」를 끄면 전체 분야가 나옵니다." : "조건에 맞는 분야가 없습니다."}</td></tr>}
            </tbody>
          </table>
        </div>
        {convert && processMode && <div className="ix-convert">
          <h3 className="ix-step-title">{UPLOAD_STEPS.start.no} {UPLOAD_STEPS.start.title}</h3>
          <p className="ix-help">{UPLOAD_STEPS.start.help}</p>
          <button className="btn-primary" disabled={convert.busy || !usable || !chosen.length || commonReasons.length > 0} onClick={start}>
            {convert.busy ? "처리 중…" : `처리 시작 · 체크한 ${chosen.length}개 분야`}
          </button>
          <span className="ix-note">{convert.app
            ? "체크한 분야의 원본(인사 Excel · 기준 정보 통합파일 포함)은 이 앱이 직접 변환·채점하고, AI는 진단 문장만 씁니다. 「처리 시작」을 누르면 회차를 만들고 처리를 바로 시작합니다(시험일은 적지 않아도 됩니다). 처리 중에는 이 탭을 닫지 마세요. 닫아도 아래 ④에서 「이어서 처리」로 끝난 구간 뒤부터 이어갈 수 있습니다. 메일 발송은 이 단추로 시작되지 않으며 기존처럼 따로 승인합니다."
            : convert.raw
            ? "체크한 분야의 원본은 처리 단계에서 자동으로 변환됩니다. 「처리 시작」을 누르면 회차를 만들고 처리를 요청합니다. 시험일은 적지 않아도 됩니다. 파일 이름의 연도 · 차수 · 분야와 결과 파일의 시험일을 읽어 정하고, 서로 맞지 않거나 하나로 정해지지 않으면 처리가 실패로 끝나고 이유가 보이며 회차를 다시 쓸 수 있습니다. 메일 발송은 이 단추로 시작되지 않으며 기존처럼 따로 승인합니다."
            : "체크한 분야의 원본(인사 Excel · 기준 정보 통합파일 포함)을 변환하고, 확인표 검사를 통과하면 회차를 만들어 처리를 요청합니다. 문제가 하나라도 있으면 회차를 만들지 않고 이유를 보여 줍니다. 메일 발송은 이 단추로 시작되지 않으며 기존처럼 따로 승인합니다."}</span>
          {convert.lockedReason && <div className="ix-note ix-bad">{convert.lockedReason}</div>}
          {activeReady && changes && changes.changed.filter(key => !active.has(key)).length > 0 && usable && !convert.busy && <div className="ix-note ix-warn">마지막 처리 뒤 파일이 새로 오거나 바뀐 분야가 {changes.changed.filter(key => !active.has(key)).length}개 있습니다. 체크하고 「처리 시작」을 누르세요.</div>}
          {activeRows.length > 0 && <div role="status" className="ix-note ix-warn">이미 처리 실행이 있어 체크할 수 없는 분야: {activeRows.map(row => `${row.label}(${ACTIVE_RUN_LABEL[active.get(row.key!)!]})`).join(", ")}. 같은 회차가 겹치지 않도록 막았습니다. 끝나면 「처리 현황」과 「검수」에서 확인하세요.</div>}
          {activeError && <div className="ix-note">이미 처리 중인 분야가 있는지 확인하지 못했습니다. 「처리 시작」을 누를 때 다시 확인합니다.</div>}
          {changes && changes.waiting.length > 0 && <div className="ix-note">파일이 아직 덜 온 분야: {changes.waiting.join(", ")}</div>}
          {commonReasons.map(reason => <div key={reason} className="ix-note ix-bad">{reason}</div>)}
          {convert.status?.message && <div role="status" className="ix-note">{convert.status.message}</div>}
          {convert.status && convert.status.problems.length > 0 && <ul role="alert" className="ix-error">{convert.status.problems.map(item => <li key={item}>{item}</li>)}</ul>}
          {convert.status && convert.status.created.length > 0 && <div role="status" className="ix-note ix-ok">{convert.app ? `처리를 시작했습니다: ${convert.status.created.join(", ")}. 아래 ④에서 구간별 진행을 확인하세요.` : `회차를 만들고 처리를 요청했습니다: ${convert.status.created.join(", ")}. 아래 ④에서 진행을 확인하세요.`}</div>}
          {convert.status && convert.status.failed.length > 0 && <ul role="alert" className="ix-error">{convert.status.failed.map(item => <li key={item.key}>{item.key}: {item.message}</li>)}</ul>}
          {convertProblems.length > 0 && <ul role="alert" className="ix-error">{convertProblems.map(item => <li key={item}>{item}</li>)}</ul>}
        </div>}
        {convert && !processMode && <div className="ix-convert">
          <button className="btn-primary" disabled={convert.busy || !convert.runner || !chosen.length || commonReasons.length > 0} onClick={start}>
            {convert.busy ? "변환 중…" : `변환 시작 · 체크한 ${chosen.length}개 분야`}
          </button>
          <label className="ix-check"><input type="checkbox" checked={autoOn} disabled={!convert.runner || convert.busy} onChange={event => setAutoOn(event.target.checked)} />새 파일이 올라오면 변환 자동 시작</label>
          <span className="ix-note">체크한 분야의 원천 파일(인사 Excel 포함)을 변환해 아래 확인표를 만듭니다. 변환만으로는 회차가 만들어지지 않고, 아래에서 「확정」해야 만들어집니다. 자동 시작은 이 화면이 열려 있는 동안 파일을 읽을 때(진입 · 「다시 읽기」)만 동작하고, 도착이 끝나고 마지막 변환 뒤 바뀐 분야만 변환합니다.</span>
          {autoNote && <div role="status" className="ix-note ix-ok">{autoNote}</div>}
          {hint && <div className="ix-note ix-warn">{hint}</div>}
          {changes && changes.waiting.length > 0 && <div className="ix-note">파일이 아직 덜 온 분야(오면 자동 대상): {changes.waiting.join(", ")}</div>}
          {!convert.runner && <div className="ix-note ix-bad">변환기가 아직 연결되지 않아 시작할 수 없습니다.</div>}
          {commonReasons.map(reason => <div key={reason} className="ix-note ix-bad">{reason}</div>)}
          {convertProblems.length > 0 && <ul role="alert" className="ix-error">{convertProblems.map(item => <li key={item}>{item}</li>)}</ul>}
        </div>}
        {table.notes.map(note => <p key={note} className="ix-note">{note}</p>)}
        {table.wordOnly.length > 0 && <p className="ix-note">Word만 도착했거나 Monito 파일 이름이 아직 정해지지 않은 분야: {table.wordOnly.map(item => `${item.field}(Word ${item.cell.state}${item.cell.uploadedAt ? ` ${formatUploadedAt(item.cell.uploadedAt)}` : ""})`).join(" · ")}</p>}
        {table.unclassified.length > 0 && <details className="ix-note"><summary>종류를 알아보지 못한 파일 {table.unclassified.length}개</summary>
          <ul>{table.unclassified.map(item => <li key={item.name}>{item.name} — {item.reason}</li>)}</ul></details>}
      </>}
    </section>
  );
}
