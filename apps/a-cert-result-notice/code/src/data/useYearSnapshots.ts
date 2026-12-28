// 결과 대시보드 연도 단위 읽기 (ⓐ 소유). 기준 연도 이하의 결과가 있는 모든 분야 · 차수 회차를 읽는다(domain/dashboard/yearSources.ts).
//   - 동시에 ROUND_LOAD_CONCURRENCY(6)개까지만 읽는다. 기준 연도 회차를 먼저, 직전 연도 이하는 그다음에 읽는다.
//   - 지금 고른 회차(activeKey)는 App의 5초 조회 값(loaded)을 쓰고 여기서 읽지 않는다. 다른 회차는 한 번 읽고 기억한다
//     (화면을 떠났다 와도 다시 읽지 않는다). 「새로고침」(refreshTick)이나 공개 실행이 바뀌면 다시 읽는다.
//   - 이미 App이 읽어 둔 같은 실행의 값(loaded)이 있으면 처음 읽기를 건너뛴다. 큰 결과 파일(분야당 약 8.7MB)은 sharepoint.ts가 수정 시각으로 기억해 다시 받지 않는다.
import { useEffect, useMemo, useState } from "react";
import { ROUND_LOAD_CONCURRENCY } from "./roundSnapshots";
import { loadSnapshot, type Snapshot } from "./sharepoint";
import type { BatchRound } from "./store";
import { batchSig, dashBatchesUpTo, runLimited } from "../domain/dashboard/yearSources";

interface Entry { sig: string; tick: number; snap: Snapshot }
/** 회차 키 → 마지막으로 읽은 값. 화면을 다시 열 때 쓴다 */
const remembered = new Map<string, Entry>();
/** 읽는 중인 요청(같은 회차 · 실행 · 새로고침 차례는 한 번만) */
const inFlight = new Map<string, Promise<Snapshot>>();

export interface YearSnapshotsState {
  /** 기준 연도 이하 회차의 읽은 값(기준 연도가 앞) */
  snaps: Snapshot[];
  /** 읽는 중이면 진행 수 */
  progress: { done: number; total: number } | null;
  /** 읽기에 실패한 회차(키 → 사유) */
  failures: Record<string, string>;
}

interface Args {
  batches: readonly BatchRound[];
  year: number;
  /** 지금 고른 회차. App이 5초마다 읽으므로 여기서 읽지 않는다 */
  activeKey: string;
  /** App이 읽어 둔 회차 값(m.snaps) */
  loaded: Readonly<Record<string, Snapshot>>;
  refreshTick: number;
  enabled: boolean;
  load?: (key: string) => Promise<Snapshot>;
}

export function useYearSnapshots({ batches, year, activeKey, loaded, refreshTick, enabled, load = loadSnapshot }: Args): YearSnapshotsState {
  const targets = useMemo(() => (enabled ? dashBatchesUpTo(batches, year) : []), [enabled, batches, year]);
  const [version, setVersion] = useState(0);
  const [progress, setProgress] = useState<YearSnapshotsState["progress"]>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});

  // App이 이미 읽은 같은 실행 값은 기억에 옮겨 둔다(처음 열 때 다시 읽지 않게)
  for (const b of targets) {
    const own = loaded[b.id];
    const known = remembered.get(b.id);
    if (own && own.batch.activeRunId === b.activeRunId && (!known || known.sig !== batchSig(b))) remembered.set(b.id, { sig: batchSig(b), tick: refreshTick, snap: own });
  }
  const todo = targets.filter((b) => {
    if (b.id === activeKey && loaded[b.id]) return false;
    const known = remembered.get(b.id);
    return !known || known.sig !== batchSig(b) || known.tick < refreshTick;
  });
  const todoSig = todo.map(batchSig).join(",");

  useEffect(() => {
    if (!todo.length) { setProgress(null); return; }
    let alive = true;
    let done = 0;
    setProgress({ done, total: todo.length });
    void runLimited(todo, ROUND_LOAD_CONCURRENCY, async (b) => {
      const sig = batchSig(b);
      const flightKey = `${sig}|${refreshTick}`;
      let request = inFlight.get(flightKey);
      if (!request) {
        request = load(b.id);
        inFlight.set(flightKey, request);
        request.finally(() => inFlight.delete(flightKey)).catch(() => undefined);
      }
      try {
        const snap = await request;
        remembered.set(b.id, { sig, tick: refreshTick, snap });
        if (alive) setFailures((f) => { if (!(b.id in f)) return f; const next = { ...f }; delete next[b.id]; return next; });
      } catch (error) {
        if (alive) setFailures((f) => ({ ...f, [b.id]: error instanceof Error ? error.message : String(error) }));
      } finally {
        done += 1;
        if (alive) { setProgress({ done, total: todo.length }); setVersion((v) => v + 1); }
      }
    }).then(() => { if (alive) setProgress(null); });
    return () => { alive = false; };
    // todoSig가 읽을 회차 · 실행을 모두 담는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todoSig, refreshTick]);

  const snaps = useMemo(() => targets
    .map((b) => (b.id === activeKey && loaded[b.id]) || remembered.get(b.id)?.snap || loaded[b.id] || null)
    .filter((s): s is Snapshot => !!s),
  // version이 바뀌면(읽기가 끝나면) 기억에서 다시 모은다
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [targets, activeKey, loaded, version]);
  const shownFailures = useMemo(() => Object.fromEntries(Object.entries(failures).filter(([key]) => targets.some((b) => b.id === key))), [failures, targets]);
  return { snaps, progress, failures: shownFailures };
}
