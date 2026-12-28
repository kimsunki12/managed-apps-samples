// 이 탭에서 동시에 처리할 분야 수 상한(J94). SharePoint 커넥터 한도(연결당 1분 600회)를 처리와 화면 조회가 함께 쓰므로
// 처음에는 MAX_FIELDS개까지 돌리고, 429(요청이 많아 거절됨)를 받으면 하나씩 줄이며(최소 1), 429 없이 RAISE_AFTER_MS가 지나면 하나씩 되돌린다.
// 짧은 사이(THROTTLE_DEBOUNCE_MS)에 몰려 온 429는 한 번만 줄인다. 줄여도 도는 분야를 멈추지 않는다 — 새로 시작하지 않을 뿐이다(appRunner.ts).
// 측정용 스위치: localStorage "contoso.maxConcurrentFields"에 1~4 정수가 있으면 그 값이 상한이자 시작값이다.
// SDK · React를 부르지 않는 순수 모듈이다. 시계와 타이머는 넣어 바꿀 수 있다(시험용).
import type { ThrottleSignal, ThrottleSource } from "../domain/throttleSignal.ts";

export const MAX_FIELDS = 4;
export const MIN_FIELDS = 1;
export const THROTTLE_DEBOUNCE_MS = 30_000;
export const RAISE_AFTER_MS = 180_000;
export const LIMIT_STORAGE_KEY = "contoso.maxConcurrentFields";

/** 측정용 상한. 저장값이 1~MAX_FIELDS 정수가 아니거나 읽지 못하면 MAX_FIELDS */
export function readLimitOverride(storage: Pick<Storage, "getItem"> | null | undefined): number {
  let raw: string | null = null;
  try { raw = storage?.getItem(LIMIT_STORAGE_KEY) ?? null; } catch { return MAX_FIELDS; }
  if (raw === null || !/^\s*\d+\s*$/.test(raw)) return MAX_FIELDS;
  const value = Number(raw);
  return value >= MIN_FIELDS && value <= MAX_FIELDS ? value : MAX_FIELDS;
}

export interface LimitChange { from: number; to: number; reason: "throttled" | "recovered"; source?: ThrottleSource }

export interface ConcurrencyLimit {
  readonly max: number;
  limit(): number;
  /** 429를 받았다. 직전 줄임에서 THROTTLE_DEBOUNCE_MS 안이면 줄이지 않고 되돌리기 시계만 다시 잰다 */
  throttled(source: ThrottleSource): void;
  subscribe(listener: (change: LimitChange) => void): () => void;
  dispose(): void;
}

export interface ConcurrencyLimitOptions {
  max?: number;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  /** 주면 이 신호의 429를 받아 줄인다 */
  signal?: Pick<ThrottleSignal, "subscribe">;
}

export function createConcurrencyLimit(options: ConcurrencyLimitOptions = {}): ConcurrencyLimit {
  const max = Math.max(MIN_FIELDS, Math.min(MAX_FIELDS, Math.floor(options.max ?? MAX_FIELDS)));
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const listeners = new Set<(change: LimitChange) => void>();
  let current = max;
  let lastReduceAt: number | null = null;
  let timer: unknown = null;

  const emit = (change: LimitChange) => { for (const listener of [...listeners]) listener(change); };
  const stopTimer = () => { if (timer !== null) { cancel(timer); timer = null; } };
  const armRaise = () => {
    stopTimer();
    if (current < max) timer = schedule(raise, RAISE_AFTER_MS);
  };
  function raise() {
    timer = null;
    if (current >= max) return;
    const from = current;
    current += 1;
    emit({ from, to: current, reason: "recovered" });
    armRaise();
  }

  const limiter: ConcurrencyLimit = {
    max,
    limit: () => current,
    throttled(source) {
      const at = now();
      if (lastReduceAt === null || at - lastReduceAt >= THROTTLE_DEBOUNCE_MS) {
        lastReduceAt = at;
        if (current > MIN_FIELDS) {
          const from = current;
          current -= 1;
          emit({ from, to: current, reason: "throttled", source });
        }
      }
      armRaise();
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { stopTimer(); unsubscribe?.(); listeners.clear(); },
  };
  const unsubscribe = options.signal?.subscribe(event => limiter.throttled(event.source));
  return limiter;
}
