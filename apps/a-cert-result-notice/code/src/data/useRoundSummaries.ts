import { useEffect, useRef, useState } from "react";
import { startSummaryPoll, type RoundSummary } from "./roundSummary";
import { summaryReaders } from "./sharepoint";
import { needsTally } from "../domain/statusBoard";
import { gatedTimers, ownKeysFinished, screenGate } from "../domain/pollPlan";
import type { BatchRound } from "./store";

interface Args {
  /** 처리 현황을 보고 있는 묶음 키. 다른 탭 · 미리보기 · 묶음이 아닌 회차면 null(읽지 않는다) */
  roundKey: string | null;
  /** 묶음의 분야 회차 키 */
  keys: readonly string[];
  refreshTick: number;
  /** 읽은 회차 행(상태가 바뀐 것만). 위쪽 회차 목록의 상태를 최신으로 둔다 */
  onBatches?: (batches: BatchRound[]) => void;
  /** 이 탭이 지금 처리 중인 분야 키들. 이 분야만 처리 중이면 짧은 간격으로 읽지 않고, 하나라도 끝나면 1번 읽는다 */
  ownKeys?: readonly string[];
}

const EMPTY: RoundSummary = { summaries: {}, failures: {} };
const NONE: readonly string[] = [];

/** ② 처리 현황 전용: 묶음의 분야를 가볍게(목록 질의 몇 번) 읽는다(roundSummary.ts). 전체 조회(loadSnapshot)는 검수 · 메일 · 대시보드 쪽이 한다.
 *  탭이 숨었거나 429로 멈춘 동안은 읽지 않고, 다시 열리면 1번 읽는다 (J94) */
export function useRoundSummaries({ roundKey, keys, refreshTick, onBatches, ownKeys = NONE }: Args): RoundSummary {
  const [value, setValue] = useState<RoundSummary>(EMPTY);
  const latest = useRef({ keys, onBatches, ownKeys });
  latest.current = { keys, onBatches, ownKeys };
  const signature = [...keys].sort().join("|");
  const ownSignature = [...ownKeys].sort().join("|");
  const [ownDone, setOwnDone] = useState(0);
  const ownBefore = useRef(ownKeys);
  useEffect(() => {
    if (ownKeysFinished(ownBefore.current, latest.current.ownKeys)) setOwnDone(t => t + 1);
    ownBefore.current = latest.current.ownKeys;
  }, [ownSignature]);
  useEffect(() => {
    if (!roundKey || !signature) { setValue(EMPTY); return; }
    let seen = "";
    const timers = gatedTimers(screenGate);
    return startSummaryPoll({
      roundKey,
      getKeys: () => latest.current.keys,
      deps: { ...summaryReaders, needsTally },
      isOwn: key => latest.current.ownKeys.includes(key),
      schedule: timers.schedule,
      cancel: timers.cancel,
      onUpdate: next => {
        setValue(next);
        const batches = Object.values(next.summaries).map(s => ({ ...s.batch, totalCandidates: s.people }));
        const stamp = JSON.stringify(batches.map(b => [b.id, b.status, b.activeRunId, b.pendingRunId, b.totalCandidates]));
        if (stamp !== seen) { seen = stamp; latest.current.onBatches?.(batches); }
      },
    });
  }, [roundKey, signature, refreshTick, ownDone]);
  return value;
}
