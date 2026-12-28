// 화면 자동 조회를 언제 얼마 간격으로 할지 정한다 (J94).
// SharePoint 커넥터 한도(연결당 1분 600회)를 처리 요청과 화면 자동 조회가 함께 쓰므로 화면 쪽 조회를 줄인다.
//   - 이 탭이 처리 중인 분야: 주기 조회 없음(진행은 이 탭 상태로 보인다). 시작할 때 1번, 끝날 때 1번만 읽는다
//   - 다른 곳에서 처리 중인 분야: 15초
//   - 처리 중이 아닌 분야: 60초
//   - 탭이 보이지 않거나 429로 멈춘 동안: 자동 조회 없음. 다시 열리면 1번 읽는다
// 수동 새로고침은 이 문(gate)을 거치지 않는다 — 멈춤 중에도 클릭 1번에 1번 읽는다.
// SDK · React를 부르지 않는 순수 모듈이다. 시계·문은 넣어 바꿀 수 있다(시험용).
import { throttleSignal, type ThrottleSignal } from "./throttleSignal.ts";

export const BUSY_ELSEWHERE_POLL_MS = 15_000;
export const IDLE_POLL_MS = 60_000;
/** 처리 중 회차가 있을 때 회차 목록 다시 읽기 */
export const BATCH_LIST_POLL_MS = 30_000;
/** 수동 새로고침 연타 막기 */
export const MANUAL_REFRESH_COOLDOWN_MS = 5_000;

export interface PollState {
  /** 이 탭이 지금 처리 중(대기 포함)인 분야 */
  ownProcessing: boolean;
  /** 서버 상태가 처리 중인데 이 탭 것이 아니다 */
  processingElsewhere: boolean;
  hidden?: boolean;
  paused?: boolean;
}

/** 다음 자동 조회까지 간격. null이면 자동 조회하지 않는다 */
export function pollInterval(state: PollState): number | null {
  if (state.ownProcessing || state.hidden || state.paused) return null;
  return state.processingElsewhere ? BUSY_ELSEWHERE_POLL_MS : IDLE_POLL_MS;
}

/** 이 탭의 처리 상태(appRunner.viewOf). 끝나지 않은 것(대기 포함)은 모두 이 탭의 처리다 */
export interface OwnRun { active: boolean; runId: string }
export function ownRunOf(view: { phase: string; runId?: string } | undefined | null): OwnRun {
  return { active: !!view && view.phase !== "done", runId: view?.runId ?? "" };
}
/** 이 탭의 처리가 시작됐거나(Run이 생김) 끝났으면 1번 읽는다 */
export function readOnOwnChange(previous: OwnRun, next: OwnRun): boolean {
  return (!!next.runId && next.runId !== previous.runId) || (previous.active && !next.active);
}

/** 이 탭이 처리 중이던 분야 중 끝난 것이 있는가(있으면 1번 읽는다) */
export function ownKeysFinished(before: Iterable<string>, now: Iterable<string>): boolean {
  const still = new Set(now);
  for (const key of before) if (!still.has(key)) return true;
  return false;
}

/** 자동 조회 문: 열려 있으면 읽고, 닫혔다가 열리면(onWake) 밀린 1번을 읽는다 */
export interface PollGate {
  canAutoPoll(): boolean;
  onWake(listener: () => void): () => void;
}

export function gateOf(signal: Pick<ThrottleSignal, "canAutoPoll" | "onVisible" | "onResume">): PollGate {
  return {
    canAutoPoll: () => signal.canAutoPoll(),
    onWake(listener) {
      const offVisible = signal.onVisible(listener);
      const offResume = signal.onResume(listener);
      return () => { offVisible(); offResume(); };
    },
  };
}

/** 앱 화면이 함께 쓰는 문(탭 숨김 · 429 멈춤) */
export const screenGate: PollGate = gateOf(throttleSignal);
/** 늘 열린 문(시험 · 문이 필요 없는 곳) */
export const openGate: PollGate = { canAutoPoll: () => true, onWake: () => () => undefined };

export interface Timers {
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const realTimers: Timers = {
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface Held { inner: unknown; fn: () => void; held: boolean }

/** 문이 닫힌 동안 울린 타이머는 미뤄 두었다가 문이 열릴 때 1번만 부른다 */
export function gatedTimers(gate: PollGate, base: Timers = realTimers): Timers {
  const pending = new Set<Held>();
  let off: (() => void) | null = null;
  const release = () => { if (!pending.size && off) { off(); off = null; } };
  const wake = () => {
    if (!gate.canAutoPoll()) return;
    const due = [...pending];
    pending.clear();
    release();
    for (const h of due) { h.held = false; h.fn(); }
  };
  return {
    schedule(fn, ms) {
      const h: Held = { inner: null, fn, held: false };
      h.inner = base.schedule(() => {
        if (gate.canAutoPoll()) { fn(); return; }
        h.held = true;
        pending.add(h);
        if (!off) off = gate.onWake(wake);
      }, ms);
      return h;
    },
    cancel(handle) {
      const h = handle as Held | null | undefined;
      if (!h) return;
      base.cancel(h.inner);
      if (pending.delete(h)) release();
    },
  };
}

/** setInterval 대신: 문이 닫힌 동안은 건너뛰고, 열리면 1번 읽은 뒤 다시 간격을 센다. 멈춤 함수를 돌려준다 */
export function gatedInterval(run: () => void, ms: number, gate: PollGate = screenGate, base: Timers = realTimers): () => void {
  const timers = gatedTimers(gate, base);
  let handle: unknown = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    run();
    if (!stopped) handle = timers.schedule(tick, ms);
  };
  handle = timers.schedule(tick, ms);
  return () => { stopped = true; timers.cancel(handle); };
}

export interface Clock {
  sleep(ms: number): Promise<void>;
  now(): number;
}

const realClock: Clock = {
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: Date.now,
};

/**
 * 사용자가 시작한 일의 결과를 기다리는 조회용 시계.
 * 문이 닫힌 동안은 다음 조회를 미루고(일 자체는 그대로 둔다), 그 시간은 기다린 시간에 넣지 않는다 — 탭을 숨겨도 제한 시간이 먼저 끝나지 않는다.
 */
export function gatedClock(gate: PollGate = screenGate, base: Clock = realClock): Clock {
  let held = 0;
  return {
    async sleep(ms) {
      await base.sleep(ms);
      if (gate.canAutoPoll()) return;
      const start = base.now();
      await new Promise<void>(resolve => {
        const off = gate.onWake(() => { if (gate.canAutoPoll()) { off(); resolve(); } });
      });
      held += base.now() - start;
    },
    now: () => base.now() - held,
  };
}

/** 수동 새로고침을 지금 받아도 되는가(멈춤 중에도 된다 — 읽는 중이거나 방금 눌렀을 때만 막는다) */
export function canManualRefresh(input: { loading: boolean; lastClickAt: number | null; now: number }): boolean {
  if (input.loading) return false;
  return input.lastClickAt === null || input.now - input.lastClickAt >= MANUAL_REFRESH_COOLDOWN_MS;
}

/** 「n초 전」 · 「n분 전」 */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}초 전`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분 전`;
  return `${Math.floor(m / 60)}시간 전`;
}

/** 「n분 n초」 */
export function remainText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (!m) return `${r}초`;
  return r ? `${m}분 ${r}초` : `${m}분`;
}

export const THROTTLE_TITLE = "요청이 많아 잠시 멈췄습니다";
/** 429 안내 띠의 설명 글 */
export function throttleDetail(remainMs: number): string {
  return `${remainText(remainMs)} 뒤 자동으로 다시 확인합니다. 지금 확인하려면`;
}
