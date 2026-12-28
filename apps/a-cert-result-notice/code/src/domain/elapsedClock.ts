// 「N초 경과」 시계 (J90). 벽시계(Date.now)는 컴퓨터 시각 맞춤 · 절전 복귀 때 앞뒤로 뛰어 20초 작업이 「4761초 경과」로 보일 수 있다.
// 경과 시간은 뒤로 가거나 뛰지 않는 단조 시계(performance.now)로 재고, 작업마다 시작 시각을 새로 잡는다.

/** 단조 시계(밀리초). 시각 비교가 아니라 경과 시간 계산에만 쓴다. performance가 없는 곳에서만 Date.now로 대신한다 */
export const monotonicNow = (): number => {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === "function" ? perf.now() : Date.now();
};

/** 시작 시각(ms)부터 지금(ms)까지 지난 초(내림). 시작 전 · 숫자가 아니면 0 */
export function elapsedSeconds(startedAt: number, now: number): number {
  const ms = now - startedAt;
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

/** 진행 중인 작업 하나. 작업을 시작할 때마다 새로 만든다(이전 작업 시각을 이어 쓰지 않는다) */
export interface ElapsedJob {
  startedAt: number;
}
export const startElapsedJob = (now: () => number = monotonicNow): ElapsedJob => ({ startedAt: now() });
