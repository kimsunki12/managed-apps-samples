// 회차 상태 읽기(loadSnapshot)는 여러 목록을 차례로 읽어서, 읽는 동안 처리 시작·공개·취소가 회차의 PendingRunId·ActiveRunId를 바꾸면 한 번의 읽기가 앞뒤가 맞지 않는다.
// 이것은 오류가 아니라 읽는 순간의 일시 불일치라서, 화면에 빨간 오류를 띄우지 않고 같은 읽기를 짧게 기다렸다가 다시 한다.

export const SNAPSHOT_MOVED_MESSAGE = "처리 중 회차 실행이 변경되었습니다. 다음 조회에서 갱신합니다.";

/** 읽는 동안 회차의 대기·공개 실행이 바뀌었다는 표시(다시 읽으면 풀린다). 다른 오류와 구분하려고 따로 둔다 */
export class SnapshotMovedError extends Error {
  constructor(message = SNAPSHOT_MOVED_MESSAGE) { super(message); this.name = "SnapshotMovedError"; }
}

export interface StableReadOptions {
  /** 전체 읽기 횟수(첫 읽기 포함) */
  attempts?: number;
  /** 다시 읽기 전 기다림(ms). 횟수보다 짧으면 마지막 값을 반복한다 */
  delaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_ATTEMPTS = 4;
const DEFAULT_DELAYS_MS = [300, 600, 1200];
const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** SnapshotMovedError일 때만 다시 읽는다. 다른 오류는 바로 던지고, 횟수를 다 쓰고도 계속 바뀌면 마지막 SnapshotMovedError를 던진다 */
export async function readStable<T>(read: () => Promise<T>, options: StableReadOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  const delays = options.delaysMs?.length ? options.delaysMs : DEFAULT_DELAYS_MS;
  const sleep = options.sleep ?? realSleep;
  for (let attempt = 1; ; attempt += 1) {
    try { return await read(); }
    catch (error) {
      if (!(error instanceof SnapshotMovedError) || attempt >= attempts) throw error;
      await sleep(delays[Math.min(attempt - 1, delays.length - 1)]);
    }
  }
}
