// 「요청이 많아 거절됨(429)」 신호를 앱 전체가 함께 본다 (J94).
// SharePoint 커넥터 한도(연결당 1분 600회)는 처리 요청과 화면 자동 조회가 함께 쓴다. 429가 한 번이라도 나면
//   - 화면 자동 조회는 PAUSE_MS 동안 멈춘다(수동 새로고침 1번은 허용 — 화면 쪽이 정한다)
//   - 동시에 처리하는 분야 수를 줄인다(pipeline/concurrency.ts가 subscribe로 받는다)
// 신호를 내는 곳: SharePoint HTTP(data/sharepoint.ts · data/noticeLists.ts의 sendWithRetry onThrottle), AI 진단의 throttled 사건(pipeline/appRunner.ts).
// 탭이 보이지 않는 동안(document.hidden)도 화면 자동 조회를 멈춘다. 다시 보이면 visible 구독자가 1번 읽는다.
// SDK · React를 부르지 않는 순수 모듈이다. 시계와 문서는 넣어 바꿀 수 있다(시험용).

export const PAUSE_MS = 120_000;
export type ThrottleSource = "sharepoint" | "ai";

export interface ThrottleEvent { source: ThrottleSource; at: number; pausedUntil: number }

export interface VisibilityDoc {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface ThrottleSignal {
  /** 429를 받았다. 화면 자동 조회를 PAUSE_MS 동안 멈추고 구독자에게 알린다 */
  report(source: ThrottleSource): void;
  /** 429 구독(동시 처리 수 조절 · 화면 안내) */
  subscribe(listener: (event: ThrottleEvent) => void): () => void;
  /** 멈춤이 끝나는 시각(멈춤이 아니면 0) */
  pausedUntil(): number;
  paused(at?: number): boolean;
  /** 탭이 보이지 않는다 */
  hidden(): boolean;
  /** 자동 조회를 해도 되는가: 보이는 탭이고 429 멈춤이 아니다 */
  canAutoPoll(at?: number): boolean;
  /** 탭이 다시 보일 때 부른다. 해제 함수를 돌려준다 */
  onVisible(listener: () => void): () => void;
  /** 429 멈춤이 끝날 때 한 번 부른다(구독 중일 때만). 해제 함수를 돌려준다 */
  onResume(listener: () => void): () => void;
}

export interface ThrottleSignalOptions {
  now?: () => number;
  doc?: VisibilityDoc | null;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

const browserDoc = (): VisibilityDoc | null => (typeof document === "undefined" ? null : document);

export function createThrottleSignal(options: ThrottleSignalOptions = {}): ThrottleSignal {
  const now = options.now ?? Date.now;
  const doc = options.doc === undefined ? browserDoc() : options.doc;
  // 타이머가 없는 곳(시험 샌드박스)에서는 멈춤 끝 알림만 빠진다. Node에서는 이 타이머가 프로세스를 붙잡지 않게 한다.
  const schedule = options.schedule ?? ((fn, ms) => {
    if (typeof globalThis.setTimeout !== "function") return null;
    const handle = globalThis.setTimeout(fn, ms) as unknown as { unref?: () => void };
    handle?.unref?.();
    return handle;
  });
  const cancel = options.cancel ?? (handle => {
    if (handle !== null && typeof globalThis.clearTimeout === "function") globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  });
  const listeners = new Set<(event: ThrottleEvent) => void>();
  const resumers = new Set<() => void>();
  let until = 0;
  let timer: unknown = null;

  const fireResume = () => {
    timer = null;
    if (now() < until) { timer = schedule(fireResume, until - now()); return; }
    for (const listener of [...resumers]) listener();
  };

  return {
    report(source) {
      const at = now();
      until = Math.max(until, at + PAUSE_MS);
      if (timer !== null) cancel(timer);
      timer = schedule(fireResume, until - at);
      const event = { source, at, pausedUntil: until };
      for (const listener of [...listeners]) listener(event);
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    pausedUntil: () => (now() < until ? until : 0),
    paused: (at = now()) => at < until,
    hidden: () => !!doc?.hidden,
    canAutoPoll(at = now()) { return !doc?.hidden && at >= until; },
    onVisible(listener) {
      if (!doc) return () => undefined;
      const handler = () => { if (!doc.hidden) listener(); };
      doc.addEventListener("visibilitychange", handler);
      return () => doc.removeEventListener("visibilitychange", handler);
    },
    onResume(listener) { resumers.add(listener); return () => { resumers.delete(listener); }; },
  };
}

/** 앱 전체가 함께 쓰는 하나 */
export const throttleSignal: ThrottleSignal = createThrottleSignal();
