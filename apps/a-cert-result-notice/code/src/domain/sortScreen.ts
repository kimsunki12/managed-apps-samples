// 원천 폴더 정리 화면의 두뇌. SharePoint 원천 폴더 바로 아래에 직접 올라온 파일을 앱이 감지해 회차 · 분야 폴더로 옮기는 흐름(pipeline/intakeMove.sortInbox, 반복은 sortLoop)을
// 화면에 잇는다. 정리 규칙은 새로 만들지 않는다(domain/intakeSort.planSort). 이 화면이 더하는 것:
//  - 읽기 전용 미리보기(어떤 파일이 어디로 가는지, 아직 기다려야 하는 이유)
//  - 「지금 정리」 전 확인(몇 개를 옮기고 몇 개를 두는지, 덮어쓰기 · 삭제가 없다는 약속)
//  - 결과 표시(옮김 · 대기 · 같은 이름 거부 · 실패)와 실패 안내
//  - 자동 정리 켜기 · 끄기(켜져 있을 때만 60초마다)
// 이 화면은 파일을 지우거나 덮어쓰지 않는다: SortPort에는 remove가 없고 move는 항상 overwrite:false다.
import { readInbox, sortInbox, SORT_QUIET_MS, type SortOutcome, type SortPort, type SortReport } from "../pipeline/intakeMove.ts";
import { createSortLoop, SORT_LOOP_MS, type SortLoop, type SortLoopTimers } from "../pipeline/sortLoop.ts";
import { isTempName } from "../engine/store/store.ts";
import { planSort, type SortAction } from "./intakeSort.ts";
import { createScreenStore, errorMessage, formatSeconds, type ScreenStore } from "./screenKit.ts";

export interface PendingRow {
  name: string;
  size: number;
  modified?: string;
  action: SortAction;
  /** 옮겨 갈 폴더(원천 기준, 예: `2026-1/PM`). 기다리는 파일은 빈 글자 */
  to: string;
  reason: string;
}

export interface SortPreview {
  at: Date;
  rows: PendingRow[];
  /** 옮길 파일 수(`_미분류` 포함) */
  moves: number;
  /** 회차를 몰라 기다리는 파일 수 */
  waits: number;
  /** 앱이 쓰는 중일 수 있는 임시 이름이라 건드리지 않는 파일 수 */
  temps: number;
  /** 마지막으로 올라온 파일이 아직 조용해지기까지 남은 시간(ms). 이미 조용하면 null */
  settleMs: number | null;
}

export interface SortResultRow {
  name: string;
  outcome: SortOutcome;
  label: string;
  to: string;
  text: string;
  /** 옮긴 뒤 수정 시각이 그대로인지(모르면 null) */
  mtimeKept: boolean | null;
}

export interface SortResult {
  at: Date;
  summary: string;
  rows: SortResultRow[];
  notices: string[];
  /** 사람이 살펴야 하는 항목 수(같은 이름 거부 + 실패 + 미처리) */
  attention: number;
}

export interface SortScreenState {
  /** 화면이 열려 반복 정리를 돌리는 중인지 */
  started: boolean;
  auto: boolean;
  busy: boolean;
  preview: SortPreview | null;
  previewError: string | null;
  /** 「지금 정리」를 누른 뒤 확인을 기다리는 목록. 없으면 null */
  confirm: SortPreview | null;
  result: SortResult | null;
  /** 정리를 돌리다 읽기 · 연결 오류가 난 경우의 안내 */
  error: string | null;
  checkedAt: Date | null;
}

export interface SortScreenOptions {
  store: SortPort;
  now?: () => Date;
  timers?: SortLoopTimers;
  intervalMs?: number;
  concurrency?: number;
  /** 시작할 때 자동 정리를 켤지. 기본 true(설계 5-2: 앱을 열 때 · 열려 있는 동안 60초마다) */
  auto?: boolean;
  /** 파일을 하나라도 옮겼을 때(회차 목록 · 업로드 현황을 다시 읽게 하는 용도) */
  onMoved?(report: SortReport): void;
  /** 자동 정리 차례에 돌려도 되는가(이 탭이 처리 중 · 탭 숨김 · 429 멈춤이면 false, J94). 「지금 정리」 · 업로드 뒤 정리는 막지 않는다 */
  canAutoRun?(): boolean;
}

export interface SortScreen {
  getState(): SortScreenState;
  subscribe(listener: () => void): () => void;
  /** 화면을 열 때: 목록을 읽고, 자동 정리가 켜져 있으면 한 번 정리한다. 두 번 불러도 한 번만 시작한다 */
  start(): void;
  /** 화면을 닫을 때: 반복을 멈춘다. 다시 start()로 되살릴 수 있다 */
  stop(): void;
  setAuto(on: boolean): void;
  /** 읽기 전용: 원천 바로 아래 목록과 갈 곳을 다시 읽는다 */
  refresh(): Promise<void>;
  /** 「지금 정리」: 목록을 읽고 확인 창을 연다(옮길 것이 없으면 그 사실만 알린다) */
  request(): Promise<void>;
  /** 확인 창에서 「정리 시작」: 조용한 시간을 기다리지 않고 바로 정리한다 */
  confirm(): Promise<void>;
  dismiss(): void;
  /** 오류 뒤 「다시 시도」 */
  retry(): Promise<void>;
  /** 업로드가 끝난 뒤: 목록을 새로 읽고, 원천 바로 아래에 놓인 파일이 있으면(자동 정리가 켜져 있을 때) 정리를 한 번 돌린다 */
  afterUpload(rootCount: number): Promise<void>;
}

const defaultTimers: SortLoopTimers = { every: (callback, ms) => { const id = setInterval(callback, ms); return () => clearInterval(id); } };

const OUTCOME_LABEL: Record<SortOutcome, string> = {
  moved: "옮김", waiting: "대기", refused: "거부(같은 이름)", gone: "이미 정리됨", failed: "실패", skipped: "미처리",
};

const timeOf = (iso?: string): number | null => {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
};

export function describeSortResult(report: SortReport, auto: boolean, at: Date): SortResult {
  const retryText = auto ? "1분 뒤 자동으로 다시 시도합니다." : "「지금 정리」로 다시 시도하세요.";
  const rows = report.items.map((item): SortResultRow => {
    const text = (() => {
      switch (item.outcome) {
        case "moved": return `${item.to} 폴더로 옮겼습니다.`;
        case "waiting": return `${item.reason} 같은 회차의 결과 파일(Monito)이 올라오면 정리됩니다.`;
        case "refused": return item.reason;
        case "gone": return "이미 다른 곳에서 정리된 파일입니다.";
        case "failed": return `${item.reason} 파일은 원래 자리에 그대로 있습니다. ${retryText}`;
        case "skipped": return `이번에는 건드리지 않았습니다. ${retryText}`;
      }
    })();
    return { name: item.name, outcome: item.outcome, label: OUTCOME_LABEL[item.outcome], to: item.to, text, mtimeKept: item.mtimeKept };
  });
  const skipped = report.items.filter(item => item.outcome === "skipped").length;
  const notices: string[] = [];
  if (report.deferredMs !== null) notices.push(`방금 올라온 파일이 있어 ${formatSeconds(report.deferredMs)} 뒤에 정리합니다. 한꺼번에 올리는 파일이 모두 도착하길 기다리는 중입니다.`);
  if (report.stopped) notices.push(`연결 문제로 정리를 중간에 멈췄습니다. 남은 파일은 원래 자리에 있습니다. ${retryText}`);
  if (report.refused) notices.push("같은 이름의 파일이 이미 있어 옮기지 않은 파일이 있습니다. 두 파일을 비교해 SharePoint에서 직접 정리해 주세요. 앱은 파일을 덮어쓰거나 지우지 않습니다.");
  if (report.mtimeChanged) notices.push(`옮긴 뒤 수정 시각이 바뀐 파일이 ${report.mtimeChanged}개 있습니다. 「올린 시각」이 옮긴 시각으로 보일 수 있습니다(라이브에서 확인할 항목).`);
  const summary = report.deferredMs !== null
    ? `방금 올라온 파일이 있어 ${formatSeconds(report.deferredMs)} 뒤에 정리합니다.`
    : (() => {
      const parts: string[] = [];
      if (report.moved) parts.push(`${report.moved}개를 회차 · 분야 폴더로 옮겼습니다`);
      if (report.waiting) parts.push(`${report.waiting}개는 회차를 정할 수 없어 기다립니다`);
      if (report.refused) parts.push(`${report.refused}개는 같은 이름이 있어 옮기지 않았습니다`);
      if (report.failed) parts.push(`${report.failed}개는 옮기지 못했습니다`);
      if (skipped) parts.push(`${skipped}개는 이번에 건드리지 않았습니다`);
      return parts.length ? `${parts.join(" · ")}.` : "정리할 파일이 없습니다.";
    })();
  return { at, summary, rows, notices, attention: report.refused + report.failed + skipped };
}

export function createSortScreen(options: SortScreenOptions): SortScreen {
  const port = options.store;
  const now = options.now ?? (() => new Date());
  const timers = options.timers ?? defaultTimers;
  const screen: ScreenStore<SortScreenState> = createScreenStore<SortScreenState>({
    started: false, auto: options.auto ?? true, busy: false, preview: null, previewError: null, confirm: null, result: null, error: null, checkedAt: null,
  });
  let loop: SortLoop | null = null;
  // 화면을 닫았다 다시 열었을 때 이전 반복의 늦은 응답이 상태를 덮지 않게 한다
  let epoch = 0;
  // 사람이 누른 정리의 결과는 「할 일 없음」이어도 보여 준다. 자동 반복의 빈 결과는 이전 결과를 지우지 않는다
  let manual = false;

  async function refresh(): Promise<void> {
    const mine = epoch;
    try {
      const inbox = await readInbox(port, { onlyIfFiles: true });
      if (mine !== epoch) return;
      const at = now();
      const files = inbox.files.filter(file => !isTempName(file.name));
      const plan = planSort(files.map(file => ({ name: file.name })), { rounds: inbox.rounds }, at);
      const rows = plan.map((step, index): PendingRow => ({ name: step.name, size: files[index].size, modified: files[index].modified, action: step.action, to: step.action === "wait" ? "" : step.to, reason: step.reason }));
      // 수정 시각을 모르는 파일은 「조용한 시간」을 셀 수 없어 기다림에서 뺀다(sortInbox와 같은 기준)
      const known = files.map(file => timeOf(file.modified)).filter((time): time is number => time !== null);
      const quietFor = known.length ? at.getTime() - Math.max(...known) : null;
      const settleMs = quietFor !== null && quietFor < SORT_QUIET_MS ? SORT_QUIET_MS - quietFor : null;
      const preview: SortPreview = {
        at, rows, moves: rows.filter(row => row.action !== "wait").length, waits: rows.filter(row => row.action === "wait").length,
        temps: inbox.files.length - files.length, settleMs,
      };
      screen.set({ preview, previewError: null, checkedAt: at });
    } catch (error) {
      if (mine !== epoch) return;
      screen.set({ previewError: `원천 폴더를 읽지 못했습니다. 연결을 확인한 뒤 「새로 고침」을 눌러 주세요. 파일은 그대로 있습니다. (${errorMessage(error)})` });
    }
  }

  function handleReport(report: SortReport, at: Date): void {
    const wasManual = manual;
    manual = false;
    screen.set({ checkedAt: at, error: null, busy: false });
    if (wasManual || report.items.length > 0 || report.stopped) screen.set({ result: describeSortResult(report, screen.get().auto, at) });
    if (report.moved > 0) options.onMoved?.(report);
    void refresh();
  }

  function handleError(error: unknown): void {
    manual = false;
    const retryText = screen.get().auto ? " 1분 뒤 자동으로도 다시 시도합니다." : "";
    screen.set({ error: `원천 폴더를 읽지 못해 정리하지 못했습니다(파일은 그대로 있습니다). 연결을 확인한 뒤 「다시 시도」를 눌러 주세요.${retryText} (${errorMessage(error)})` });
  }

  function start(): void {
    if (loop) return;
    const mine = ++epoch;
    loop = createSortLoop({
      sort: ({ quietMs }) => sortInbox(port, { now, quietMs, concurrency: options.concurrency }),
      onReport: (report, at) => { if (mine === epoch) handleReport(report, at); },
      onError: error => { if (mine === epoch) handleError(error); },
      onBusy: busy => { if (mine === epoch) screen.set({ busy }); },
      intervalMs: options.intervalMs ?? SORT_LOOP_MS,
      timers: { every: (callback, ms) => timers.every(() => { const state = screen.get(); if (mine === epoch && state.auto && !state.confirm) callback(); }, ms) },
      canAutoRun: options.canAutoRun,
      now,
    });
    screen.set({ started: true });
    void refresh();
    if (screen.get().auto && (options.canAutoRun?.() ?? true)) void loop.trigger();
  }

  function stop(): void {
    loop?.stop();
    loop = null;
    epoch++;
    manual = false;
    screen.set({ started: false, busy: false, confirm: null });
  }

  function setAuto(on: boolean): void {
    if (screen.get().auto === on) return;
    screen.set({ auto: on });
    if (on && loop && !screen.get().confirm) void loop.trigger();
  }

  async function request(): Promise<void> {
    if (screen.get().busy) return;
    await refresh();
    const { preview, previewError } = screen.get();
    if (previewError || !preview) return;
    if (preview.moves === 0) {
      screen.set({
        result: {
          at: preview.at, rows: [], attention: 0, notices: [],
          summary: preview.waits ? `회차를 정할 수 없는 파일 ${preview.waits}개가 있어 그대로 둡니다.` : "정리할 파일이 없습니다.",
        },
      });
      return;
    }
    screen.set({ confirm: preview });
  }

  async function confirm(): Promise<void> {
    if (!screen.get().confirm || !loop) return;
    screen.set({ confirm: null });
    manual = true;
    await loop.trigger({ quietMs: 0 });
  }

  function dismiss(): void { screen.set({ confirm: null }); }

  async function retry(): Promise<void> {
    if (!loop) return;
    screen.set({ error: null });
    manual = true;
    await loop.trigger({});
  }

  async function afterUpload(rootCount: number): Promise<void> {
    await refresh();
    if (rootCount > 0 && screen.get().auto && loop) await loop.trigger({});
  }

  return { getState: screen.get, subscribe: screen.subscribe, start, stop, setAuto, refresh, request, confirm, dismiss, retry, afterUpload };
}
