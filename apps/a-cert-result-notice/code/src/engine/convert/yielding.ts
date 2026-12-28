// 양보 장치. 브라우저에서는 Worker를 못 쓰므로(CSP worker-src 'none') 긴 계산을 조각으로 나누고, 조각 사이마다 화면에 자리를 내준다.
//
// 오래 걸리는 단계는 생성기(Job)로 쓴다. 중간중간 `yield`로 「여기서 멈춰도 된다」를 알린다.
//  - runSync: 양보 자리를 그냥 지나간다. 결과(바이트·오류)는 일반 동기 함수와 같다.
//  - runAsync: 양보 자리마다 시계를 보고, 마지막으로 자리를 낸 뒤 sliceMs가 지났을 때만 이벤트 루프에 자리를 낸다.
// 그래서 `yield`는 얼마든지 자주 넣어도 싸다(한 번에 마이크로초). 한 번 양보 사이 구간이 어느 정도 길어도 되는지는 호출 쪽 sliceMs가 정한다.

/** 진행 보고. stage는 안정된 식별자, label은 화면에 그대로 보여 줘도 되는 한글 */
export interface ProgressInfo {
  stage: string;
  label: string;
  done: number;
  total: number;
  detail?: string;
}

/** 생성기가 내보내는 값: undefined = 양보 자리, 문자열 = 양보 자리(진단용 이름), 객체 = 진행 보고 + 양보 자리 */
export type Tick = ProgressInfo | string | undefined;
export type Job<T> = Generator<Tick, T, undefined>;

export function progress(stage: string, label: string, done: number, total: number, detail?: string): ProgressInfo {
  return detail === undefined ? { stage, label, done, total } : { stage, label, done, total, detail };
}

export function runSync<T>(job: Job<T>): T {
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
}

/** 시간이 잰 양보 사이 구간(slice) 통계 */
export interface SliceStats {
  /** 실제로 이벤트 루프에 자리를 낸 횟수 */
  yields: number;
  /** 한 번도 자리를 내지 않고 이어서 돈 가장 긴 동기 구간(ms) */
  maxSliceMs: number;
  /** 그 구간이 끝난 곳의 양보 이름(진행 단계 + 마지막 표지) */
  maxSliceAt: string;
  /** 생성기를 한 번 깨워서(next) 다음 양보 자리까지 간 가장 긴 시간(ms): 양보 자리를 더 촘촘히 넣어야 줄어드는 하한 */
  maxStepMs: number;
  maxStepAt: string;
  totalMs: number;
}

export interface YieldOptions {
  /** 진행 보고. 큰 단계(파일 하나 · 차수 하나 · 저장 파일 하나)가 끝날 때마다 불린다 */
  onProgress?: (info: ProgressInfo) => void;
  /** 이벤트 루프에 자리를 내는 함수(기본은 브라우저면 MessageChannel, 아니면 setTimeout 0) */
  yield?: () => Promise<void>;
  /** 이 시간(ms)이 지나야 자리를 낸다. 기본 30 */
  sliceMs?: number;
  /** 시계(시험용). 기본 performance.now */
  now?: () => number;
  /** 통계를 받을 객체. 끝난 뒤(오류 포함) 채워진다 */
  stats?: SliceStats;
}

export const DEFAULT_SLICE_MS = 30;

export function emptyStats(): SliceStats {
  return { yields: 0, maxSliceMs: 0, maxSliceAt: "", maxStepMs: 0, maxStepAt: "", totalMs: 0 };
}

let channel: { post: (resolve: () => void) => void } | null = null;

// 브라우저: 창이 있고 MessageChannel이 있으면 그것으로 양보(setTimeout 0은 4ms씩 늦춰진다). 그 밖(Node 시험)은 setTimeout
export function defaultYield(): Promise<void> {
  if (typeof window !== "undefined" && typeof MessageChannel === "function") {
    if (channel === null) {
      const pending: Array<() => void> = [];
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        const next = pending.shift();
        if (next) next();
      };
      channel = {
        post: (resolve) => {
          pending.push(resolve);
          port2.postMessage(null);
        },
      };
    }
    const target = channel;
    return new Promise<void>((resolve) => target.post(resolve));
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export async function runAsync<T>(job: Job<T>, options: YieldOptions = {}): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const giveWay = options.yield ?? defaultYield;
  const slice = options.sliceMs ?? DEFAULT_SLICE_MS;
  const stats = options.stats ?? emptyStats();
  const begin = now();
  let sliceStart = begin;
  let stepStart = begin;
  let stage = "";
  let mark = "";
  const where = (): string => (mark ? `${stage}/${mark}` : stage);
  try {
    for (;;) {
      const step = job.next();
      const t = now();
      if (t - stepStart > stats.maxStepMs) {
        stats.maxStepMs = t - stepStart;
        stats.maxStepAt = `${where()} → ${typeof step.value === "string" ? step.value : step.done ? "(끝)" : "·"}`;
      }
      if (step.done) {
        if (t - sliceStart > stats.maxSliceMs) {
          stats.maxSliceMs = t - sliceStart;
          stats.maxSliceAt = `${where()} → (끝)`;
        }
        stats.totalMs = t - begin;
        return step.value;
      }
      const tick = step.value;
      if (typeof tick === "string") {
        mark = tick;
      } else if (tick !== undefined) {
        stage = tick.stage;
        mark = "";
        options.onProgress?.(tick);
      }
      const after = now();
      if (after - sliceStart >= slice) {
        if (after - sliceStart > stats.maxSliceMs) {
          stats.maxSliceMs = after - sliceStart;
          stats.maxSliceAt = where();
        }
        stats.yields += 1;
        await giveWay();
        sliceStart = now();
        stepStart = sliceStart;
      } else {
        stepStart = after;
      }
    }
  } catch (error) {
    // 호출 쪽이 던졌거나 양보 중 오류가 나도 생성기의 finally(연도 전역 복원)가 돌게 한다
    try {
      job.return(undefined as never);
    } catch {
      // 이미 끝난 생성기
    }
    stats.totalMs = now() - begin;
    throw error;
  }
}

// 한 번에 하나만: 변환기는 연도 같은 전역(state)을 쓰므로 비동기 변환끼리 겹치면 안 된다
let queue: Promise<unknown> = Promise.resolve();

export function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}
