// 오래 걸리는 계산을 제너레이터로 쓰고, 한 벌의 코드를 두 방식으로 돌리기 위한 공통 부품.
// - runSync: 양보 지점을 모두 무시하고 끝까지 돌린다(기존 동기 함수가 쓴다).
// - runAsync: 정해진 시간(sliceMs)마다 브라우저에 양보하고 진행 상황을 알린다.
// 같은 코드를 돌리므로 두 방식의 결과는 글자 하나까지 같다.

export interface ScoreProgress {
  /** 단계 이름 */
  stage: string;
  done: number;
  total: number;
}

/** undefined는 "여기서 양보해도 된다"는 표시, 객체는 진행 상황 */
export type Step = ScoreProgress | undefined;
export type Steps<T> = Generator<Step, T, undefined>;

export function runSync<T>(steps: Steps<T>, onProgress?: (progress: ScoreProgress) => void): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (next.value !== undefined && onProgress) onProgress(next.value);
  }
}

export interface RunStats {
  /** 양보 없이 이어서 돈 가장 긴 동기 구간(ms) */
  maxSyncMs: number;
  /** 브라우저에 양보한 횟수 */
  yields: number;
  /** 시작부터 끝까지 걸린 시간(ms). 양보하며 기다린 시간 포함 */
  elapsedMs: number;
}

export interface RunAsyncOptions {
  /** 이 시간(ms)이 지나면 다음 양보 지점에서 브라우저에 양보한다. 기본 16(화면 한 프레임) */
  sliceMs?: number;
  onProgress?: (progress: ScoreProgress) => void;
  /** 양보 방법을 바꾼다(시험용). 기본은 scheduler.yield → MessageChannel → setTimeout 순서 */
  yieldFn?: () => Promise<void>;
}

const DEFAULT_SLICE_MS = 16;

export function yieldToBrowser(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === "function") return scheduler.yield();
  if (typeof MessageChannel === "function") {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export async function runAsync<T>(steps: Steps<T>, options: RunAsyncOptions = {}): Promise<{ value: T; stats: RunStats }> {
  const sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
  const yieldFn = options.yieldFn ?? yieldToBrowser;
  const started = performance.now();
  let sliceStart = started;
  let longest = 0;
  let yields = 0;
  for (;;) {
    const next = steps.next();
    const now = performance.now();
    if (next.done) {
      longest = Math.max(longest, now - sliceStart);
      return { value: next.value, stats: { maxSyncMs: longest, yields, elapsedMs: now - started } };
    }
    const step = next.value;
    if (step !== undefined && options.onProgress) options.onProgress(step);
    const due = performance.now() - sliceStart >= sliceMs;
    if (due) {
      longest = Math.max(longest, performance.now() - sliceStart);
      await yieldFn();
      yields++;
      sliceStart = performance.now();
    }
  }
}
