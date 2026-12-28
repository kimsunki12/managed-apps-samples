// 지금 보는 분야가 아닌 같은 묶음의 분야 회차를 주기적으로 읽어 합친 목록에 최신 값을 넣는다 (지금 분야는 App의 조회가 따로 읽는다).
// 분야 하나를 읽으면 그 자리에서 바로 알린다(onLoaded · onFailures): 26개 분야를 다 읽을 때까지 화면이 「읽는 중」으로 남지 않게.
// 분야 수만큼 읽기가 늘면 429 위험이라: 한 번에 4개까지(loadRoundSnapshots)만 읽고, 다른 곳에서 처리 중인 분야만 15초마다, 나머지는 60초마다 읽는다 (J94).
//   이 탭이 처리 중인 분야(isOwn)는 주기적으로 읽지 않는다(진행은 이 탭 상태로 보인다). 처리가 끝나면 다음 차례에 1번 읽는다.
//   한 번도 못 읽은 분야 · 실패한 분야는 다음 차례에 다시 읽는다. 처음에는 아직 값이 없는 분야, 그중 처리 중 · 검수 대기 분야부터 읽는다.
// 읽는 동안 실행이 바뀐 일시 불일치(SnapshotMovedError)는 몇 번까지는 오류로 알리지 않고 곧 다시 읽는다. 읽기가 실패한 분야는 이전 값을 그대로 두고 사유만 알린다.
import { loadRoundSnapshots } from "./roundSnapshots.ts";
import { BUSY_ELSEWHERE_POLL_MS, IDLE_POLL_MS } from "../domain/pollPlan.ts";
import type { RoundSnapshotInput } from "../domain/roundGroups.ts";
import type { BatchRound } from "./store";

export const OTHER_FIELDS_POLL_MS = IDLE_POLL_MS;
export const OTHER_FIELDS_BUSY_POLL_MS = BUSY_ELSEWHERE_POLL_MS;
export const OTHER_FIELDS_MOVED_REPOLL_MS = 2000;
export const OTHER_FIELDS_MOVED_QUIET = 3;

export interface GroupPollOptions<S extends RoundSnapshotInput> {
  roundKey: string;
  /** 지금 분야를 뺀 같은 묶음의 회차 목록(그때그때의 최신 값). 비면 읽지 않고 기다린다 */
  getOthers: () => readonly BatchRound[];
  load: (batchKey: string) => Promise<S>;
  onLoaded: (batchKey: string, snapshot: S) => void;
  /** 지금 실패 중인 분야 전체(키 → 사유). 분야를 하나 읽을 때마다 바뀌면 다시 알린다. 성공한 분야는 들어 있지 않으니 받는 쪽은 통째로 바꾸면 된다 */
  onFailures: (failures: Record<string, string>) => void;
  /** 이미 화면에 값이 있는 분야인가. 처음 읽을 때 값이 없는 분야부터 읽는 데 쓴다 */
  isLoaded?: (batchKey: string) => boolean;
  /** 이 탭이 처리 중(대기 포함)인 분야인가. 주기적으로 읽지 않고, 끝난 뒤 1번 읽는다 */
  isOwn?: (batchKey: string) => boolean;
  now?: () => number;
  /** 첫 읽기까지 기다릴 시간. 이미 읽어 둔 값이 있으면 곧바로 다시 읽을 필요가 없다 */
  initialDelayMs?: number;
  concurrency?: number;
  intervalMs?: number;
  busyIntervalMs?: number;
  movedRepollMs?: number;
  movedQuiet?: number;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

const BUSY = "Processing";
/** 처음 읽을 때 먼저 읽을 회차 상태: 처리 중 · 검수 대기 */
const FIRST_STATUSES = new Set([BUSY, "Review"]);

/** 읽기를 시작하고, 멈추는 함수를 돌려준다. 멈춘 뒤에 끝난 읽기는 결과를 버린다 */
export function startGroupPoll<S extends RoundSnapshotInput>(options: GroupPollOptions<S>): () => void {
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const now = options.now ?? Date.now;
  const quiet = options.movedQuiet ?? OTHER_FIELDS_MOVED_QUIET;
  const idleMs = options.intervalMs ?? OTHER_FIELDS_POLL_MS;
  const busyMs = options.busyIntervalMs ?? OTHER_FIELDS_BUSY_POLL_MS;
  const movedCount = new Map<string, number>();
  /** 마지막으로 잘 읽은 때(차례 시작 시각). 실패하면 지워 다음 차례에 다시 읽는다 */
  const lastOk = new Map<string, number>();
  /** 읽어 온 회차 상태 (목록의 상태보다 새로울 수 있다) */
  const readStatus = new Map<string, string>();
  const retry = new Set<string>();
  /** 지난 차례에 이 탭이 처리 중이던 분야 */
  const ownBefore = new Set<string>();
  const isOwn = (key: string) => !!options.isOwn?.(key);
  const failures: Record<string, string> = {};
  let sent: string | null = null;
  let stopped = false;
  let handle: unknown;

  const emit = (force: boolean) => {
    const text = JSON.stringify(failures);
    if (!force && text === sent) return;
    sent = text;
    options.onFailures({ ...failures });
  };
  const isBusy = (batch: BatchRound) => batch.status === BUSY || readStatus.get(batch.id) === BUSY;

  async function tick() {
    const others = options.getOthers();
    const keys = new Set(others.map(batch => batch.id));
    for (const map of [lastOk, readStatus, movedCount]) for (const key of [...map.keys()]) if (!keys.has(key)) map.delete(key);
    for (const key of Object.keys(failures)) if (!keys.has(key)) delete failures[key];
    const started = now();
    // 이 탭의 처리가 막 끝난 분야는 이번 차례에 1번 읽는다
    for (const batch of others) {
      if (isOwn(batch.id)) ownBefore.add(batch.id);
      else if (ownBefore.delete(batch.id)) retry.add(batch.id);
    }
    for (const key of [...ownBefore]) if (!keys.has(key)) ownBefore.delete(key);
    // 15초 차례와 60초 주기가 어긋나도 60초 근처에서 읽히게 반 차례만큼 여유를 둔다
    const due = (batch: BatchRound) => {
      const last = lastOk.get(batch.id);
      if (isOwn(batch.id)) return last === undefined && !options.isLoaded?.(batch.id);
      return retry.has(batch.id) || isBusy(batch) || last === undefined || started - last >= idleMs - busyMs / 2;
    };
    const targets = others.filter(due);
    retry.clear();
    if (targets.length) {
      const known = (key: string) => lastOk.has(key) || !!options.isLoaded?.(key);
      try {
        await loadRoundSnapshots<S>(options.roundKey, { listBatches: async () => targets, loadSnapshot: options.load }, {
          concurrency: options.concurrency,
          order: member => (known(member.key) ? 2 : 0) + (FIRST_STATUSES.has(member.status) ? 0 : 1),
          onSettled: (member, outcome) => {
            if (stopped) return;
            const key = member.key;
            if ("snapshot" in outcome) {
              movedCount.delete(key);
              lastOk.set(key, started);
              readStatus.set(key, outcome.snapshot.batch.status);
              delete failures[key];
              options.onLoaded(key, outcome.snapshot);
            } else {
              lastOk.delete(key);
              const { failure } = outcome;
              const count = failure.moved ? (movedCount.get(key) ?? 0) + 1 : 0;
              if (failure.moved) movedCount.set(key, count);
              if (failure.moved && count <= quiet) { retry.add(key); delete failures[key]; }
              else failures[key] = failure.message;
            }
            emit(false);
          },
        });
      } catch (e) {
        if (stopped) return;
        const message = e instanceof Error ? e.message : String(e);
        for (const batch of targets) { failures[batch.id] = message; lastOk.delete(batch.id); }
      }
    }
    if (stopped) return;
    emit(true);
    // 이 탭이 처리 중인 분야가 있으면 읽지는 않아도 15초마다 끝났는지 본다(끝나면 다음 차례에 1번 읽는다)
    const busy = options.getOthers().some(batch => isBusy(batch) || isOwn(batch.id));
    handle = schedule(() => { void tick(); }, retry.size ? options.movedRepollMs ?? OTHER_FIELDS_MOVED_REPOLL_MS : busy ? busyMs : idleMs);
  }

  const delay = options.initialDelayMs ?? 0;
  handle = delay > 0 ? schedule(() => { void tick(); }, delay) : undefined;
  if (delay <= 0) void tick();
  return () => { stopped = true; if (handle !== undefined) cancel(handle); };
}