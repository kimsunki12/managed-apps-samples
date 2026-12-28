// ② 처리 현황 전용 가벼운 읽기. 분야마다 전체 조회(loadSnapshot: 회차 · 실행 · 진단 · 기록 · 결과 파일 · 전년도 결과, 8~10번 요청)를 하지 않고
// 묶음 전체를 목록 질의 몇 번(회차 1번, 이어서 실행 · 진단 · 기록을 10개씩 묶어 함께)으로 읽는다. 문항 · 전년도 결과는 읽지 않는다.
//   - 회차 · 실행 행만으로 정해지는 상태(처리 중 · 실패 · 취소 · 자료 없음)는 이 읽기로 바로 보인다.
//   - 검수 숫자는 loadSnapshot과 같은 규칙으로 센다(진단 행이 없고 검수 사유도 없는 사람 = 자동 통과).
//     파일 방식 실행은 검수 사유가 결과 파일에만 있어, 사유를 읽기 전에는 숫자를 null로 두고 화면은 「세는 중」으로 보인다(틀린 숫자를 먼저 보이지 않는다).
//     사유는 실행 ID가 같으면 바뀌지 않으므로 한 번 읽으면 기억한다(loadSnapshot이 읽은 것도 같이 쓴다).
// 이 파일은 import가 type뿐이어야 한다: 테스트가 .ts로 바로 읽는다.
import type { BatchRound } from "./store";
import type { Run, Snapshot } from "./sharepoint";
import type { ReviewTally } from "../domain/reviewTally.ts";

export type SummaryRow = Record<string, unknown>;
type Logs = Snapshot["logs"];

export interface FieldSummary {
  batch: BatchRound;
  /** 지켜보는 실행(처리 중이면 그 실행, 아니면 공개 실행). loadSnapshot의 run과 같다 */
  run: Run | null;
  /** 처리 중 · 실패 등 행으로 상태가 정해질 때만 읽는다. 검수 단계 분야는 빈 목록 */
  logs: Logs;
  /** 공개 실행의 결과 건수(없으면 0). loadSnapshot의 candidates.length와 같다 */
  people: number;
  /** 정확히 센 검수 숫자. 결과 파일의 검수 사유를 아직 못 읽었으면 null */
  tally: ReviewTally | null;
  /** 숫자를 채우는 데 필요한 값(검수 단계 분야만) */
  count?: { runId: string; fileMode: boolean; activeRow: SummaryRow; rows: readonly { id: string; status: string }[] };
}

export interface SummaryDeps {
  readRows: (list: string, filter: string, select?: readonly string[]) => Promise<SummaryRow[]>;
  parseBatch: (row: SummaryRow) => BatchRound;
  parseRun: (row: SummaryRow) => Run;
  /** 한 실행의 기록 행(읽은 순서) → 화면 기록(최신이 앞) */
  parseLogs: (rows: SummaryRow[]) => Logs;
  /** 이 분야 줄이 검수 숫자를 쓰는 상태인가(statusBoard.needsTally) */
  needsTally: (view: { batch: BatchRound; run: Run | null }) => boolean;
  /** 결과 파일에서 검수 사유가 있는 사람 ID (파일 방식 실행만) */
  readReasonIds: (key: string, activeRow: SummaryRow) => Promise<readonly string[]>;
}

export interface RoundSummary { summaries: Record<string, FieldSummary>; failures: Record<string, string> }

/** OData 필터 한 번에 묶는 값 수. 주소가 너무 길어지지 않게 한다 */
export const SUMMARY_CHUNK = 10;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// 검수 사유(실행 단위). 실행 ID가 같으면 결과 파일이 바뀌지 않는다. 분야 26개 × 몇 회차분을 넉넉히 둔다
const REASON_LIMIT = 128;
const reasonCache = new Map<string, ReadonlySet<string>>();
const reasonKey = (key: string, runId: string) => `${key}|${runId}`;
export function rememberReviewReasons(key: string, runId: string, ids: Iterable<string>) {
  const k = reasonKey(key, runId);
  reasonCache.delete(k);
  reasonCache.set(k, new Set(ids));
  while (reasonCache.size > REASON_LIMIT) reasonCache.delete(reasonCache.keys().next().value as string);
}
export const knownReviewReasons = (key: string, runId: string): ReadonlySet<string> | undefined => reasonCache.get(reasonKey(key, runId));
export const forgetReviewReasons = () => reasonCache.clear();

/** loadSnapshot의 검수 숫자와 같은 규칙. 사유를 모르면(파일 방식이고 진단 행이 없는 사람이 있으면) null */
export function summaryTally(count: NonNullable<FieldSummary["count"]>, people: number, reasons: ReadonlySet<string> | undefined): ReviewTally | null {
  const confirmed = count.rows.filter(r => r.status === "Confirmed").length;
  const drafts = count.rows.length - confirmed;
  if (!count.fileMode) return { total: people, auto: 0, confirmed, left: drafts, unsaved: 0 };
  let unsavedReasons = 0;
  if (count.rows.length < people) {
    if (!reasons) return null;
    const saved = new Set(count.rows.map(r => r.id));
    for (const id of reasons) if (!saved.has(id)) unsavedReasons++;
  }
  return { total: people, auto: people - count.rows.length - unsavedReasons, confirmed, left: drafts + unsavedReasons, unsaved: 0 };
}

/** 값 목록을 10개씩 「A eq x or A eq y …」로 읽는다. 묶음 질의가 거절되면 그 묶음만 하나씩 다시 읽는다 */
async function readIn(deps: SummaryDeps, list: string, column: string, values: readonly string[], select?: readonly string[]): Promise<SummaryRow[]> {
  const unique = [...new Set(values)].filter(Boolean);
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += SUMMARY_CHUNK) chunks.push(unique.slice(i, i + SUMMARY_CHUNK));
  const filterOf = (part: readonly string[]) => part.map(v => `${column} eq ${literal(v)}`).join(" or ");
  const parts = await Promise.all(chunks.map(async part => {
    try { return await deps.readRows(list, filterOf(part), select); } catch (error) {
      if (part.length === 1) throw error;
      const rows: SummaryRow[] = [];
      for (const value of part) rows.push(...await deps.readRows(list, filterOf([value]), select));
      return rows;
    }
  }));
  return parts.flat();
}

const PENDING_RUN = new Set(["Uploaded", "Queued", "Running", "CancelRequested"]);
const PUBLISHED = new Set(["AwaitingReview", "Completed"]);

/**
 * 묶음(같은 연도 · 차수)의 분야들을 목록 질의로 한꺼번에 읽는다. 결과 파일은 읽지 않는다(검수 사유는 기억한 것만 쓴다).
 * 분야마다 실패를 따로 담는다: 한 분야가 이상해도 다른 분야는 보인다. 목록 질의 자체가 실패하면 던진다
 */
export async function readRoundSummary(roundKey: string, keys: readonly string[], deps: SummaryDeps): Promise<RoundSummary> {
  const wanted = new Set(keys);
  const summaries: Record<string, FieldSummary> = {};
  const failures: Record<string, string> = {};
  if (!wanted.size) return { summaries, failures };
  const batchRows = (await deps.readRows("CONTOSO_Batches", `Title eq ${literal(roundKey)} or startswith(Title,${literal(`${roundKey}-`)})`))
    .filter(row => typeof row.Title === "string" && wanted.has(row.Title));
  const batches = new Map<string, BatchRound>();
  for (const row of batchRows) {
    const key = row.Title as string;
    if (batches.has(key) || failures[key]) { failures[key] = `회차: 정확히 한 행이 필요합니다 (2건 이상)`; batches.delete(key); continue; }
    try { batches.set(key, deps.parseBatch(row)); } catch (error) { failures[key] = message(error); }
  }
  for (const key of wanted) if (!batches.has(key) && !failures[key]) failures[key] = "회차: 정확히 한 행이 필요합니다 (0건)";

  const runIds = [...batches.values()].flatMap(b => [b.pendingRunId || b.activeRunId, b.activeRunId].filter((id): id is string => !!id));
  // 기록 · 진단은 실행 행을 기다리지 않고 회차 행의 실행 ID로 함께 읽는다(요청 하나가 약 2초라 한 단계를 줄인다).
  // 아래에서 실제로 쓰는 실행의 행만 고른다. 기록은 PendingRunId가 없으면 지켜보는 실행이 공개 실행(검수 대기 · 완료여야 함)이라
  // 회차가 처리 중(Processing)일 때만 필요하다 → 그 회차와 PendingRunId가 있는 회차만 미리 읽는다(검수 단계 분야의 기록은 읽지 않는다)
  const earlyLogIds = [...batches.values()].filter(b => !!b.pendingRunId || b.status === "Processing").map(b => b.pendingRunId || b.activeRunId || "");
  const logsRead = readIn(deps, "CONTOSO_ValidationLogs", "RunId", earlyLogIds);
  const diagnosticsRead = readIn(deps, "CONTOSO_Diagnostics", "RunId", [...batches.values()].map(b => b.activeRunId || ""), ["EmployeeId", "Status", "RunId", "BatchKey"]);
  logsRead.catch(() => undefined);
  diagnosticsRead.catch(() => undefined);
  const runRows = new Map<string, SummaryRow[]>();
  for (const row of await readIn(deps, "CONTOSO_Runs", "Title", runIds)) {
    const id = String(row.Title);
    runRows.set(id, [...runRows.get(id) ?? [], row]);
  }
  const runRow = (runId: string) => {
    const found = runRows.get(runId) ?? [];
    if (found.length !== 1) throw new Error(`실행: 정확히 한 행이 필요합니다 (${found.length}건)`);
    return found[0];
  };

  const logRunOf = new Map<string, string>();
  const tallyRunOf = new Map<string, { runId: string; fileMode: boolean; activeRow: SummaryRow }>();
  for (const [key, batch] of batches) {
    try {
      const observedId = batch.pendingRunId || batch.activeRunId;
      const observedRow = observedId ? runRow(observedId) : null;
      const run = observedRow ? deps.parseRun(observedRow) : null;
      if (observedRow && observedRow.BatchKey !== key) throw new Error("회차가 다른 실행을 참조하고 있습니다.");
      const activeId = batch.activeRunId;
      const activeRow = activeId ? (observedRow?.Title === activeId ? observedRow : runRow(activeId)) : null;
      let people = 0;
      let fileMode = false;
      if (activeRow) {
        fileMode = deps.parseRun(activeRow).resultStorageVersion === "files-v1";
        people = Number(activeRow.ResultCount);
        if (activeRow.BatchKey !== key || !PUBLISHED.has(String(activeRow.Status)) || Number(activeRow.Step) !== 4 || !Number.isInteger(people) || people <= 0) {
          throw new Error("공개 실행의 Step/상태/결과 건수가 완전하지 않습니다.");
        }
      }
      summaries[key] = { batch, run, logs: [], people, tally: null };
      if (activeRow && activeId && deps.needsTally({ batch, run })) tallyRunOf.set(key, { runId: activeId, fileMode, activeRow });
      else if (observedId && (PENDING_RUN.has(run?.status ?? "") || run?.status === "Failed" || batch.status === "Processing")) logRunOf.set(key, observedId);
    } catch (error) {
      failures[key] = message(error);
    }
  }

  const [earlyLogs, diagnosticRows] = await Promise.all([logsRead, diagnosticsRead]);
  // 위 규칙 밖의 실행이 기록을 필요로 하면(규칙이 바뀐 경우 등) 빈 기록으로 보이지 않게 그것만 더 읽는다
  const early = new Set(earlyLogIds);
  const late = [...logRunOf.values()].filter(id => !early.has(id));
  const logRows = late.length ? [...earlyLogs, ...await readIn(deps, "CONTOSO_ValidationLogs", "RunId", late)] : earlyLogs;
  for (const [key, runId] of logRunOf) {
    try { summaries[key].logs = deps.parseLogs(logRows.filter(r => r.RunId === runId)); } catch (error) { failures[key] = message(error); delete summaries[key]; }
  }
  for (const [key, t] of tallyRunOf) {
    const summary = summaries[key];
    const mine = diagnosticRows.filter(r => r.RunId === t.runId);
    const rows = mine.map(r => ({ id: String(r.EmployeeId ?? ""), status: String(r.Status ?? "") }));
    if (mine.some(r => r.BatchKey !== key || !r.EmployeeId || !["Draft", "Confirmed"].includes(String(r.Status))) || new Set(rows.map(r => r.id)).size !== rows.length) {
      failures[key] = "검수 진단 실행·회차·식별 키·상태 불일치"; delete summaries[key]; continue;
    }
    if (rows.length > summary.people || (!t.fileMode && rows.length !== summary.people)) {
      failures[key] = "결과/진단 건수가 중복되거나 일치하지 않습니다."; delete summaries[key]; continue;
    }
    summary.count = { ...t, rows };
    summary.tally = summaryTally(summary.count, summary.people, knownReviewReasons(key, t.runId));
  }
  return { summaries, failures };
}

/** 숫자를 세려면 결과 파일의 검수 사유를 더 읽어야 하는 분야 */
export const reasonsPending = (summaries: Readonly<Record<string, FieldSummary>>): string[] =>
  Object.keys(summaries).filter(key => summaries[key].tally === null && !!summaries[key].count);

// 처리 중이 아니면 60초, 다른 곳에서 처리 중인 분야가 있으면 15초마다 읽는다(domain/pollPlan.ts의 IDLE_POLL_MS · BUSY_ELSEWHERE_POLL_MS와 같은 값, J94).
// 이 탭이 처리 중인 분야는 「처리 중」으로 치지 않는다(진행은 이 탭 상태로 보이고, 끝나면 화면이 1번 다시 읽는다)
export const SUMMARY_POLL_MS = 60000;
export const SUMMARY_BUSY_POLL_MS = 15000;
// 검수 사유를 처음 읽는 분야는 결과 파일(색인 · 조각)을 받아야 해 분야 하나가 몇 왕복 걸린다. 429 · 503은 sendWithRetry가 Retry-After를 지켜 다시 보낸다
export const SUMMARY_REASON_CONCURRENCY = 6;

export interface SummaryPollOptions {
  roundKey: string;
  getKeys: () => readonly string[];
  deps: SummaryDeps;
  /** 읽을 때마다(목록을 읽은 뒤 · 분야 하나의 숫자를 채울 때마다) 지금까지의 전체 값을 알린다 */
  onUpdate: (value: RoundSummary) => void;
  intervalMs?: number;
  busyIntervalMs?: number;
  reasonConcurrency?: number;
  /** 이 탭이 처리 중인 분야인가(그 분야만 처리 중이면 짧은 간격으로 읽지 않는다) */
  isOwn?: (batchKey: string) => boolean;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

/** 묶음 요약을 주기적으로 읽는다. 다른 곳에서 처리 중인 분야가 있으면 15초, 아니면 60초마다. 멈춘 뒤 끝난 읽기는 버린다 */
export function startSummaryPoll(options: SummaryPollOptions): () => void {
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let stopped = false;
  let handle: unknown;
  let last: RoundSummary = { summaries: {}, failures: {} };
  // 검수 사유를 읽지 못한 분야(키 → 실행 · 사유). 다음 차례에 다시 읽는 동안에도 「읽지 못함」을 유지해 「세는 중」과 번갈아 깜박이지 않게 한다
  const reasonFailures = new Map<string, { runId: string; why: string }>();
  const send = () => { if (!stopped) options.onUpdate({ summaries: { ...last.summaries }, failures: { ...last.failures } }); };

  async function fillReasons() {
    const queue = reasonsPending(last.summaries);
    const worker = async () => {
      for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
        const summary = last.summaries[key];
        const count = summary?.count;
        if (!count) continue;
        try {
          const ids = await options.deps.readReasonIds(key, count.activeRow);
          if (stopped) return;
          rememberReviewReasons(key, count.runId, ids);
          reasonFailures.delete(key);
          if (last.summaries[key] !== summary) continue;
          last.summaries[key] = { ...summary, tally: summaryTally(count, summary.people, knownReviewReasons(key, count.runId)) };
          delete last.failures[key];
        } catch (error) {
          if (stopped) return;
          reasonFailures.set(key, { runId: count.runId, why: message(error) });
          if (last.summaries[key] === summary) last.failures[key] = message(error);
        }
        send();
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, options.reasonConcurrency ?? SUMMARY_REASON_CONCURRENCY) }, worker));
  }

  async function tick() {
    const keys = options.getKeys();
    try {
      last = await readRoundSummary(options.roundKey, keys, options.deps);
    } catch (error) {
      if (stopped) return;
      const why = message(error);
      // 목록 질의가 실패하면 모든 분야가 같은 사유다. 이전 요약은 버린다(오래된 상태를 지금 것처럼 보이지 않게)
      last = { summaries: {}, failures: Object.fromEntries(keys.map(key => [key, why])) };
    }
    if (stopped) return;
    for (const [key, failed] of reasonFailures) {
      if (last.summaries[key]?.count?.runId === failed.runId && last.summaries[key].tally === null) last.failures[key] ??= failed.why;
      else reasonFailures.delete(key);
    }
    send();
    await fillReasons();
    if (stopped) return;
    const busy = Object.entries(last.summaries).some(([key, s]) => !options.isOwn?.(key) && (s.batch.status === "Processing" || PENDING_RUN.has(s.run?.status ?? "")));
    handle = schedule(() => { void tick(); }, busy ? options.busyIntervalMs ?? SUMMARY_BUSY_POLL_MS : options.intervalMs ?? SUMMARY_POLL_MS);
  }

  void tick();
  return () => { stopped = true; if (handle !== undefined) cancel(handle); };
}
