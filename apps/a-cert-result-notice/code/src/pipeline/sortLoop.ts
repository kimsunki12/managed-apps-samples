// 앱이 열려 있는 동안 원천 루트 정리(intakeMove.sortInbox)를 주기적으로 돌린다. 같은 탭 안에서 두 번 겹쳐 돌지 않는다
// (버튼과 타이머가 동시에 눌러도 한 번만 돈다). 다른 탭 · 옛 정리 흐름과의 겹침은 sortInbox가 덮어쓰기 불가 · 이미 정리됨 처리로 안전하게 넘긴다.
import type { SortReport } from "./intakeMove.ts";

export const SORT_LOOP_MS = 60_000;

export interface SortLoopTimers { every(callback: () => void, ms: number): () => void }
const defaultTimers: SortLoopTimers = { every: (callback, ms) => { const id = setInterval(callback, ms); return () => clearInterval(id); } };

export interface SortLoopOptions {
  sort(options: { quietMs?: number }): Promise<SortReport>;
  onReport?(report: SortReport, at: Date): void;
  onError?(error: unknown): void;
  onBusy?(busy: boolean): void;
  intervalMs?: number;
  timers?: SortLoopTimers;
  now?: () => Date;
  /** 타이머 차례에 돌려도 되는가. false면 이번 차례는 건너뛴다(이 탭이 처리 중 · 탭 숨김 · 429 멈춤, J94). 「지금 정리」(trigger)는 막지 않는다 */
  canAutoRun?(): boolean;
}

export interface SortLoop {
  /** 바로 한 번 돌린다. 이미 돌고 있으면 그 결과를 그대로 돌려준다 */
  trigger(options?: { quietMs?: number }): Promise<SortReport | null>;
  stop(): void;
  readonly running: boolean;
}

export function createSortLoop(options: SortLoopOptions): SortLoop {
  const timers = options.timers ?? defaultTimers;
  const now = options.now ?? (() => new Date());
  let inFlight: Promise<SortReport | null> | null = null;
  let stopped = false;

  const run = (runOptions?: { quietMs?: number }): Promise<SortReport | null> => {
    if (stopped) return Promise.resolve(null);
    if (inFlight) return inFlight;
    options.onBusy?.(true);
    inFlight = (async () => {
      try {
        const report = await options.sort(runOptions ?? {});
        if (!stopped) options.onReport?.(report, now());
        return report;
      } catch (error) {
        if (!stopped) options.onError?.(error);
        return null;
      } finally {
        inFlight = null;
        options.onBusy?.(false);
      }
    })();
    return inFlight;
  };

  const cancelTimer = timers.every(() => { if (options.canAutoRun?.() ?? true) void run(); }, options.intervalMs ?? SORT_LOOP_MS);
  return {
    trigger: run,
    stop() { stopped = true; cancelTimer(); },
    get running() { return inFlight !== null; },
  };
}
