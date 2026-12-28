// ② 회차별 준비 상태와 처리 시작. 사용자가 고른 회차에 올라온 파일을 카드 하나로 보여 주고(분야 × 필요한 파일: 있음 / 빠짐),
// 화면을 열 때는 회차 이름만 읽는다. 회차 안 파일 · 분야 상태는 고른 회차 · 방금 올린 회차 · 처리를 시작하는 회차만 읽는다(J99).
// 준비된 분야만 확인을 거쳐 처리를 시작한다. 시작 규칙(같은 회차 중복 막기 · 시작 직전 실행 상태 다시 읽기 · 변환/원본 그대로 방식)은
// 기존 「도착 현황」(InboxStatusPanel)과 같은 domain 함수를 그대로 부른다. 화면 모양만 다르다.
import { useEffect, useRef, useState } from "react";
import { Badge, Card, MessageBar } from "../../components/fluent";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { ProcessWiring } from "../../components/InboxStatusPanel";
import { inboxRoundTable, readInboxIndex, readInboxRound, unsortedReason, type InboxIndex, type InboxRound, type InboxSource, type InboxTable } from "../../domain/intakeInbox";
import { conversionCommonReasons, processingCommonReasons } from "../../domain/intakeConvert";
import { startProcessing } from "../../domain/intakeStart";
import { RAW_SKILL_CONVERSION_ENABLED, startRawProcessing } from "../../domain/intakeRawStart";
import { activeRunNote, activeRunProblems, sameActiveRuns, type ActiveRuns } from "../../domain/intakeActiveRuns";
import { parseSignatureBook, recordSignatures, signaturesOf } from "../../domain/intakeAutoStart";
import type { BatchRound } from "../../data/store";
import { CARD_COLUMNS, columnMark, fieldLines, readyKeys, roundTitle, type Mark } from "./recognize";
import { SLOW_READ_MS, START_MANY, fieldRunOf, latestInputAt, loadEach, needsReupload, needsSnapshot, readNotice, selectedKeys, type FieldRun, type FieldSnapshot, type FieldState } from "./fieldStatus";
import { roundKeyOfId } from "../../domain/roundView";
import { MAX_FIELDS } from "../../pipeline/concurrency";
import { gatedInterval, screenGate } from "../../domain/pollPlan";
import { RefreshStatus } from "../../components/RefreshStatus";
import { focusRound, initialRound, roundsToPoll } from "./roundScope";

const REFRESH_SECONDS = 60;
// 묶음(연도-차수) 단위로 읽는다. 묶음 하나가 목록 질의 4번 정도라 동시에 2묶음까지만 읽는다
const STATUS_READ_CONCURRENCY = 2;
// 기존 도착 현황 표와 같은 장부(마지막으로 처리한 파일 모음). 같은 파일로 자동 시작이 되풀이되지 않게 함께 적는다
const BOOK_KEY = "contoso.intake.lastConversion";
function remember(round: InboxRound, table: InboxTable, keys: readonly string[]) {
  try {
    const book = recordSignatures(parseSignatureBook(window.localStorage.getItem(BOOK_KEY)), round.key, signaturesOf(round, table, keys));
    window.localStorage.setItem(BOOK_KEY, JSON.stringify(book));
  } catch { /* 저장이 막혀도 시작은 막지 않는다 */ }
}

const MARK_TONE: Record<Mark, "success" | "danger" | "warning" | "neutral"> = { 있음: "success", 빠짐: "danger", 문제: "warning", "필요 없음": "neutral" };
const MARK_TEXT: Record<Mark, string> = { 있음: "✓ 있음", 빠짐: "빠짐", 문제: "확인 필요", "필요 없음": "—" };

interface Outcome { message: string; problems: string[]; created: string[]; failed: { key: string; message: string }[] }

function useStarter(processing: ProcessWiring | undefined, onCreated: (keys: string[]) => void) {
  const [busyRound, setBusyRound] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Record<string, Outcome>>({});
  const [locked, setLocked] = useState<string | null>(null);
  const rawMode = !!processing?.raw && (processing.rawEnabled ?? RAW_SKILL_CONVERSION_ENABLED);
  const app = rawMode && !!processing?.raw?.app;
  const converter = processing?.converter;
  useEffect(() => {
    if (!converter || rawMode) return;
    let alive = true;
    void converter.unavailable().then(reason => { if (alive) setLocked(reason); }, () => { if (alive) setLocked("변환 기능을 확인하지 못했습니다."); });
    return () => { alive = false; };
  }, [converter, rawMode]);
  const commonReasons = (table: InboxTable) => (rawMode && !app ? conversionCommonReasons(table) : processingCommonReasons(table));

  function start(round: InboxRound, table: InboxTable, keys: string[]) {
    if (!processing || busyRound) return;
    setBusyRound(round.key);
    const set = (next: Outcome) => setOutcome(prev => ({ ...prev, [round.key]: next }));
    set({ message: "준비 중입니다.", problems: [], created: [], failed: [] });
    const progress = (message: string) => set({ message, problems: [], created: [], failed: [] });
    const labelOf = (key: string) => table.rows.find(row => row.key === key)?.label ?? key;
    remember(round, table, keys);
    // 시작 직전에 실행 상태를 새로 읽어, 다른 곳에서 먼저 시작한 같은 회차가 겹치지 않게 한다. 읽지 못하면 막지 않는다(같은 회차 검사는 그대로 남는다)
    const guard = async (): Promise<string[]> => {
      if (!processing.activeRuns) return [];
      try { return activeRunProblems(keys, await processing.activeRuns(), labelOf); } catch { return []; }
    };
    const begin = () => rawMode
      ? startRawProcessing(round, table, keys, { ...processing, ...processing.raw!, existingKeys: processing.existingKeys(), progress })
      : startProcessing(round, table, keys, { ...processing, existingKeys: processing.existingKeys(), progress });
    void guard().then(problems => (problems.length ? { status: "refused" as const, problems } : begin()))
      .then(result => {
        if (result.status === "refused") {
          if (result.problems.length === 1 && result.problems[0].startsWith("변환 기능")) setLocked(result.problems[0]);
          set({ message: "처리를 시작하지 않았습니다. 회차는 만들지 않았습니다.", problems: result.problems, created: [], failed: [] });
        } else {
          // 앱 안 처리가 상한에 걸려 기다리는 분야는 아직 회차가 없어 「처리 현황」으로 넘어가지 않는다
          const waiting: string[] = "queued" in result && Array.isArray(result.queued) ? result.queued : [];
          const started = result.created.filter(key => !waiting.includes(key));
          const note = waiting.length ? `${waiting.map(labelOf).join(", ")}: 대기 중입니다. 앞 분야가 끝나면 자동으로 시작합니다. 이 탭을 닫으면 시작되지 않습니다.` : "";
          set({ message: [result.failed.length ? "일부 분야는 처리를 시작하지 못했습니다." : "", note].filter(Boolean).join(" "), problems: [], created: result.created, failed: result.failed });
          if (result.created.length) processing.onDone?.(result.created);
          if (started.length) onCreated(started);
        }
      })
      .catch(error => set({ message: "처리를 시작하지 못했습니다.", problems: [error instanceof Error ? error.message : String(error)], created: [], failed: [] }))
      .finally(() => setBusyRound(null));
  }
  return { start, busyRound, outcome, locked, commonReasons, rawMode, app };
}

function RoundCard({ round, active, runOf, starter, readOnly }: { round: InboxRound; active: ActiveRuns; runOf: (key: string, label: string) => FieldRun; starter: ReturnType<typeof useStarter>; readOnly: string | null }) {
  const [asking, setAsking] = useState(false);
  // 사용자가 직접 체크하거나 뺀 분야(키 → 체크). 없으면 「아직 처리 안 한 준비된 분야」만 처음 체크한다
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const table = inboxRoundTable(round);
  if (!table) return null;
  const lines = fieldLines(table, active);
  const ready = readyKeys(lines);
  const runs: Record<string, FieldRun> = Object.fromEntries(lines.filter(line => line.row.key).map(line => [line.row.key!, runOf(line.row.key!, line.row.label)]));
  // 처리에 실패했는데 그 뒤로 새 파일이 없는 분야: 파일은 갖춰졌어도 「준비됨」으로 세지 않는다(직접 체크하면 다시 처리할 수는 있다)
  const commonCells = [table.common.hr, table.common.mapping, table.shared.criteria, table.shared.coreSkills];
  const stale = new Set(lines.filter(line => line.state === "ready" && needsReupload(runs[line.row.key!], latestInputAt([...Object.values(line.row.cells), ...commonCells])))
    .map(line => line.row.key!));
  const fresh = ready.filter(key => !stale.has(key));
  const selectable = ready.filter(key => !runs[key]?.locked);
  const selected = selectedKeys(ready, runs, picked);
  const labelOf = (key: string) => lines.find(line => line.row.key === key)?.row.label ?? key;
  const selectedLabels = selected.map(labelOf);
  const sameAgain = selected.filter(key => stale.has(key)).map(labelOf);
  const again = selected.filter(key => runs[key] && runs[key].kind !== "new").map(key => `${labelOf(key)}(${runs[key].badge})`);
  const common = starter.commonReasons(table);
  const title = roundTitle(round.key);
  const busy = starter.busyRound === round.key;
  const anyBusy = !!starter.busyRound;
  const result = starter.outcome[round.key];
  const blocked = readOnly ?? starter.locked;
  const canStart = !blocked && !anyBusy && selected.length > 0 && common.length === 0;
  const setAll = (on: boolean) => setPicked(Object.fromEntries(selectable.map(key => [key, on && !stale.has(key)])));
  const commonItems = [
    ["인사기본사항", table.common.hr], ["기준 정보 통합파일", table.shared.criteria], ["핵심스킬 정의(선택)", table.shared.coreSkills],
  ] as const;
  const state = lines.length === 0 ? <Badge>분야 파일 아직 없음</Badge>
    : stale.size ? <Badge tone="warning">준비된 분야 {fresh.length}개 · 다시 올릴 분야 {stale.size}개{selected.length ? ` · 체크 ${selected.length}개` : ""}</Badge>
    : ready.length ? <Badge tone="success">준비된 분야 {ready.length}개 · 체크 {selected.length}개</Badge> : <Badge tone="warning">준비된 분야 없음</Badge>;

  return <Card className="up-round" title={<>{title}<span className="up-round-sub">{lines.length ? `${lines.map(line => line.row.label).join(" · ")} 분야` : "올라온 분야 파일이 없습니다"}</span></>} actions={state}>
    {lines.length > 0 && <table className="up-table up-matrix">
      <thead><tr><th className="up-pick">선택</th><th>분야</th>{CARD_COLUMNS.map(column => <th key={column.label}>{column.label}</th>)}<th>파일</th><th>최근 처리</th></tr></thead>
      <tbody>{lines.map(line => {
        const key = line.row.key;
        const run = key ? runs[key] : undefined;
        const canPick = !!key && line.state === "ready" && !run?.locked && !blocked && !anyBusy;
        return <tr key={`${line.row.field}|${line.row.round}|${line.row.online}`}>
          <td className="up-pick"><input type="checkbox" aria-label={`${line.row.label} 처리 시작에 넣기`} disabled={!canPick}
            checked={!!key && selected.includes(key)} onChange={event => setPicked(prev => ({ ...prev, [key!]: event.target.checked }))} /></td>
          <td><b>{line.row.label}</b>{line.row.notes.map(note => <div key={note} className="up-muted">{note}</div>)}</td>
          {CARD_COLUMNS.map(column => {
            const { mark, detail } = columnMark(line.row, column.roles);
            return <td key={column.label} title={detail.join("\n")}><Badge tone={MARK_TONE[mark]}>{MARK_TEXT[mark]}</Badge></td>;
          })}
          <td>{key && stale.has(key) ? <span title={`처리 실패 이유: ${run?.detail ?? "알 수 없음"}\n실패한 뒤로 새 파일이 올라오지 않았습니다. 자료를 고쳐 다시 올려 주세요.`}><Badge tone="warning">실패한 자료 그대로 · 다시 올리기 필요</Badge></span>
            : line.state === "ready" ? <Badge tone="success">준비됨</Badge>
            : line.state === "active" ? <span title={activeRunNote(active.get(key!)!)}><Badge>실행이 있어 시작 못 함</Badge></span>
            : <span title={line.reasons.join("\n")}><Badge tone="danger">{line.reasons[0] ?? "확인 필요"}</Badge></span>}</td>
          <td title={run?.detail}>{run ? <Badge tone={run.tone}>{run.badge}</Badge> : <Badge>—</Badge>}</td>
        </tr>;
      })}</tbody>
    </table>}
    {selectable.length > 1 && <p className="up-pick-all">
      <button type="button" className="btn-link" disabled={!!blocked || anyBusy} onClick={() => setAll(true)}>준비된 분야 모두 체크</button>
      <button type="button" className="btn-link" disabled={!!blocked || anyBusy} onClick={() => setAll(false)}>모두 빼기</button>
      <span className="up-muted">처음에는 아직 처리하지 않은 분야만 체크해 둡니다. 처리 실패 · 처리 끝인 분야를 다시 처리하려면 직접 체크하세요.</span>
    </p>}
    <p className="up-common">회차 공통 파일:{" "}
      {commonItems.map(([label, cell]) => {
        const mark = label.endsWith("(선택)") && cell.state === "누락" ? "필요 없음" : columnMarkOf(cell.state);
        return <span key={label} className="up-common-item" title={cell.problems.join("\n")}>{label} <Badge tone={MARK_TONE[mark]}>{mark === "필요 없음" ? "없음(선택)" : MARK_TEXT[mark]}</Badge></span>;
      })}
    </p>
    {common.length > 0 && <MessageBar intent="warning" title="회차 공통 파일이 먼저 있어야 시작할 수 있습니다.">{common.map(reason => <div key={reason}>{reason}</div>)}</MessageBar>}
    {lines.some(line => line.state === "active") && <p className="up-muted">이미 처리 중이거나 검수를 기다리는 분야는 같은 회차가 겹치지 않도록 다시 시작할 수 없습니다. 「처리 현황」과 「검수」에서 확인하세요.</p>}
    {starter.app
      ? selected.length > MAX_FIELDS && <MessageBar intent="info" title={`${selected.length}개 분야를 시작합니다.`}>
        한 번에 최대 {MAX_FIELDS}개씩 처리하고, 나머지는 대기했다가 앞 분야가 끝나면 자동으로 시작합니다. 모두 끝날 때까지 이 탭을 닫지 마세요.</MessageBar>
      : selected.length > START_MANY && <MessageBar intent="warning" title={`한 번에 ${selected.length}개 분야를 시작합니다.`}>
        한꺼번에 많이 시작하면 SharePoint가 잠시 요청을 막을 수 있습니다. {START_MANY}개 이하로 나눠 시작하기를 권합니다.</MessageBar>}
    <div className="up-start">
      <button type="button" className="btn-primary" disabled={!canStart} onClick={() => setAsking(true)}>
        {busy ? "처리를 시작하는 중…" : `${title} · 선택한 ${selected.length}개 분야 처리 시작 →`}
      </button>
      <span className="up-muted">{blocked ? blocked : "누르면 확인을 한 번 묻고, 시작하면 이 회차의 「처리 현황」으로 넘어갑니다. 메일은 보내지 않습니다."}</span>
    </div>
    {result?.message && <MessageBar intent={result.problems.length || result.failed.length ? "warning" : "info"}>{result.message}</MessageBar>}
    {result && result.problems.length > 0 && <MessageBar intent="error" title="시작하지 않은 이유">{result.problems.map(item => <div key={item}>{item}</div>)}</MessageBar>}
    {result && result.failed.length > 0 && <MessageBar intent="error" title="시작하지 못한 분야">{result.failed.map(item => <div key={item.key}>{roundTitle(item.key)}: {item.message}</div>)}</MessageBar>}
    {result && result.created.length > 0 && <MessageBar intent="success">처리를 시작했습니다: {result.created.join(", ")}. 「처리 현황」에서 진행을 확인하세요.</MessageBar>}
    {table.unclassified.length > 0 && <details className="up-details"><summary>어떤 파일인지 알아보지 못한 파일 {table.unclassified.length}개</summary>
      <ul>{table.unclassified.map(item => <li key={item.name}>{item.name} — {item.reason}</li>)}</ul></details>}
    {asking && <ConfirmDialog title={`${title} 처리를 시작할까요?`} confirmLabel={`${selected.length}개 분야 처리 시작`}
      onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); starter.start(round, table, selected); }}>
      <p>체크한 분야 {selected.length}개를 처리합니다: <b>{selectedLabels.join(" · ")}</b></p>
      {again.length > 0 && <p>이전에 처리한 적이 있는 분야를 다시 처리합니다: {again.join(" · ")}</p>}
      {sameAgain.length > 0 && <p><b>실패한 자료를 고치지 않고 그대로 다시 처리합니다: {sameAgain.join(" · ")}.</b> 같은 이유로 다시 실패할 수 있습니다.</p>}
      {lines.length > selected.length && <p className="up-muted">체크하지 않았거나 파일이 빠졌거나 처리 중인 분야 {lines.length - selected.length}개는 이번에 시작하지 않습니다.</p>}
      <p className="up-muted">{starter.app ? "이 앱이 직접 처리합니다. 처리 중에는 이 탭을 닫지 마세요." : "회차를 만들고 처리를 요청합니다."} 문제가 하나라도 있으면 회차를 만들지 않고 이유를 보여 줍니다. 메일 발송은 이 단추로 시작되지 않습니다.</p>
    </ConfirmDialog>}
  </Card>;
}

function columnMarkOf(state: InboxTable["common"]["hr"]["state"]): Mark {
  return state === "도착" ? "있음" : state === "누락" ? "빠짐" : state === "오류" || state === "중복" ? "문제" : "필요 없음";
}

export interface RoundCardsProps {
  source: InboxSource;
  processing?: ProcessWiring;
  reloadSignal?: number;
  /** 방금 올린 회차들(최근 회차가 앞). 값이 바뀌면 그중 맨 앞 회차를 펼쳐 읽는다. 정리처럼 회차를 모르면 rounds가 비어 펼친 회차를 그대로 둔다 */
  focus?: { rounds: readonly string[] } | null;
  /** 처리를 시작하지 못하게 할 때의 이유(서버 조회 오류 등) */
  readOnlyReason?: string | null;
  /** 처리를 시작한 회차 키들. 그 회차의 처리 현황으로 넘어갈 때 쓴다 */
  onStarted(keys: string[]): void;
  /** 앱이 이미 읽어 둔 회차 목록. 실행 흔적이 없는 분야는 결과를 읽지 않고 「처리 전」으로 둔다 */
  batches?: readonly BatchRound[];
  /** 묶음(연도-차수)의 분야들 상태 읽기(② 처리 현황과 같은 가벼운 읽기 roundSummary, 결과 파일은 읽지 않는다). 없으면 결과를 읽지 않는다 */
  loadStatus?: (roundKey: string, keys: readonly string[]) => Promise<{ summaries: Readonly<Record<string, FieldState>>; failures: Readonly<Record<string, string>> }>;
  /** ② 처리 현황이 이미 읽어 둔 결과 · 읽기 실패 사유. 같은 판단을 보이려고 함께 쓴다 */
  known?: Readonly<Record<string, FieldSnapshot | undefined>>;
  knownFailures?: Readonly<Record<string, string | undefined>>;
  /** 이 탭이 지금 처리하는 분야. 진행은 이 탭이 알고 있어 결과를 주기적으로 읽지 않는다(끝나면 실행 흔적이 바뀌어 1번 읽는다) */
  ownProcessing?: (key: string) => boolean;
}

// 이 탭에서 마지막으로 펼친 회차. 다른 화면에 다녀와도 그대로 펼친다(페이지를 새로 열면 잊고 사용자가 다시 고른다)
let rememberedRound: string | null = null;

/** quiet 자동 조회(읽는 중이면 건너뛰고 「읽는 중」을 보이지 않음) · shown 처음 열기 · 회차 고르기 · 올린 뒤 · 처리 시작 끝(앞선 읽기를 버리고 새로 읽음) · manual 「다시 읽기」(분야 상태도 모두 다시 읽음) */
type ReadMode = "quiet" | "shown" | "manual";
/** index: 회차 이름도 다시 읽을지(요청 3번) · also: 펼친 회차 · 처리 시작 중인 회차 말고 더 읽을 회차 */
interface ReadScope { index: boolean; also?: readonly string[] }

export function RoundCards({ source, processing, reloadSignal, focus, readOnlyReason = null, onStarted, batches = [], loadStatus, known, knownFailures, ownProcessing }: RoundCardsProps) {
  // 화면을 열 때는 회차 이름만 읽고, 회차 안 파일과 분야 상태는 펼친 회차만 읽는다(J99: 모든 회차를 한꺼번에 읽으면 429가 났다)
  const [index, setIndex] = useState<InboxIndex | null>(null);
  const [opened, setOpened] = useState<string | null>(rememberedRound);
  // 읽어 둔 회차(키 → 내용). 회차 폴더에 파일이 하나도 없으면 null
  const [loaded, setLoaded] = useState<Record<string, InboxRound | null>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [active, setActive] = useState<ActiveRuns>(() => new Map());
  const [snaps, setSnaps] = useState<Record<string, FieldState>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [readAt, setReadAt] = useState<number | null>(null);
  const inFlight = useRef(false);
  // 읽기마다 번호를 매긴다. 늦게 끝난 옛 읽기(「다시 읽기」 · 다른 회차 고르기로 버린 것)는 화면을 바꾸지 않는다
  const generation = useRef(0);
  const openRef = useRef(opened);
  const busyRef = useRef<string | null>(null);
  const activeReader = useRef(processing?.activeRuns);
  activeReader.current = processing?.activeRuns;
  const batchById = new Map(batches.map(batch => [batch.id, batch]));
  const runOf = (key: string, label: string) =>
    fieldRunOf({ key, label, batch: batchById.get(key), active: active.get(key), snap: snaps[key] ?? known?.[key], failure: failures[key] ?? knownFailures?.[key] });
  const seen = useRef<Record<string, string>>({});
  const statusLoading = useRef(new Set<string>());
  const starter = useStarter(processing, keys => { for (const key of keys) delete seen.current[key]; onStarted(keys); });
  busyRef.current = starter.busyRound;
  const listed = index?.roundKeys ?? [];
  const openKey = opened && listed.includes(opened) ? opened : null;
  // 보이는 카드: 펼친 회차와(다른 회차를 펼쳐도 진행이 보이도록) 이 탭이 처리를 시작하는 중인 회차
  const shownKeys = roundsToPoll(listed, openKey, starter.busyRound);
  const shown = shownKeys.flatMap(key => (loaded[key] ? [loaded[key]!] : []));
  // 분야 결과 읽기에 쓰는 최신 값. 결과를 읽은 때의 실행 흔적(seen)과 지금이 다르면 다시 읽는다
  const latest = useRef({ index, loaded, shown, active, batchById, runOf, loadStatus, known, ownProcessing });
  latest.current = { index, loaded, shown, active, batchById, runOf, loadStatus, known, ownProcessing };

  function open(key: string | null) { openRef.current = key; rememberedRound = key; setOpened(key); }

  // 분야 상태는 보이는 회차(펼친 회차 · 처리 시작 중인 회차)의 분야만 읽는다
  function loadStatuses(force: boolean) {
    const { shown: rounds, active: live, batchById: rows, runOf: runNow, loadStatus: load, known: given, ownProcessing: own } = latest.current;
    if (!rounds.length || !load) return;
    const sig = (key: string) => { const b = rows.get(key); return `${live.get(key) ?? ""}|${b?.status ?? ""}|${b?.activeRunId ?? ""}|${b?.pendingRunId ?? ""}`; };
    const keys: { key: string; label: string }[] = [];
    for (const round of rounds) {
      const table = inboxRoundTable(round);
      if (!table) continue;
      for (const line of fieldLines(table, live)) if (line.row.key && needsSnapshot(rows.get(line.row.key), live.get(line.row.key))) keys.push({ key: line.row.key, label: line.row.label });
    }
    const due = keys.filter(({ key, label }) => {
      if (statusLoading.current.has(key)) return false;
      if (force) return true;
      if (seen.current[key] === undefined && given?.[key]) { seen.current[key] = sig(key); return false; }
      // 이 탭이 처리 중인 분야는 실행 흔적이 바뀔 때만 읽는다(진행 중 「busy」라고 되풀이해 읽지 않는다)
      if (own?.(key)) return seen.current[key] !== sig(key);
      return seen.current[key] !== sig(key) || runNow(key, label).kind === "busy" || runNow(key, label).kind === "unreadable";
    }).map(({ key }) => key);
    if (!due.length) return;
    for (const key of due) { statusLoading.current.add(key); seen.current[key] = sig(key); }
    const byRound = new Map<string, string[]>();
    for (const key of due) { const round = roundKeyOfId(key); byRound.set(round, [...byRound.get(round) ?? [], key]); }
    const settle = (keys: readonly string[], loaded: Readonly<Record<string, FieldState>>, failed: Readonly<Record<string, string>>) => {
      for (const key of keys) statusLoading.current.delete(key);
      setSnaps(prev => { const next = { ...prev }; for (const key of keys) if (loaded[key]) next[key] = loaded[key]; return next; });
      setFailures(prev => {
        const next = { ...prev };
        for (const key of keys) { if (loaded[key]) delete next[key]; else next[key] = failed[key] ?? "회차: 정확히 한 행이 필요합니다 (0건)"; }
        return next;
      });
    };
    void loadEach([...byRound.keys()], round => load(round, byRound.get(round)!), STATUS_READ_CONCURRENCY,
      (round, value) => settle(byRound.get(round)!, value.summaries, value.failures),
      (round, message) => settle(byRound.get(round)!, {}, Object.fromEntries(byRound.get(round)!.map(key => [key, message]))));
  }

  async function read(mode: ReadMode, scope: ReadScope) {
    if (mode === "quiet" && inFlight.current) return;
    const mine = ++generation.current;
    const current = () => generation.current === mine;
    inFlight.current = true;
    if (mode !== "quiet") setLoading(true);
    setSlow(false);
    const slowTimer = setTimeout(() => { if (current()) setSlow(true); }, SLOW_READ_MS);
    try {
      // 회차 이름은 SharePoint 요청 3번(원천 · 회차 폴더 · 미분류). 회차 안 파일은 아래에서 고른 회차만 읽는다
      const before = latest.current.index;
      const nextIndex = scope.index || !before ? await readInboxIndex(source) : before;
      if (!current()) return;
      const names = nextIndex.roundKeys;
      if (scope.index) { const keep = initialRound(names, openRef.current); if (keep !== openRef.current) open(keep); }
      const keys = [...new Set([...(scope.also ?? []), ...roundsToPoll(names, openRef.current, busyRef.current)])].filter(key => names.includes(key));
      // 실행 목록은 따로 읽는다: 이것이 늦어도 회차 카드는 먼저 보인다(시작할 때 다시 읽어 막는다). 읽을 회차가 없으면 읽지 않는다
      const reader = activeReader.current;
      if (reader && keys.length) void reader().then(next => { if (current()) setActive(prev => (sameActiveRuns(prev, next) ? prev : next)); }, () => { /* 시작할 때 다시 읽어 막는다 */ });
      const fresh: Record<string, InboxRound | null> = {};
      for (const key of keys) fresh[key] = await readInboxRound(source, key);
      if (!current()) return;
      const merged = { ...latest.current.loaded, ...fresh };
      setIndex(nextIndex); setLoaded(merged); setError(""); setReadAt(Date.now());
      const nowShown = roundsToPoll(names, openRef.current, busyRef.current).flatMap(key => (merged[key] ? [merged[key]!] : []));
      latest.current = { ...latest.current, index: nextIndex, loaded: merged, shown: nowShown };
      loadStatuses(mode === "manual");
    } catch (cause) {
      if (!current()) return;
      if (mode !== "quiet" && scope.index) setIndex(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      clearTimeout(slowTimer);
      if (current()) { inFlight.current = false; setLoading(false); setSlow(false); }
    }
  }
  function pick(key: string) {
    if (key === openRef.current) return;
    open(key);
    void read("shown", { index: false });
  }
  useEffect(() => { void read("shown", { index: true }); }, [source]);
  // 올리기 · 정리 뒤(reloadSignal)에는 회차 이름과 펼친 회차만 다시 읽는다. 방금 올린 회차가 있으면(focus) 그 회차를 펼쳐 읽는다. 처음 그릴 때는 위에서 이미 읽는다
  const handled = useRef({ reloadSignal, focus });
  useEffect(() => {
    const before = handled.current;
    handled.current = { reloadSignal, focus };
    if (before.reloadSignal === reloadSignal && before.focus === focus) return;
    if (before.focus !== focus && focus?.rounds.length) open(focusRound(focus.rounds, openRef.current));
    void read("shown", { index: true });
  }, [reloadSignal, focus]);
  // 처리 시작이 끝나면 그 회차만 다시 읽는다(실행 상태 · 분야 상태가 바뀌었다)
  const lastBusy = useRef<string | null>(null);
  useEffect(() => {
    const done = lastBusy.current;
    lastBusy.current = starter.busyRound;
    if (done && !starter.busyRound) void read("shown", { index: false, also: [done] });
  }, [starter.busyRound]);
  useEffect(() => { loadStatuses(false); }, [active, batches, loadStatus]);
  // 자동으로 다시 읽기: 회차 이름과 펼친 회차 · 처리 시작 중인 회차만(J99). 탭이 안 보이거나 429로 멈춘 동안은 건너뛰고, 다시 보이거나 멈춤이 끝나면 1번 읽는다(J94)
  useEffect(() => gatedInterval(() => void read("quiet", { index: true }), REFRESH_SECONDS * 1000, screenGate), [source]);

  const unsorted = index?.unsorted ?? [];
  const waiting = unsorted.filter(item => item.place === "waiting");
  const lost = unsorted.filter(item => item.place === "unsorted");
  const notice = readNotice({ loading, slow, error, hasReading: !!index && (!openKey || openKey in loaded) });
  const again = () => void read("manual", { index: true });

  return <section className="up-rounds" aria-label="회차별 준비 상태">
    <div className="up-rounds-head">
      <div><h2>회차별 준비 상태</h2><p className="up-muted">회차를 고르면 그 회차에 올라온 파일과 분야별 처리 상태를 읽어 보여 줍니다. 요청을 줄이려고 고른 회차만 읽고, 고른 회차는 {REFRESH_SECONDS}초마다 저절로 다시 읽습니다(이 탭을 보고 있지 않거나 요청이 많아 멈춘 동안은 쉽니다). 「최근 처리」는 「처리 현황」과 같은 기준입니다.</p></div>
      <div className="up-rounds-refresh"><RefreshStatus at={readAt} refreshing={loading && !slow} stale={!!error} />
      <button type="button" className="btn-secondary" disabled={loading && !slow} onClick={again}>{loading && !slow ? "읽는 중…" : "다시 읽기"}</button></div>
    </div>
    {!processing && <MessageBar intent="warning">지금은 처리를 시작할 수 없습니다. 서버 조회 오류를 해결한 뒤 다시 여세요.</MessageBar>}
    {notice === "error" && <MessageBar intent="error" title="올라온 파일을 읽지 못했습니다." action={<button type="button" className="btn-secondary" onClick={again}>다시 읽기</button>}>{error}</MessageBar>}
    {notice === "slow" && <MessageBar intent="warning" title="읽기가 늦어지고 있습니다."
      action={<button type="button" className="btn-secondary" onClick={again}>다시 읽기</button>}>
      {Math.round(SLOW_READ_MS / 1000)}초 넘게 답이 없습니다. SharePoint가 잠시 요청을 막고 있을 수 있습니다. 조금 기다렸다가 「다시 읽기」를 누르세요.</MessageBar>}
    {notice === "reading" && <MessageBar intent="info">{openKey ? `${roundTitle(openKey)} 파일을 읽는 중입니다…` : "올라온 회차를 읽는 중입니다…"}</MessageBar>}
    {index && !listed.length && !unsorted.length && <MessageBar intent="info">아직 올라온 파일이 없습니다. 위에 파일을 놓아 올리면 회차별로 여기에 나타납니다.</MessageBar>}
    {listed.length > 0 && <div className="up-round-pick" role="group" aria-label="회차 고르기">
      {listed.map(key => <button key={key} type="button" className={key === openKey ? "btn-primary" : "btn-secondary"} aria-pressed={key === openKey} onClick={() => pick(key)}>
        {roundTitle(key)}{key === starter.busyRound ? " · 시작하는 중" : ""}</button>)}
    </div>}
    {listed.length > 0 && !openKey && <MessageBar intent="info">볼 회차를 고르세요. 고른 회차의 파일과 처리 상태만 읽습니다.</MessageBar>}
    {shownKeys.map(key => loaded[key] === null
      ? <MessageBar key={key} intent="info">{roundTitle(key)} 폴더에 아직 파일이 없습니다.</MessageBar>
      : loaded[key] && <RoundCard key={key} round={loaded[key]!} active={active} runOf={runOf} starter={starter} readOnly={processing ? readOnlyReason : "지금은 처리를 시작할 수 없습니다."} />)}
    {(waiting.length > 0 || lost.length > 0) && <Card className="up-round up-unknown" title="회차를 알 수 없음" actions={<Badge>{waiting.length + lost.length}개</Badge>}>
      <table className="up-table"><tbody>
        {lost.map(item => <tr key={`u/${item.name}`}><td className="up-name">{item.name}</td><td className="up-reason">{unsortedReason(item.name)}</td></tr>)}
        {waiting.map(item => <tr key={`w/${item.name}`}><td className="up-name">{item.name}</td><td className="up-reason">아직 회차 · 분야를 정하는 중입니다. 잠시 뒤 다시 읽어 보세요.</td></tr>)}
      </tbody></table>
      <p className="up-muted">파일 이름에 「2026_1차」처럼 연도 · 차수를 넣어 다시 올리세요. 이 파일들은 처리되지 않고 그대로 둡니다.</p>
    </Card>}
  </section>;
}
